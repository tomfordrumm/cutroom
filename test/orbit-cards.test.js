import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { orbitFace, orbitFrame, orbitPlan, orbitStage } from "../gfx/src/library/OrbitCards-model.js";
import { graphicsMediaRefs, validateGraphics } from "../src/graphics.js";
import { checkMatteRange, inspectOrbitMatte } from "../src/matte-overlay.js";
import { libraryChoices } from "../src/library-choice.js";
import { overlayText } from "../src/scenes.js";

const matte = {start: 12, end: 16, fps: 30, frames: 120};
const props = {file:"clips/matte-test.webm", matte, items:["Чат","Вакансия","Пост"], selected:1, result:"Запуск курса", at:2.4};
const layer = {id:"pick",type:"custom",component:"OrbitCards",start:12,end:16,props};
const graphic = (changes = {}, options = {}, captions = null) => validateGraphics({
  format:"cutroom-graphics-v1", captions, overlays:[{...layer,props:{...props,...changes}}]
}, {duration:20,...options});

test("orbit needs no custom file, carries the matte, speech and screen text through graphics checks", () => {
  const checked = graphic();
  assert.equal(checked.overlays[0].props.fullFrame, true);
  assert.equal(checked.overlays[0].props.backdrop, "video");
  assert.deepEqual(graphicsMediaRefs(checked), [props.file]);
  assert.deepEqual(overlayText(checked.overlays[0]), [...props.items, props.result]);
  assert.equal(graphic({matte:undefined,items:[]},{custom:["OrbitCards"]}).overlays[0].props.fullFrame, undefined);
  assert.throws(() => graphic({}, {}, {position:"center"}), /нижние титры/);
});

test("orbit rejects invalid plans, missing masks, recuts and too little reading time", () => {
  for (const bad of [{items:["A","B"]},{items:["A","a ","B"]},{result:" "},{icons:["chat"]},
    {selected:-1},{selected:3},{at:1.75},{at:2.6},{at:NaN},{file:"../matte-test.webm"},
    {matte:null},{matte:{...matte,frames:99}},{files:{}}]) assert.throws(() => graphic(bad), /OrbitCards/);
  assert.throws(() => graphic({}, {media:{versionDir:"/nonexistent"}}), /cutroom matte 12 16/);
  const timeline = {frameRate:{numerator:30,denominator:1},segments:[{sourceStart:11,sourceEnd:17,programStart:0,programEnd:6}]};
  checkMatteRange(layer,timeline);
  assert.throws(() => checkMatteRange({...layer,start:12.1},timeline), /cutroom matte/);
  assert.throws(() => checkMatteRange({...layer,end:18},timeline), /один сохранённый/);
});

test("opaque WebM and wrong packet count cannot masquerade as the presenter", async t => {
  const dir = await mkdtemp(path.join(tmpdir(),"orbit-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file = path.join(dir,"matte-test.webm");
  for (const format of ["yuv420p","yuva420p"]) {
    execFileSync("ffmpeg",["-v","error","-y","-f","lavfi","-i","color=s=96x160:r=30,format="+format,
      "-frames:v","3","-c:v","libvpx-vp9","-auto-alt-ref","0",file]);
    const short = {...matte,frames:3};
    if (format === "yuv420p") await assert.rejects(inspectOrbitMatte(file,short), /прозрачный/);
    else assert.equal((await inspectOrbitMatte(file,short)).height,160);
    await assert.rejects(inspectOrbitMatte(file,matte), /cutroom matte/);
  }
});

test("the selected plane crosses from behind to in front, decelerates and stays still", () => {
  const stage = orbitStage(1080,1920,1370,null);
  for (const n of [3,4,5]) {
    const plan = orbitPlan({...props,items:["A","B","C","D","E"].slice(0,n),selected:n-1},4);
    const at = t => orbitFrame(plan,t,stage);
    const pick = t => at(t).find(c => c.i === plan.selected);
    const rear = Array.from({length:72},(_,i) => pick(i/30)).find(c => c.z < -.99);
    assert.ok(rear && rear.y < stage.cy && rear.open === 0);
    assert.ok(pick(2.4).z === 1 && pick(2.4).scale > rear.scale * 1.7);
    assert.ok(pick(2.4).x - pick(2.3).x < pick(2.3).x - pick(2.2).x);
    assert.deepEqual(at(2.7),at(3.96));
    assert.deepEqual(at(3).filter(c => c.opacity).map(c => [c.label,c.open]),[[plan.items[n-1],1]]);
  }
});

test("stage uses the current take, leaves caption room at phone and master sizes, rejects off-centre faces", () => {
  for (const w of [360,540,1080]) {
    const h = w*16/9, limit = h*.802 - w*170/1080;
    const face = orbitFace([{t:1,box:[0,0,1,1]},{t:2,box:[.29,.27,.39,.36]}],60,180,30,w,h);
    const stage = orbitStage(w,h,limit,face);
    assert.ok(stage.cy - 136*stage.size > face.y+face.h-stage.lift);
    assert.ok(stage.cy + 136*stage.size < limit);
    assert.throws(() => orbitStage(w,h,limit,{...face,x:0}), /центру/);
    assert.throws(() => orbitStage(w,h,h/2,face), /титры/);
  }
});

test("scene hint understands a choice even without the effect name and skips short shots", () => {
  const scene = {frame:"graphic",show:"Из трёх источников выбираем один",start:0,end:4};
  const choices = changes => libraryChoices({scenes:[{...scene,...changes}]}).join(" ");
  assert.match(choices({}), /OrbitCards.*cutroom matte/);
  assert.doesNotMatch(choices({end:2}), /OrbitCards/);
  assert.doesNotMatch(choices({frame:"author"}), /OrbitCards/);
});
