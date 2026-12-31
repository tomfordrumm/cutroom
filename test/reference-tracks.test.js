import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { analyseVideo } from "../src/reference-frames.js";
import { motionSummary } from "../src/reference-motion.js";
import { prepareReferenceInput } from "../src/reference-style.js";

const width = 208, height = 208;
function frame(x = 0, size = 0, background = 25) {
  const pixels = Buffer.alloc(width*height, background);
  for (let j = -size; j < size; j++) {
    for (let i = -size; i < size; i++) {
      const mark = (i < -.35*size && j < .5*size) || (i > 0 && Math.abs(j) < size*.25);
      pixels[(104+j)*width+x+i] = mark ? 90 : 225;
    }
  }
  return pixels;
}

async function clip(t, samples) {
  const dir = await mkdtemp(path.join(tmpdir(), "cutroom-tracks-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const source = path.join(dir, "test.mp4");
  execFileSync("ffmpeg", ["-v","error","-f","rawvideo","-pix_fmt","gray","-s","208x208","-r","12",
    "-i","pipe:0","-an","-threads","1","-c:v","mpeg4","-q:v","2",source], {input:Buffer.concat(samples)});
  const { motion, sheet } = await analyseVideo(source, dir);
  await mkdir(path.join(dir, "reference"));
  await writeFile(path.join(dir, "reference/motion.json"), JSON.stringify(motion));
  await writeFile(path.join(dir, "reference/sheet.jpg"), sheet);
  const {prompt} = await prepareReferenceInput(dir,{ duration:motion.duration, frames:motion.frames.length });
  t.diagnostic(JSON.stringify({ actions:motion.actions, transitions:motion.transitions, cuts:motion.cuts }));
  return {motion, prompt};
}

test("a slide, hold and zoom survive intake in order with measured easing and matching sheet frames", async t => {
  const still = (x, size, n) => Array(n).fill(frame(x,size));
  const {motion, prompt} = await clip(t, [
    ...still(45,22,6),
    ...[47,51,58,68,80,90,97,101,103].map(x => frame(x,22)),
    ...still(103,22,6),
    ...[24,26,28,30,32,34].map(s => frame(103,s)), ...still(103,34,15),
  ]);
  assert.equal(motion.frames.length,35);
  const [slide,zoom] = motion.actions;
  assert.ok(slide.from < .5 && slide.to > 1 && slide.hold >= .4);
  assert.ok(slide.xy[2][0]-slide.xy[0][0] >= 26 && !slide.scale);
  assert.ok(slide.thirds[1] > 45 && Math.abs(slide.thirds[0]-slide.thirds[2]) < 7);
  assert.ok(zoom.from >= slide.to + .4 && Math.abs(zoom.scale[1] - 34/22) < .1);
  for (const action of [slide,zoom]) {
    const times = [action.from, action.via, action.to];
    assert.ok(times.every(time => motion.frames.some(f => f.t === time)));
    assert.ok(prompt.includes(times.join("/")+"с"));
  }
  assert.match(prompt, /×1\//);
  assert.match(prompt, /путь .*% стоп ≥/);
  assert.deepEqual(motion.transitions, []);
});

test("persistent fade and hard cut are distinct from a flash, repeated rows and a static frame", async t => {
  const solid = value => frame(0,0,value);
  const rows = Array.from({length:6}, (_, i) => {
    const pixels = frame();
    for (let k=0; k<=i; k++) for (let y=25; y<45; y++) pixels.fill(220,(y+25*k)*width+30,(y+25*k)*width+170);
    return pixels;
  });
  const {motion,prompt} = await clip(t, [
    ...[25,25,25,220,25,25,25,25,65,105,145,185,225,225,225,225,25,25,25,25].map(solid),
    ...rows, ...Array(15).fill(rows.at(-1)),
  ]);
  assert.deepEqual(motion.actions, []);
  assert.deepEqual(motion.cuts, [1.333]);
  assert.equal(motion.transitions.length,1);
  const [{from,peak,to}] = motion.transitions;
  assert.equal(from,.583);
  assert.equal(to,1);
  assert.ok(prompt.includes([from,peak,to].join("/")));
});

test("only bounded numeric observations linked to the sheet enter the editor prompt", () => {
  const move = {from:0,via:.25,to:.5,xy:[[20,10],[30,10],[50,10]],scale:[1.1,1.3],thirds:[12,58,30],hold:.25};
  const frames = [0,.25,.5].map(t=>({t}));
  const full = motionSummary({frames,actions:Array(100).fill(move),transitions:Array(100).fill({from:0,peak:.25,to:.5})});
  assert.equal(full.match(/^#1\/2\/3 /gm).length,4);
  assert.ok(full.length < 1100);
  assert.equal(motionSummary({frames,actions:[null,{...move,to:1},{...move,xy:["bad",1,2]}]}),"");
  assert.doesNotMatch(motionSummary({frames,actions:[{...move,thirds:["bad",1,2],hold:"bad"}]}),/bad/);
});
