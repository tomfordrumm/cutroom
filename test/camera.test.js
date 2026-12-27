import test from "node:test";
import assert from "node:assert/strict";
import { cameraPlan, planPushes, shotAt, zoomFor } from "../src/camera.js";
import { validateGraphics } from "../src/graphics.js";
import { zoomScale } from "../gfx/src/zoom.ts";

const segments = [0, 1, 2].map((n) => ({ programStart: n, programEnd: n + 1 }));
const eye = (y) => ({ y, box: [0.35, y - 0.1, 0.3, 0.23] });
function scene() {
  return { fps: 30, timeline: { segments }, overlays: [], faces: [], hidden: () => false,
    joins: [{ kind: "punch", a: 0 }],
    framing: [{ start: 1, end: 2, piece: 1, x: 0.5, y: 0.4, scale: 1.2 }],
    samples: { 29: eye(0.42), 30: eye(0.4), 59: eye(0.45), 60: eye(0.48) } };
}

test("single fixed crop matches both joins and returns at the cut", () => {
  const ctx = scene();
  const report = cameraPlan(ctx);
  assert.equal(ctx.framing[0].y, 0.3);
  assert.deepEqual(report.cuts.map((c) => Math.abs(c.delta)), [0, 0]);
  assert.deepEqual([29, 30, 59, 60].map((n) => zoomFor(ctx, n).scale), [1, 1.2, 1.2, 1]);
  assert.equal(shotAt([{ start: 1.001, end: 2.001, scale: 1.2 }], 30, 30).scale, 1.2);
});

test("respect hand-set anchor, report excessive jumps even with no punch", () => {
  const ctx = scene();
  ctx.joins[0].y = 0.4;
  assert.ok(cameraPlan(ctx).cuts[0].warn);
  assert.equal(ctx.framing[0].y, 0.4);
  assert.equal(cameraPlan({ ...ctx, framing: [], joins: [] }).warnings.length, 2);
});

test("covered or ambiguous pairs never drive a correction", () => {
  const ctx = scene();
  ctx.samples[30] = { skip: "multiple" };
  ctx.hidden = (n) => n === 59;
  assert.deepEqual(cameraPlan(ctx).cuts.map((c) => c.skip), ["multiple", "covered"]);
  assert.equal(ctx.framing[0].y, 0.4);
  ctx.joins[0].kind = "whip";
  assert.deepEqual(cameraPlan({ ...ctx, hidden: () => false, samples: {} }).cuts.map((c) => c.skip), ["transition", "missing"]);
});

test("headroom bounds the correction even if eyes cannot match", () => {
  const ctx = scene();
  ctx.samples[29] = eye(0.27);
  ctx.faces.push({ t: 1.5, count: 1, box: [0.4, 0.12, 0.22, 0.27] });
  assert.ok(cameraPlan(ctx).cuts[0].warn);
  assert.ok(ctx.framing[0].y < 0.35);
});

test("push ramps smoothly once, holds and resets on the join", () => {
  const z = { type: "zoom", from: 6, to: 17, props: { mode: "push" } };
  planPushes([z], segments, 30, []);
  const k = (n) => zoomScale(n, z.from, z.to, z.props);
  assert.equal(z.to, 30);
  assert.deepEqual([6, 11, 16, 29, 30].map(k), [1, 1.045, 1.09, 1.09, 1]);
  assert.ok(k(7) - k(6) < k(11) - k(10));
  assert.equal(zoomScale(2, 0, 30, { scale: 1.2 }), zoomScale(28, 0, 30, { scale: 1.2 }));
  assert.throws(() => planPushes([z, { type: "zoom", from: 21, to: 27, props: {} }], segments, 30, []), /пересекает/);
});

test("push is bounded by the current shot, rejects invalid coordinates", () => {
  const z = { type: "zoom", from: 5, to: 61, props: { mode: "push" } };
  const warnings = [];
  planPushes([z], segments, 30, warnings);
  assert.equal(z.props.rampEnd, 30);
  assert.equal(warnings.length, 1);
  assert.throws(() => validateGraphics({ format: "cutroom-graphics-v1", overlays: [
    { type: "zoom", start: 3, end: 5, props: { mode: "push", x: 1.1 } },
  ] }, { duration: 10 }), /x от/);
});

test("push stays aimed within the face and respects an explicit y", () => {
  const z = { type: "zoom", from: 6, to: 17, props: { mode: "push" } };
  planPushes([z], segments, 30, []);
  const ctx = { ...scene(), framing: [], joins: [], overlays: [z] };
  const result = cameraPlan(ctx);
  assert.ok(result.pushes[0].y <= 0.55);
  assert.ok(!result.cuts[0].warn);
  z.props.y = 0.4;
  assert.equal(cameraPlan(ctx).pushes[0].y, 0.4);
});
