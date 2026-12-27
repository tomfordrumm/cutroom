import test from "node:test";
import assert from "node:assert/strict";
import { inspectPresenter, markPresenters, presenterFrames } from "../src/presenter.js";

const clip = (from, to, props = {}) => ({ type: "video", from, to, props: { file: "clips/cam-face.mp4", ...props } });
test("camera under a mask is opaque; regular clips and explicit opt-outs are untouched", () => {
  const layers = [clip(0, 60), clip(0, 60, { presenter: false }), clip(0, 60, { file: "clips/movie.mp4" }),
    clip(0, 60, { position: "top" }), clip(60, 90), { type: "custom", from: 0, to: 30, props: { fullFrame: true } }];
  markPresenters(layers);
  assert.deepEqual(layers.map((o) => o.props.presenter), [true, false, undefined, undefined, undefined, undefined]);
});
test("check both masked joins and internal cuts, never sample a subsequent non-camera shot", () => {
  const a = clip(0,60,{presenter:true}), b = clip(60,90,{presenter:true});
  const timeline = { segments: [0,1,2,3].map((programStart) => ({ programStart })) };
  const plan = presenterFrames(a,[a,b],timeline,30);
  assert.deepEqual(plan.joins.map((j) => j.frame), [30,60]);
  assert.deepEqual(plan.joins[1].frames, [54,58,59,60,61,66]);
  assert.deepEqual(presenterFrames(b,[a,b],timeline,30).joins, []);
  const byFrame = Array.from({ length: 90 }, () => ({ box: [0.4,0.2,0.12,0.13], y: 0.26 }));
  assert.deepEqual(inspectPresenter(plan, byFrame), []);
  byFrame[60].box[3] = 0.31;
  assert.equal(inspectPresenter(plan, byFrame)[0].status, "fail");
  byFrame[60] = {skip: "missing"};
  assert.equal(inspectPresenter(plan, byFrame)[0].status, "warn");
  byFrame[60] = {box: [0.4,0.2,0.12,0.13], y: 0.34};
  assert.match(inspectPresenter(plan, byFrame)[0].message, /глаз/);
});
