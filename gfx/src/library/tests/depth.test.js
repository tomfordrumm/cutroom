import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { depthPlan, depthStage, flybyFrame, headlineFrame } from "../depth-model.js";
import { checkMatte, makeMatteOverlay } from "../../../../src/matte-overlay.js";
import { graphicsMediaRefs, safeArea, validateGraphics } from "../../../../src/graphics.js";
import { overlayText } from "../../../../src/scenes.js";

const timeline = { frameRate: { numerator: 30, denominator: 1 },
  segments: [{ sourceStart: 10, sourceEnd: 16, programStart: 0, programEnd: 6 }] };
const matte = { start: 11, end: 15, frames: 120, fps: 30, top: .15625 };
const props = { file: "clips/matte-ok.webm", position: "full", matte, backdrop: "theme",
  text: "Вакансия", depth: "flyby", at: 2.43, icon: "job" };
const layer = { id: "host", type: "video", start: 11, end: 15, props };

test("one ordinary video carries both the alpha reference and the words on screen", () => {
  const gfx = validateGraphics({ format: "cutroom-graphics-v1", overlays: [layer] }, { duration: 16 });
  checkMatte(gfx.overlays[0], timeline);
  assert.deepEqual(graphicsMediaRefs(gfx), [props.file]);
  assert.deepEqual(overlayText(gfx.overlays[0]), [props.text]);
  assert.equal(gfx.overlays[0].props.transparent, true);
  assert.deepEqual(depthPlan({ depth: "headline", text: "  Факт " }, 2), { text: "Факт", at: .6 });
  for (const patch of [{ text: " " }, { text: "а".repeat(13) }, { text: "a\nb" }, { at: 1.79 },
    { at: 3.1 }, { at: NaN }, { direction: "up" }, { matte: undefined }, { matte: { ...matte, frames: 121 } },
    { matte: { ...matte, top: 2 } }, { backdrop: "clear" }, { hostDrop: .1 }, { hideCaptions: true },
    { icon: "none" }, { depth: "headline", icon: "mail" }, { depth: "bad" }])
    assert.throws(() => checkMatte({ ...layer, props: { ...props, ...patch } }, timeline));
});

test("measure the upper foreground edge on the grayscale companion and flag extreme coverage", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "depth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mask = "mask.mp4";
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "color=black:s=96x192:r=5:d=1,drawbox=x=30:y=32:w=36:h=160:c=white:t=fill",
    "-c:v", "libx264", path.join(dir, mask)]);
  const make = async metrics => (await makeMatteOverlay(dir, { media: { width: 96, height: 192 } },
    timeline, 11, 12, async () => ({ file: props.file, frames: 30, mask, metrics }))).overlay.props.matte;
  assert.equal((await make({ minCoverage: .3, maxCoverage: .32 })).top, 16 / 96);
  for (const metrics of [{ minCoverage: 0 }, { maxCoverage: .99 }]) assert.equal((await make(metrics)).usable, false);
});

function layout(width, h = width * 16 / 9) {
  const safe = safeArea(width, h);
  const faces = Array.from({ length: 16 }, (_, i) => ({ t: 1 + .25 * i, box: [.19, .26, .48, .33] }));
  faces[5].box = [.40, .32, .41, .31];
  return { width, height: h, safe, captions: { y: h - safe.bottom - 170 * width / 1080 }, faces, fps: 30 };
}

test("single stable fallback on tracking loss, tiny layout, wrong duration or ambiguous face", () => {
  const base = layout(1080);
  const stage = (patch, m = matte) => depthStage({ ...base, ...patch }, 30, 150, m, "flyby");
  assert.ok(stage({}));
  for (const patch of [{ faces: [] }, { faces: base.faces.slice(0, 10) }, { faces: base.faces.slice(3) },
    { faces: base.faces.filter(f => f.t < 2 || f.t > 2.7) }, { captions: { y: 920 } },
    { faces: [...base.faces, { t: 4.9, box: [.1, .2, .4, .4] }] },
    { faces: [...base.faces, { t: 4.9, count: 2 }] }, { width: 1920, height: 1080 }])
    assert.equal(stage(patch), null);
  for (const m of [null, { ...matte, usable: false }, { ...matte, fps: 24 }, { ...matte, frames: 119 }])
    assert.equal(stage({}, m), null);
  assert.ok(stage({ faces: [{ t: .9, box: [0,0,1,1] }, ...base.faces, { t: 5, box: [0,0,1,1] }] }));
});

const cos = x => Math.cos(x * Math.PI / 180), sin = x => Math.sin(x * Math.PI / 180);
function bounds(c) {
  const edges = [];
  for (const w of [-c.width / 2, c.width / 2]) for (const h of [-c.height / 2, c.height / 2]) {
    const z0 = h * sin(c.pitch);
    const y = h * cos(c.pitch);
    const x = w * cos(c.yaw) + z0 * sin(c.yaw), z = -w * sin(c.yaw) + z0 * cos(c.yaw);
    const s = c.scale / (1 - z / 1050);
    edges.push([c.x + s * (x * cos(c.roll) - y * sin(c.roll)), c.y + s * (x * sin(c.roll) + y * cos(c.roll))]);
  }
  const xs = edges.map(([x]) => x), ys = edges.map(([,y]) => y);
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
}

test("project all four ticket corners at 60 Hz across both directions, a short flight and the hold", () => {
  for (const w of [360, 540, 1080]) {
    const l = layout(w);
    const stage = depthStage(l, 30, 150, matte, "flyby");
    for (const direction of ["left", "right"]) for (const at of [1.8, 2.43, 3]) {
      const pose = t => flybyFrame(stage, t, at, direction);
      const far = pose(at / 2);
      assert.ok(far.z === -1 && far.y < stage.chin && far.scale < .55 * pose(at).scale);
      assert.ok(pose(0).z === 1 && pose(0).open === 0 && pose(at).open === 1);
      assert.deepEqual(pose(at), pose(4));
      for (let i = 0; i <= 240; i++) {
        const c = pose(i / 60);
        const [left, right, top, bottom] = bounds(c);
        assert.ok(left > 0 && right < w && top > 0 && bottom < l.captions.y);
        if (c.z >= 0) assert.ok(right < .19 * w || left > .81 * w || top > stage.chin);
      }
    }
  }
});

test("headline passes behind the head then holds above the measured crown without pushing the chin into captions", () => {
  const l = layout(360);
  const stage = depthStage(l, 30, 150, matte, "headline");
  const crown = matte.top * l.height + stage.shift;
  assert.ok(headlineFrame(stage, .2, .6).y > crown);
  assert.ok(stage.y + stage.band / 2 <= crown + 1e-8 && stage.y - stage.band / 2 >= l.safe.top - 1e-8);
  assert.ok(.63 * l.height + stage.shift < l.captions.y);
  assert.deepEqual(headlineFrame(stage, .6, .6), headlineFrame(stage, 4, .6));
  assert.equal(depthStage({ ...l, captions: { y: 250 } }, 30, 150, matte, "headline"), null);
});
