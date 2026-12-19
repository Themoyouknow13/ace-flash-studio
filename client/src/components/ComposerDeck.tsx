import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  Dices,
  ListPlus,
  Lock,
  Maximize2,
  Music,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { applyDryBoothPrompt, detectReverbTraps } from "../music/vocalPromptGuard.ts";
import { useComposerStore, type GenerationMode } from "../stores/useComposerStore.ts";
import { useDaemonStore } from "../stores/useDaemonStore.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { PreRenderGateResult } from "../stores/types.ts";
import { LyricBriefDrawer } from "./LyricBriefDrawer.tsx";
import type { StudioTab } from "./TopBar.tsx";

const GENRE_CHIPS = [
  "synthwave",
  "neo-soul",
  "lo-fi hip hop",
  "drum & bass",
  "city pop",
  "indie rock",
  "deep house",
  "ambient IDM",
  "barroom country",
  "bossa nova",
];
const MOOD_CHIPS = [
  "euphoric",
  "melancholic",
  "dreamy",
  "nostalgic",
  "uplifting",
  "dark",
  "intimate",
  "anthemic",
];
const INSTR_CHIPS = [
  "Rhodes EP",
  "analog synths",
  "808s",
  "nylon guitar",
  "upright bass",
  "brushed drums",
  "strings",
  "brass stabs",
];
  const VOCAL_CHIPS = [
  "soft female vocal",
  "male tenor",
  "stacked harmonies",
  "breathy whisper",
  "instrumental",
];
const DRY_VOCAL_CHIPS = [
  "bone-dry intimate close-mic female vocal",
  "clean dry male baritone lead vocal",
  "warm close-mic acoustic soul vocal",
];

const CUE_SUGGESTIONS = [
  "",
  "Warm Intro, Filtered Beat",
  "Soft Intimate Vocal, Piano Only",
  "Full Band, Stacked Harmonies",
  "Snare Build, Rising Synth",
  "Electric Guitar Solo, Punch Drums",
  "Bass and Kick Only",
  "Beat Drops Out, Fade",
];

const QUICK_SECTIONS = ["Intro", "Verse 1", "Pre-Chorus", "Chorus", "Bridge", "Guitar Solo", "Outro"];

const VOCAL_LANGUAGES = [
  "",
  "English",
  "Russian",
  "Chinese",
  "Japanese",
  "Korean",
  "Spanish",
  "French",
  "German",
  "Italian",
  "Portuguese",
  "Ukrainian",
  "Polish",
  "Turkish",
  "Dutch",
  "Swedish",
  "Hindi",
  "Thai",
  "Vietnamese",
  "Indonesian",
  "Malay",
  "Czech",
  "Hungarian",
  "Romanian",
  "Bulgarian",
  "Greek",
  "Norwegian",
  "Danish",
  "Serbian",
  "Tagalog",
  "Afrikaans",
];

interface ComposerDeckProps {
  onSelectTab: (tab: StudioTab) => void;
}

export const ComposerDeck: React.FC<ComposerDeckProps> = ({ onSelectTab }) => {
  const caption = useComposerStore((s) => s.caption);
  const lyrics = useComposerStore((s) => s.lyrics);
  const sections = useComposerStore((s) => s.sections);
  const lyricsMode = useComposerStore((s) => s.lyricsMode);
  const bpm = useComposerStore((s) => s.bpm);
  const duration = useComposerStore((s) => s.duration);
  const keyscale = useComposerStore((s) => s.keyscale);
  const timesignature = useComposerStore((s) => s.timesignature);
  const seed = useComposerStore((s) => s.seed);
  const seedLocked = useComposerStore((s) => s.seedLocked);
  const mode = useComposerStore((s) => s.mode);
  const streaming = useComposerStore((s) => s.streaming);
  const batch = useComposerStore((s) => s.batch);
  const qualityPreset = useComposerStore((s) => s.qualityPreset);
  const sampler = useComposerStore((s) => s.sampler);
  const steps = useComposerStore((s) => s.steps);
  const redo = useComposerStore((s) => s.redo);
  const dryBoothGuard = useComposerStore((s) => s.dryBoothGuard);
  const sampling = useComposerStore((s) => s.sampling);
  const referenceScore = useComposerStore((s) => s.referenceScore);
  const referenceTitle = useComposerStore((s) => s.referenceTitle);
  const lyricBrief = useComposerStore((s) => s.lyricBrief);
  const lastLyricValidation = useComposerStore((s) => s.lastLyricValidation);

  const setCaption = useComposerStore((s) => s.setCaption);
  const appendCaptionTag = useComposerStore((s) => s.appendCaptionTag);
  const setLyrics = useComposerStore((s) => s.setLyrics);
  const setSections = useComposerStore((s) => s.setSections);
  const setLyricsMode = useComposerStore((s) => s.setLyricsMode);
  const addSection = useComposerStore((s) => s.addSection);
  const setField = useComposerStore((s) => s.setField);
  const randomizeSeed = useComposerStore((s) => s.randomizeSeed);
  const clearReferenceScore = useComposerStore((s) => s.clearReferenceScore);
  const setLastLyricValidation = useComposerStore((s) => s.setLastLyricValidation);

  const bridgeOnline = useDaemonStore((s) => s.bridgeOnline);
  const engineError = useDaemonStore((s) => s.engineError);
  const readiness = useDaemonStore((s) => s.info?.readiness ?? "offline");
  const generateSong = useSessionStore((s) => s.generateSong);
  const savePrompt = useSessionStore((s) => s.savePrompt);
  const lastError = useSessionStore((s) => s.lastError);

  const [submitting, setSubmitting] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveCategory, setSaveCategory] = useState("");
  const [queueToast, setQueueToast] = useState<string | null>(null);
  const [briefDrawerOpen, setBriefDrawerOpen] = useState(false);
  const [vocalLanguage, setVocalLanguage] = useState("");
  const [expandedEditor, setExpandedEditor] = useState<"caption" | "lyrics" | null>(null);
  const [editorFontPx, setEditorFontPx] = useState(14);
  const expandedModalRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!expandedEditor) return;
    const modalEl = expandedModalRef.current;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.target === modalEl) {
        e.preventDefault();
        setEditorFontPx((p) => Math.max(11, Math.min(28, p + (e.deltaY < 0 ? 1 : -1))));
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExpandedEditor(null);
      }
    };
    modalEl?.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      modalEl?.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [expandedEditor]);

  const charCount = caption.length + lyrics.length;
  const overLimit = charCount > 4096;
  const detectedTraps = detectReverbTraps(caption);

  const handleInspireMashup = () => {
    const g1 = GENRE_CHIPS[Math.floor(Math.random() * GENRE_CHIPS.length)];
    const m1 = MOOD_CHIPS[Math.floor(Math.random() * MOOD_CHIPS.length)];
    const i1 = INSTR_CHIPS[Math.floor(Math.random() * INSTR_CHIPS.length)];
    const i2 = INSTR_CHIPS[Math.floor(Math.random() * INSTR_CHIPS.length)];
    if (dryBoothGuard) {
      const v1 = DRY_VOCAL_CHIPS[Math.floor(Math.random() * DRY_VOCAL_CHIPS.length)];
      setCaption(
        `${m1} ${g1} featuring ${i1} and ${i2}, ${v1}, dead vocal booth recording, zero vocal reverb`
      );
      return;
    }
    const v1 = VOCAL_CHIPS[Math.floor(Math.random() * VOCAL_CHIPS.length)];
    setCaption(`${m1} ${g1} featuring ${i1} and ${i2}, ${v1}, wide spacious analog mix`);
  };

  const withVocalLanguage = (rawCap: string) => {
    const lang = vocalLanguage.trim();
    if (!lang || rawCap.toLowerCase().includes(lang.toLowerCase())) return rawCap;
    return `${rawCap.trim()}, vocals sung in ${lang}`;
  };

  const handleGenerate = async () => {
    if (!caption.trim() || overLimit || !bridgeOnline) return;
    setSubmitting(true);
    try {
      const capWithLang = withVocalLanguage(caption.trim());
      const finalPrompt = dryBoothGuard
        ? applyDryBoothPrompt(capWithLang, lyrics.trim())
        : { caption: capWithLang, lyrics: lyrics.trim() };
      await generateSong({
        caption: finalPrompt.caption,
        lyrics: finalPrompt.lyrics,
        lyricBrief: lyricBrief ?? undefined,
        duration: duration ? Number(duration) : null,
        bpm: bpm ? Number(bpm) : null,
        keyscale: keyscale.trim() || null,
        timesignature: timesignature || null,
        seed: seedLocked && seed >= 0 ? seed : -1,
        abc: mode !== "audio",
        music: mode !== "score_only",
        score: referenceScore.trim() || undefined,
        streaming,
        batch,
        sampler,
        steps,
        cfg_scale: 1.0,
        redo,
        sampling,
      });
    } catch (err) {
      const payload = (err as { payload?: { lyricValidation?: PreRenderGateResult } }).payload;
      if (payload?.lyricValidation) {
        setLastLyricValidation(payload.lyricValidation);
        setBriefDrawerOpen(true);
      }
      // useSessionStore holds user-facing error state
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnqueue = async (count: number) => {
    if (!caption.trim() || overLimit || !bridgeOnline) return;
    try {
      const capWithLang = withVocalLanguage(caption.trim());
      const finalPrompt = dryBoothGuard
        ? applyDryBoothPrompt(capWithLang, lyrics.trim())
        : { caption: capWithLang, lyrics: lyrics.trim() };
      const titleGuess =
        saveName.trim() ||
        finalPrompt.lyrics
          .split(/\r?\n/)
          .find((l) => l.trim() && !l.trim().startsWith("["))
          ?.trim()
          .slice(0, 42) ||
        finalPrompt.caption.trim().slice(0, 42);
      await aceClient.enqueueQueue(
        {
          title: titleGuess,
          caption: finalPrompt.caption,
          lyrics: finalPrompt.lyrics,
          lyricBrief: lyricBrief ?? undefined,
          bpm: bpm ? Number(bpm) : null,
          keyscale: keyscale.trim() || null,
          timesignature: timesignature || null,
          duration: duration ? Number(duration) : null,
          seed: seedLocked && seed >= 0 ? seed : -1,
          score: referenceScore.trim() || undefined,
          sampler,
          steps,
          redo,
          streaming,
          sampling,
          autoExport: true,
        },
        count
      );
      setQueueToast(count > 1 ? `Queued ${count} seed sweep renders!` : "Added to Render Queue!");
      setTimeout(() => setQueueToast(null), 2600);
    } catch (err) {
      const payload = (err as { payload?: { lyricValidation?: PreRenderGateResult } }).payload;
      if (payload?.lyricValidation) {
        setLastLyricValidation(payload.lyricValidation);
        setBriefDrawerOpen(true);
      }
      setQueueToast(err instanceof Error ? err.message : String(err));
      setTimeout(() => setQueueToast(null), 3500);
    }
  };

  const moveSection = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= sections.length) return;
    const copy = [...sections];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    setSections(copy);
  };

  return (
    <section className="hardware-panel rounded-lg p-3 flex-1 flex flex-col gap-2.5 overflow-hidden min-h-0">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <span className="hardware-label text-[#D3DCE8]">COMPOSER DECK</span>
          {referenceScore && (
            <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#A78BFA]/20 border border-[#A78BFA]/50 text-[#A78BFA] text-[10px] font-mono-num">
              <Music className="w-3 h-3" />
              <span>Following Score: {referenceTitle}</span>
              <button onClick={clearReferenceScore} className="hover:text-white">
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`font-mono-num text-[10px] ${
              overLimit ? "text-[#F45D48] font-bold" : "text-[#7D889B]"
            }`}
          >
            {charCount.toLocaleString()} / 4,096 chars
          </span>
          <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5">
            {(
              [
                { id: "score_audio", label: "SCORE + AUDIO" },
                { id: "audio", label: "AUDIO" },
                { id: "score_only", label: "SCORE ONLY" },
              ] as Array<{ id: GenerationMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                onClick={() => setField("mode", m.id)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono-num transition ${
                  mode === m.id
                    ? "bg-[#F45D48]/20 text-[#F45D48] border border-[#F45D48]/40"
                    : "text-[#7D889B] hover:text-white"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => onSelectTab("score")}
            className="px-2.5 py-1 rounded bg-[#18202D] hover:bg-[#222D3F] text-[#A78BFA] text-[10px] font-display font-semibold tracking-wider border border-[#A78BFA]/30 whitespace-nowrap shrink-0"
          >
            OPEN SCORE & MIDI
          </button>
        </div>
      </div>

      {/* Dual Columns: Style Description + Lyrics */}
      <div className="grid grid-cols-12 gap-3 flex-1 min-h-0 overflow-hidden">
        {/* Left: Style / Description */}
        <div className="col-span-6 flex flex-col gap-2 min-h-0 overflow-hidden">
          <div className="flex items-center justify-between gap-1.5 flex-wrap">
            <span className="hardware-label text-[9px]">DESCRIPTION · STYLE</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={() => setField("dryBoothGuard", !dryBoothGuard)}
                className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono-num border transition ${
                  dryBoothGuard
                    ? "bg-[#2EE6A6]/15 border-[#2EE6A6]/60 text-[#2EE6A6] font-bold"
                    : "bg-[#171E2A] hover:bg-[#212B3B] text-[#9AA6BA] border-[#2A3446]"
                }`}
                title="Automatically strips reverb/stacked-harmony traps and prompts bone-dry booth vocals at generation time"
              >
                <ShieldCheck className="w-3 h-3" />
                DRY BOOTH
                {detectedTraps.length > 0 && (
                  <span className="px-1 rounded bg-[#F59E0B]/20 text-[#F59E0B] text-[9px]">
                    {detectedTraps.length} trap{detectedTraps.length > 1 ? "s" : ""}
                  </span>
                )}
              </button>
              {detectedTraps.length > 0 && (
                <button
                  onClick={() => {
                    const cleaned = applyDryBoothPrompt(caption, lyrics);
                    setCaption(cleaned.caption);
                    if (cleaned.lyrics !== lyrics) setLyrics(cleaned.lyrics);
                  }}
                  className="px-2 py-0.5 rounded bg-[#F59E0B]/15 hover:bg-[#F59E0B]/25 border border-[#F59E0B]/40 text-[10px] text-[#F59E0B] font-mono-num"
                  title={`Clean detected traps (${detectedTraps.join(", ")}) directly in editor`}
                >
                  Clean Caption
                </button>
              )}
              <button
                onClick={handleInspireMashup}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#171E2A] hover:bg-[#212B3B] text-[10px] text-[#F59E0B] border border-[#2A3446]"
                title="Generate a fresh genre + instrument prompt mashup"
              >
                <Dices className="w-3 h-3" /> Inspire
              </button>
              <button
                onClick={() => setExpandedEditor("caption")}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#171E2A] hover:bg-[#212B3B] text-[10px] text-[#CBD5E1] border border-[#2A3446]"
                title="Open Full-Screen Style & Lyrics Editor (mouse wheel zooms font)"
              >
                <Maximize2 className="w-3 h-3" /> Fullscreen
              </button>
              <button
                onClick={() => {
                  if (!saveOpen) {
                    setSaveName(caption.trim().slice(0, 44));
                  }
                  setSaveOpen((v) => !v);
                }}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#171E2A] hover:bg-[#212B3B] text-[10px] text-[#2EE6A6] border border-[#2A3446]"
              >
                <BookmarkPlus className="w-3 h-3" /> {savedToast ? "Saved!" : "Save to VAULT"}
              </button>
            </div>
          </div>

          {saveOpen && (
            <div className="bg-[#111622] border border-[#2EE6A6]/40 rounded p-2 flex items-center gap-1.5 flex-wrap">
              <input
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="Recipe Name..."
                className="flex-1 min-w-[140px] bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-[11px] text-white outline-none"
              />
              <input
                value={saveCategory}
                onChange={(e) => setSaveCategory(e.target.value)}
                placeholder="Vibe/Style (e.g. Chet Faker Soul)"
                className="w-40 bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-1 text-[11px] text-[#A78BFA] outline-none"
              />
              <button
                onClick={async () => {
                  await savePrompt(
                    caption,
                    lyrics,
                    saveName.trim() || caption.slice(0, 40),
                    {
                      bpm,
                      keyscale,
                      timesignature,
                      qualityPreset,
                      category: saveCategory.trim() || undefined,
                    },
                    saveCategory.trim()
                  );
                  setSaveOpen(false);
                  setSavedToast(true);
                  setTimeout(() => setSavedToast(false), 1800);
                }}
                className="px-2.5 py-1 rounded bg-[#2EE6A6] text-[#0A0C10] text-[10px] font-bold"
              >
                Confirm Save
              </button>
              <button
                onClick={() => setSaveOpen(false)}
                className="px-1.5 py-1 text-[10px] text-[#7D889B] hover:text-white"
              >
                Cancel
              </button>
            </div>
          )}

          <textarea
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Describe genre, voice, instruments, mood, production..."
            className="w-full flex-1 min-h-[110px] recessed-screen rounded-md p-2.5 text-xs leading-relaxed text-[#E6EDF3] placeholder-[#586377] outline-none focus:border-[#2EE6A6] resize-none"
          />

          {/* Clickable Tag Pill Rows */}
          <div className="space-y-1 overflow-y-auto max-h-28 pr-1">
            <div className="flex items-center gap-1 flex-wrap">
              <span className="hardware-label text-[8px] w-11 shrink-0 text-[#F45D48]">GENRE</span>
              {GENRE_CHIPS.map((t) => (
                <button
                  key={t}
                  onClick={() => appendCaptionTag(t)}
                  className="px-2 py-0.5 rounded-full text-[10px] bg-[#161B26] hover:bg-[#F45D48]/20 text-[#C8D3E3] hover:text-white border border-[#F45D48]/35 transition"
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 flex-wrap">
              <span className="hardware-label text-[8px] w-11 shrink-0 text-[#A78BFA]">MOOD</span>
              {MOOD_CHIPS.map((t) => (
                <button
                  key={t}
                  onClick={() => appendCaptionTag(t)}
                  className="px-2 py-0.5 rounded-full text-[10px] bg-[#161B26] hover:bg-[#A78BFA]/20 text-[#C8D3E3] hover:text-white border border-[#A78BFA]/35 transition"
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 flex-wrap">
              <span className="hardware-label text-[8px] w-11 shrink-0 text-[#2EE6A6]">INSTR</span>
              {INSTR_CHIPS.map((t) => (
                <button
                  key={t}
                  onClick={() => appendCaptionTag(t)}
                  className="px-2 py-0.5 rounded-full text-[10px] bg-[#161B26] hover:bg-[#2EE6A6]/20 text-[#C8D3E3] hover:text-white border border-[#2EE6A6]/35 transition"
                >
                  {t}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Lyrics & Section Arrangement Builder */}
        <div className="col-span-6 flex flex-col gap-2 min-h-0 overflow-hidden">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="hardware-label text-[9px]">
              LYRICS · {sections.length} SECTIONS (EMPTY = INSTRUMENTAL)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setBriefDrawerOpen((v) => !v)}
                className={`px-2 py-0.5 rounded text-[9px] font-mono-num border transition ${
                  lastLyricValidation && !lastLyricValidation.passed
                    ? "bg-[#F45D48]/15 border-[#F45D48]/50 text-[#F87171]"
                    : lyricBrief
                      ? "bg-[#A78BFA]/15 border-[#A78BFA]/50 text-[#A78BFA]"
                      : "bg-[#171E2A] hover:bg-[#212B3B] text-[#9AA6BA] border-[#2A3446]"
                }`}
              >
                {lastLyricValidation && !lastLyricValidation.passed
                  ? `BLOCKED (${lastLyricValidation.violations.length})`
                  : lastLyricValidation?.passed
                    ? "GATE PASS"
                    : lyricBrief
                      ? "BRIEF LOCKED"
                      : "BRIEF & GATE"}
              </button>
              <div className="flex bg-[#0B0E14] rounded border border-[#232B3A] p-0.5">
                <button
                  onClick={() => setLyricsMode("blocks")}
                  className={`px-2 py-0.5 rounded text-[9px] font-mono-num ${
                    lyricsMode === "blocks" ? "bg-[#1D2534] text-white" : "text-[#7D889B]"
                  }`}
                >
                  BLOCKS
                </button>
                <button
                  onClick={() => setLyricsMode("raw")}
                  className={`px-2 py-0.5 rounded text-[9px] font-mono-num ${
                    lyricsMode === "raw" ? "bg-[#1D2534] text-white" : "text-[#7D889B]"
                  }`}
                >
                  RAW TEXT
                </button>
              </div>
              <button
                onClick={() => setExpandedEditor("lyrics")}
                className="p-1 rounded bg-[#171E2A] hover:bg-[#212B3B] text-[#CBD5E1] border border-[#2A3446]"
                title="Open Full-Screen Lyrics & Style Editor"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            </div>
          </div>

          <LyricBriefDrawer
            open={briefDrawerOpen}
            onClose={() => setBriefDrawerOpen(false)}
          />

          {lyricsMode === "raw" ? (
            <textarea
              value={lyrics}
              onChange={(e) => setLyrics(e.target.value)}
              placeholder="[Verse 1 - Whispered Female Vocal, Piano Only]&#10;Write singable lines here..."
              className="w-full flex-1 min-h-[110px] recessed-screen rounded-md p-2.5 font-mono-num text-xs leading-relaxed text-[#E6EDF3] placeholder-[#586377] outline-none focus:border-[#A78BFA] resize-none"
            />
          ) : (
            <div className="flex-1 overflow-y-auto recessed-screen rounded-md p-2 space-y-2">
              {sections.length === 0 ? (
                <div className="text-center text-xs text-[#647084] py-8">
                  Empty lyrics = Instrumental track. Click a section pill below to add structure.
                </div>
              ) : (
                sections.map((sec, idx) => (
                  <div
                    key={sec.id}
                    className="rounded bg-[#131822] border border-[#232B3A] p-2 space-y-1.5"
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        value={sec.tag}
                        onChange={(e) => {
                          const next = [...sections];
                          next[idx] = { ...sec, tag: e.target.value };
                          setSections(next);
                        }}
                        className="w-28 bg-[#0B0E14] border border-[#263042] rounded px-1.5 py-0.5 font-mono-num text-[11px] text-[#F59E0B] outline-none"
                      />
                      <input
                        value={sec.cue}
                        onChange={(e) => {
                          const next = [...sections];
                          next[idx] = { ...sec, cue: e.target.value };
                          setSections(next);
                        }}
                        list="cue-presets"
                        placeholder="Arrangement cue (e.g. Full Band)..."
                        className="flex-1 bg-[#0B0E14] border border-[#263042] rounded px-2 py-0.5 text-[11px] text-[#9AA6BA] outline-none focus:border-[#2EE6A6]"
                      />
                      <button
                        onClick={() => moveSection(idx, -1)}
                        className="p-0.5 text-[#647084] hover:text-white"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => moveSection(idx, 1)}
                        className="p-0.5 text-[#647084] hover:text-white"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => setSections(sections.filter((_, i) => i !== idx))}
                        className="p-0.5 text-[#647084] hover:text-[#F45D48]"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    <textarea
                      value={sec.body}
                      onChange={(e) => {
                        const next = [...sections];
                        next[idx] = { ...sec, body: e.target.value };
                        setSections(next);
                      }}
                      rows={Math.max(1, Math.min(4, sec.body.split("\n").length))}
                      placeholder="(Leave blank for instrumental section)"
                      className="w-full bg-[#0B0E14] border border-[#1E2534] rounded px-2 py-1 text-xs text-[#E6EDF3] placeholder-[#4B5568] outline-none focus:border-[#A78BFA] resize-none"
                    />
                  </div>
                ))
              )}
              <datalist id="cue-presets">
                {CUE_SUGGESTIONS.filter(Boolean).map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
          )}

          {/* Quick Section Insert Pills */}
          <div className="flex items-center gap-1 flex-wrap shrink-0">
            {QUICK_SECTIONS.map((tag) => (
              <button
                key={tag}
                onClick={() => addSection(tag)}
                className="flex items-center gap-0.5 px-2 py-0.5 rounded bg-[#161B26] hover:bg-[#1F2736] border border-[#252E3E] font-mono-num text-[10px] text-[#9AA6BA] hover:text-white"
              >
                <Plus className="w-2.5 h-2.5 text-[#F59E0B]" /> [{tag}]
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Parameter Strip + GENERATE */}
      <div className="pt-2 border-t border-[#1F2735] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap">
          <label className="flex flex-col gap-0.5">
            <span className="hardware-label text-[8px]">BPM</span>
            <input
              value={bpm}
              onChange={(e) => setField("bpm", e.target.value)}
              placeholder="AUTO"
              className="w-16 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-1 font-mono-num text-[11px] text-[#2EE6A6] text-center outline-none"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="hardware-label text-[8px]">DURATION (S)</span>
            <input
              value={duration}
              onChange={(e) => setField("duration", e.target.value)}
              placeholder="AUTO"
              className="w-16 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-1 font-mono-num text-[11px] text-[#F59E0B] text-center outline-none"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="hardware-label text-[8px]">KEY · SCALE</span>
            <input
              value={keyscale}
              onChange={(e) => setField("keyscale", e.target.value)}
              placeholder="AUTO"
              className="w-24 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-1 font-mono-num text-[11px] text-[#A78BFA] text-center outline-none"
            />
          </label>

          <div className="flex flex-col gap-0.5">
            <span className="hardware-label text-[8px]">TIME SIG</span>
            <div className="flex bg-[#0B0E14] border border-[#242C3A] rounded p-0.5 gap-0.5">
              {(
                [
                  { v: "", l: "A" },
                  { v: "2", l: "2/4" },
                  { v: "3", l: "3/4" },
                  { v: "4", l: "4/4" },
                  { v: "6", l: "6/8" },
                ] as const
              ).map((ts) => (
                <button
                  key={ts.l}
                  onClick={() => setField("timesignature", ts.v)}
                  className={`px-1.5 py-0.5 rounded font-mono-num text-[10px] ${
                    timesignature === ts.v
                      ? "bg-[#2EE6A6] text-[#0A0C10] font-bold"
                      : "text-[#7D889B] hover:text-white"
                  }`}
                >
                  {ts.l}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-0.5">
            <span className="hardware-label text-[8px]">SEED</span>
            <div className="flex items-center gap-1 bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5">
              <input
                type="number"
                value={seed < 0 ? "" : seed}
                placeholder="RANDOM"
                onChange={(e) => {
                  const val = e.target.value === "" ? -1 : Number(e.target.value);
                  setField("seed", val);
                  setField("seedLocked", val >= 0);
                }}
                className="w-20 bg-transparent font-mono-num text-[11px] text-[#F59E0B] outline-none"
              />
              <button onClick={randomizeSeed} className="text-[#7D889B] hover:text-white" title="New Random Seed">
                <Dices className="w-3 h-3" />
              </button>
              <button
                onClick={() => setField("seedLocked", !seedLocked)}
                className={seedLocked ? "text-[#F59E0B]" : "text-[#586377]"}
                title="Lock Seed"
              >
                {seedLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-0.5">
            <span className="hardware-label text-[8px]">BATCH</span>
            <div className="flex items-center bg-[#0B0E14] border border-[#242C3A] rounded p-0.5 gap-0.5">
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  onClick={() => setField("batch", n)}
                  className={`w-5 py-0.5 rounded font-mono-num text-[10px] ${
                    batch === n ? "bg-[#F59E0B]/25 text-[#F59E0B]" : "text-[#7D889B]"
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-1.5 cursor-pointer pt-3">
            <input
              type="checkbox"
              checked={streaming}
              onChange={(e) => setField("streaming", e.target.checked)}
              className="accent-[#2EE6A6]"
            />
            <span className="font-mono-num text-[10px] text-[#CBD5E1]">STREAM LIVE</span>
          </label>

          <label className="flex flex-col gap-0.5">
            <span className="hardware-label text-[8px]">VOCAL LANG</span>
            <select
              value={vocalLanguage}
              onChange={(e) => setVocalLanguage(e.target.value)}
              className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-1 font-mono-num text-[10px] text-[#2EE6A6] outline-none"
              title="Optional vocal language hint across 30 supported Flash languages"
            >
              <option value="">Auto</option>
              {VOCAL_LANGUAGES.filter(Boolean).map((lang) => (
                <option key={lang} value={lang}>
                  {lang}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex items-center gap-2">
          {queueToast && (
            <span className="font-mono-num text-[10px] px-2 py-0.5 rounded bg-[#2EE6A6]/15 border border-[#2EE6A6]/40 text-[#2EE6A6]">
              {queueToast}
            </span>
          )}
          {(lastError || engineError) && (
            <span className="text-[11px] text-[#F45D48] max-w-xs truncate" title={lastError || engineError || undefined}>
              {lastError || engineError}
            </span>
          )}
          <button
            onClick={() => void handleEnqueue(1)}
            disabled={!bridgeOnline || !caption.trim() || overLimit}
            className="flex items-center gap-1 px-2.5 py-2 rounded-md bg-[#161D2A] hover:bg-[#222B3C] border border-[#2C374A] disabled:opacity-40 text-[#CBD5E1] font-mono-num text-[10px] font-semibold"
            title="Add this prompt to the sequential background Render Queue"
          >
            <ListPlus className="w-3.5 h-3.5 text-[#2EE6A6]" /> + Queue
          </button>
          <button
            onClick={() => void handleEnqueue(4)}
            disabled={!bridgeOnline || !caption.trim() || overLimit}
            className="flex items-center gap-1 px-2.5 py-2 rounded-md bg-[#161D2A] hover:bg-[#222B3C] border border-[#A78BFA]/40 disabled:opacity-40 text-[#A78BFA] font-mono-num text-[10px] font-semibold"
            title="Queue 4 sequential renders with fresh random seeds + auto MP3/FLAC export"
          >
            <Sparkles className="w-3.5 h-3.5" /> Sweep ×4
          </button>
          <button
            onClick={() => void handleGenerate()}
            disabled={submitting || !bridgeOnline || readiness !== "ready" || !caption.trim() || overLimit}
            className="flex items-center gap-2 px-5 py-2 rounded-md bg-gradient-to-r from-[#F45D48] to-[#F59E0B] hover:brightness-110 disabled:opacity-40 text-white font-display font-bold text-xs tracking-wider shadow-[0_0_20px_rgba(244,93,72,0.35)] transition cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            {submitting
              ? "STARTING..."
              : !bridgeOnline
                ? "BRIDGE OFFLINE"
                : readiness !== "ready"
                  ? `ENGINE ${readiness.toUpperCase()}`
                  : batch > 1
                    ? `GENERATE x${batch}`
                    : "GENERATE"}
          </button>
        </div>
      </div>

      {/* Full-Screen Lyrics & Style Editor Modal */}
      {expandedEditor && (
        <div
          ref={expandedModalRef}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
        >
          <div className="w-[92vw] max-w-6xl h-[86vh] hardware-panel rounded-lg p-4 flex flex-col gap-3 border border-[#2E384B]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <span className="font-display text-sm font-bold text-white">
                  FULL-SCREEN STYLE & LYRICS EDITOR
                </span>
                <span className="font-mono-num text-[10px] text-[#8A96AA]">
                  {charCount.toLocaleString()} / 4,096 chars · Ctrl+Wheel or buttons to zoom ({editorFontPx}px)
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setEditorFontPx((p) => Math.max(11, p - 1))}
                  className="px-2 py-0.5 rounded bg-[#141923] border border-[#242C3A] text-xs text-white"
                >
                  A-
                </button>
                <button
                  onClick={() => setEditorFontPx((p) => Math.min(28, p + 1))}
                  className="px-2 py-0.5 rounded bg-[#141923] border border-[#242C3A] text-xs text-white"
                >
                  A+
                </button>
                <button
                  onClick={() => setExpandedEditor(null)}
                  className="px-3 py-1 rounded bg-[#2EE6A6] text-[#0A0C10] text-xs font-bold"
                >
                  Done
                </button>
              </div>
            </div>
            <div className="grid grid-cols-12 gap-3 flex-1 min-h-0">
              <div className="col-span-5 flex flex-col gap-1.5 min-h-0">
                <span className="hardware-label text-[10px] text-[#2EE6A6]">STYLE DESCRIPTION</span>
                <textarea
                  autoFocus={expandedEditor === "caption"}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  style={{ fontSize: `${editorFontPx}px` }}
                  className="flex-1 recessed-screen rounded p-3 leading-relaxed text-[#E6EDF3] outline-none resize-none"
                />
              </div>
              <div className="col-span-7 flex flex-col gap-1.5 min-h-0">
                <span className="hardware-label text-[10px] text-[#A78BFA]">LYRICS & SECTIONS</span>
                <textarea
                  autoFocus={expandedEditor === "lyrics"}
                  value={lyrics}
                  onChange={(e) => setLyrics(e.target.value)}
                  style={{ fontSize: `${editorFontPx}px` }}
                  className="flex-1 recessed-screen rounded p-3 font-mono-num leading-relaxed text-[#E6EDF3] outline-none resize-none"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
