import test from "node:test";
import assert from "node:assert/strict";
import { fullMediaOpacity } from "../gfx/src/components/fullMediaOpacity.ts";

function samples(from, to, props = {}, kind = "video") {
  const duration = to - from;
  return [0, 3, 6, duration - 6, duration - 3, duration - 1].map(frame =>
    fullMediaOpacity(kind, props, frame, duration, { from, to, programFrames: 100 }));
}
const opaque = [1, 1, 1, 1, 1, 1];
const crossfade = [0, 0.5, 1, 1, 0.5, 1 / 6];

test("a full-length background clip covers the underlying footage through both edit edges", () => {
  assert.deepEqual(samples(0, 100, { motion: "none", fit: "contain" }), opaque);
  assert.deepEqual(samples(0, 100), opaque);
  assert.equal(fullMediaOpacity("video", {}, 0, 1, { from: 0, to: 1, programFrames: 1 }), 1);
});

test("only the outside edge is exempt from the automatic six-frame transition", () => {
  assert.deepEqual(samples(0, 50), [1, 1, 1, 1, 0.5, 1 / 6]);
  assert.deepEqual(samples(50, 100), [0, 0.5, 1, 1, 1, 1]);
  assert.deepEqual(samples(1, 99, { motion: "none" }), crossfade);
});

test("intentional fades, images, transparent layers, presenters and legacy contexts retain their behavior", () => {
  assert.deepEqual(samples(0, 100, { motion: "fade" }), crossfade);
  assert.deepEqual(samples(0, 100, { fadeIn: true }), [0, 0.5, 1, 1, 1, 1]);
  assert.deepEqual(samples(0, 100, { fadeOut: true }), [1, 1, 1, 1, 0.5, 1 / 6]);
  assert.deepEqual(samples(0, 100, { motion: "none" }, "image"), crossfade);
  assert.deepEqual(samples(20, 80, { transparent: true }), opaque);
  assert.deepEqual(samples(20, 80, { presenter: true }), opaque);
  assert.equal(fullMediaOpacity("video", {}, 3, 20, null), 0.5);
  assert.equal(fullMediaOpacity("video", {}, 3, 20, { from: 0, to: 20 }), 0.5);
});
