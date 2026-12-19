import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Lock, Sparkles, Unlock, Wand2, X } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useComposerStore } from "../stores/useComposerStore.ts";
import type {
  LyricPipelineResult,
  PreRenderGateResult,
  ReferenceBreakdown,
  SongPremise,
  VocalRole,
} from "../stores/types.ts";

const FALLBACK_CLUB_TEMPLATE: { breakdown: ReferenceBreakdown; premise: SongPremise } = {
  breakdown: {
    reference_title: "No Rush",
    reference_artist: "Deeper Purpose & Ribguga",
    genre: "Tech-House",
    subgenre: "dark underground minimal tech-house / DJ tool",
    bpm: 126,
    meter: "4/4",
    rhythmic_feel: "tight 909 four-on-the-floor kick with swung Latin off-beat hats",
    vocal_role: "dj_tool_phrase",
    vocal_delivery: "deadpan pitched-down spoken pre-drop cue, dry close-mic delivery",
    vocal_coverage_pct: 12,
    section_map: [
      { name: "Intro", cue: "909 Kick and Sub Pulse", has_vocals: false, exact_line_count: 0, max_syllables_per_bar: 0, bars: 16 },
      { name: "Pre-Drop", cue: "Drums Mute, Dry Spoken Cue", has_vocals: true, exact_line_count: 1, max_syllables_per_bar: 5, bars: 2 },
      { name: "Drop 1", cue: "Rolling Sub and Off-Beat Hats", has_vocals: false, exact_line_count: 0, max_syllables_per_bar: 0, bars: 16 },
      { name: "Breakdown", cue: "Stripped Sub, Filter Sweep", has_vocals: true, exact_line_count: 1, max_syllables_per_bar: 5, bars: 8 },
      { name: "Drop 2", cue: "Full Groove, Heavy Sub Bounce", has_vocals: false, exact_line_count: 0, max_syllables_per_bar: 0, bars: 16 },
      { name: "Outro", cue: "DJ Mix-Out Drums", has_vocals: false, exact_line_count: 0, max_syllables_per_bar: 0, bars: 16 },
    ],
    genre_subject_domain:
      "clipped booth-to-floor DJ commands: telling the crowd to cut phone glare, clear space, lock onto the sub weight, and stop rushing the drop",
    forbidden_genre_tropes: [
      'festival EDM hype clichés ("put your hands in the air", "everybody jump", "make some noise")',
      'trap braggadocio ("foreign whip", "ice on my wrist", "racks on racks")',
      "romantic pop heartbreak clichés or multi-line sung verses",
    ],
  },
  premise: {
    subject_situation:
      "A resident DJ in a cramped basement booth watches phones blocking the front rail right before the sub drops.",
    pov_and_intent:
      "The DJ speaks flatly into the talkback mic to shut down small talk and lock the room onto the kick drum.",
    emotional_progression:
      "Starts with a cool command to clear the rail, then seals focus as the second drop locks the room.",
    summary:
      "A basement DJ tells the front rail to pocket their phones and step back so the sub hits clean.",
  },
};

const FALLBACK_TRAP_SOUL_TEMPLATE: { breakdown: ReferenceBreakdown; premise: SongPremise } = {
  breakdown: {
    genre: "R&B",
    subgenre: "dark ambient trap soul / alt-R&B",
    bpm: 60,
    meter: "4/4",
    rhythmic_feel: "60 BPM half-time heavy 808 knock with 120 BPM hi-hat pocket",
    vocal_role: "verse_chorus_narrative",
    vocal_delivery: "breathy half-sung melodic-rap tenor, close-mic conversational delivery",
    vocal_coverage_pct: 68,
    section_map: [
      { name: "Intro", cue: "Filtered Rhodes and Vinyl Crack", has_vocals: false, exact_line_count: 0, max_syllables_per_bar: 0, bars: 4 },
      { name: "Verse 1", cue: "Intimate Tenor Vocal, Sparse Sub", has_vocals: true, exact_line_count: 4, max_syllables_per_bar: 9, bars: 8 },
      { name: "Chorus", cue: "Sparse Half-Sung Hook, Deep 808", has_vocals: true, exact_line_count: 2, max_syllables_per_bar: 6, bars: 4, is_refrain: true },
      { name: "Verse 2", cue: "Half-Time Hats, Tight Conversational Rap", has_vocals: true, exact_line_count: 4, max_syllables_per_bar: 9, bars: 8 },
      { name: "Chorus", cue: "Sparse Hook, Heavy Sub Weight", has_vocals: true, exact_line_count: 2, max_syllables_per_bar: 6, bars: 4, is_refrain: true },
      { name: "Outro", cue: "808 Tail and Piano Resolve", has_vocals: false, exact_line_count: 0, max_syllables_per_bar: 0, bars: 4 },
    ],
    genre_subject_domain:
      "grounded late-night relationship aftermath: specific apartment objects, quiet honesty, guarded pride giving way to clean closure",
    forbidden_genre_tropes: [
      'festival EDM crowd chants ("put your hands in the air", "everybody jump", "make some noise")',
      'country tropes ("pickup truck", "dirt road", "cowboy boots")',
      "nonsensical surreal AI metaphors or generic neon/shadows filler",
    ],
  },
  premise: {
    subject_situation:
      "At 2 AM after a quiet breakup, the narrator drives back to drop a spare apartment key into the hallway mailbox without waking anyone.",
    pov_and_intent:
      "First-person narrator returning the brass spare key quietly to end lingering expectations cleanly without another argument.",
    emotional_progression:
      "Moves from cautious arrival on the stairs, to admitting both people wore masks, to peaceful release driving home alone.",
    summary:
      "After ending a strained relationship, the narrator leaves their spare key in the mailbox at 2 AM without knocking so both sides can finally rest.",
  },
};

interface LyricBriefDrawerProps {
  open: boolean;
  onClose: () => void;
}

export const LyricBriefDrawer: React.FC<LyricBriefDrawerProps> = ({ open, onClose }) => {
  const caption = useComposerStore((s) => s.caption);
  const lyrics = useComposerStore((s) => s.lyrics);
  const lyricBrief = useComposerStore((s) => s.lyricBrief);
  const lastLyricValidation = useComposerStore((s) => s.lastLyricValidation);
  const setLyrics = useComposerStore((s) => s.setLyrics);
  const setField = useComposerStore((s) => s.setField);
  const setLyricBrief = useComposerStore((s) => s.setLyricBrief);
  const setLastLyricValidation = useComposerStore((s) => s.setLastLyricValidation);
  const clearLyricBrief = useComposerStore((s) => s.clearLyricBrief);

  const [breakdown, setBreakdown] = useState<ReferenceBreakdown>(
    FALLBACK_CLUB_TEMPLATE.breakdown
  );
  const [premise, setPremise] = useState<SongPremise>(FALLBACK_CLUB_TEMPLATE.premise);
  const [templates, setTemplates] = useState({
    clubDjTool: FALLBACK_CLUB_TEMPLATE,
    trapSoulNarrative: FALLBACK_TRAP_SOUL_TEMPLATE,
  });
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [geminiModel, setGeminiModel] = useState("gemini-4-hydrogen");
  const [busy, setBusy] = useState<"lock" | "generate" | "validate" | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    aceClient
      .getLyricPipelineStatus()
      .then((res) => {
        setGeminiConfigured(res.geminiConfigured);
        setGeminiModel(res.model);
        if (res.templates?.clubDjTool && res.templates?.trapSoulNarrative) {
          setTemplates(res.templates);
        }
      })
      .catch(() => {
        // Offline bridge handles errors during actions
      });
  }, [open]);

  if (!open) return null;

  const applyTemplate = async (kind: "club" | "trapSoul") => {
    const picked = kind === "club" ? templates.clubDjTool : templates.trapSoulNarrative;
    setBreakdown(structuredClone(picked.breakdown));
    setPremise(structuredClone(picked.premise));
    setStatusError(null);
    setStatusNote(null);
    setField("bpm", String(picked.breakdown.bpm));
    setField("timesignature", "4");
    try {
      const { brief } = await aceClient.buildLyricBrief({
        breakdown: picked.breakdown,
        songPremise: picked.premise,
      });
      setLyricBrief(brief);
      setStatusNote(
        `Locked ${picked.breakdown.subgenre} brief (${picked.breakdown.bpm} BPM, ${picked.breakdown.vocal_role}).`
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLockBrief = async () => {
    setBusy("lock");
    setStatusError(null);
    setStatusNote(null);
    try {
      const { brief } = await aceClient.buildLyricBrief({
        breakdown,
        songPremise: premise,
      });
      setLyricBrief(brief);
      setField("bpm", String(brief.bpm));
      setStatusNote(
        `Brief locked: ${brief.section_blueprint.length} sections, ${brief.vocal_role}, premise verified.`
      );
      return brief;
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const handleValidate = async () => {
    setBusy("validate");
    setStatusError(null);
    setStatusNote(null);
    try {
      const res = await aceClient.validateLyrics({
        caption,
        lyrics,
        lyricBrief: lyricBrief ?? undefined,
      });
      setLastLyricValidation(res.gate);
      setStatusNote(res.gate.summary);
    } catch (err) {
      const payload = (err as { payload?: { gate?: PreRenderGateResult; error?: string } }).payload;
      if (payload?.gate) {
        setLastLyricValidation(payload.gate);
      } else {
        setStatusError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(null);
    }
  };

  const handleGenerateWithGemini = async () => {
    setStatusError(null);
    setStatusNote(null);
    const briefToUse = lyricBrief ?? (await handleLockBrief());
    if (!briefToUse) return;

    setBusy("generate");
    try {
      const res = await aceClient.generateValidatedLyrics({
        brief: briefToUse,
        maxAttempts: 3,
      });
      if (res.ok && res.lyrics !== undefined) {
        setLyrics(res.lyrics);
        setLastLyricValidation({
          passed: true,
          mode: "strict_brief",
          violations: res.validation.violations,
          validation: res.validation,
          summary: `Passed Stage 4 gate on attempt ${res.attempts}`,
        });
        setStatusNote(`Gemini (${geminiModel}) generated & validated lyrics in ${res.attempts} attempt(s).`);
      }
    } catch (err) {
      const payload = (err as { payload?: LyricPipelineResult }).payload;
      if (payload?.validation) {
        if (payload.lastDraft) {
          setLyrics(payload.lastDraft);
        }
        setLastLyricValidation({
          passed: false,
          mode: "strict_brief",
          violations: payload.validation.violations,
          validation: payload.validation,
          summary: payload.error || "Gemini lyric generation failed Stage 4 validation",
        });
      }
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-md bg-[#0E131D] border border-[#263145] p-2.5 space-y-2 text-[11px] shrink-0 max-h-64 overflow-y-auto">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="font-mono-num text-[10px] font-semibold text-[#A78BFA]">
            STAGE 1-3 BRIEF & PREMISE
          </span>
          <button
            onClick={() => void applyTemplate("club")}
            className="px-2 py-0.5 rounded bg-[#161E2E] hover:bg-[#1E293F] border border-[#2EE6A6]/30 text-[10px] text-[#2EE6A6]"
          >
            Club DJ-Tool (126 BPM)
          </button>
          <button
            onClick={() => void applyTemplate("trapSoul")}
            className="px-2 py-0.5 rounded bg-[#161E2E] hover:bg-[#1E293F] border border-[#A78BFA]/30 text-[10px] text-[#A78BFA]"
          >
            Half-Time Trap Soul (60 BPM)
          </button>
        </div>

        <button
          onClick={onClose}
          className="text-[#7D889B] hover:text-white p-0.5"
          title="Close Brief & Gate Drawer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Breakdown Summary Row */}
      <div className="grid grid-cols-12 gap-1.5">
        <input
          value={breakdown.subgenre}
          onChange={(e) => setBreakdown({ ...breakdown, subgenre: e.target.value })}
          placeholder="Subgenre (e.g. dark minimal tech-house / DJ tool)"
          className="col-span-5 bg-[#090D14] border border-[#222C3E] rounded px-2 py-1 text-[11px] text-[#E6EDF3] outline-none"
        />
        <input
          type="number"
          value={breakdown.bpm}
          onChange={(e) => setBreakdown({ ...breakdown, bpm: Number(e.target.value) || 120 })}
          placeholder="BPM"
          className="col-span-2 bg-[#090D14] border border-[#222C3E] rounded px-2 py-1 text-[11px] font-mono-num text-[#2EE6A6] outline-none"
        />
        <select
          value={breakdown.vocal_role}
          onChange={(e) => setBreakdown({ ...breakdown, vocal_role: e.target.value as VocalRole })}
          className="col-span-3 bg-[#090D14] border border-[#222C3E] rounded px-1.5 py-1 text-[11px] text-[#F59E0B] outline-none"
        >
          <option value="dj_tool_phrase">dj_tool_phrase</option>
          <option value="sample_hook">sample_hook</option>
          <option value="verse_chorus_narrative">verse_chorus_narrative</option>
          <option value="none">none (instrumental)</option>
        </select>
        <input
          value={breakdown.vocal_delivery}
          onChange={(e) => setBreakdown({ ...breakdown, vocal_delivery: e.target.value })}
          placeholder="Vocal delivery..."
          className="col-span-2 bg-[#090D14] border border-[#222C3E] rounded px-2 py-1 text-[11px] text-[#CBD5E1] outline-none"
        />
      </div>

      {/* Mandatory Song Premise Fields */}
      <div className="grid grid-cols-2 gap-1.5">
        <input
          value={premise.subject_situation}
          onChange={(e) => setPremise({ ...premise, subject_situation: e.target.value })}
          placeholder="Subject / concrete situation..."
          className="bg-[#090D14] border border-[#222C3E] rounded px-2 py-1 text-[11px] text-[#E6EDF3] outline-none"
        />
        <input
          value={premise.pov_and_intent}
          onChange={(e) => setPremise({ ...premise, pov_and_intent: e.target.value })}
          placeholder="POV & speaker intent..."
          className="bg-[#090D14] border border-[#222C3E] rounded px-2 py-1 text-[11px] text-[#E6EDF3] outline-none"
        />
        <input
          value={premise.emotional_progression}
          onChange={(e) => setPremise({ ...premise, emotional_progression: e.target.value })}
          placeholder="Emotional / narrative progression..."
          className="bg-[#090D14] border border-[#222C3E] rounded px-2 py-1 text-[11px] text-[#E6EDF3] outline-none"
        />
        <input
          value={premise.summary}
          onChange={(e) => setPremise({ ...premise, summary: e.target.value })}
          placeholder="Locked 1-2 sentence premise summary..."
          className="bg-[#090D14] border border-[#222C3E] rounded px-2 py-1 text-[11px] text-[#E6EDF3] outline-none"
        />
      </div>

      {/* Section Map Summary Pills */}
      <div className="flex items-center gap-1 flex-wrap">
        <span className="text-[9px] font-mono-num text-[#7D889B]">SECTIONS:</span>
        {breakdown.section_map.map((sec, idx) => (
          <span
            key={`${sec.name}-${idx}`}
            className={`px-1.5 py-0.5 rounded font-mono-num text-[9px] border ${
              sec.has_vocals
                ? "bg-[#A78BFA]/10 border-[#A78BFA]/35 text-[#C4B5FD]"
                : "bg-[#151B27] border-[#242D3F] text-[#7D889B]"
            }`}
          >
            {sec.name}: {sec.has_vocals ? `${sec.exact_line_count}L <=${sec.max_syllables_per_bar}syl` : "EMPTY"}
          </span>
        ))}
      </div>

      {/* Action Buttons */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => void handleLockBrief()}
            disabled={busy !== null}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#182131] hover:bg-[#212E44] border border-[#A78BFA]/40 text-[10px] text-[#A78BFA] font-medium"
          >
            <Lock className="w-3 h-3" /> Lock Brief
          </button>
          <button
            onClick={() => void handleGenerateWithGemini()}
            disabled={busy !== null || !geminiConfigured}
            title={
              geminiConfigured
                ? `Generate validated lyrics with ${geminiModel}`
                : "Set GEMINI_API_KEY in environment to enable Gemini Stage 3 writing"
            }
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#1D283A] hover:bg-[#26344B] disabled:opacity-45 border border-[#2EE6A6]/40 text-[10px] text-[#2EE6A6] font-medium"
          >
            <Wand2 className="w-3 h-3" />
            {busy === "generate" ? "Writing..." : "Write with Gemini"}
          </button>
          <button
            onClick={() => void handleValidate()}
            disabled={busy !== null}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#182131] hover:bg-[#212E44] border border-[#F59E0B]/40 text-[10px] text-[#F59E0B] font-medium"
          >
            <Sparkles className="w-3 h-3" /> Validate Gate
          </button>
          {lyricBrief && (
            <button
              onClick={clearLyricBrief}
              className="flex items-center gap-1 px-2 py-1 rounded bg-[#161B26] hover:bg-[#202736] border border-[#2A3346] text-[10px] text-[#9AA6BA]"
            >
              <Unlock className="w-3 h-3" /> Clear Brief
            </button>
          )}
        </div>

        <span className="font-mono-num text-[9px] text-[#7D889B]">
          Gemini: {geminiConfigured ? geminiModel : "key not set"}
        </span>
      </div>

      {statusError && (
        <div className="rounded bg-[#F45D48]/10 border border-[#F45D48]/40 px-2 py-1 text-[10px] text-[#F87171]">
          {statusError}
        </div>
      )}

      {statusNote && !statusError && (
        <div className="rounded bg-[#2EE6A6]/10 border border-[#2EE6A6]/30 px-2 py-1 text-[10px] text-[#6EE7B7] flex items-center gap-1.5">
          <CheckCircle2 className="w-3 h-3 shrink-0" />
          <span>{statusNote}</span>
        </div>
      )}

      {lastLyricValidation && !lastLyricValidation.passed && (
        <div className="rounded bg-[#F45D48]/10 border border-[#F45D48]/40 p-2 space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-[#F87171]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              Blocked by Stage 4 Gate ({lastLyricValidation.violations.length} violation
              {lastLyricValidation.violations.length === 1 ? "" : "s"})
            </span>
          </div>
          <ul className="space-y-0.5 text-[10px] text-[#FCA5A5] font-mono-num">
            {lastLyricValidation.violations.map((v, i) => (
              <li key={`${v.code}-${i}`}>
                [{v.category}] {v.section ? `[${v.section}] ` : ""}
                {v.lineNumber ? `L${v.lineNumber}: ` : ""}
                {v.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
