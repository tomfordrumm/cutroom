import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { editorReviewLimit, autoReview, candidates, parseVerdicts, repairPlan, screenReview } from "../src/full-review.js";
import { commandFor } from "../src/agent.js";

const timeline = {duration:3,frameRate:{numerator:30,denominator:1},segments:[
  {sourceStart:10,sourceEnd:13,programStart:0,programEnd:3}]};
const graphic = {overlays:[
  {id:"a",type:"workflow",start:10,end:13,props:{step:"compose",rows:[[{text:"A"},{text:"B",at:2.8,focusAt:2.92}]]}},
  {id:"b",type:"custom",start:10,end:13,props:{step:"compose",rows:[[{text:"custom",at:2.8}]]}},
  {id:"c",type:"title",start:10,end:13,props:{text:"Hello"}}],audio:[]};
async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(),"review-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test("first pass uses program time and preserves custom content, audio and clean plans",()=>{
  const {graphics,changes} = repairPlan(graphic,timeline);
  assert.equal(changes.length,2);
  assert.ok(graphics.overlays[0].props.rows[0][1].at<2.2);
  assert.equal(graphic.overlays[0].props.rows[0][1].at,2.8);
  assert.deepEqual(graphics.overlays.slice(1),graphic.overlays.slice(1));
  assert.deepEqual(graphics.audio,graphic.audio);
  assert.deepEqual(repairPlan(graphics,timeline).changes,[]);
  assert.deepEqual(repairPlan({},timeline).changes,[]);
});

const conflict = {overlays:[{id:"c",status:"fail",samples:[{status:"fail",problems:["наезжает на субтитры"]}]}]};
for (const outcome of ["pass","fail","throw"]) test("measured hook repair: "+outcome,async t=>{
  const dir = await setup(t);
  const file=path.join(dir,"graphics.json");
  const raw=JSON.stringify({overlays:[graphic.overlays[2]]});
  await writeFile(file,raw);
  let calls=0;
  const result=await autoReview(dir,timeline,async()=>{
    calls++;
    if (calls!==2 || outcome==="fail") return conflict;
    if (outcome==="throw") throw Error("failed check");
    return {overlays:[{id:"c",status:"pass"}]};
  },async()=>{});
  assert.equal(result.actions[0].accepted,outcome==="pass");
  assert.equal(calls,outcome==="pass"?2:3);
  const final=await readFile(file,"utf8");
  if (outcome==="pass") assert.equal(JSON.parse(final).overlays[0].props.size,"m");
  else assert.equal(final,raw);
});

test("worker takes both reviews, editor has one still batch, including concurrent callers",async t=>{
  const dir=await setup(t);
  for(const [cmd,sub] of [["review","--scene"],["gfx","review"]])
    assert.ok(await editorReviewLimit(dir,cmd,sub,[]));
  assert.equal(await editorReviewLimit(dir,"gfx","check",[]),undefined);
  assert.ok(await editorReviewLimit(dir,"gfx","still",[1,2,3,4]));
  const replies=await Promise.all([1,2].map(()=>editorReviewLimit(dir,"gfx","still",[1])));
  assert.equal(replies.filter(Boolean).length,1);
});

test("only ambiguous scenes go to critic and free-form responses are discarded",()=>{
  const good={samples:[{spread:32,edges:.04,fineLines:0}],changes:[.15,.22]};
  const bad={samples:[{spread:0,edges:0},{spread:0,edges:0}],changes:[0,0]};
  const report={scenes:["a","b"].map(id=>({id,start:0,end:3})),overlays:[]};
  const batch=candidates(report,[],[good,bad]);
  assert.deepEqual(batch.map(b=>b.id),["b"]);
  for (const s of ['["exec"]','["pass","pass"]',"note","{}"]) assert.equal(parseVerdicts(s,batch),null);
  assert.equal(parseVerdicts('["pass"]',batch)[0].id,"b");
  assert.deepEqual(candidates(report,[],[good,good]),[]);
});

test("isolated image decision uses stdin for Claude and a local file for Codex",()=>{
  for (const a of ["claude","codex"]) {
    const [,args]=commandFor(a,"prompt","/tmp",{reviewOnly:true,imageFile:"frames.jpg"});
    assert.ok(args.includes(a==="claude"?"--input-format":"--image"));
    assert.equal(args.includes("prompt"),a!=="claude");
    assert.ok(!args.includes("--resume"));
  }
});

test("three real rendered frames per scene, single bounded JPEG review",{
  skip:!existsSync("/opt/cutroom/py/bin/python3")
},async t=>{
  const dir=await setup(t);
  const folder=path.join(dir,"frames","review");
  await mkdir(folder,{recursive:true});
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=white:size=180x320:rate=5","-frames:v","12",path.join(folder,"scene-%03d.png")]);
  const report={size:{width:180,height:320},overlays:[],scenes:["a","b","c","d"].map(id=>({id,start:0,end:3}))};
  let calls=0;
  const r=await screenReview(dir,report,[],async (prompt,image)=>{
    calls++;
    assert.ok(prompt.length<=4200);
    assert.deepEqual([...image.slice(0,2)],[255,216]);
    return '["blank","blank","unsure"]';
  });
  assert.equal(calls,1);
  assert.equal(r.flagged.length,4);
  assert.equal(r.decisions.length,3);
  assert.equal(r.status,"reviewed");
});

test("fenced decisions from the first edit must match each JPEG row exactly",()=>{
  const batch=[{id:"s1"},{id:"s3"}];
  const rows=[{index:0,id:"s1",verdict:"pass"},{index:1,id:"s3",verdict:"missing"}];
  const fenced=data=>"```json\n"+JSON.stringify(data)+"\n```";
  assert.deepEqual(parseVerdicts(fenced(rows),batch).map(d=>d.code),["pass","missing"]);
  assert.equal(parseVerdicts(fenced([...rows].reverse()),batch),null);
  for(const unsafe of [{id:"s1"},{index:7},{verdict:"change"},{command:"extra"}])
    assert.equal(parseVerdicts(fenced([rows[0],{...rows[1],...unsafe}]),batch),null);
  assert.equal(parseVerdicts("note "+fenced(rows),batch),null);
});

test("prioritize corroborated warnings and discard textured backgrounds",()=>{
  const report={scenes:["photo","chat","dense"].map(id=>({id,start:0,end:2})),overlays:[]};
  const data=[.13,.03,.02].map(edges=>({samples:[{edges,spread:30,fineLines:6}],changes:[.2]}));
  const result=candidates(report,[{id:"dense",text:["1234567890".repeat(5)]}],data);
  assert.deepEqual(result.map(c=>c.id),["dense","chat"]);
});

test("visible edge clipping outranks density, a transient entrance alone is allowed",()=>{
  const report={scenes:["enter","fine","zoom"].map(id=>({id,start:0,end:2})),overlays:[]};
  const data=[[3,0,0],[0,0,0],[0,3,3]].map((lines,i)=>({
    samples:lines.map(edgeLines=>({edges:.03,spread:25,fineLines:i===1?2:0,edgeLines})), changes:[.3,.3]
  }));
  assert.deepEqual(candidates(report,[],data).map(c=>c.id),["zoom","fine"]);
});
