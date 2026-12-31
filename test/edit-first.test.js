import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { matteWindow, makeMatteOverlay, checkMatte } from "../src/matte-overlay.js";
import { speechEdges, speechSummary } from "../src/speech-edges.js";

const timeline = { frameRate: { numerator: 30000, denominator: 1001 }, segments: [
  { sourceStart: 2, sourceEnd: 3.015, programStart: 0, programEnd: 1.015 },
  { sourceStart: 5, sourceEnd: 8, programStart: 1.015, programEnd: 4.015 },
] };
test("matte uses exact placement frame count and original video, no audio", async () => {
  const version = { sourcePath: "/source.mov", media: { width:2160, height:3840 } };
  const {overlay} = await makeMatteOverlay("/tmp", version, timeline, 5, 6.01, async (_,o) => {
    assert.equal(o.input, version.sourcePath);
    assert.deepEqual([o.width, o.height, o.fps, o.start], [1080,1920,30,5]);
    assert.equal(o.duration, 31/30);
    return { file:"clips/matte-abc.webm", frames:31 };
  });
  assert.equal(overlay.props.transparent, true);
  assert.equal(overlay.props.volume, undefined);
  checkMatte(overlay, timeline);
  const card = patch => ({...overlay,props:{...overlay.props,hostCard:true,hostScale:0.84,hostDrop:0.17,...patch}});
  checkMatte(card({}),timeline);
  for(const p of [{hostScale:1},{hostDrop:0.45},{hostX:-0.2},{hostCard:"true"}])
    assert.throws(() => checkMatte(card(p),timeline));
  assert.throws(() => checkMatte({...overlay, end:6.02}, timeline), /Повтори/);
  assert.throws(() => checkMatte(overlay, {...timeline, frameRate:{numerator:25,denominator:1}}), /Повтори/);
  for (const bad of [{from:1}, {hostX:1}, {hostDrop:0.6}, {volume:1}, {hostScale:0.1}, {backdrop:"bogus"}])
    assert.throws(() => checkMatte({...overlay,props:{...overlay.props,...bad}}, timeline), /силуэта/);
});
test("reject removed, discontinuous, too short, invalid and excessive matte ranges", () => {
  for (const pair of [[3.5,4],[2.5,5.3],[5,5.01],[5,NaN],[-1,3],[8,7]]) assert.throws(() => matteWindow(timeline,...pair));
  assert.throws(() => matteWindow({...timeline,segments:[{...timeline.segments[0],sourceEnd:100}]},3,64));
});
test("speech boundaries retain negative margins, account for both sides and missing words", () => {
  const data = {...timeline, words: [
    {text:"Вход",source:1.98,start:0,end:0.81},
    {text:"Выход",source:5.1,start:1.115,end:3.98}
  ]};
  assert.deepEqual(speechEdges(data).map(e => [e.lead,e.tail]),[[-20,205],[100,35]]);
  assert.match(speechSummary(data),/205 \+ 100 "Выход" = 305/);
  assert.match(speechSummary({...data,words:data.words.slice(1)}),/вручную/);
  assert.match(speechSummary(timeline),/review.json/);
});
test("first pass stays compact and includes required checks and guide routes", async () => {
  const text = await readFile(new URL("../instructions/first-edit.md",import.meta.url),"utf8");
  assert.ok(Buffer.byteLength(text)<13000);
  for (const s of ["cutroom cut","cutroom scenes check","cutroom gfx check","review.json","critique.md","reply.md","taste.md","carry","actionAt","cutroom matte"]) assert.ok(text.includes(s),s);
  for (const [file] of text.matchAll(/guide\/[a-z-]+\.md/g)) await readFile(new URL("../instructions/"+(file==="guide/editor.md"?"AGENTS.md":file),import.meta.url));
});
