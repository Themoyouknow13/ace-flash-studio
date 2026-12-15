import { describe, expect, it } from "vitest";
import {
  applyDryBoothPrompt,
  CLEAN_VOCAL_SAMPLING,
  detectReverbTraps,
  DRY_BOOTH_SUFFIX,
} from "../vocalPromptGuard.ts";

describe("vocalPromptGuard", () => {
  it("detects metallic reverb and stacked harmony traps without flagging negated cues", () => {
    const traps = detectReverbTraps(
      "Neo-soul Rhodes, lush cathedral reverb, stacked harmonies, wide spacious mix, ethereal vocals"
    );
    expect(traps.length).toBeGreaterThanOrEqual(4);

    const safe = detectReverbTraps(
      "Warm acoustic folk song, bone-dry close-mic vocal, zero vocal reverb, zero echo"
    );
    expect(safe).toEqual([]);
  });

  it("strips traps from caption & lyric bracket cues and injects dry booth suffix idempotently", () => {
    const rawCaption =
      "Dark future-soul, reverb-soaked lead vocal, stacked harmonies, shimmering synth pads";
    const rawLyrics = `[Chorus - Full Band, Stacked Harmonies, Hall Reverb]
Hold the frequency steady tonight`;

    const once = applyDryBoothPrompt(rawCaption, rawLyrics);
    expect(once.stripped.length).toBeGreaterThanOrEqual(3);
    expect(once.caption).toContain(DRY_BOOTH_SUFFIX);
    expect(once.caption.toLowerCase()).not.toContain("stacked harmonies");
    expect(once.caption.toLowerCase()).not.toContain("reverb-soaked");
    expect(once.lyrics).toContain("[Chorus - Full Band]");

    // Running twice should be idempotent and report no newly stripped traps
    const twice = applyDryBoothPrompt(once.caption, once.lyrics);
    expect(twice.stripped).toEqual([]);
    expect(twice.caption).toBe(once.caption);
    expect(twice.lyrics).toBe(once.lyrics);
  });

  it("skips injecting vocal booth suffix on pure instrumental tracks", () => {
    const res = applyDryBoothPrompt(
      "Pure instrumental midnight analog synthwave with cathedral reverb",
      ""
    );
    expect(res.stripped.length).toBeGreaterThanOrEqual(1);
    expect(res.caption).not.toContain("dead vocal booth");
  });

  it("exposes tight CLEAN_VOCAL_SAMPLING defaults for music tokens", () => {
    expect(CLEAN_VOCAL_SAMPLING.music.temperature).toBe(0.85);
    expect(CLEAN_VOCAL_SAMPLING.music.top_k).toBe(70);
    expect(CLEAN_VOCAL_SAMPLING.music.penalty).toBe(1.15);
  });
});
