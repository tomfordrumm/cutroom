import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { repairCaptionClocks } from "../src/caption-clock.js";
import { autoReview } from "../src/full-review.js";

const source = `
import {useCurrentFrame,useVideoConfig} from "remotion"
throw new Error("never execute a custom module during inspection")
export default function Notes({props}:any){
  const n=useCurrentFrame(),{fps:rate}=useVideoConfig()
  const {begin:origin,pages:captions}=props
  const sec=origin+n/rate
  const page=captions.filter(r=>r[0][0]<=sec+.04).slice(-1)[0]
  return <div>{page && <span>{page.map(([at,str])=><i>{str}</i>)}</span>}</div>
}`;
const timeline = {frameRate:{numerator:25,denominator:1},duration:6,segments:[
  {sourceStart:10,sourceEnd:12,programStart:0,programEnd:2},
  {sourceStart:15,sourceEnd:17,programStart:2,programEnd:4},
  {sourceStart:18,sourceEnd:20,programStart:4,programEnd:6},
],words:[
  {source:11.2,start:1.2,text:"Buy"},{source:11.6,start:1.6,text:"today"},
  {source:15.1,start:2.1,text:"Actually"},{source:15.6,start:2.6,text:"wait"},
  {source:18.3,start:4.3,text:"until"},{source:18.7,start:4.7,text:"Friday"},
]};
const raw = {captions:null,overlays:[{type:"custom",id:"labels",component:"Notes",start:11.01,end:19.2,
  props:{begin:11.01,other:18.3,pages:[[[11.2,"BUY"],[11.6,"TODAY"]],
    [[15.1,"ACTUALLY,",true],[15.6,"WAIT"]],[[18.3,"UNTIL"],[18.7,"FRIDAY"]]]}}]};
const good = {overlays:[{id:"labels",status:"pass",samples:[]}]};
async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(),"clocks-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(path.join(dir,"custom"));
  const file = path.join(dir,"graphics.json"), module = path.join(dir,"custom","Notes.tsx");
  await writeFile(file,JSON.stringify(raw));
  await writeFile(module,source);
  return {dir,file,module};
}

test("source speech across two gaps follows the rounded local Sequence in one timing pass",async t=>{
  const {dir,file,module} = await setup(t);
  let checks=0, validations=0;
  const {actions} = await autoReview(dir,timeline,async()=>{checks++;return good;},async()=>{validations++;});
  assert.equal(checks,1);
  assert.equal(validations,1);
  assert.equal(actions.length,1);
  assert.ok(actions[0].accepted);
  const [change]=actions[0].changes;
  assert.equal(change.id,"labels");
  assert.deepEqual(change.edits.map(x=>x.programAfter),[2.1,2.6,4.3,4.7]);
  const next=JSON.parse(await readFile(file,"utf8"));
  const expected=structuredClone(raw);
  for(const [i,page] of expected.overlays[0].props.pages.entries())
    for(const word of page) if(i) word[0]=+(word[0]-[0,3,4][i]+.01).toFixed(2);
  assert.deepEqual(next,expected);
  assert.equal(await readFile(module,"utf8"),source);
  assert.equal(await readFile(path.join(dir,"graphics.before-timing.json"),"utf8"),JSON.stringify(raw));
  assert.deepEqual((await autoReview(dir,timeline,async()=>good,assert.fail)).actions,[]);
});

test("relative source offsets and different property names use the same timeline",async t=>{
  const {dir,module}=await setup(t);
  await writeFile(module,source.replace("begin:origin,pages:captions","cards:captions").replace("origin+n/rate","n/rate"));
  const data=structuredClone(raw);
  const layer=data.overlays[0];
  const cards=layer.props.pages;
  for (const word of cards.flat()) word[0]-=layer.start;
  layer.props={cards};
  const [change]=await repairCaptionClocks(dir,data,timeline,25);
  assert.equal(change.field,"cards");
  assert.deepEqual(cards.slice(1).flat().map(w=>w[0]),[1.1,1.6,3.3,3.7]);
  assert.deepEqual(await repairCaptionClocks(dir,data,timeline,25),[]);
});

test("unknown clocks, already mapped cues, removed words and unrelated labels stay untouched",async t=>{
  const {dir,module}=await setup(t);
  const skip=async (data=structuredClone(raw),cut=timeline)=>{
    const original=structuredClone(data);
    assert.deepEqual(await repairCaptionClocks(dir,data,cut,25),[]);
    assert.deepEqual(data,original);
  };
  for (const code of [
    source.replace("origin+n/rate","origin+n/rate+skip(n)"),
    source.replace("captions.filter","mapped.filter"),
    source.replace("const page=","alignInPlace(captions); const page="),
    source.replace("page.map","other.map"),
    source.replace("useCurrentFrame()","otherClock()"),
    source.replace("remotion","other"),
    "// "+source.replaceAll("\n"," "),
    "malformed tsx <",
  ]) {
    await writeFile(module,code);
    await skip();
  }
  await writeFile(module,source.replace(".slice(-1)[0]",".at(-1)"));
  assert.equal((await repairCaptionClocks(dir,structuredClone(raw),timeline,25)).length,1);
  for (const [at,text] of [[12.11,"ACTUALLY"],[13,"WAIT"],[15.12,"ACTUALLY"],[15.1,"other"]]) {
    const data=structuredClone(raw);
    data.overlays[0].props.pages[1][0]=[at,text];
    if (text==="other") data.overlays[0].props.pages[2][0][1]="unrelated";
    await skip(data);
  }
  await skip(undefined,{...timeline,words:[]});
  await skip(undefined,{...timeline,segments:[timeline.segments[0]]});
});

test("an invalid candidate restores the exact source JSON without another attempt",async t=>{
  const {dir,file}=await setup(t);
  let checks=0;
  const result=await autoReview(dir,timeline,async()=>{checks++;return good;},async()=>{throw Error("bad candidate");});
  assert.equal(checks,1);
  assert.equal(result.actions.length,1);
  assert.equal(result.actions[0].accepted,false);
  assert.equal(await readFile(file,"utf8"),JSON.stringify(raw));
});
