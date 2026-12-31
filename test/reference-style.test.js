import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildReviewPacket, sourceFingerprint } from "@openroughcut/core/agent-review.js";
import { checkReferenceStyle, prepareReferenceInput } from "../src/reference-style.js";

const root = await mkdtemp(path.join(tmpdir(), "cutroom-style-"));
process.env.CUTROOM_DATA = process.env.HOME = root;
process.env.CUTROOM_WHISPER_MODEL = "small";
const { changeReference } = await import("../src/reference.js");
const { db, now, enqueueJob, getJob, setSetting } = await import("../src/db.js");
const { runEditJob, analysisSettings, LimitPause } = await import("../src/edit-job.js");
after(async () => { db.close(); await rm(root, {recursive:true, force:true}); });
const read = file => readFile(file, "utf8");
const write = (file, value) => writeFile(file, JSON.stringify(value));
const style = {pace:"один такт", composition:"два плана", transitions:"резкая смена", typography:"крупное слово",
  moves:[{from:0,to:0.5,motion:"смена строки",scene:"s",overlay:"word",check:"акцент на глаголе"}]};
const sample = {frames:2, duration:1};
async function fixture(dir, seed = 0) {
  await mkdir(path.join(dir,"reference"), {recursive:true});
  await writeFile(path.join(dir,"reference/sheet.jpg"), Buffer.from([255,216,seed,255,217]));
  await write(path.join(dir,"reference/motion.json"), {duration:1, frames:[{t:0,change:0},{t:0.5,change:0.2}],cuts:[0.5]});
}

test("only identical frozen references carry observations through scoped revisions", async () => {
  const [a,b,c] = ["a","b","c"].map(name => path.join(root,name));
  assert.equal(await prepareReferenceInput(a, null),null);
  await fixture(a); await fixture(b); await fixture(c,1);
  await write(path.join(a,"reference-style.json"),style);
  const input = await prepareReferenceInput(b,sample,{scoped:true,previousDir:a});
  const prior = JSON.parse(await read(path.join(b,input.reference.previous)));
  assert.deepEqual(prior.moves,[{from:0,to:0.5,motion:"смена строки"}]);
  assert.match(input.prompt,/edit=true/);
  assert.doesNotMatch(input.prompt,/gfx still|reference-style.json/);
  assert.equal((await prepareReferenceInput(c,sample,{previousDir:b})).reference.previous,undefined);
  await fixture(c);
  assert.ok((await prepareReferenceInput(c,sample,{previousDir:b})).reference.previous);
});

test("observations must match reference time, scene ownership and the surviving program layer",async () => {
  const dir = await mkdtemp(path.join(root,"match-"));
  await write(path.join(dir,"scenes.json"), {scenes:[{id:"s",start:3,end:6,overlays:["word"]}]});
  const layer = {id:"word",type:"pack",component:"WordShift",start:3,end:6};
  await write(path.join(dir,"graphics.json"),{overlays:[layer]});
  const file = path.join(dir,"reference-style.json");
  await write(file,style);
  const result = await checkReferenceStyle(dir,sample,{placed:{overlays:[{id:"word",start:1,end:4}]}});
  assert.deepEqual(result,{matches:[{scene:"s",overlay:"word",type:"pack",component:"WordShift",start:1,end:4}],problems:[]});
  assert.match((await checkReferenceStyle(dir,sample,{placed:{overlays:[]}})).problems[0],/склейку/);
  for (const patch of [{to:1.2},{scene:"wrong"},{overlay:"other"},{overlay:null},{check:""}]) {
    await write(file,{...style,moves:[{...style.moves[0],...patch}]});
    assert.equal((await checkReferenceStyle(dir,sample)).problems.length,1);
  }
});

test("first edit from intake to both editor processes, frozen retry and absent reference",async t=>{
  // A local executable stops at the model boundary. Never touch the installed CLIs.
  const agentBin = path.join(root,"bin");
  await mkdir(agentBin);
  process.env.PATH = agentBin + path.delimiter + process.env.PATH;
  const fake = `#!/usr/bin/env node
const fs=require("node:fs");
const args=process.argv.slice(2);
const stdin=args.includes("--input-format") ? JSON.parse(fs.readFileSync(0,"utf8")) : null;
fs.writeFileSync("received.json",JSON.stringify({args,stdin}));
console.log(JSON.stringify({type:"error",message:"usage limit",api_error_type:"rate_limit_error"}));`;
  for (const agent of ["codex","claude"]) await writeFile(path.join(agentBin,agent),fake,{mode:0o755});
  const id = Number(db.prepare("INSERT INTO videos (title,brief,stage,created_at,updated_at) VALUES ('Test','','editing',?,?)").run(now(),now()).lastInsertRowid);
  const video = path.join(root,"videos",String(id)), dir = path.join(video,"versions/v001");
  await mkdir(path.join(video,"sources"),{recursive:true});
  const source = path.join(video,"sources/take.mp4");
  await writeFile(source,"recording");
  const fingerprint = await sourceFingerprint(source);
  const settings = analysisSettings();
  const key = fingerprint.sampleSha256.slice(0,16)+"-small-ru-"+createHash("sha256").update(JSON.stringify(settings)).digest("hex").slice(0,8);
  const cache = path.join(video,"analysis",key);
  await mkdir(cache,{recursive:true});
  const media = {duration:3,width:720,height:1280,frameRate:{numerator:30,denominator:1}};
  const packet = buildReviewPacket({inputPath:source,fingerprint,media,transcript:{segments:[]},applied:[],settings});
  for (const [file,value] of Object.entries({media,review:packet,faces:{samples:[]}})) await write(path.join(cache,file+".json"),value);
  const clip = path.join(root,"test.mp4");
  execFileSync("ffmpeg",["-loglevel","error","-f","lavfi","-i","testsrc2=size=128x192:rate=12","-t","3","-c:v","mpeg4",clip]);
  const upload = () => changeReference(id,{name:"untrusted-secret.mp4",stream:createReadStream(clip)},()=>{});
  const uploaded = await upload();
  const job = getJob(enqueueJob(id,"edit"));
  const run = resume => runEditJob({...job,resume:JSON.stringify(resume)},{signal:AbortSignal.timeout(20000)});
  await assert.rejects(run(),/Для монтажа по референсу/);
  await mkdir(path.join(root,".codex"));
  await writeFile(path.join(root,".codex/auth.json"),"{}");
  await mkdir(path.join(root,".claude"));
  await writeFile(path.join(root,".claude/.credentials.json"),"{}");
  const pause = async resume => {
    let saved;
    await assert.rejects(run(resume),error => {saved=error.resume; return error instanceof LimitPause;});
    return {saved,...JSON.parse(await read(path.join(dir,"received.json")))};
  };
  setSetting("agent","codex");
  const codex = await pause();
  const prompt = codex.args.at(-1);
  assert.deepEqual(codex.args.slice(-4,-1),["--image",path.join(dir,"reference/sheet.jpg"),"--"]);
  const request = JSON.parse(await read(path.join(dir,"request.json")));
  assert.equal(request.pack.id,"base");
  assert.deepEqual(request.assets,[]);
  assert.equal(request.previousVersion,null);
  assert.equal(request.output.referenceStyle,"reference-style.json");
  assert.equal(request.reference.frames,uploaded.frames);
  assert.doesNotMatch(prompt+JSON.stringify(request),/untrusted-secret/);
  assert.match(await read(path.join(dir,"AGENTS.md")),/первый монтаж/);
  assert.match(await read(path.join(dir,"CLAUDE.md")),/reference-style.json/);
  const motion = JSON.parse(await read(path.join(dir,request.reference.motion)));
  assert.ok(motion.frames.length > 1);
  assert.ok(prompt.includes(JSON.stringify(motion.frames.map(f=>[f.t,f.change]))));
  assert.ok(prompt.includes("guide/kit.md") && prompt.includes("gfx still"));
  const image = await readFile(path.join(dir,request.reference.sheet));
  await changeReference(id,null);
  assert.deepEqual((await pause(codex.saved)).args,codex.args);
  const resumed = await pause({...codex.saved,sessionId:"session",usage:{outputTokens:20}});
  assert.deepEqual(resumed.args.slice(0,2), ["exec","resume"]);
  assert.ok(!resumed.args.includes("--image"));
  const retry = await pause({...codex.saved,attempt:2,prompt:"Исправь слой."});
  assert.deepEqual(retry.args.slice(-4,-1),codex.args.slice(-4,-1));
  assert.match(retry.args.at(-1),/^Исправь слой\.[\s\S]*reference-style.json/);
  assert.doesNotMatch(retry.args.at(-1),/gfx still/);
  const plain = await pause();
  assert.ok(!plain.args.includes("--image"));
  assert.doesNotMatch(plain.args.at(-1)+await read(path.join(dir,"request.json")),/reference/);
  await upload();
  setSetting("agent","claude");
  const claude = await pause();
  assert.equal(claude.args[claude.args.indexOf("--input-format")+1],"stream-json");
  assert.ok(!claude.args.includes(prompt));
  const [picture,task] = claude.stdin.message.content;
  assert.equal(picture.source.media_type,"image/jpeg");
  assert.deepEqual(Buffer.from(picture.source.data,"base64"),image);
  assert.equal(task.text,prompt);
  t.diagnostic("base, no history · "+motion.frames.length+" frames · "+image.length+" JPEG bytes · "+prompt.length+" chars");
});
