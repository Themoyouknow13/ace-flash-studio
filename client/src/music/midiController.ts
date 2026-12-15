import type { MidiMapping, MidiTarget } from "../stores/types.ts";

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  isMpkMini: boolean;
}

export interface MidiOutputInfo {
  id: string;
  name: string;
  manufacturer: string;
  isLoopMidi: boolean;
}

export interface RecordedNoteEvent {
  midi: number;
  startMs: number;
  endMs: number;
  velocity: number;
}

const NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/**
 * Infers simple chord name from a set of MIDI notes sounding together.
 */
export function detectChordSymbol(midis: number[]): string | null {
  if (midis.length < 3) return null;
  const sorted = [...new Set(midis)].sort((a, b) => a - b);
  const pcs = [...new Set(sorted.map((m) => ((m % 12) + 12) % 12))];
  if (pcs.length < 3) return null;

  for (const root of pcs) {
    const intervals = new Set(pcs.map((p) => (p - root + 12) % 12));
    const rootName = NOTE_NAMES_SHARP[root];
    if (intervals.has(4) && intervals.has(7)) {
      if (intervals.has(11)) return `${rootName}maj7`;
      if (intervals.has(10)) return `${rootName}7`;
      return rootName;
    }
    if (intervals.has(3) && intervals.has(7)) {
      if (intervals.has(10)) return `${rootName}m7`;
      return `${rootName}m`;
    }
    if (intervals.has(3) && intervals.has(6)) return `${rootName}dim`;
    if (intervals.has(4) && intervals.has(8)) return `${rootName}aug`;
    if (intervals.has(5) && intervals.has(7)) return `${rootName}sus4`;
    if (intervals.has(2) && intervals.has(7)) return `${rootName}sus2`;
  }
  return null;
}

function midiToAbcNoteOnly(midi: number): string {
  const tokens = ["C", "^C", "D", "^D", "E", "F", "^F", "G", "^G", "A", "^A", "B"];
  const m = Math.max(24, Math.min(108, Math.round(midi)));
  const octave = Math.floor(m / 12) - 5;
  const tok = tokens[((m % 12) + 12) % 12];
  if (octave <= 0) return tok + ",".repeat(-octave);
  const acc = tok.length > 1 ? tok[0] : "";
  const letter = tok.length > 1 ? tok[1] : tok[0];
  return acc + letter.toLowerCase() + "'".repeat(octave - 1);
}

function formatGridLen(steps: number, gridUnitsPerStep: number): string {
  // Base L:1/8 => 1 eighth note = 1 unit
  // If quantizeDiv=8 => 1 step = 1 eighth. If quantizeDiv=16 => 1 step = 1/2 eighth.
  const num = steps * gridUnitsPerStep; // in 1/16ths if grid=16, let's express in L:1/8 units
  if (gridUnitsPerStep === 1) {
    return steps === 1 ? "" : String(steps);
  }
  // gridUnitsPerStep === 0.5 (1/16th relative to L:1/8)
  if (steps % 2 === 0) {
    const eighths = steps / 2;
    return eighths === 1 ? "" : String(eighths);
  }
  return steps === 1 ? "/2" : `${steps}/2`;
}

/**
 * Pure, deterministic converter from live MIDI note events to a valid ABC score
 * with quantized rhythms, chord symbols, rests, and barlines.
 */
export function quantizeAndConvertToAbc(
  events: RecordedNoteEvent[],
  opts: {
    bpm: number;
    timeSig: string; // "4/4" | "3/4" | "6/8"
    key: string;
    quantizeDiv: 8 | 16;
    title?: string;
  }
): string {
  const bpm = Math.max(40, Math.min(260, opts.bpm || 120));
  const [mNumStr, mDenStr] = (opts.timeSig || "4/4").split("/");
  const mNum = Number(mNumStr) || 4;
  const mDen = Number(mDenStr) || 4;
  const quantizeDiv = opts.quantizeDiv === 16 ? 16 : 8;

  const quarterMs = 60000 / bpm;
  const stepMs = quarterMs * (4 / quantizeDiv);
  const barSteps = Math.max(1, Math.round((mNum * quantizeDiv) / mDen));
  const gridUnitsPerStep = quantizeDiv === 16 ? 0.5 : 1;

  const header = [
    "X:1",
    `T:${opts.title || "MPK Mini Sketch"}`,
    `M:${mNum}/${mDen}`,
    "L:1/8",
    `Q:1/4=${Math.round(bpm)}`,
    `K:${opts.key || "C"}`,
  ].join("\n");

  if (!events.length) {
    const restBar = `z${formatGridLen(barSteps, gridUnitsPerStep)} |`;
    return `${header}\n${restBar}\n`;
  }

  const minStart = Math.min(...events.map((e) => e.startMs));
  const quantized = events
    .map((e) => {
      const startStep = Math.max(0, Math.round((e.startMs - minStart) / stepMs));
      const durSteps = Math.max(1, Math.round(Math.max(stepMs * 0.4, e.endMs - e.startMs) / stepMs));
      return { midi: e.midi, startStep, durSteps };
    })
    .sort((a, b) => a.startStep - b.startStep || b.midi - a.midi);

  // Group events starting on the same quantized step
  const groups = new Map<number, Array<{ midi: number; durSteps: number }>>();
  for (const ev of quantized) {
    const arr = groups.get(ev.startStep) || [];
    arr.push({ midi: ev.midi, durSteps: ev.durSteps });
    groups.set(ev.startStep, arr);
  }

  const sortedSteps = Array.from(groups.keys()).sort((a, b) => a - b);
  const lastEvent = quantized.reduce((m, e) => Math.max(m, e.startStep + e.durSteps), 1);
  const totalBars = Math.max(1, Math.ceil(lastEvent / barSteps));
  const totalSteps = totalBars * barSteps;

  // Build bar-by-bar token string, splitting rests & notes cleanly at barlines
  const barsText: string[] = [];
  let cursor = 0;

  const pushSpan = (tokenBuilder: (steps: number) => string, start: number, dur: number, barIdx: number) => {
    void tokenBuilder;
    void start;
    void dur;
    void barIdx;
  };
  void pushSpan;

  let currentBarChunks: string[] = [];
  const flushBar = () => {
    barsText.push(currentBarChunks.join(" "));
    currentBarChunks = [];
  };

  const emitSpan = (start: number, dur: number, render: (steps: number, isFirst: boolean) => string) => {
    let pos = start;
    let remaining = dur;
    let first = true;
    while (remaining > 0) {
      const barEnd = (Math.floor(pos / barSteps) + 1) * barSteps;
      const take = Math.min(remaining, barEnd - pos);
      currentBarChunks.push(render(take, first));
      pos += take;
      remaining -= take;
      first = false;
      if (pos === barEnd) {
        flushBar();
      }
    }
  };

  for (let i = 0; i < sortedSteps.length; i++) {
    const step = sortedSteps[i];
    if (step > cursor) {
      emitSpan(cursor, step - cursor, (s) => `z${formatGridLen(s, gridUnitsPerStep)}`);
      cursor = step;
    }

    const chordGroup = groups.get(step)!;
    const midis = [...new Set(chordGroup.map((g) => g.midi))].sort((a, b) => a - b);
    const chordName = detectChordSymbol(midis);
    const maxDur = Math.max(...chordGroup.map((g) => g.durSteps));
    const nextStep = i + 1 < sortedSteps.length ? sortedSteps[i + 1] : totalSteps;
    const clampedDur = Math.max(1, Math.min(maxDur, nextStep - step));

    emitSpan(step, clampedDur, (s, isFirst) => {
      const len = formatGridLen(s, gridUnitsPerStep);
      const prefix = isFirst && chordName ? `"${chordName}"` : "";
      if (midis.length === 1) {
        return `${prefix}${midiToAbcNoteOnly(midis[0])}${len}`;
      }
      // If chord detected, emit chord symbol + chord block [CEG]
      const stacked = midis.map((m) => midiToAbcNoteOnly(m)).join("");
      return `${prefix}[${stacked}]${len}`;
    });
    cursor = step + clampedDur;
  }

  if (cursor < totalSteps) {
    emitSpan(cursor, totalSteps - cursor, (s) => `z${formatGridLen(s, gridUnitsPerStep)}`);
  }
  if (currentBarChunks.length > 0) flushBar();

  // Format 4 bars per line for crisp legibility
  const lines: string[] = [];
  for (let i = 0; i < barsText.length; i += 4) {
    lines.push(barsText.slice(i, i + 4).join(" | ") + (i + 4 >= barsText.length ? " |]" : " |"));
  }

  return `${header}\n${lines.join("\n")}\n`;
}

export class MidiSketchRecorder {
  private armed = false;
  private startPerf = 0;
  private activeNotes = new Map<number, { startMs: number; velocity: number }>();
  private recorded: RecordedNoteEvent[] = [];

  start() {
    this.recorded = [];
    this.activeNotes.clear();
    this.startPerf = performance.now();
    this.armed = true;
  }

  isArmed(): boolean {
    return this.armed;
  }

  recordNoteOn(midi: number, velocity: number) {
    if (!this.armed) return;
    const t = Math.max(0, performance.now() - this.startPerf);
    if (this.activeNotes.has(midi)) {
      this.recordNoteOff(midi);
    }
    this.activeNotes.set(midi, { startMs: t, velocity });
  }

  recordNoteOff(midi: number) {
    if (!this.armed) return;
    const active = this.activeNotes.get(midi);
    if (!active) return;
    this.activeNotes.delete(midi);
    const endMs = Math.max(active.startMs + 40, performance.now() - this.startPerf);
    this.recorded.push({
      midi,
      startMs: active.startMs,
      endMs,
      velocity: active.velocity,
    });
  }

  stop(opts: { bpm: number; timeSig: string; key: string; quantizeDiv: 8 | 16 }): string {
    const nowMs = Math.max(0, performance.now() - this.startPerf);
    for (const [midi, active] of this.activeNotes.entries()) {
      this.recorded.push({
        midi,
        startMs: active.startMs,
        endMs: Math.max(active.startMs + 60, nowMs),
        velocity: active.velocity,
      });
    }
    this.activeNotes.clear();
    this.armed = false;
    return quantizeAndConvertToAbc(this.recorded, opts);
  }

  getEvents(): RecordedNoteEvent[] {
    return this.recorded;
  }
}

export interface MidiCallbacks {
  onDevicesChanged: (devices: MidiDeviceInfo[]) => void;
  onOutputsChanged?: (outputs: MidiOutputInfo[]) => void;
  onNoteOn: (midi: number, velocity: number, channel: number) => void;
  onNoteOff: (midi: number, channel: number) => void;
  onSustain: (down: boolean) => void;
  onPitchBend: (norm: number) => void;
  onCC: (cc: number, channel: number, normValue: number) => void;
}

export class WebMidiController {
  private access: MIDIAccess | null = null;
  private callbacks: MidiCallbacks | null = null;
  private outputPorts = new Map<string, MIDIOutput>();

  isSupported(): boolean {
    return typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
  }

  async connect(callbacks: MidiCallbacks): Promise<MidiDeviceInfo[]> {
    this.callbacks = callbacks;
    if (!this.isSupported()) return [];
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => {
        this.bindInputs();
        this.bindOutputs();
      };
      this.bindOutputs();
      return this.bindInputs();
    } catch {
      return [];
    }
  }

  private bindOutputs(): MidiOutputInfo[] {
    this.outputPorts.clear();
    if (!this.access) return [];
    const outputs: MidiOutputInfo[] = [];
    for (const output of this.access.outputs.values()) {
      const name = output.name || "USB MIDI Out";
      this.outputPorts.set(output.id, output);
      outputs.push({
        id: output.id,
        name,
        manufacturer: output.manufacturer || "",
        isLoopMidi: /loopmidi|iac|virtual|cubase|steinberg/i.test(name),
      });
    }
    this.callbacks?.onOutputsChanged?.(outputs);
    return outputs;
  }

  private bindInputs(): MidiDeviceInfo[] {
    if (!this.access) return [];
    const devices: MidiDeviceInfo[] = [];
    for (const input of this.access.inputs.values()) {
      const name = input.name || "USB MIDI Device";
      devices.push({
        id: input.id,
        name,
        manufacturer: input.manufacturer || "",
        isMpkMini: /mpk\s*mini/i.test(name),
      });
      input.onmidimessage = (ev) => this.handleMessage(ev);
    }
    this.callbacks?.onDevicesChanged(devices);
    return devices;
  }

  sendNoteOn(outputId: string, channel: number, midi: number, velocity = 0.8) {
    const port = this.outputPorts.get(outputId);
    if (!port) return;
    const ch = Math.max(0, Math.min(15, Math.round(channel)));
    const note = Math.max(0, Math.min(127, Math.round(midi)));
    const vel = Math.max(1, Math.min(127, Math.round(velocity * 127)));
    try {
      port.send([0x90 | ch, note, vel]);
    } catch {
      // ignore disconnected port
    }
  }

  sendNoteOff(outputId: string, channel: number, midi: number) {
    const port = this.outputPorts.get(outputId);
    if (!port) return;
    const ch = Math.max(0, Math.min(15, Math.round(channel)));
    const note = Math.max(0, Math.min(127, Math.round(midi)));
    try {
      port.send([0x80 | ch, note, 0]);
    } catch {
      // ignore
    }
  }

  sendSustain(outputId: string, channel: number, down: boolean) {
    const port = this.outputPorts.get(outputId);
    if (!port) return;
    const ch = Math.max(0, Math.min(15, Math.round(channel)));
    try {
      port.send([0xb0 | ch, 64, down ? 127 : 0]);
    } catch {
      // ignore
    }
  }

  sendPitchBend(outputId: string, channel: number, norm: number) {
    const port = this.outputPorts.get(outputId);
    if (!port) return;
    const ch = Math.max(0, Math.min(15, Math.round(channel)));
    const val = Math.max(0, Math.min(16383, Math.round(8192 + norm * 8191)));
    try {
      port.send([0xe0 | ch, val & 0x7f, (val >> 7) & 0x7f]);
    } catch {
      // ignore
    }
  }

  allNotesOff(outputId: string, channel: number) {
    const port = this.outputPorts.get(outputId);
    if (!port) return;
    const ch = Math.max(0, Math.min(15, Math.round(channel)));
    try {
      port.send([0xb0 | ch, 123, 0]);
    } catch {
      // ignore
    }
  }

  private handleMessage(ev: MIDIMessageEvent) {
    const data = ev.data;
    if (!data || data.length < 2 || !this.callbacks) return;
    const status = data[0] & 0xf0;
    const channel = data[0] & 0x0f;
    const d1 = data[1];
    const d2 = data.length > 2 ? data[2] : 0;

    if (status === 0x90 && d2 > 0) {
      this.callbacks.onNoteOn(d1, d2 / 127, channel);
    } else if (status === 0x80 || (status === 0x90 && d2 === 0)) {
      this.callbacks.onNoteOff(d1, channel);
    } else if (status === 0xb0) {
      if (d1 === 64) {
        this.callbacks.onSustain(d2 >= 64);
      } else {
        this.callbacks.onCC(d1, channel, d2 / 127);
      }
    } else if (status === 0xe0) {
      const val14 = ((d2 << 7) | d1) - 8192;
      this.callbacks.onPitchBend(Math.max(-1, Math.min(1, val14 / 8192)));
    }
  }
}

export function mapNormalizedToTarget(target: MidiTarget, norm: number): number {
  const n = Math.max(0, Math.min(1, norm));
  switch (target) {
    case "masterGainDb":
      return Math.round((-40 + n * 46) * 10) / 10; // -40..+6 dB
    case "eqLowDb":
    case "eqMidDb":
    case "eqHighDb":
      return Math.round((-12 + n * 24) * 10) / 10; // -12..+12 dB
    case "compThresholdDb":
      return Math.round((-40 + n * 40) * 10) / 10; // -40..0 dB
    case "stereoWidth":
      return Math.round(n * 2 * 100) / 100; // 0..2.0
    case "tapeWarmth":
      return Math.round(n * 100) / 100; // 0..1.0
    case "abCrossfade":
      return Math.round(n * 100) / 100; // 0..1.0
    case "steps":
      return Math.round(8 + n * 92); // 8..100
    case "cfgScale":
      return Math.round((1 + n * 14) * 10) / 10; // 1..15
    default:
      return n;
  }
}

export function findMapping(mappings: MidiMapping[], cc: number, channel: number): MidiMapping | undefined {
  return mappings.find((m) => m.cc === cc && (m.channel === null || m.channel === channel));
}
