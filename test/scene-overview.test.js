import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { overviewIndices, sceneOverview } from "../src/scene-overview.js";

test("sample unreviewed scenes in order, preserving both ends and the image budget",()=>{
  assert.deepEqual(overviewIndices(4,[1,3]),[0,2]);
  assert.deepEqual(overviewIndices(3,[0,1,2]),[]);
  const long = overviewIndices(200,[0,9,180]);
  assert.equal(new Set(long).size,16);
  assert.equal(long[0],1);
  assert.equal(long.at(-1),199);
  assert.ok(!long.includes(9));
});

test("one compact correction sheet reuses middle samples and never advertises a stale file", async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),"cutroom-contact-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const work=path.join(dir,"frames","review");
  await mkdir(work,{recursive:true});
  const report={size:{width:720,height:1280},scenes:[{id:"a"},{id:"b"},{id:"c"}]};
  const create=(i,c)=>execFileSync("ffmpeg",["-loglevel","error","-f","lavfi","-i","color="+c+":s=36x64","-frames:v","1","-threads","1",path.join(work,"scene-00"+i+".png")]);
  create(2,"red"); create(8,"blue");
  const jpg=path.join(work,"overview.jpg");
  const dims=()=>execFileSync("ffprobe",["-v","error","-show_entries","stream=width,height","-of","csv=p=0",jpg],{encoding:"utf8"}).trim();
  const review = batch=>sceneOverview(dir,report,{status:"reviewed",batch});
  assert.match(await review(["b"]),/1, 3/);
  assert.equal(dims(),"476,420");
  assert.match(await review(["a","b"]),/overview.jpg/);
  assert.equal(dims(),"238,420");
  assert.equal(await review(["a","b","c"]),"");
  assert.equal(await sceneOverview(dir,report,{status:"unresolved",batch:["b"]}),"");
  await assert.rejects(sceneOverview(dir,report,{},AbortSignal.abort()),{name:"AbortError"});
});
