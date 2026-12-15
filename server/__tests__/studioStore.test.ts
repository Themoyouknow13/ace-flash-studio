import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_PRESETS, DEFAULT_MIDI_MAPPINGS, StudioStore } from "../studioStore.js";

describe("StudioStore", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true });
    }
  });

  it("initializes default mastering presets and Akai MPK Mini MK3 MIDI mappings", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ace-studio-store-"));
    dirs.push(dir);

    const store = new StudioStore(dir);
    const state = await store.init();

    expect(state.masteringPresets.length).toBe(BUILTIN_PRESETS.length);
    expect(state.midiMappings.length).toBe(DEFAULT_MIDI_MAPPINGS.length);
    expect(state.midiMappings[0].target).toBe("masterGainDb");
  });

  it("persists custom mastering presets and MIDI bindings across reload", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ace-studio-store-"));
    dirs.push(dir);

    const store1 = new StudioStore(dir);
    await store1.init();
    await store1.updateState({
      activePresetId: "my-master",
      masteringPresets: [
        ...BUILTIN_PRESETS,
        {
          id: "my-master",
          name: "My Master",
          builtin: false,
          params: { ...BUILTIN_PRESETS[0].params, eqLowDb: 4.5 },
        },
      ],
    });

    const store2 = new StudioStore(dir);
    const reloaded = await store2.init();
    const custom = reloaded.masteringPresets.find((p) => p.id === "my-master");
    expect(custom?.params.eqLowDb).toBe(4.5);
    expect(reloaded.activePresetId).toBe("my-master");
  });

  it("migrates legacy state.json presets and persists prompt metadata, hidden takes, and pad mode", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ace-studio-store-"));
    dirs.push(dir);

    // Legacy state.json missing limiterEnabled, limiterCeilingDb, promptMeta, hiddenTakeIds, padTransportMode
    await fs.writeFile(
      path.join(dir, "state.json"),
      JSON.stringify({
        activePresetId: "legacy-custom",
        masteringPresets: [
          {
            id: "legacy-custom",
            name: "Legacy Custom",
            builtin: false,
            params: {
              inputTrimDb: 0,
              eqLowDb: 2,
              eqMidDb: 0,
              eqMidFreq: 1200,
              eqMidQ: 1,
              eqHighDb: 1,
              stereoWidth: 1,
              compThresholdDb: -14,
              compRatio: 2.5,
              tapeWarmth: 0.2,
              masterGainDb: -1,
            },
          },
        ],
      }),
      "utf-8"
    );

    const store = new StudioStore(dir);
    const loaded = await store.init();
    const legacy = loaded.masteringPresets.find((p) => p.id === "legacy-custom");
    expect(legacy?.params.limiterEnabled).toBe(true);
    expect(legacy?.params.limiterCeilingDb).toBe(-1.0);
    expect(loaded.padTransportMode).toBe(true);
    expect(loaded.hiddenTakeIds).toEqual([]);

    const updated = await store.updateState({
      padTransportMode: false,
      hiddenTakeIds: ["abc12345"],
      promptMeta: {
        m123: { bpm: "80", keyscale: "D minor", qualityPreset: "janek32", category: "Chet Faker" },
      },
    });
    expect(updated.padTransportMode).toBe(false);
    expect(updated.hiddenTakeIds).toEqual(["abc12345"]);
    expect(updated.promptMeta.m123.bpm).toBe("80");
  });
});
