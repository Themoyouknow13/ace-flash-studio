export type ReadinessState = "warming" | "ready" | "failed" | "cold" | "offline";

export type SessionStatus =
  | "created"
  | "queued"
  | "running"
  | "pausing"
  | "paused"
  | "stopped"
  | "complete"
  | "failed";

export interface StageSampling {
  temperature: number;
  top_k: number;
  top_p: number;
  penalty: number;
  window: number;
}

export interface SamplingConfig {
  plan: StageSampling;
  abc: StageSampling;
  music: StageSampling;
}

export interface AceInfo {
  readiness: ReadinessState;
  busy: boolean;
  current: string | null;
  running: string[];
  queued: string[];
  lm_backend: string;
  flash_precision: string;
  audio_backend: string;
  audio_device: string;
  can_initialize: boolean;
  warmup_seconds?: number;
  loop_depth?: 1 | 2 | 3;
  sampling_defaults?: SamplingConfig;
}

export interface AceSessionSummary {
  id: string;
  title: string;
  caption: string;
  status: SessionStatus;
  seconds: number;
  seed: number;
  rating: -1 | 0 | 1;
  workspace: string;
  updated: number;
  cover?: string;
}

export interface AceSessionDetail {
  id: string;
  status: SessionStatus;
  options: {
    caption: string;
    lyrics?: string;
    duration?: number | null;
    bpm?: number | null;
    keyscale?: string | null;
    timesignature?: string | null;
    seed: number;
    abc: boolean;
    music: boolean;
    score?: string;
    streaming: boolean;
    sampler: string;
    steps: number;
    cfg_scale: number;
    redo: number;
    sampling?: SamplingConfig;
  };
  song: {
    title: string;
    rating: -1 | 0 | 1;
    workspace: string;
    cover?: string;
    caption?: string;
    lyrics?: string;
  };
}

export interface SessionEvent {
  seq: number;
  event: string;
  id?: string;
  elapsed?: number;
  status?: SessionStatus;
  seed?: number;
  samples?: number;
  metadata?: {
    bpm?: number;
    keyscale?: string;
    timesignature?: number | string;
    duration?: number;
    language?: string;
    caption?: string;
  };
  text?: string;
  stage?: "plan" | "abc" | "music";
  tokens?: number;
  seconds?: number;
  reason?: string;
  start?: number;
  end?: number;
  sample_rate?: number;
  source?: string;
  cut_seconds?: number;
  message?: string;
}

export interface ExamplePrompt {
  id: string | number;
  language: string;
  family?: string;
  style?: string;
  caption: string;
  lyrics: string;
}

export interface SavedPrompt {
  id: string;
  created: number;
  name: string;
  caption: string;
  lyrics: string;
  language: string;
  style: string;
}

export interface Workspace {
  id: string;
  name: string;
}

export interface Playlist {
  id: string;
  name: string;
  songs: string[];
}

export interface GpuSnapshot {
  ts: number;
  gpuName: string;
  arch: string;
  backend?: "cuda" | "rocm" | "cpu" | "unknown";
  vramUsedBytes: number;
  vramTotalBytes: number;
  gpuUtilPct: number;
  computeUtilPct: number;
  ramUsedBytes: number;
  ramTotalBytes: number;
  tempC: number | null;
  powerW: number | null;
  clockMhz: number | null;
  fanRpm: number | null;
}

export interface MasteringParams {
  inputTrimDb: number;
  eqLowDb: number;
  eqMidDb: number;
  eqMidFreq: number;
  eqMidQ: number;
  eqHighDb: number;
  stereoWidth: number;
  compThresholdDb: number;
  compRatio: number;
  tapeWarmth: number;
  deHarshDb: number;
  masterGainDb: number;
  limiterEnabled: boolean;
  limiterCeilingDb: number;
}

export interface MasteringPreset {
  id: string;
  name: string;
  builtin?: boolean;
  params: MasteringParams;
}

export type MidiTarget =
  | "masterGainDb"
  | "eqLowDb"
  | "eqMidDb"
  | "eqHighDb"
  | "compThresholdDb"
  | "stereoWidth"
  | "tapeWarmth"
  | "abCrossfade"
  | "steps"
  | "cfgScale";

export interface MidiMapping {
  cc: number;
  channel: number | null;
  target: MidiTarget;
  label: string;
}

export interface DaemonPrefs {
  bits: 4 | 8 | 16;
  loopDepth: 1 | 2 | 3;
  lowVram: boolean;
  staged: boolean;
  decoderHalf: boolean;
  compile: boolean;
}

export interface PromptMeta {
  bpm?: string;
  keyscale?: string;
  timesignature?: string;
  qualityPreset?: string;
  category?: string;
  tags?: string[];
}

export type StemModel = "htdemucs" | "htdemucs_6s";

export interface StemInfo {
  name: string;
  file: string;
  bytes: number;
  sampleRate: number;
  durationSec: number;
  url: string;
}

export type DereverbMode = "gentle" | "studio" | "aggressive" | "off";
export type RescueDeviceMode = "auto" | "cuda" | "cpu";

export interface VocalRescueOptions {
  dereverb?: DereverbMode;
  apollo?: boolean;
  deMetallic?: number;
  centerFocus?: number;
  reverbWet?: number;
  vocalGainDb?: number;
  device?: RescueDeviceMode;
  forceReseparate?: boolean;
}

export interface SeedVcOptions {
  refAudio?: string;
  diffusionSteps?: number;
  semiToneShift?: number;
  autoF0Adjust?: boolean;
  reverbWet?: number;
  vocalGainDb?: number;
  device?: RescueDeviceMode;
}

export interface VocalRescueFileInfo {
  name: string;
  file: string;
  bytes: number;
  sampleRate: number;
  durationSec: number;
  url: string;
}

export interface VocalClarityMetrics {
  activeSec: number;
  flatness15to8k: number;
  sideMid2to8kDb: number;
}

export interface VocalRescueState {
  sessionId: string;
  ready: boolean;
  deviceUsed?: string;
  elapsedSec?: number;
  durationSec?: number;
  seedVcDeviceUsed?: string;
  seedVcElapsedSec?: number;
  rescueOptions?: Record<string, unknown>;
  seedVcOptions?: Record<string, unknown>;
  metrics?: {
    raw?: VocalClarityMetrics;
    rescued?: VocalClarityMetrics;
    seedvc?: VocalClarityMetrics;
  };
  files: VocalRescueFileInfo[];
}

export interface VoiceRefInfo {
  file: string;
  name: string;
  bytes: number;
  url: string;
  updatedAt: number;
}

export type VocalRole = "none" | "dj_tool_phrase" | "sample_hook" | "verse_chorus_narrative";

export interface SectionSpec {
  name: string;
  cue?: string;
  has_vocals: boolean;
  exact_line_count: number;
  max_syllables_per_bar: number;
  bars?: number;
  is_refrain?: boolean;
  role_note?: string;
}

export interface ReferenceBreakdown {
  reference_title?: string;
  reference_artist?: string;
  genre: string;
  subgenre: string;
  bpm: number;
  meter: string;
  rhythmic_feel: string;
  vocal_role: VocalRole;
  vocal_delivery: string;
  vocal_coverage_pct: number;
  section_map: SectionSpec[];
  genre_subject_domain: string;
  forbidden_genre_tropes: string[];
}

export interface SongPremise {
  subject_situation: string;
  pov_and_intent: string;
  emotional_progression: string;
  summary: string;
}

export interface DjToolConstraints {
  max_phrases: number;
  allowed_slots: string[];
  empty_drop_sections: string[];
}

export interface LyricBrief {
  genre: string;
  subgenre: string;
  bpm: number;
  meter: string;
  rhythmic_feel: string;
  vocal_role: VocalRole;
  vocal_delivery: string;
  vocal_coverage_pct: number;
  phrasing_cadence: string;
  syllable_tolerance: number;
  section_blueprint: SectionSpec[];
  song_premise: SongPremise;
  genre_subject_domain: string;
  forbidden_genre_tropes: string[];
  crutch_word_blocklist: string[];
  dj_tool_constraints?: DjToolConstraints;
}

export type ViolationCategory =
  | "structure"
  | "empty_section"
  | "syllable_budget"
  | "repetition"
  | "crutch_word"
  | "cross_genre_bleed"
  | "meaning_coherence"
  | "premise_drift"
  | "dj_tool_violation"
  | "format";

export interface LyricViolation {
  code: string;
  category: ViolationCategory;
  severity: "error";
  section?: string;
  lineNumber?: number;
  message: string;
  offendingText?: string;
  expected?: string | number;
  actual?: string | number;
}

export interface SectionValidationSummary {
  name: string;
  hasVocals: boolean;
  expectedLines: number;
  actualLines: number;
  maxSyllablesAllowed: number;
  maxSyllablesObserved: number;
}

export interface LyricValidationResult {
  passed: boolean;
  violations: LyricViolation[];
  metrics: {
    totalVocalLines: number;
    sectionSummaries: SectionValidationSummary[];
  };
  semanticAudit?: {
    executed: boolean;
    passed: boolean;
    readerSummary?: string;
    skippedReason?: string;
  };
}

export interface LyricPipelineResult {
  ok: boolean;
  lyrics?: string;
  lastDraft?: string;
  brief: LyricBrief;
  validation: LyricValidationResult;
  attempts: number;
  error?: string;
}

export interface PreRenderGateResult {
  passed: boolean;
  mode: "instrumental" | "strict_brief" | "baseline_manual";
  violations: LyricViolation[];
  validation?: LyricValidationResult;
  summary: string;
}

export type QueueJobStatus = "queued" | "running" | "complete" | "failed" | "cancelled";

export interface QueueJobSpec {
  title: string;
  caption: string;
  lyrics: string;
  lyricBrief?: LyricBrief;
  bpm?: number | null;
  keyscale?: string | null;
  timesignature?: string | null;
  steps?: number;
  sampler?: string;
  redo?: number;
  score?: string;
  duration?: number | null;
  seed?: number;
  streaming?: boolean;
  sampling?: Partial<SamplingConfig>;
  playlistId?: string;
  autoExport?: boolean;
}

export interface QueueJob extends QueueJobSpec {
  id: string;
  status: QueueJobStatus;
  sessionId?: string;
  durationSec?: number;
  exportedFiles?: string[];
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export interface StudioState {
  masteringPresets: MasteringPreset[];
  activePresetId: string;
  midiMappings: MidiMapping[];
  retakeNotes: Record<string, { label?: string; color?: string; cutBar?: number }>;
  customTags: {
    genres: string[];
    moods: string[];
    instruments: string[];
  };
  daemonPrefs: DaemonPrefs;
  promptMeta: Record<string, PromptMeta>;
  hiddenTakeIds: string[];
  padTransportMode: boolean;
  vibePacksDir: string;
  dawPacksDir: string;
}

export interface PipelineTelemetry {
  plan?: {
    bpm?: number;
    keyscale?: string;
    timesignature?: number | string;
    duration?: number;
    language?: string;
    caption?: string;
  };
  abcText: string;
  abcFinal: boolean;
  abcBars: number;
  lmStage: "idle" | "plan" | "abc" | "music" | "done";
  lmTokens: number;
  lmTokPerSec: number;
  musicTokens: number;
  musicTokPerSec: number;
  ditWindows: number;
  activeDitWindow: { startFrame: number; endFrame: number } | null;
  decodedEndFrame: number;
  ditLastSec: number;
  decoderLastSec: number;
  ttfaSec: number | null;
  elapsedSec: number;
  forkSource?: string;
  forkCutSec?: number;
}

export interface SpectralBandReport {
  name: string;
  lowHz: number;
  highHz: number;
  energyPct: number;
  relativeDb: number;
  sideMidDb: number | null;
}

export interface PlaceToCheck {
  kind: string;
  label: string;
  timeSec: number;
  metric: string;
  severity: "info" | "warn" | "alert";
}

export interface TimelineCurvePoint {
  tRatio: number;
  timeSec: number;
  rmsDb: number;
  brightPct: number;
  widthDb: number;
  correlation: number;
}

export interface SoundAnalysisReport {
  schema: "ace-sound-analysis-v1";
  sessionId: string;
  title?: string;
  analyzedAt: string;
  durationSec: number;
  sampleRate: number;
  integratedLufs: number;
  lraLu: number;
  truePeakDbTp: number;
  samplePeakDb: number;
  rmsDb: number;
  crestDb: number;
  correlation: number;
  centroidHz: number;
  hfRatioDb: number;
  flatPeakEvents: number;
  richnessScore: number;
  masteringScore: number;
  spectralBands: SpectralBandReport[];
  placesToCheck: PlaceToCheck[];
  timelineCurve: TimelineCurvePoint[];
}

export interface ReplayDataSummary {
  hasReplayData: boolean;
  checkpoint?: string;
  tokenCount: number;
  estimatedDurationSec: number;
  planText: string;
  metadata?: {
    bpm?: number;
    keyscale?: string;
    timesignature?: number | string;
    duration?: number;
  };
  abc: string;
  options: {
    sampler: string;
    steps: number;
    seed: number;
    redo: number;
    cfg_scale: number;
  };
  musicTokensCsv?: string;
}

export interface ReplayRenderResult {
  ok: boolean;
  newSessionId: string;
  title: string;
  tokenCount: number;
  durationSec: number;
  sampler: string;
  steps: number;
  seed: number;
  redo: number;
  ditSeconds: number;
}

export interface ReleaseExportResult {
  ok: boolean;
  fileName: string;
  folderPath: string;
  format: string;
  sampleRate: number;
  targetLufs: number | null;
  tagged: boolean;
  sha256: string;
  before: { integratedLufs: number; lraLu: number; truePeakDbTp: number };
  after: { integratedLufs: number; lraLu: number; truePeakDbTp: number };
}

export interface MatcheringResult {
  ok: boolean;
  sessionId: string;
  wavFileName: string;
  flacFileName: string;
  before: { integratedLufs: number; truePeakDbTp: number };
  reference: { integratedLufs: number; truePeakDbTp: number };
  after: { integratedLufs: number; truePeakDbTp: number };
  importedSessionId?: string;
}

export interface VideoExportResult {
  ok: boolean;
  sessionId: string;
  fileName: string;
  lrcFileName: string | null;
  folderPath: string;
  aspect: "16:9" | "9:16" | "1:1";
  resolution: string;
  visualizer: "waveform" | "spectrum" | "ring" | "sleeve";
  durationSec: number;
  wordCount: number;
  sizeBytes: number;
}

export interface TimedNoteEvent {
  startSec: number;
  endSec: number;
  midi: number;
  track: number;
}

export interface TimedChordEvent {
  startSec: number;
  endSec: number;
  label: string;
}

export interface TimedBeatEvent {
  timeSec: number;
  beat: number;
  meterNum: number;
  meterDen: number;
}

export interface TimedTranscriptionEvents {
  notes: TimedNoteEvent[];
  chords: TimedChordEvent[];
  beats: TimedBeatEvent[];
  structures: Array<{ startSec: number; endSec: number; label: string }>;
}

export interface AceStepStatus {
  installed: boolean;
  running: boolean;
  url: string;
  installDir: string;
  pid: number | null;
  lastError: string | null;
  logs?: string[];
}

export interface McpActivityEntry {
  ts: number;
  method: string;
  tool?: string;
  ok: boolean;
  summary: string;
}
