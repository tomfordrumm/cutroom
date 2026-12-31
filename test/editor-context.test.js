import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { editorPrompt } from "../src/editor-context.js";
import { stageUsage } from "../src/stage-usage.js";

const prompt = "Выполни задачу из request.json. Проверь графику.\nСверь reference-style.json.";
const layers = Array.from({length: 16}, (_, i) => ({
  id: "s" + i, type: "pack", component: "WordShift", start: i * 3, end: i * 3 + 2,
  props: { line: "Сроки меняются", before: "месяц", after: "неделя", at: 1 },
}));
const request = {
  brief: "Сохрани все расчёты", comments: [{body:"Поменяй одну надпись", at:{sourceSeconds:6}}],
  previousVersion: {number: 1, reply:"Ответ", decisions:{keep:[]}, overrides:[],
    graphics:{look:"paper", audio:[], captions:{enabled:true}, overlays:layers}},
  reference:{sheet:"reference/sheet.jpg"}, assets:[], output:{graphics:"graphics.json"},
};

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "edit-packet-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const save = (name, value) => writeFile(path.join(dir,name), JSON.stringify(value, null, 2));
  const read = async name => JSON.parse(await readFile(path.join(dir,name), "utf8"));
  await save("request.json", request);
  await save("graphics.json", request.previousVersion.graphics);
  return {dir, save, read};
}

test("only identical overlays become pointers, reconstructing the full request including author instructions", async t => {
  const {dir, read} = await fixture(t);
  const updated = await editorPrompt(dir, prompt);
  assert.match(updated, /из request-brief.json.*Проверь графику/);
  assert.ok(updated.includes("Сверь reference-style.json."));
  const brief = await read("request-brief.json");
  const {overlayIndex, overlaysFile, ...globals} = brief.previousVersion.graphics;
  assert.deepEqual(overlayIndex, layers.map(({props,...o}) => o));
  assert.equal(overlaysFile,"graphics.json");
  assert.ok(!("overlays" in globals));
  brief.previousVersion.graphics = {...globals, overlays:(await read(overlaysFile)).overlays};
  assert.deepEqual(brief, request);
  assert.deepEqual(await read("request.json"), request);
  assert.equal(await editorPrompt(dir, prompt), prompt); // never overwrite an existing index
});

test("first edit still uses the complete request and retains reference instructions", async t => {
  const {dir, save} = await fixture(t);
  await save("request.json", {...request, previousVersion:null});
  const updated = await editorPrompt(dir, prompt);
  assert.ok(updated.startsWith(prompt));
  assert.match(updated, /дочитай пропущенную часть/);
  await assert.rejects(readFile(path.join(dir,"request-brief.json")), {code:"ENOENT"});
});

test("incomplete, changed, linked or small versions and targeted corrections keep their original path", async t => {
  const {dir, save} = await fixture(t);
  const targeted = "Исправь только слой s1.";
  assert.equal(await editorPrompt(dir, targeted), targeted);
  const changed = structuredClone(layers);
  changed[0].props.after = "завтра";
  await save("graphics.json", {overlays:changed});
  assert.equal(await editorPrompt(dir, prompt), prompt);
  await rm(path.join(dir,"graphics.json"));
  assert.equal(await editorPrompt(dir, prompt), prompt);
  await save("other.json", request.previousVersion.graphics);
  await symlink("other.json",path.join(dir,"graphics.json"));
  assert.equal(await editorPrompt(dir, prompt), prompt);
  await save("request.json", {previousVersion:{graphics:{overlays:[]}}});
  assert.equal(await editorPrompt(dir, prompt), prompt);
  await save("request.json", {previousVersion:{...request.previousVersion,mode:"visual"}});
  assert.equal(await editorPrompt(dir, prompt), prompt);
  await assert.rejects(readFile(path.join(dir,"request-brief.json")), {code:"ENOENT"});
});

test("full editor receives a compact path, resumed and isolated agents keep the exact original prompt", async t => {
  const {dir, read} = await fixture(t);
  const oldPath = process.env.PATH, oldData = process.env.CUTROOM_DATA;
  process.env.CUTROOM_DATA = dir;
  process.env.PATH = dir;
  t.after(() => {
    process.env.PATH = oldPath;
    if (oldData == null) delete process.env.CUTROOM_DATA;
    else process.env.CUTROOM_DATA = oldData;
  });
  const {runAgent} = await import("../src/agent.js");
  // Only test-local executables are reachable. No installed CLI or network.
  for (const cli of ["codex","claude"]) {
    await writeFile(path.join(dir,cli), "#!"+process.execPath+"\nrequire('node:fs').writeFileSync('args.json',JSON.stringify(process.argv.slice(2)))\n", {mode:0o755});
  }
  async function run(cli, options) {
    const result = await runAgent(cli, {prompt,cwd:dir,logPath:path.join(dir,"agent.log"),managedReview:true,...options});
    assert.equal(result.exitCode,0);
    return read("args.json");
  }
  assert.ok((await run("claude",{resume:"session"})).includes(prompt));
  assert.ok((await run("codex",{reviewOnly:true})).includes(prompt));
  assert.ok((await run("codex",{managedReview:false})).includes(prompt));
  for (const cli of ["codex","claude"]) {
    const args = await run(cli,{});
    assert.match(args.join(" "),/request-brief.json/);
    assert.doesNotMatch(args.join(" "),/Сохрани все расчёты|Сроки меняются/);
    await rm(path.join(dir,"request-brief.json"));
  }
  // Split a multibyte word between chunks and omit the final newline.
  await writeFile(path.join(dir,"codex"), "#!"+process.execPath+"\n"+`
    const bytes=Buffer.from(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Ж".repeat(90000)}}));
    const split=bytes.indexOf("Ж")+1;
    process.stdout.write(bytes.subarray(0,split));
    setTimeout(()=>process.stdout.write(Buffer.concat([bytes.subarray(split),Buffer.from('\\n{"type":"turn.completed","usage":{"output_tokens":5}}')])),20);
  `);
  const result = await runAgent("codex",{cwd:dir,prompt:"review",reviewOnly:true,logPath:path.join(dir,"split.log")});
  assert.equal(result.usage.outputTokens,5);
  assert.equal(result.decision.length,90000);
  assert.ok(result.decision === "Ж".repeat(90000));
});

test("usage ignores large tool outputs while preserving late type keys, phases, cost and turn totals", async t => {
  const {dir} = await fixture(t);
  const file = path.join(dir,"agent.log");
  const payload = "данные".repeat(24000);
  await writeFile(file, [
    "=== now claude ===",
    JSON.stringify({type:"user",message:{content:[{type:"tool_result",content:payload}]}}),
    JSON.stringify({message:{id:"a",usage:{input_tokens:7},content:[{type:"tool_use",name:"Write"}]},type:"assistant"}),
    JSON.stringify({type:"result",total_cost_usd:0.1,usage:{input_tokens:7,output_tokens:2}}),
    "=== later codex ===",
    JSON.stringify({type:"item.completed",item:{type:"command_execution",aggregated_output:payload}}),
    JSON.stringify({usage:{input_tokens:20,cached_input_tokens:15,output_tokens:4},type:"turn.completed"}),
  ].join("\n"));
  const [a,b] = await stageUsage(file);
  assert.equal(a.phases.edit.input,7);
  assert.equal(a.total.costUsd,0.1);
  assert.deepEqual(b.phases.turn,{calls:1,cacheRead:15,cacheWrite:0,input:5});
  assert.equal(b.total.outputTokens,4);
});
