import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm, cp, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { visualScope, assertVisual, checkScope, checkTimeline, seedVisual } from "../src/visual-revision.js";

test("a PiP over two scenes can only be removed when its entire interval is editable", () => {
  const g = structuredClone(graphics);
  g.overlays[1].end = 3;
  const next = structuredClone(g);
  next.overlays.splice(1,1);
  const sceneMap = structuredClone(map);
  sceneMap.scenes[1].overlays = [];
  const original = { ...scope, graphics:g };
  assert.throws(() => checkScope(original, sceneMap, next), /защищено/);
  const both = { ...original, targets: new Set(["body","cta"]) };
  checkScope(both, sceneMap, next);
  const gap = structuredClone(map);
  gap.scenes[2].start = 2.2;
  sceneMap.scenes[2].start = 2.2;
  assert.throws(() => checkScope({...both,map:gap},sceneMap,next), /защищено/);
});

const scenes = ["hook", "body", "cta"].map((id, i) => ({ id, show: id, start: i, end: i+1, overlays: [id] }));
const map = { scenes, format: "cutroom-scenes-v3" };
const graphics = { overlays: scenes.map(({id,start,end}) => ({ id,start,end,type:"custom",component:"Demo",props:{} })),
  audio: [{ file:"music.mp3" }], captions:{ position:"bottom" } };
const scope = { targets:new Set(["body"]), graphics, map };
test("visual edit cannot change neighbours, soundtrack, captions, timing or spill into CTA", () => {
  const valid = structuredClone(graphics);
  valid.overlays[1].component = "Demo2";
  checkScope(scope,map,valid);
  for (const change of [g=>g.audio.pop(),g=>g.captions=null,g=>g.overlays[2].props.text="oops",
    g=>g.overlays[1].end=2.1, g=>g.overlays[1].type="zoom",g=>g.overlays.push({id:"else"})]) {
    const g = structuredClone(graphics);
    change(g);
    assert.throws(() => checkScope(scope,map,g), /защищено/);
  }
  const bad = structuredClone(map);
  bad.scenes[0].show = "rewritten";
  assert.throws(() => checkScope(scope,bad,graphics), /hook/);
  assert.throws(() => checkTimeline({timeline:{words:[]}}, {words:["added"]}), /склейка/);
});

test("opt in by time or ID, restore frozen media independently and reject edited shared code", async t => {
  assert.equal(await visualScope({}, [{body:"обычный монтаж"}]), null);
  const base = await mkdtemp(path.join(tmpdir(), "visual-"));
  t.after(() => rm(base,{recursive:true,force:true}));
  const from = path.join(base, "v001"), dir = path.join(base, "v002");
  await mkdir(path.join(from, "custom"),{recursive:true});
  await mkdir(path.join(from, "media"));
  for (const [file, value] of Object.entries({ scenes:map, graphics, context:{}, decisions:{keep:[]},
    timeline:{ segments:[{programStart:0,programEnd:3,sourceStart:0,sourceEnd:3}],words:[{text:"ok",start:1.5,end:1.6}] } }))
    await writeFile(path.join(from,file+".json"), JSON.stringify(value));
  await writeFile(path.join(from, "custom/Demo.tsx"), "original");
  await writeFile(path.join(from, "media/file"), "frozen");
  await cp(from,dir,{recursive:true});
  const video = { latest_version:1 };
  const at = {version:"v001",programSeconds:1.5};
  const selection = await visualScope(video, [{body:"/visual",at}],base);
  assert.deepEqual([...selection.targets], ["body"]);
  assert.equal(selection.brief.scenes[1].words, "ok");
  assert.deepEqual([...(await visualScope(video,[{body:"/visual body,cta\nChange"}],base)).targets],["body","cta"]);
  await assert.rejects(visualScope(video,[{body:"/visual unknown"}],base),/Нет сцены/);
  await seedVisual(selection,dir);
  await assertVisual(selection,dir);
  await writeFile(path.join(dir,"custom/Demo.tsx"),"tampered");
  await assert.rejects(assertVisual(selection,dir),/Demo.tsx/);
  await writeFile(path.join(dir,"media/file"),"mutated");
  assert.equal(await readFile(path.join(from,"media/file"),"utf8"),"frozen");
});
