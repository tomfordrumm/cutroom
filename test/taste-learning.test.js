import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmp = await mkdtemp(path.join(os.tmpdir(), "cutroom-taste-"));
process.env.CUTROOM_DATA = tmp;
const { addMessage, db, updateVideo } = await import("../src/db.js");
const { videoDir, versionName } = await import("../src/config.js");
const { learnedTaste } = await import("../src/taste-learning.js");

after(async () => { db.close(); await rm(tmp, { recursive: true, force: true }); });
beforeEach(() => db.exec("DELETE FROM videos"));

const media = { width: 1080, height: 1920 };
const pack = { id: "studio", version: "1.0.0", components: ["InboxCard"] };
const context = { video: { id: 700, title: "Как отправить письмо" }, media, pack };
const secret = "PRIVATE-открой_файл";
const send = { id: secret, type: "workflow", start: 0, end: 5,
  props: { step: "send", title: secret, body: secret, text: secret, button: "OK" } };
const plan = { id: secret, start: 0, end: 5, purpose: "demonstration", device: "thing", frame: "graphic",
  overlays: [secret], actionAt: 3, idea: secret };

function add(n = 1, stage = "accepted") {
  return db.prepare(`INSERT INTO videos (title,stage,latest_version,accepted_version,created_at,updated_at)
    VALUES (?,?,?,?,'now','now')`).run(secret, stage, n, n).lastInsertRowid;
}

async function fixture(id, { n = 1, overlays = [send], scenes = [], status = "pass", checks, keeps, style = "tech" } = {}) {
  const dir = path.join(videoDir(id), "versions", versionName(n));
  await mkdir(dir, { recursive: true });
  const files = {
    "edit": { format: "cutroom-edit-v1", version: n, source: { ...media, durationSeconds: 30,
      frameRate: { numerator: 30, denominator: 1 } }, cut: { keeps: keeps ?? [{ startFrame: 0, endFrame: 900 }] },
      scenes: { count: scenes.length, problems: [] }, pack },
    "build": { preview: { graphics: true }, layoutReview: { status }, fullChecks: checks },
    "graphics": { format: "cutroom-graphics-v1", workflowStyle: style, overlays },
    "scenes": { format: "cutroom-scenes-v3", scenes },
  };
  for (const [name, data] of Object.entries(files)) await writeFile(path.join(dir, name + ".json"), JSON.stringify(data));
  return dir;
}

test("only accepted revision is used, including earlier choices, reopen and deletion", async () => {
  const id = add(2, "review");
  await fixture(id);
  await fixture(id, { n: 2, style: "editorial" });
  assert.equal(await learnedTaste(context), "");
  updateVideo(id, { stage: "accepted", accepted_version: 1 });
  assert.match(await learnedTaste(context), /send · tech/);
  updateVideo(id, { accepted_version: 2 });
  assert.match(await learnedTaste(context), /send · editorial/);
  assert.equal(await learnedTaste({ ...context, video: { ...context.video, id } }), "");
  updateVideo(id, { stage: "review", accepted_version: null });
  assert.equal(await learnedTaste(context), "");
  updateVideo(id, { stage: "accepted", accepted_version: 2 });
  db.prepare("DELETE FROM videos WHERE id=?").run(id);
  assert.equal(await learnedTaste(context), "");
});

test("discard warnings, final defects, bad paths, oversized data and malformed JSON per project", async () => {
  for (const status of ["fail", "warn", "error"]) await fixture(add(), { status });
  await fixture(add(), { checks: [{ defects: [secret] }] });
  await fixture(add(), { checks: [{ problems: [secret] }] });
  const broken = await fixture(add());
  await writeFile(path.join(broken, "build.json"), "{");
  const huge = await fixture(add());
  await writeFile(path.join(huge, "graphics.json"), " ".repeat(512 * 1024) + "{}");
  const alias = await fixture(add());
  const file = path.join(alias, "graphics.json");
  await writeFile(path.join(tmp, "alias.json"), JSON.stringify({ format: "cutroom-graphics-v1", overlays: [send] }));
  await rm(file);
  await symlink(path.join(tmp, "alias.json"), file);
  assert.equal(await learnedTaste(context), "");
  await fixture(add(), { checks: [{ defects: ["resolved"] }, { defects: [], problems: [] }] });
  assert.match(await learnedTaste(context), /workflow · send/);
});

test("match task, aspect ratio and pack, including installed component names", async () => {
  await fixture(add(), { scenes: [plan], overlays: [{ ...send, type: "pack", component: "InboxCard" }] });
  const query = { ...context, video: { id: 700 }, packet: { units: [{ text: "Сейчас покажу на экране" }] } };
  assert.match(await learnedTaste(query), /pack InboxCard/);
  assert.doesNotMatch(await learnedTaste({ ...query, pack: { ...pack, components: [] } }), /InboxCard/);
  assert.equal(await learnedTaste({ ...query, pack: { ...pack, version: "2.0.0" } }), "");
  assert.equal(await learnedTaste({ ...query, pack: null }), "");
  assert.equal(await learnedTaste({ ...query, media: { width: 1920, height: 1080 } }), "");
  assert.equal(await learnedTaste({ ...context, video: { id: 700, title: "Кормление птиц" } }), "");
});

test("never quote old content, code, names from custom graphics, invalid enum values or user messages", async () => {
  const id = add();
  await fixture(id, { scenes: [plan, { ...plan, id: "second", purpose: secret, device: secret, overlays: ["second"] }],
    overlays: [{ ...send, type: "custom", component: secret }, { ...send, id: "second", props: { ...send.props, workflowStyle: secret } },
      { ...send, id: "third", props: { step: "compose", rows: [[{ text: secret, kind: secret }]] } }] });
  addMessage(id, "user", secret, 1);
  const result = await learnedTaste({ ...context, comments: [{ body: "Покажи пример" }] });
  assert.match(result, /demonstration · thing · graphic/);
  assert.doesNotMatch(result, /PRIVATE|открой|custom|workflow/);
});

test("learn final timing after an anchored revision using program time, no attribution for unpinned comments", async () => {
  const id = add(2);
  await fixture(id);
  await fixture(id, { n: 2, keeps: [{ startFrame: 0, endFrame: 30 }, { startFrame: 60, endFrame: 900 }] });
  addMessage(id, "user", secret, 2);
  addMessage(id, "user", secret, 2, { refVersion: 1, sourceSeconds: 5 });
  assert.doesNotMatch(await learnedTaste(context), /замечания/);
  addMessage(id, "user", secret, 2, { refVersion: 1, sourceSeconds: 1 });
  const result = await learnedTaste(context);
  assert.match(result, /4 с, было 5 с до замечания/);
  assert.doesNotMatch(result, /PRIVATE/);
});

test("use one vote per video, three distinct tasks max, user brief before transcript", async () => {
  const overlays = [send, ...["reply", "open", "brief", "save", "filter", "document", "connect"].map((step, i) => ({
    ...send, id: String(i), props: { ...send.props, step, items: ["1", "2"] } }))];
  for (let i = 0; i < 25; ++i) await fixture(add(), { overlays: [...overlays, { ...send, id: "repeat" }] });
  const result = await learnedTaste({ ...context, video: { id: 700, brief: "Фильтр" },
    packet: { units: [{ text: "Отправить письмо, ответ, открыть файл, подключить, сохранить бриф" }] } });
  assert.match(result.split("\n- ")[1], /filter/);
  assert.match(result, /роликов с приёмом 24/);
  assert.equal(result.split("\n- ").length, 4);
  assert.ok(result.length <= 900);
  assert.doesNotMatch(result, /PRIVATE/);
});

test("reuse compose row geometry, emphasis and action timing without payload", async () => {
  await fixture(add(), { scenes: [plan], overlays: [
    { ...send, props: { step: "compose", rows: [[{ text: secret }], [{ kind: "answer", mark: "ring", text: secret }]] } },
  ] });
  const result = await learnedTaste({ ...context, comments: [{ body: "Демонстрация" }] });
  assert.match(result, /compose · tech · text → answer\+ring — 5 с, действие на 60%/);
  assert.doesNotMatch(result, /PRIVATE|undefined/);
});

test("ignore malformed optional properties even when the workflow validator ignores them", async () => {
  await fixture(add(), { overlays: [{ ...send, props: { ...send.props, items: { length: secret } } }] });
  const result = await learnedTaste(context);
  assert.match(result, /workflow · send/);
  assert.doesNotMatch(result, /PRIVATE/);
});

test("several matched workflow steps can share a purpose without a redundant scene fallback", async () => {
  const reply = { ...send, id: "reply", props: { ...send.props, step: "reply" } };
  await fixture(add(), { overlays: [send, reply], scenes: [plan, { ...plan, id: "second", overlays: ["reply"] }] });
  const result = await learnedTaste({ ...context, comments: [{ body: "Демонстрация" }] });
  assert.match(result, /workflow · send/);
  assert.match(result, /workflow · reply/);
  assert.doesNotMatch(result, /thing · graphic/);
});

test("ready templates are fresh, hollow and withdrawn with the approved edit", async () => {
  const { learnedLibrary } = await import("../src/taste-learning.js");
  const id = add();
  await fixture(id, { overlays:[{...send,props:{...send.props, extra:secret, file:"private.mov"}}] });
  const result = await learnedLibrary(context);
  assert.equal(result.templates.length, 1);
  assert.deepEqual(result.templates[0].overlay, {type:"workflow",props:{
    step:"send", workflowStyle:"tech", title:"{title}", body:"{body}", text:"{text}", button:"{button}"
  }});
  assert.doesNotMatch(JSON.stringify(result.templates), /private|PRIVATE|\.mov|extra/);
  updateVideo(id,{stage:"review",accepted_version:null});
  assert.deepEqual(await learnedLibrary(context),{text:"",templates:[]});
});

test("only permitted structural fields of all eight workflow actions survive", async () => {
  const { componentRecipe } = await import("../src/component-recipes.js");
  const { workflowProblems } = await import("../src/workflow.js");
  for (const step of ["brief","connect","filter","save","open","document","reply","send"]) {
    const source={step,workflowStyle:"realistic",title:"secret",items:["one","two"],body:"secret",text:"secret",button:"secret",
      ...(step==="brief"?{exclude:1,portrait:true}:{}),
      ...(step==="filter"?{names:["Ann","John"],sources:["abc","def"]}:{})};
    const result = componentRecipe(source);
    assert.ok(result,step);
    assert.deepEqual(workflowProblems(result.props,{}),[]);
    assert.doesNotMatch(JSON.stringify(result),/secret|Ann|John|abc|def|one|two/);
    if(step==="brief") assert.equal(result.props.exclude,1);
    if(step==="filter") assert.deepEqual(result.props.sources,["{source1}","{source2}"]);
  }
  assert.equal(componentRecipe({step:"bad"}),null);
});

test("do not render an unfinished recipe", async () => {
  const { validateGraphics } = await import("../src/graphics.js");
  await fixture(add());
  const { learnedLibrary } = await import("../src/taste-learning.js");
  const { templates } = await learnedLibrary(context);
  const overlay = {...templates[0].overlay, start:1, end:5};
  const raw={format:"cutroom-graphics-v1",overlays:[overlay]};
  assert.throws(() => validateGraphics(raw,{duration:10}), /recipes.json/);
  Object.assign(overlay.props,{title:"Смета",body:"Когда будет цена?",text:"Отправлю до шести.",button:"Отправить"});
  assert.doesNotThrow(() => validateGraphics(raw,{duration:10}));
});

test("older compatible packs contribute medians per film, never old content or templates", async () => {
  const { learnedLibrary } = await import("../src/taste-learning.js");
  const query = { ...context, pack: {...pack,version:"1.2.0"}, video:{id:700,title:"Покажи пример, хук"} };
  for (const [status,durations] of [["pass",[1,2,6]],["pass",[4]],["warn",[8]]]) {
    const scenes=durations.map((d,i)=>({id:i,device:"example",start:0,end:d,overlays:[secret],carry:secret}));
    const dir=await fixture(add(),{status,scenes,overlays:[send,{type:"title",start:0,end:1.75,props:{text:secret}}]});
    await writeFile(path.join(dir,"scenes.json"),JSON.stringify({format:"cutroom-scenes-v2",scenes}));
  }
  const {text,templates}=await learnedLibrary(query);
  assert.match(text,/пример — медиана 3 с, роликов с приёмом 2/);
  assert.match(text,/вводный титр — медиана 1.8 с/);
  assert.doesNotMatch(text,/PRIVATE|tech|workflow/);
  assert.deepEqual(templates,[]);
  for (const patch of [{id:"other"},{version:"2.0.0"},{version:"0.1.0"},{version:"1.1.dev"}])
    assert.equal(await learnedTaste({...query,pack:{...query.pack,...patch}}),"");
});

test("standard kit hint requires recurring accepted usages, a relevant task and compatible versions", async () => {
  const { learnedLibrary } = await import("../src/taste-learning.js");
  const query = { ...context, pack: {...pack,version:"1.2.0"}, video:{id:700,title:"Покажи интерфейс и клик"} };
  const ids = [];
  for (const status of ["pass","pass","warn"]) {
    const id = add();
    ids.push(id);
    const overlay = {id:"custom",type:"custom",component:"OldPrivate",start:0,end:4};
    const dir = await fixture(id,{status,scenes:[plan],overlays:[overlay,{...overlay,id:"copy"}]});
    await writeFile(path.join(dir,"scenes.json"),JSON.stringify({format:"cutroom-scenes-v2",scenes:[{...plan,overlays:["custom"]}]}));
    await mkdir(path.join(dir,"custom"));
    await writeFile(path.join(dir,"custom","OldPrivate.tsx"),
      'import { Icon as Badge, Button, Cursor } from "cutroom"; const sample = <><Cursor x={9876} y={123}/><Badge name="private"/><Button label="private"/></>;');
  }
  const {text,templates} = await learnedLibrary(query);
  assert.match(text,/Cursor\(x, y, press\?\) ×2, Icon\(name, size\?\) ×2, Button\(label, press\?\) ×2/);
  assert.match(text,/медиана/);
  assert.equal(text.match(/Из cutroom/g).length,1);
  assert.ok(text.length<=900);
  assert.doesNotMatch(text,/private|Badge|9876/i);
  assert.deepEqual(templates,[]);
  assert.doesNotMatch(await learnedTaste({...query,video:{id:700,title:"Бриф"}}),/Из cutroom/);
  assert.equal(await learnedTaste({...query,pack:{...pack,version:"2.0.0"}}),"");
  updateVideo(ids[0],{stage:"review",accepted_version:null});
  assert.doesNotMatch(await learnedTaste(query),/Из cutroom/);
});

test("broad interface intent does not import unrelated hooks or calls to action", async () => {
  await fixture(add(), {scenes:[{...plan,purpose:"cta"}],overlays:[{...send,type:"custom",component:"Card"}]});
  const query = title => learnedTaste({...context,video:{id:700,title}});
  assert.equal(await query("Покажи интерфейс"), "");
  assert.match(await query("Призыв к подписке"), /cta · thing/);
});
