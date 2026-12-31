import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { commandFor } from "../src/agent.js";
import { observationRows, observationBatches, parseObservation } from "../src/semantic-review.js";
import { observe, observePreview } from "../src/observe.js";

const timeline = {duration:2,frameRate:{numerator:30,denominator:1},segments:[
  {sourceStart:10,sourceEnd:11,programStart:0,programEnd:1},
  {sourceStart:20,sourceEnd:21,programStart:1,programEnd:2}],
  words:[{start:0.1,end:0.9,text:"Сначала"},{start:0.95,end:1.05,text:"потом"}]};
const plan = {scenes:[
  {id:"a",start:10,end:11,show:"График",text:["Рост"],adds:"Оправдание монтажёра"},
  {id:"b",start:20,end:21,show:"Автор"}]};
const gfx = {scenes:[
  {id:"a",start:0,end:1,samples:{frames:[2,15,28]}},
  {id:"b",start:1,end:2,samples:{frames:[32,45,58]}}]};
const rows = observationRows(plan,timeline,gfx);

test("speech uses the rendered program and each boundary word has one owner",()=>{
  assert.deepEqual(rows.map(s=>s.speech),["Сначала","потом"]);
  assert.throws(()=>observationRows(plan,timeline,{scenes:[gfx.scenes[0]]}),/границы/);
  assert.throws(()=>observationRows(plan,timeline,{scenes:[gfx.scenes[0],gfx.scenes[0]]}),/Повтор/);
});

test("frame judge sees speech and neighbours, never the editor rationale, plan or old decisions",()=>{
  const many = Array.from({length:11},(_,i)=>({...rows[0],speech:"слово"+i,plan:{reason:"Секрет"}}));
  const batches = observationBatches(many,true);
  assert.deepEqual(batches.map(b=>b.count),[4,4,3]);
  assert.match(batches[1].prompt,/"before":"слово3".*"after":"слово8"/);
  assert.doesNotMatch(batches[1].prompt,/График|Оправдание|Секрет|Рост/);
  assert.match(observationBatches(rows,false)[0].prompt,/График/);
  const long = observationBatches(many.map(s=>({...s,show:"a".repeat(900)})),false);
  assert.ok(long.length>1 && long.every(b=>b.prompt.length<=8000));
  assert.equal(long.reduce((n,b)=>n+b.count,0),many.length);
});

test("incomplete, duplicated, reordered or invalid answers cannot pass",()=>{
  for (const raw of ['[[1,"pass"]]','[[1,"pass"],[1,"pass"]]','[[2,"pass"],[1,"pass"]]',
    '[[1,"revise","bogus","why","fix"],[2,"pass"]]','[[1,"pass"],[2,"revise"]]'])
    assert.throws(()=>parseObservation(raw,0,2));
  assert.equal(parseObservation('[[5,"revise","semantic_drift","речь расходится с кадром","убрать"]] ',4,1)[0].verdict,"revise");
  assert.equal(parseObservation('[[6,"suggest","Слишком общее обещание","Уточнить условие"]]',5,1)[0].code,"unclassified");
  assert.throws(()=>parseObservation('[[6,"revise","Слишком общее обещание","Уточнить условие"]]',5,1));
});

test("Codex observer isolates context without changing the existing review command",()=>{
  for (const semantic of [true,false]) {
    const [,args] = commandFor("codex","prompt","/tmp",{reviewOnly:true,semantic});
    assert.ok(args.includes("read-only") && args.includes("--ephemeral"));
    for (const item of ["--ignore-user-config","--no-read-memories","--no-subagents"])
      assert.equal(args.includes(item),semantic);
  }
});

test("observation only: real frames, independent requests, no version writes, no retry on invalid output",async t=>{
  const root = await mkdtemp(path.join(tmpdir(),"semantic-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir = path.join(root,"version"), output = path.join(root,"report");
  await mkdir(path.join(dir,"out"),{recursive:true});
  for (const [file,body] of [["scenes",plan],["gfx-review",gfx],["out/cut.timeline",timeline],["timeline",{}]])
    await writeFile(path.join(dir,file+".json"),JSON.stringify(body));
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc2=s=90x160:r=30:d=2",
    "-c:v","mpeg4",path.join(dir,"out/preview.mp4")]);
  const snapshot = async()=>Promise.all((await readdir(dir,{recursive:true})).sort()
    .filter(x=>x!=="out").map(x=>readFile(path.join(dir,x))));
  const initial = await snapshot();
  let requests = 0;
  const decide = async (_, {image,prompt})=>{
    requests++;
    if (image) {
      assert.equal(image.readUInt16BE(),0xffd8);
      assert.doesNotMatch(prompt,/Секрет/);
    }
    return {exitCode:0,decision:image ? "[]" : '[[1,"revise","semantic_drift","Секрет","убрать"],[2,"pass"]]'};
  };
  const opts = {dir,output,agent:"codex",decide};
  const report = await observe(opts);
  assert.equal(requests,2);
  assert.equal(report.status,"partial");
  assert.equal(report.rows[0].plan.verdict,"revise");
  assert.equal(report.rows[0].visual.verdict,"unavailable");
  assert.match(report.calls[1].error,/охватывает/);
  await assert.rejects(observe({...opts,output:path.join(dir,"new")}),/вне версии/);
  await assert.rejects(observe(opts),/EEXIST/);
  assert.deepEqual(await snapshot(),initial);
  const settings = {dir,agent:"claude",model:"opus",mode:"observe"};
  assert.equal(await observePreview({...settings,mode:"off"}),undefined);
  assert.equal(await observePreview({...settings,agent:"none"}),undefined);
  const seen = [];
  const review = await observePreview({...settings,decide:async(agent,{model,image,semantic})=>{
    seen.push([agent,model,!!image,semantic]);
    return {exitCode:0,decision:'[[1,"pass"],[2,"pass"]]'};
  }});
  assert.deepEqual(seen,[["claude","opus",false,true],["claude","opus",true,true]]);
  assert.equal(review.status,"reviewed");
  assert.equal(review.report,"semantic/semantic-review.json");
  assert.equal((await observePreview(settings)).status,"unavailable");
});
