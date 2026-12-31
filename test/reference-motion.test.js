import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { referenceMotionHints } from "../src/reference-style.js";

async function setup(t, code, scenes) {
  const dir = await mkdtemp(path.join(tmpdir(), "cutroom-motion-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await mkdir(path.join(dir,"custom"));
  const save = (name,data) => writeFile(path.join(dir,name),JSON.stringify(data));
  await writeFile(path.join(dir,"custom/Card.tsx"),code);
  await save("timeline.json",{frameRate:{numerator:30,denominator:1}});
  await save("scenes.json",{scenes:scenes.map(s=>({...s,overlays:[s.id]}))});
  await save("graphics.json",{overlays:scenes.map(({id})=>({id,type:"custom",component:"Card",props:{beat:id}}))});
  return dir;
}

const code = `
throw Error("must never execute TSX");
export default function Card({props}) {
  const {beat:b}=props
  const F=(s:number)=>Math.round(s*fps)
  const both=b==="compare"||b==="explain"
  function pair(){
    const join=curve(1,.4)
    return <>{card(false)}{card(true)}</>
  }
  function trace(){
    const after=b==="result"
    return cursorPath(frame,after?[{x:1,y:2,at:0},{x:8,y:4,at:F(.5)}]:
      [{x:2,y:3,at:0},{x:4,y:4,at:F(1.2)},{x:7,y:8,at:F(3.83),click:true}])
  }
  return <>{both?pair():trace()}</>
}`;
const scenes = [{id:"compare",purpose:"hook"},{id:"explain",purpose:"explanation"}];

test("bind only active cursor branches and repeated animated pairs to the relevant scenes",async t=>{
  const dir=await setup(t,code,[...scenes,{id:"target"},{id:"result"}]);
  const hints=await referenceMotionHints(dir);
  assert.equal(hints.length,2);
  assert.match(hints[0],/compare.*explain.*Card\.pair/);
  assert.match(hints[1],/target.*3\.83/);
});

test("shared design, same task, intentional reprise and different actions are not defects",async t=>{
  for (const [source,plan] of [
    [code.replace("curve(1,.4)","1"),scenes],
    [code,[scenes[0],{...scenes[1],purpose:"hook"}]],
    [code,[scenes[0],{...scenes[1],motionReason:"Возврат к первой паре для сравнения."}]],
    [code.replace('b==="explain"', 'b==="other"').replace("both?pair():trace()","both?pair():null"),scenes],
  ]) assert.deepEqual(await referenceMotionHints(await setup(t,source,plan)),[]);
});

test("count moving segments before clicks, exclude holds, late starts, separate clicks and unknown timing",async t=>{
  for (const [stops,count] of [
    ["{x:0,y:0,at:0},{x:1,y:0,at:91,click:true}",1],
    ["{x:0,y:0,at:0},{x:0,y:0,at:85},{x:1,y:0,at:99,click:true}",0],
    ["{x:0,y:0,at:82},{x:1,y:0,at:99,click:true}",0],
    ["{x:0,y:0,at:0},{x:1,y:0,at:36,click:true},{x:2,y:0,at:72,click:true}",0],
    ["{x:0,y:0,at:0},{x:1,y:0,at:props.dynamic,click:true}",0],
    ["{x:0,y:0,at:0},{x:1,y:0,at:91}",0],
  ]) {
    const dir=await setup(t,"export default function Card(){return cursorPath(frame,["+stops+"])}",[{id:"step"}]);
    assert.equal((await referenceMotionHints(dir)).length,count);
  }
});
