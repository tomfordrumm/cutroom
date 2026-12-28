import test from "node:test";
import assert from "node:assert/strict";
import { visualPacket, writeVisualContext } from "../src/visual-context.js";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

const request = {comments:[{body:"/visual detail"}],previousVersion:{number:1,scenes:[
  {id:"hook", edit:false, show:"intro", words:"unrelated", overlays:["untouched"]},
  {id:"detail",edit:true, program:{start:10,end:15},words:"fallback", layers:[{id:"visible"}]},
]}};
const timeline = {words:[{start:9,text:"before"},{start:10,text:"hello"},{start:12.125,text:"world"},{start:15,text:"after"}]};
const context = {contract:"contract",pack:"## Звук\nskip\n## Графика\nkeep",pictures:[{id:"rice"}],
  taste:"## 1. Субтитры\nignore\n## Brand\nretain"};

test("visual context carries scoped edit instructions and local word times without frozen tracks",()=>{
  const text = visualPacket(request,timeline,context);
  for (const part of ["contract","keep","retain","rice","/visual detail","intro","visible","0 hello 2.13 world"])
    assert.ok(text.includes(part),part);
  assert.doesNotMatch(text,/unrelated|untouched|fallback|before|after|skip|ignore/);
});

test("oversized sections point to complete originals instead of truncated instructions",()=>{
  const huge="oversized".repeat(3000);
  const text=visualPacket({...request,comments:[{body:huge}]},timeline,
    {...context,pack:huge,taste:huge,pictures:[{id:huge}]});
  for (const file of ["request.json","pack/instructions/README.md","taste.md","illustrations.md"])
    assert.ok(text.includes(file));
  assert.doesNotMatch(text,/oversized/);
});

test("a revision without a pack or timed words keeps the fallback and original request",async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),"visual-context-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(path.join(dir,"guide"));
  await writeFile(path.join(dir,"guide/visual-contract.md"),"contract");
  await writeFile(path.join(dir,"request.json"),JSON.stringify(request));
  await writeVisualContext(dir,{});
  const text=await readFile(path.join(dir,"visual-context.md"),"utf8");
  assert.match(text,/fallback/);
  assert.match(text,/Нет иллюстраций/);
  assert.equal(await readFile(path.join(dir,"request.json"),"utf8"),JSON.stringify(request));
});
