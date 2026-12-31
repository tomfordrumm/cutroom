import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { cueFrame } from "../gfx/src/library/cue-timing.js";
import { actionFrames } from "../src/action-frames.js";
import { cutWarnings } from "../src/cut-kinds.js";
import { isFullFrame, piecesVideo, placeCuts, validateGraphics } from "../src/graphics.js";
import { readPack } from "../src/packs.js";

const point = { x: 0.48, y: 0.58 };
const base = fileURLToPath(new URL("../packs/base/", import.meta.url));

test("the base pack accepts a word change and a precise press without changing cut defaults", async () => {
  const pack = await readPack(base);
  const overlays = [
    { type: "pack", component: "WordShift", start: 0, end: 2, props: { line: "Ищу", before: "клиента", after: "его пост" } },
    { type: "pack", component: "ClickCue", start: 4, end: 5, props: { ...point, at: 0.6 } },
  ];
  const cuts = [{ kind: "trackCut", at: 3, direction: "down" }, { kind: "tapReveal", at: 5, ...point }];
  const graphics = validateGraphics({ format: "cutroom-graphics-v1", overlays, cuts }, { duration: 7, pack });
  assert.deepEqual(graphics.overlays.map(o => Boolean(isFullFrame(o, pack))), [true, false]);
  assert.deepEqual([pack.cuts.turn[0], pack.cuts.accent[0]], ["whip", "iris"]);
  const pieces = [0, 3, 5].map((t, i) => ({
    file: String(i), sourceStart: t, sourceEnd: [3, 5, 7][i], programStart: t, programEnd: [3, 5, 7][i],
    handleBefore: 0.5, handleAfter: 0.5,
  }));
  const { joins } = placeCuts(graphics.cuts, pieces);
  assert.deepEqual(cutWarnings(joins, pack.cuts), []);
  const { video, warnings } = piecesVideo({ pieces }, ["a", "b", "c"], joins, 30);
  assert.deepEqual(warnings, []);
  const [track, tap] = video.transitions;
  assert.deepEqual([track.kind, track.direction, track.start, track.end], ["trackCut", "down", 84, 96]);
  assert.deepEqual([tap.kind, tap.x, tap.y, tap.start, tap.end], ["tapReveal", point.x, point.y, 143, 158]);
});

test("press and review use one frame, and the result can follow the cursor", () => {
  const scene = { overlays: ["cue", "other"] };
  const cue = { type: "pack", component: "ClickCue", id: "cue", from: 126, to: 157, props: { ...point, at: 0.6 } };
  const sample = (...overlays) => actionFrames(scene, 90, 240, { fps: 30, overlays });
  assert.deepEqual(sample(cue), { origin: "cue", frames: [130, 144, 225] });
  assert.equal(sample({ ...cue, type: "custom", props: point }).frames[1], 143);
  assert.equal(sample({ ...cue, props: { ...point, at: 0 } }).frames[1], 126);
  assert.equal(sample({ ...cue, id: "elsewhere" }).origin, undefined);
  assert.equal(sample(cue, { ...cue, id: "other" }).origin, undefined);
  assert.equal(sample(cue, { ...cue, id: "other", type: "workflow", props: { step: "send" } }).origin, undefined);
  for (const fps of [24, 25, 30, 50, 60]) {
    assert.equal(cueFrame(0.5, fps, fps), Math.round(fps / 2));
    assert.equal(cueFrame(0, fps, fps), 0);
    assert.equal(cueFrame(15, fps, fps), fps - 1);
    assert.equal(cueFrame(undefined, fps, 1), 0);
  }
});
