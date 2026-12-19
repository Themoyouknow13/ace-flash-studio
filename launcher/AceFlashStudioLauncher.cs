using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AceFlashStudioLauncher
{
    internal sealed class StudioPaths
    {
        public string RepoRoot;
        public string NodeExe;
        public string TsxCli;
        public string ServerEntry;
        public string DistIndex;
        public string VenvPython;
        public string BrowserExe;
        public string StudioDataDir;
        public string LogPath;
        public string ProfileDir;
    }

    internal sealed class SplashForm : Form
    {
        private readonly Icon _icon;
        private readonly Label _statusLabel;
        private readonly Panel _progressTrack;
        private readonly Panel _progressBar;
        private readonly System.Windows.Forms.Timer _animTimer;
        private int _tick;

        public SplashForm(Icon appIcon)
        {
            _icon = appIcon;
            this.FormBorderStyle = FormBorderStyle.None;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.ClientSize = new Size(430, 165);
            this.BackColor = Color.FromArgb(10, 12, 16);
            this.ShowInTaskbar = true;
            this.TopMost = true;
            this.Text = "ACE Flash Studio";
            if (_icon != null)
            {
                this.Icon = _icon;
            }
            this.DoubleBuffered = true;

            Label titleLabel = new Label();
            titleLabel.Text = "ACE FLASH STUDIO";
            titleLabel.ForeColor = Color.FromArgb(230, 237, 243);
            titleLabel.BackColor = Color.Transparent;
            titleLabel.Font = new Font("Segoe UI", 13.5f, FontStyle.Bold);
            titleLabel.Location = new Point(92, 30);
            titleLabel.Size = new Size(315, 28);
            this.Controls.Add(titleLabel);

            Label subLabel = new Label();
            subLabel.Text = "Local AI Music DAW \u00B7 ACE Music V1 Flash";
            subLabel.ForeColor = Color.FromArgb(46, 230, 166);
            subLabel.BackColor = Color.Transparent;
            subLabel.Font = new Font("Segoe UI", 9.0f, FontStyle.Regular);
            subLabel.Location = new Point(93, 59);
            subLabel.Size = new Size(315, 20);
            this.Controls.Add(subLabel);

            _statusLabel = new Label();
            _statusLabel.Text = "Initializing Studio Bridge...";
            _statusLabel.ForeColor = Color.FromArgb(148, 163, 184);
            _statusLabel.BackColor = Color.Transparent;
            _statusLabel.Font = new Font("Segoe UI", 9.0f, FontStyle.Regular);
            _statusLabel.Location = new Point(93, 94);
            _statusLabel.Size = new Size(315, 22);
            this.Controls.Add(_statusLabel);

            _progressTrack = new Panel();
            _progressTrack.Location = new Point(22, 134);
            _progressTrack.Size = new Size(386, 4);
            _progressTrack.BackColor = Color.FromArgb(24, 30, 41);
            this.Controls.Add(_progressTrack);

            _progressBar = new Panel();
            _progressBar.Location = new Point(0, 0);
            _progressBar.Size = new Size(96, 4);
            _progressBar.BackColor = Color.FromArgb(46, 230, 166);
            _progressTrack.Controls.Add(_progressBar);

            _animTimer = new System.Windows.Forms.Timer();
            _animTimer.Interval = 30;
            _animTimer.Tick += new EventHandler(OnAnimTick);
            _animTimer.Start();
        }

        private void OnAnimTick(object sender, EventArgs e)
        {
            _tick = (_tick + 8) % (_progressTrack.Width + _progressBar.Width);
            _progressBar.Left = _tick - _progressBar.Width;
        }

        public void SetStatus(string text)
        {
            if (this.IsDisposed)
            {
                return;
            }
            if (this.InvokeRequired)
            {
                try
                {
                    this.BeginInvoke(new Action<string>(SetStatus), text);
                }
                catch
                {
                }
                return;
            }
            _statusLabel.Text = text;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;

            using (Pen borderPen = new Pen(Color.FromArgb(140, 46, 230, 166), 1.5f))
            {
                g.DrawRectangle(borderPen, 0.5f, 0.5f, this.ClientSize.Width - 1.5f, this.ClientSize.Height - 1.5f);
            }

            if (_icon != null)
            {
                using (Bitmap bmp = _icon.ToBitmap())
                {
                    g.DrawImage(bmp, new Rectangle(20, 32, 56, 56));
                }
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_animTimer != null)
                {
                    _animTimer.Stop();
                    _animTimer.Dispose();
                }
            }
            base.Dispose(disposing);
        }
    }

    internal sealed class StudioApplicationContext : ApplicationContext
    {
        private const int StudioPort = 4180;
        private const string BaseUrl = "http://127.0.0.1:4180";

        private readonly StudioPaths _paths;
        private readonly Icon _appIcon;
        private readonly Control _uiInvoker;
        private readonly object _logLock = new object();

        private SplashForm _splash;
        private NotifyIcon _trayIcon;
        private Process _bridgeProc;
        private Process _browserProc;
        private DateTime _browserStartUtc;
        private bool _ownsBridge;
        private bool _recoveringBridge;
        private bool _shuttingDown;
        private EventWaitHandle _shuttingDownEvent;
        private EventWaitHandle _reopenEvent;
        private bool _everSawWsClient;
        private DateTime? _zeroClientsSinceUtc;
        private int _consecutiveBridgeDownTicks;
        private System.Windows.Forms.Timer _monitorTimer;

        public StudioApplicationContext(StudioPaths paths, Icon appIcon)
        {
            _paths = paths;
            _appIcon = appIcon;

            _uiInvoker = new Control();
            _uiInvoker.CreateControl();
            IntPtr handle = _uiInvoker.Handle;
            if (handle == IntPtr.Zero)
            {
                throw new InvalidOperationException("Failed to initialize message loop handle.");
            }

            Directory.CreateDirectory(_paths.StudioDataDir);
            Directory.CreateDirectory(_paths.ProfileDir);
            try
            {
                File.WriteAllText(
                    _paths.LogPath,
                    string.Format("[{0:yyyy-MM-dd HH:mm:ss}] Starting ACE Flash Studio Launcher...{1}", DateTime.Now, Environment.NewLine),
                    Encoding.UTF8);
            }
            catch
            {
            }

            SystemEvents.SessionEnding += new SessionEndingEventHandler(OnSessionEnding);
            Application.ApplicationExit += new EventHandler(OnApplicationExit);

            try
            {
                _shuttingDownEvent = new EventWaitHandle(false, EventResetMode.ManualReset, Program.ShuttingDownEventName);
                _shuttingDownEvent.Reset();
            }
            catch
            {
            }

            try
            {
                _reopenEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ReopenEventName);
            }
            catch
            {
            }

            _splash = new SplashForm(_appIcon);
            _splash.Show();

            Thread worker = new Thread(new ThreadStart(StartupWorker));
            worker.IsBackground = true;
            worker.Start();
        }

        private void AppendLog(string line)
        {
            if (string.IsNullOrEmpty(line))
            {
                return;
            }
            lock (_logLock)
            {
                try
                {
                    File.AppendAllText(_paths.LogPath, line + Environment.NewLine, Encoding.UTF8);
                }
                catch
                {
                }
            }
        }

        private void RunOnUi(Action action)
        {
            if (_uiInvoker.IsDisposed)
            {
                return;
            }
            if (_uiInvoker.InvokeRequired)
            {
                try
                {
                    _uiInvoker.BeginInvoke(action);
                }
                catch
                {
                }
            }
            else
            {
                action();
            }
        }

        private void StartupWorker()
        {
            try
            {
                if (!Program.IsBridgeHealthy())
                {
                    if (_splash != null)
                    {
                        _splash.SetStatus("Starting Studio Bridge on :4180...");
                    }
                    _bridgeProc = Program.StartBridgeProcess(_paths, new DataReceivedEventHandler(OnBridgeOutput), new DataReceivedEventHandler(OnBridgeError));
                    _ownsBridge = true;

                    bool healthy = Program.WaitForBridgeHealthy(_bridgeProc, 20000);
                    if (!healthy)
                    {
                        throw new InvalidOperationException(
                            string.Format("Studio Bridge did not respond on {0}/studio-api/health within 20s. See log: {1}", BaseUrl, _paths.LogPath));
                    }
                }
                else
                {
                    AppendLog("[launcher] Attached to existing Studio Bridge on :4180.");
                }

                if (_splash != null)
                {
                    _splash.SetStatus("Starting local GPU engine...");
                }
                EnsureDaemonStarted();

                RunOnUi(new Action(OnBridgeReadyOnUi));
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] ERROR: " + ex.ToString());
                RunOnUi(new Action(delegate
                {
                    CloseSplash();
                    MessageBox.Show(
                        "Failed to start ACE Flash Studio:\n\n" + ex.Message,
                        "ACE Flash Studio",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    ShutdownAndExit();
                }));
            }
        }

        private void OnBridgeOutput(object sender, DataReceivedEventArgs e)
        {
            if (e.Data != null)
            {
                AppendLog("[bridge] " + e.Data);
            }
        }

        private void OnBridgeError(object sender, DataReceivedEventArgs e)
        {
            if (e.Data != null)
            {
                AppendLog("[bridge:err] " + e.Data);
            }
        }

        private void EnsureDaemonStarted()
        {
            try
            {
                string statusBody;
                int statusCode = Program.HttpRequest("GET", BaseUrl + "/studio-api/daemon/status", null, 3000, out statusBody);
                string compact = statusBody != null ? statusBody.Replace(" ", "").Replace("\r", "").Replace("\n", "") : "";
                if (statusCode != 200 || !compact.Contains("\"reachable\":true"))
                {
                    string startBody;
                    Program.HttpRequest("POST", BaseUrl + "/studio-api/daemon/start", "{}", 10000, out startBody);
                    AppendLog("[launcher] Requested acemusic daemon startup.");
                }
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] Non-fatal daemon start check note: " + ex.Message);
            }
        }

        private void CloseSplash()
        {
            if (_splash != null)
            {
                try
                {
                    if (!_splash.IsDisposed)
                    {
                        _splash.Close();
                        _splash.Dispose();
                    }
                }
                catch
                {
                }
                _splash = null;
            }
        }

        private void OnBridgeReadyOnUi()
        {
            CloseSplash();
            InitializeTrayIcon();
            LaunchStudioWindow();

            _monitorTimer = new System.Windows.Forms.Timer();
            _monitorTimer.Interval = 1000;
            _monitorTimer.Tick += new EventHandler(OnMonitorTick);
            _monitorTimer.Start();
        }

        private void InitializeTrayIcon()
        {
            if (_trayIcon != null)
            {
                return;
            }

            ContextMenuStrip menu = new ContextMenuStrip();
            ToolStripMenuItem openItem = new ToolStripMenuItem("Open Studio Window");
            openItem.Click += new EventHandler(delegate { EnsureBridgeAndLaunchWindow(); });
            menu.Items.Add(openItem);

            ToolStripMenuItem logItem = new ToolStripMenuItem("View Launcher Log");
            logItem.Click += new EventHandler(delegate { OpenLog(); });
            menu.Items.Add(logItem);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem quitItem = new ToolStripMenuItem("Quit && Free GPU VRAM");
            quitItem.Click += new EventHandler(delegate { ShutdownAndExit(); });
            menu.Items.Add(quitItem);

            _trayIcon = new NotifyIcon();
            if (_appIcon != null)
            {
                _trayIcon.Icon = _appIcon;
            }
            _trayIcon.Text = "ACE Flash Studio";
            _trayIcon.ContextMenuStrip = menu;
            _trayIcon.DoubleClick += new EventHandler(delegate { EnsureBridgeAndLaunchWindow(); });
            _trayIcon.Visible = true;
        }

        private void EnsureBridgeAndLaunchWindow()
        {
            if (_shuttingDown || _recoveringBridge)
            {
                return;
            }
            _recoveringBridge = true;
            _consecutiveBridgeDownTicks = 0;
            _zeroClientsSinceUtc = null;

            Thread worker = new Thread(new ThreadStart(EnsureBridgeWorker));
            worker.IsBackground = true;
            worker.Start();
        }

        private void EnsureBridgeWorker()
        {
            try
            {
                if (!Program.IsBridgeHealthy())
                {
                    AppendLog("[launcher] Studio Bridge offline on reopen; starting Studio Bridge on :4180...");
                    RunOnUi(new Action(delegate
                    {
                        if (!_shuttingDown && _splash == null)
                        {
                            _splash = new SplashForm(_appIcon);
                            _splash.SetStatus("Restarting Studio Bridge on :4180...");
                            _splash.Show();
                        }
                    }));

                    if (_bridgeProc != null)
                    {
                        try
                        {
                            _bridgeProc.Dispose();
                        }
                        catch
                        {
                        }
                        _bridgeProc = null;
                    }

                    _bridgeProc = Program.StartBridgeProcess(_paths, new DataReceivedEventHandler(OnBridgeOutput), new DataReceivedEventHandler(OnBridgeError));
                    _ownsBridge = true;

                    bool healthy = Program.WaitForBridgeHealthy(_bridgeProc, 20000);
                    if (!healthy)
                    {
                        throw new InvalidOperationException(
                            string.Format("Studio Bridge did not respond on {0}/studio-api/health within 20s. See log: {1}", BaseUrl, _paths.LogPath));
                    }

                    RunOnUi(new Action(delegate
                    {
                        if (_splash != null)
                        {
                            _splash.SetStatus("Starting local GPU engine...");
                        }
                    }));
                    EnsureDaemonStarted();
                }

                RunOnUi(new Action(delegate
                {
                    _recoveringBridge = false;
                    CloseSplash();
                    if (!_shuttingDown)
                    {
                        _consecutiveBridgeDownTicks = 0;
                        LaunchStudioWindow();
                    }
                }));
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] ERROR restarting bridge on reopen: " + ex.ToString());
                RunOnUi(new Action(delegate
                {
                    _recoveringBridge = false;
                    CloseSplash();
                    MessageBox.Show(
                        "Failed to start ACE Flash Studio:\n\n" + ex.Message,
                        "ACE Flash Studio",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                }));
            }
        }

        private void LaunchStudioWindow()
        {
            try
            {
                _zeroClientsSinceUtc = null;
                _browserProc = Program.LaunchAppWindow(_paths);
                _browserStartUtc = DateTime.UtcNow;
                AppendLog("[launcher] Opened Studio app window.");
            }
            catch (Exception ex)
            {
                AppendLog("[launcher] Failed to open browser window: " + ex.Message);
                MessageBox.Show(
                    "Could not open app window:\n\n" + ex.Message,
                    "ACE Flash Studio",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning);
            }
        }

        private void OpenLog()
        {
            try
            {
                if (!File.Exists(_paths.LogPath))
                {
                    File.WriteAllText(_paths.LogPath, "", Encoding.UTF8);
                }
                Process.Start("notepad.exe", "\"" + _paths.LogPath + "\"");
            }
            catch
            {
            }
        }

        private void OnMonitorTick(object sender, EventArgs e)
        {
            if (_shuttingDown)
            {
                return;
            }

            try
            {
                if (_reopenEvent != null && _reopenEvent.WaitOne(0))
                {
                    AppendLog("[launcher] Reopen requested by second launch; ensuring Studio Bridge and opening window.");
                    EnsureBridgeAndLaunchWindow();
                    return;
                }

                if (_recoveringBridge)
                {
                    return;
                }

                if (_ownsBridge && _bridgeProc != null && _bridgeProc.HasExited)
                {
                    AppendLog("[launcher] Studio Bridge process exited unexpectedly; shutting down.");
                    ShutdownAndExit();
                    return;
                }

                bool bridgeOk;
                bool bridgeShuttingDown;
                int wsClients;
                Program.GetBridgeHealthState(out bridgeOk, out bridgeShuttingDown, out wsClients);

                if (bridgeOk && !bridgeShuttingDown)
                {
                    _consecutiveBridgeDownTicks = 0;
                    if (wsClients > 0)
                    {
                        _everSawWsClient = true;
                        _zeroClientsSinceUtc = null;
                    }
                }
                else
                {
                    _consecutiveBridgeDownTicks++;
                    if (_consecutiveBridgeDownTicks >= 10)
                    {
                        AppendLog("[launcher] Bridge unresponsive for 10s; shutting down launcher.");
                        ShutdownAndExit();
                        return;
                    }
                }

                if (_browserProc != null && _browserProc.HasExited)
                {
                    double elapsedSeconds = (DateTime.UtcNow - _browserStartUtc).TotalSeconds;
                    _browserProc.Dispose();
                    _browserProc = null;
                    AppendLog(string.Format("[launcher] Browser process exited after {0:F1}s (active wsClients={1}).", elapsedSeconds, wsClients));
                    if (wsClients > 0 && _trayIcon != null)
                    {
                        _trayIcon.ShowBalloonTip(
                            3000,
                            "ACE Flash Studio",
                            "Running in system tray while Studio window remains open. Right-click to quit & free GPU VRAM.",
                            ToolTipIcon.Info);
                    }
                }

                if (_browserProc == null)
                {
                    if (wsClients > 0)
                    {
                        _zeroClientsSinceUtc = null;
                    }
                    else if (_everSawWsClient || (DateTime.UtcNow - _browserStartUtc).TotalSeconds >= 12.0)
                    {
                        if (!_zeroClientsSinceUtc.HasValue)
                        {
                            _zeroClientsSinceUtc = DateTime.UtcNow;
                        }
                        if ((DateTime.UtcNow - _zeroClientsSinceUtc.Value).TotalSeconds >= 6.0)
                        {
                            AppendLog(_ownsBridge
                                ? "[launcher] No Studio windows connected for 6s; shutting down bridge & daemon."
                                : "[launcher] No Studio windows connected for 6s; exiting attached tray launcher.");
                            ShutdownAndExit();
                        }
                    }
                }
            }
            catch
            {
            }
        }

        private void OnSessionEnding(object sender, SessionEndingEventArgs e)
        {
            ShutdownAndExit();
        }

        private void OnApplicationExit(object sender, EventArgs e)
        {
            ShutdownResources();
        }

        private void ShutdownResources()
        {
            if (_shuttingDown)
            {
                return;
            }
            _shuttingDown = true;

            if (_shuttingDownEvent != null)
            {
                try
                {
                    _shuttingDownEvent.Set();
                }
                catch
                {
                }
            }

            if (_monitorTimer != null)
            {
                try
                {
                    _monitorTimer.Stop();
                    _monitorTimer.Dispose();
                }
                catch
                {
                }
                _monitorTimer = null;
            }

            CloseSplash();

            if (_ownsBridge)
            {
                bool stoppedGracefully = false;
                try
                {
                    string stopBody;
                    int statusCode = Program.HttpRequest("POST", BaseUrl + "/studio-api/shutdown", "{}", 12000, out stopBody);
                    stoppedGracefully = (statusCode >= 200 && statusCode < 300);
                }
                catch
                {
                }

                if (!stoppedGracefully)
                {
                    try
                    {
                        string stopBody;
                        Program.HttpRequest("POST", BaseUrl + "/studio-api/daemon/stop", "{}", 6000, out stopBody);
                    }
                    catch
                    {
                    }
                }

                Thread.Sleep(250);
                Program.KillProcessTree(_bridgeProc);
                _bridgeProc = null;
            }

            if (_trayIcon != null)
            {
                try
                {
                    _trayIcon.Visible = false;
                    _trayIcon.Dispose();
                }
                catch
                {
                }
                _trayIcon = null;
            }

            if (_shuttingDownEvent != null)
            {
                try
                {
                    _shuttingDownEvent.Reset();
                    _shuttingDownEvent.Dispose();
                }
                catch
                {
                }
                _shuttingDownEvent = null;
            }

            if (_reopenEvent != null)
            {
                try
                {
                    _reopenEvent.Dispose();
                }
                catch
                {
                }
                _reopenEvent = null;
            }
        }

        public void ShutdownAndExit()
        {
            ShutdownResources();
            try
            {
                ExitThread();
            }
            catch
            {
            }
        }
    }

    internal static class Program
    {
        private const string HealthUrl = "http://127.0.0.1:4180/studio-api/health";
        internal const string SingleInstanceMutexName = "Local\\ACE_Flash_Studio_Launcher_Mutex";
        internal const string ShuttingDownEventName = "Local\\ACE_Flash_Studio_ShuttingDown";
        internal const string ReopenEventName = "Local\\ACE_Flash_Studio_Reopen";

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                SetProcessDPIAware();
            }
            catch
            {
            }

            ServicePointManager.Expect100Continue = false;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool verifyOnly = HasArg(args, "--verify-only");
            bool smokeBoot = HasArg(args, "--smoke-boot");

            StudioPaths paths;
            string resolveError;
            if (!TryResolvePaths(out paths, out resolveError))
            {
                if (!verifyOnly && !smokeBoot)
                {
                    MessageBox.Show(resolveError, "ACE Flash Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                else
                {
                    Console.Error.WriteLine(resolveError);
                }
                return 1;
            }

            Icon appIcon = null;
            try
            {
                appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
            }

            if (verifyOnly)
            {
                return RunVerifyOnly(paths, appIcon);
            }

            if (smokeBoot)
            {
                return RunSmokeBoot(paths);
            }

            bool createdNew = false;
            using (Mutex singleInstance = new Mutex(true, SingleInstanceMutexName, out createdNew))
            {
                bool holdsMutex = createdNew;
                try
                {
                    if (!holdsMutex)
                    {
                        if (!IsShuttingDownSignaled() && IsBridgeHealthy())
                        {
                            if (!SignalReopenWindow())
                            {
                                try
                                {
                                    LaunchAppWindow(paths);
                                }
                                catch
                                {
                                }
                            }
                            return 0;
                        }

                        try
                        {
                            holdsMutex = singleInstance.WaitOne(20000);
                        }
                        catch (AbandonedMutexException)
                        {
                            holdsMutex = true;
                        }

                        if (!holdsMutex)
                        {
                            if (!IsShuttingDownSignaled() && IsBridgeHealthy())
                            {
                                if (!SignalReopenWindow())
                                {
                                    try
                                    {
                                        LaunchAppWindow(paths);
                                    }
                                    catch
                                    {
                                    }
                                }
                            }
                            else
                            {
                                MessageBox.Show(
                                    "ACE Flash Studio is already starting up. Check the system tray icon near the clock.",
                                    "ACE Flash Studio",
                                    MessageBoxButtons.OK,
                                    MessageBoxIcon.Information);
                            }
                            return 0;
                        }
                    }

                    StudioApplicationContext ctx = new StudioApplicationContext(paths, appIcon);
                    Application.Run(ctx);
                }
                finally
                {
                    if (holdsMutex)
                    {
                        try
                        {
                            singleInstance.ReleaseMutex();
                        }
                        catch
                        {
                        }
                    }
                }
            }

            return 0;
        }

        private static bool HasArg(string[] args, string flag)
        {
            if (args == null)
            {
                return false;
            }
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], flag, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        internal static bool TryResolvePaths(out StudioPaths paths, out string error)
        {
            paths = null;
            error = null;

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string currentDir = Directory.GetCurrentDirectory();
            string repoRoot = null;
            if (!string.IsNullOrEmpty(baseDir) && File.Exists(Path.Combine(baseDir, "server", "index.ts")))
            {
                repoRoot = baseDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            }
            else if (!string.IsNullOrEmpty(currentDir) && File.Exists(Path.Combine(currentDir, "server", "index.ts")))
            {
                repoRoot = currentDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            }

            if (repoRoot == null)
            {
                error = string.Format("Could not locate ACE Flash Studio repository (missing server\\index.ts near exe '{0}' or working directory '{1}').", baseDir, currentDir);
                return false;
            }

            StudioPaths p = new StudioPaths();
            p.RepoRoot = repoRoot;
            p.NodeExe = FindNodeExecutable();
            p.TsxCli = Path.Combine(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
            p.ServerEntry = Path.Combine(repoRoot, "server", "index.ts");
            p.DistIndex = Path.Combine(repoRoot, "dist", "client", "index.html");
            string[] pyCandidates = new string[]
            {
                Path.Combine(repoRoot, "engine", ".venv-cuda", "Scripts", "python.exe"),
                Path.Combine(repoRoot, "engine", ".venv-rocm", "Scripts", "python.exe"),
                Path.Combine(repoRoot, "engine", ".venv", "Scripts", "python.exe")
            };
            p.VenvPython = Path.Combine(repoRoot, "engine", ".venv-rocm", "Scripts", "python.exe");
            foreach (string py in pyCandidates)
            {
                if (File.Exists(py))
                {
                    p.VenvPython = py;
                    break;
                }
            }
            p.BrowserExe = FindBrowserExecutable();
            p.StudioDataDir = Path.Combine(repoRoot, "studio-data");
            p.LogPath = Path.Combine(p.StudioDataDir, "launcher.log");
            p.ProfileDir = Path.Combine(p.StudioDataDir, "app-profile");

            paths = p;
            return true;
        }

        private static string FindNodeExecutable()
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH");
            if (!string.IsNullOrEmpty(pathEnv))
            {
                string[] parts = pathEnv.Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
                for (int i = 0; i < parts.Length; i++)
                {
                    string candidate = Path.Combine(parts[i].Trim(), "node.exe");
                    if (File.Exists(candidate))
                    {
                        return candidate;
                    }
                }
            }

            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] fallbacks = new string[]
            {
                Path.Combine(localAppData, @"hermes\node\node.exe"),
                Path.Combine(localAppData, @"Programs\nodejs\node.exe"),
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe"
            };
            for (int i = 0; i < fallbacks.Length; i++)
            {
                if (File.Exists(fallbacks[i]))
                {
                    return fallbacks[i];
                }
            }
            return null;
        }

        private static string FindBrowserExecutable()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates = new string[]
            {
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                Path.Combine(localAppData, @"Google\Chrome\Application\chrome.exe"),
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe"
            };

            for (int i = 0; i < candidates.Length; i++)
            {
                if (!string.IsNullOrEmpty(candidates[i]) && File.Exists(candidates[i]))
                {
                    return candidates[i];
                }
            }
            return null;
        }

        private static int RunVerifyOnly(StudioPaths paths, Icon appIcon)
        {
            Directory.CreateDirectory(paths.StudioDataDir);

            bool hasRepo = File.Exists(paths.ServerEntry);
            bool hasNode = !string.IsNullOrEmpty(paths.NodeExe) && File.Exists(paths.NodeExe);
            bool hasTsx = File.Exists(paths.TsxCli);
            bool hasDist = File.Exists(paths.DistIndex);
            bool hasBrowser = !string.IsNullOrEmpty(paths.BrowserExe) && File.Exists(paths.BrowserExe);
            bool hasIcon = appIcon != null && appIcon.Width > 0 && appIcon.Height > 0;
            bool ok = hasRepo && hasNode && hasTsx && hasDist && hasBrowser && hasIcon;

            StringBuilder sb = new StringBuilder();
            sb.AppendLine(string.Format("timestamp={0:O}", DateTime.Now));
            sb.AppendLine(string.Format("exe={0}", Application.ExecutablePath));
            sb.AppendLine(string.Format("repoRoot={0} (ok={1})", paths.RepoRoot, hasRepo));
            sb.AppendLine(string.Format("nodeExe={0} (ok={1})", paths.NodeExe ?? "<missing>", hasNode));
            sb.AppendLine(string.Format("tsxCli={0} (ok={1})", paths.TsxCli, hasTsx));
            sb.AppendLine(string.Format("serverEntry={0} (ok={1})", paths.ServerEntry, hasRepo));
            sb.AppendLine(string.Format("distIndex={0} (ok={1})", paths.DistIndex, hasDist));
            sb.AppendLine(string.Format("browserExe={0} (ok={1})", paths.BrowserExe ?? "<missing>", hasBrowser));
            sb.AppendLine(string.Format("embeddedIcon={0} ({1}x{2})", hasIcon, hasIcon ? appIcon.Width : 0, hasIcon ? appIcon.Height : 0));
            sb.AppendLine(string.Format("overall={0}", ok ? "PASS" : "FAIL"));

            string reportPath = Path.Combine(paths.StudioDataDir, "launcher-verify.txt");
            File.WriteAllText(reportPath, sb.ToString(), Encoding.UTF8);
            Console.Write(sb.ToString());
            return ok ? 0 : 1;
        }

        private static int RunSmokeBoot(StudioPaths paths)
        {
            Directory.CreateDirectory(paths.StudioDataDir);
            string reportPath = Path.Combine(paths.StudioDataDir, "launcher-smoke.txt");
            Process proc = null;

            try
            {
                if (IsBridgeHealthy())
                {
                    File.WriteAllText(reportPath, "overall=FAIL reason=port_4180_already_in_use\r\n", Encoding.UTF8);
                    return 1;
                }

                proc = StartBridgeProcess(paths, null, null);
                bool healthy = WaitForBridgeHealthy(proc, 20000);
                string healthBody;
                int code = HttpRequest("GET", HealthUrl, null, 2000, out healthBody);

                KillProcessTree(proc);
                bool exited = proc != null && proc.HasExited;
                proc = null;

                bool ok = healthy && code == 200 && exited;
                StringBuilder sb = new StringBuilder();
                sb.AppendLine(string.Format("timestamp={0:O}", DateTime.Now));
                sb.AppendLine(string.Format("bridgeHealthy={0}", healthy));
                sb.AppendLine(string.Format("healthCode={0}", code));
                sb.AppendLine(string.Format("healthBody={0}", (healthBody ?? "").Trim()));
                sb.AppendLine(string.Format("teardownExited={0}", exited));
                sb.AppendLine(string.Format("overall={0}", ok ? "PASS" : "FAIL"));

                File.WriteAllText(reportPath, sb.ToString(), Encoding.UTF8);
                Console.Write(sb.ToString());
                return ok ? 0 : 1;
            }
            catch (Exception ex)
            {
                try
                {
                    KillProcessTree(proc);
                }
                catch
                {
                }
                File.WriteAllText(reportPath, string.Format("overall=FAIL error={0}\r\n", ex.Message), Encoding.UTF8);
                return 1;
            }
        }

        internal static Process StartBridgeProcess(
            StudioPaths paths,
            DataReceivedEventHandler onOut,
            DataReceivedEventHandler onErr)
        {
            if (string.IsNullOrEmpty(paths.NodeExe) || !File.Exists(paths.NodeExe))
            {
                throw new FileNotFoundException("node.exe was not found on PATH or fallback locations.");
            }
            if (!File.Exists(paths.TsxCli))
            {
                throw new FileNotFoundException("Missing tsx runtime at: " + paths.TsxCli);
            }

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = paths.NodeExe;
            psi.Arguments = string.Format("\"{0}\" \"{1}\"", paths.TsxCli, paths.ServerEntry);
            psi.WorkingDirectory = paths.RepoRoot;
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            psi.EnvironmentVariables["STUDIO_PORT"] = "4180";
            if (!string.IsNullOrEmpty(paths.VenvPython) &&
                paths.VenvPython.IndexOf("rocm", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                psi.EnvironmentVariables["TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL"] = "1";
                psi.EnvironmentVariables["MIOPEN_FIND_MODE"] = "FAST";
            }
            psi.EnvironmentVariables["ACEMUSIC_PYTHON"] = paths.VenvPython;

            Process proc = new Process();
            proc.StartInfo = psi;
            if (onOut != null)
            {
                proc.OutputDataReceived += onOut;
            }
            if (onErr != null)
            {
                proc.ErrorDataReceived += onErr;
            }
            proc.Start();
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
            return proc;
        }

        internal static bool WaitForBridgeHealthy(Process proc, int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (proc != null && proc.HasExited)
                {
                    return false;
                }
                if (IsBridgeHealthy())
                {
                    return true;
                }
                Thread.Sleep(250);
            }
            return false;
        }

        internal static void GetBridgeHealthState(out bool bridgeOk, out bool shuttingDown, out int wsClients)
        {
            bridgeOk = false;
            shuttingDown = false;
            wsClients = 0;
            try
            {
                string body;
                int code = HttpRequest("GET", HealthUrl, null, 2500, out body);
                if (code != 200 || string.IsNullOrEmpty(body))
                {
                    return;
                }
                string compact = body.Replace(" ", "").Replace("\t", "").Replace("\r", "").Replace("\n", "");
                bridgeOk = compact.Contains("\"bridge\":\"ok\"");
                shuttingDown = compact.Contains("\"shuttingDown\":true");
                const string token = "\"wsClients\":";
                int idx = compact.IndexOf(token, StringComparison.Ordinal);
                if (idx >= 0)
                {
                    int start = idx + token.Length;
                    int end = start;
                    while (end < compact.Length && char.IsDigit(compact[end]))
                    {
                        end++;
                    }
                    if (end > start)
                    {
                        int parsed;
                        if (int.TryParse(compact.Substring(start, end - start), out parsed))
                        {
                            wsClients = parsed;
                        }
                    }
                }
            }
            catch
            {
                bridgeOk = false;
                shuttingDown = false;
                wsClients = 0;
            }
        }

        internal static bool IsBridgeHealthy()
        {
            bool bridgeOk;
            bool shuttingDown;
            int wsClients;
            GetBridgeHealthState(out bridgeOk, out shuttingDown, out wsClients);
            return bridgeOk && !shuttingDown;
        }

        internal static bool IsShuttingDownSignaled()
        {
            try
            {
                using (EventWaitHandle ev = EventWaitHandle.OpenExisting(ShuttingDownEventName))
                {
                    return ev.WaitOne(0);
                }
            }
            catch
            {
                return false;
            }
        }

        internal static bool SignalReopenWindow()
        {
            try
            {
                using (EventWaitHandle ev = EventWaitHandle.OpenExisting(ReopenEventName))
                {
                    return ev.Set();
                }
            }
            catch
            {
                return false;
            }
        }

        internal static Process LaunchAppWindow(StudioPaths paths)
        {
            if (string.IsNullOrEmpty(paths.BrowserExe) || !File.Exists(paths.BrowserExe))
            {
                throw new FileNotFoundException("Neither Google Chrome nor Microsoft Edge was found.");
            }
            Directory.CreateDirectory(paths.ProfileDir);

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = paths.BrowserExe;
            psi.Arguments = string.Format(
                "--app=http://127.0.0.1:4180 --user-data-dir=\"{0}\" --window-size=1600,980 --no-first-run --no-default-browser-check",
                paths.ProfileDir);
            psi.UseShellExecute = false;
            return Process.Start(psi);
        }

        internal static int HttpRequest(string method, string url, string jsonBody, int timeoutMs, out string responseBody)
        {
            responseBody = null;
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = method;
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;

            if (jsonBody != null)
            {
                byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
                req.ContentType = "application/json";
                req.ContentLength = bytes.Length;
                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(bytes, 0, bytes.Length);
                }
            }

            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            {
                using (Stream respStream = resp.GetResponseStream())
                {
                    if (respStream != null)
                    {
                        using (StreamReader reader = new StreamReader(respStream, Encoding.UTF8))
                        {
                            responseBody = reader.ReadToEnd();
                        }
                    }
                }
                return (int)resp.StatusCode;
            }
        }

        internal static void KillProcessTree(Process proc)
        {
            if (proc == null)
            {
                return;
            }
            try
            {
                if (!proc.HasExited)
                {
                    ProcessStartInfo tk = new ProcessStartInfo();
                    tk.FileName = "taskkill.exe";
                    tk.Arguments = string.Format("/PID {0} /T /F", proc.Id);
                    tk.CreateNoWindow = true;
                    tk.UseShellExecute = false;
                    using (Process killer = Process.Start(tk))
                    {
                        if (killer != null)
                        {
                            killer.WaitForExit(5000);
                        }
                    }
                    proc.WaitForExit(3000);
                }
            }
            catch
            {
            }
        }
    }
}
