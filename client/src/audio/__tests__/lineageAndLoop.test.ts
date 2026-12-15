import { describe, expect, it } from "vitest";
import { buildLineageTree, computeSliceRanges, MAX_PCM_SLICE_FRAMES } from "../../stores/useSessionStore.ts";
import type { AceSessionSummary } from "../../stores/types.ts";

describe("lineageAndLoop", () => {
  it("constructs parent-child retake trees from fork edges", () => {
    const sessions: AceSessionSummary[] = [
      { id: "root1", title: "Root Take", caption: "Jazz", status: "complete", seconds: 60, seed: 1, rating: 1, workspace: "default", updated: 10 },
      { id: "child1", title: "Fork 1", caption: "Jazz", status: "complete", seconds: 62, seed: 2, rating: 0, workspace: "default", updated: 20 },
      { id: "grand1", title: "Fork 2", caption: "Jazz", status: "complete", seconds: 64, seed: 3, rating: 0, workspace: "default", updated: 30 },
    ];
    const tree = buildLineageTree(sessions, {
      child1: { sourceId: "root1", cutSeconds: 24.5 },
      grand1: { sourceId: "child1", cutSeconds: 40.0 },
    });

    expect(tree).toHaveLength(1);
    expect(tree[0].session.id).toBe("root1");
    expect(tree[0].children).toHaveLength(1);
    expect(tree[0].children[0].cutSeconds).toBe(24.5);
    expect(tree[0].children[0].children[0].session.id).toBe("grand1");
  });

  it("slices PCM ranges cleanly at <= 24s per request", () => {
    const total = 48000 * 65; // 65 seconds
    const slices = computeSliceRanges(0, total);
    expect(slices.length).toBe(3);
    expect(slices[0]).toEqual({ start: 0, end: MAX_PCM_SLICE_FRAMES });
    expect(slices[1]).toEqual({ start: MAX_PCM_SLICE_FRAMES, end: MAX_PCM_SLICE_FRAMES * 2 });
    expect(slices[2]).toEqual({ start: MAX_PCM_SLICE_FRAMES * 2, end: total });
  });
});
