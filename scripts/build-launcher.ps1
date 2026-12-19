<#
.SYNOPSIS
  Compiles ACE Flash Studio.exe with its embedded multi-resolution icon and installs Desktop and Start Menu shortcuts.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

$IconPath = Join-Path $RepoRoot "assets\ace-flash-studio.ico"
$BuildIconScript = Join-Path $RepoRoot "scripts\build-icon.py"
$VenvPython = @(
    (Join-Path $RepoRoot "engine\.venv-cuda\Scripts\python.exe"),
    (Join-Path $RepoRoot "engine\.venv-rocm\Scripts\python.exe"),
    (Join-Path $RepoRoot "engine\.venv\Scripts\python.exe")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $VenvPython) {
    $sysPy = Get-Command python -ErrorAction SilentlyContinue
    if ($sysPy) { $VenvPython = $sysPy.Source }
}
$SourceCs = Join-Path $RepoRoot "launcher\AceFlashStudioLauncher.cs"
$OutExe = Join-Path $RepoRoot "ACE Flash Studio.exe"
$CscExe = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if (-not (Test-Path $IconPath)) {
    Write-Host "Building missing icon assets via scripts\build-icon.py..." -ForegroundColor Cyan
    if (-not (Test-Path $VenvPython)) {
        throw "Python interpreter not found at $VenvPython"
    }
    & $VenvPython $BuildIconScript
    if ($LASTEXITCODE -ne 0) {
        throw "build-icon.py failed with exit code $LASTEXITCODE"
    }
}

if (-not (Test-Path $CscExe)) {
    throw ".NET Framework C# compiler not found at $CscExe"
}
if (-not (Test-Path $SourceCs)) {
    throw "Launcher source not found at $SourceCs"
}
if (-not (Test-Path $IconPath)) {
    throw "Icon file not found at $IconPath"
}

Write-Host "Compiling ACE Flash Studio.exe..." -ForegroundColor Cyan
& $CscExe `
    "/nologo" `
    "/target:winexe" `
    "/optimize+" `
    "/platform:x64" `
    "/win32icon:$IconPath" `
    "/r:System.dll" `
    "/r:System.Drawing.dll" `
    "/r:System.Windows.Forms.dll" `
    "/out:$OutExe" `
    $SourceCs
if ($LASTEXITCODE -ne 0) {
    throw "csc.exe compilation failed with exit code $LASTEXITCODE"
}
if (-not (Test-Path $OutExe)) {
    throw "Expected executable was not generated: $OutExe"
}

$DesktopDir = [Environment]::GetFolderPath('Desktop')
$ProgramsDir = [Environment]::GetFolderPath('Programs')
$ShortcutTargets = @(
    (Join-Path $DesktopDir "ACE Flash Studio.lnk"),
    (Join-Path $ProgramsDir "ACE Flash Studio.lnk")
)

$WshShell = New-Object -ComObject WScript.Shell
try {
    foreach ($LnkPath in $ShortcutTargets) {
        $ParentDir = Split-Path -Parent $LnkPath
        if (-not (Test-Path $ParentDir)) {
            New-Item -ItemType Directory -Force -Path $ParentDir | Out-Null
        }
        $Shortcut = $WshShell.CreateShortcut($LnkPath)
        $Shortcut.TargetPath = $OutExe
        $Shortcut.WorkingDirectory = $RepoRoot
        $Shortcut.IconLocation = "$OutExe,0"
        $Shortcut.Description = ("ACE Flash Studio " + [char]0x2014 + " Local AI Music DAW")
        $Shortcut.Save()
        [System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($Shortcut) | Out-Null
        Write-Host "Installed shortcut: $LnkPath" -ForegroundColor Green
    }
} finally {
    [System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($WshShell) | Out-Null
}

# Notify Windows Explorer to refresh desktop/shell icon cache
try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ShellIconNotify {
    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@ -ErrorAction SilentlyContinue
    [ShellIconNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
} catch {
}

$Ie4uinit = Join-Path $env:SystemRoot "System32\ie4uinit.exe"
if (Test-Path $Ie4uinit) {
    Start-Process -FilePath $Ie4uinit -ArgumentList "-show" -NoNewWindow -ErrorAction SilentlyContinue | Out-Null
}

Write-Host "Done: $OutExe" -ForegroundColor Green
