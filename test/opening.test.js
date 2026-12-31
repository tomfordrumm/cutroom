import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { checkDirection, ensureDirection, SCENES_FORMAT } from "../src/direction.js";
import { chooseOpening, openingMarkdown } from "../src/opening.js";

const timeline = { duration:10, segments:[
  { programStart:0, programEnd:2, sourceStart:11, sourceEnd:13 },
  { programStart:2, programEnd:10, sourceStart:22, sourceEnd:30 },
], words:[
  { start:0, end:1, text:"Где заказ?" },
  { start:2, end:3, text:"Открываю архив." },
  { start:4, end:5, text:"Вот квитанция." },
  { start:6, end:8, text:"Вместо этого — финал" },
] };
const demo = { id:"order", start:11, end:26, frame:"graphic", purpose:"demonstration", text:[],
  question:"Где заказ?", idea:"Чек в архиве", show:"Заказчик нашёл квитанцию", adds:"Виден номер заказа",
  role:"покупатель", before:"Список пуст", action:"Открывает архив", result:"Видит чек №7",
  actionAt:22.3, source:"Запись экрана", basis:"material" };
const plan = (...scenes) => ({ format:SCENES_FORMAT, scenes });
const request = { output:{ scenesFormat:SCENES_FORMAT }, agent:"codex" };
const select = (patch, style, motion) => chooseOpening(plan(demo), timeline, { ...request, ...patch }, style, motion);

test("three comparable paper edits use the same kept six seconds and no later speech", () => {
  const board = select();
  assert.equal(board.selected, "detail");
  assert.deepEqual(board.source, [{start:11,end:13},{start:22,end:26}]);
  assert.deepEqual(board.beats.map(b => [b.start,b.end]), [[0,2],[2,4],[4,6]]);
  const shots = Object.fromEntries(board.candidates.map(c => [c.id,c.shots]));
  assert.match(shots.author[0], /лицо|Лицо/);
  assert.match(shots.detail[1], /Открывает архив/);
  assert.match(shots.contrast[0], /слева.*Список пуст/);
  assert.match(shots.contrast[2], /Видит чек №7/);
  for (const i of [0,1,2]) assert.equal(new Set(Object.values(shots).map(row => row[i])).size, 3);
  assert.doesNotMatch(JSON.stringify(board), /финал/);
  assert.deepEqual(board, select());
});

test("content, early reference observations and user preference each change the winner", () => {
  const style = { composition:"Две половины экрана", moves:[{from:8,motion:"говорящая голова"}] };
  const motion = { cuts:[1,3,7,9] };
  assert.equal(select({}, style, motion).selected, "detail");
  const board = select({reference:{}}, style, motion);
  assert.equal(board.selected, "contrast");
  assert.deepEqual(board.reference, ["сравнение", "возможных стыков 2"]);
  assert.equal(select({reference:{}, brief:"Вступление: автор"}, style, motion).selected, "author");
  assert.equal(select({brief:"opening=author",comments:[{body:"Вступление: деталь"},{at:{programSeconds:7}, body:"opening: contrast"}]}).selected, "detail");
  assert.equal(select({brief:"opening: author",comments:[{body:"Вступление: авто"}]}).selected, "detail");
  assert.equal(chooseOpening(plan({...demo, idea:"Было пусто, стало два чека"}), timeline).selected, "contrast");
  assert.equal(select({brief:"В финале без графики"}).selected,"detail");
  assert.equal(select({reference:{}}, null, {actions:[{from:1,to:2,hold:0.3}]}).candidates[0].scores.reference,1);
});

test("the live lead hands off to the next demonstration on the actual cut", () => {
  const hook = { id:"h", start:11, end:13, purpose:"hook", frame:"author", question:"Где заказ?", idea:"Неожиданная находка" };
  const board = chooseOpening(plan(hook,{...demo,start:22}),timeline);
  assert.equal(board.selected,"author");
  assert.deepEqual(board.beats.map(b => b.scene),["h","order","order"]);
  assert.match(board.candidates[0].shots[1],/Открывает архив/);
  assert.match(board.candidates[0].shots[2],/Видит чек №7/);
});

test("hard limits outrank preference, short cuts do not stretch and long demonstrations do not spoil the ending", () => {
  const brief = "Вступление: контраст";
  const board = select({brief:brief+"\nТолько живой кадр, без графики."});
  assert.equal(board.selected, "author");
  assert.ok(board.candidates.find(c => c.id === "contrast").blocked.length);
  const short = chooseOpening(plan({...demo,end:13,actionAt:12}), { ...timeline, segments:timeline.segments.slice(0,1) }, {brief});
  assert.equal(short.duration, 2);
  assert.equal(short.beats.at(-1).end, 2);
  assert.equal(short.selected,"detail");
  const late = chooseOpening(plan({...demo,end:30,actionAt:28}), timeline, {brief});
  assert.doesNotMatch(JSON.stringify(late), /Видит чек №7/);
  assert.equal(late.selected,"detail");
  const reading = chooseOpening(plan({...demo,reading:"message"}),timeline,{brief});
  assert.equal(reading.selected,"detail");
});

test("a reveal inside the opening cannot leak into earlier panels or cue text", () => {
  const intrigue = { id:"s1",start:11,end:24,purpose:"intrigue",frame:"author",idea:"Заказ в архиве",question:"Где заказ?",
    secret:["архив","в архиве"],revealAt:24 };
  const reveal = { id:"s2",start:24,end:26,purpose:"reveal",frame:"graphic",idea:"В архиве",answer:"Архив",question:"Где заказ?" };
  const board = chooseOpening(plan(reveal,intrigue), timeline, {brief:"Вступление: контраст"});
  assert.equal(board.selected,"author");
  assert.deepEqual(board.beats.map(b => b.scene),["s1","s1","s2"]);
  assert.doesNotMatch(JSON.stringify(board.beats.slice(0,2)), /архив/i);
  for (const candidate of board.candidates) assert.doesNotMatch(candidate.shots.slice(0,2).join(" "),/архив/i);
  assert.match(board.candidates.find(c => c.id === "detail").shots[2], /Архив/);
});

test("the Markdown comparison quotes untrusted data and contains no reference content", () => {
  const board = chooseOpening(plan({...demo,question:"[x](url) | <img>"}), timeline, {reference:{}}, {composition:"ведущий, чужой слоган"});
  const md = openingMarkdown(board);
  assert.doesNotMatch(md,/\[x\]|<img>|чужой слоган/);
  assert.match(md,/&#124;/);
  for (const line of md.split("\n").filter(l => l.startsWith("|"))) assert.equal(line.split("|").length, 6);
});

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "opening-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const save = (name, value) => writeFile(path.join(dir,name), JSON.stringify(value));
  const read = async name => readFile(path.join(dir,name), "utf8");
  await save("timeline.json",timeline);
  await save("scenes.json",plan(demo));
  return { dir,save,read };
}

test("actual scenes CLI generates cheap boards before graphics, worker enforces the choice on fresh files", async t => {
  const { dir,save,read } = await fixture(t);
  await save("request.json",{...request,reference:{duration:6}});
  await mkdir(path.join(dir,"reference"));
  await save("reference/motion.json",{cuts:[1,2]});
  await save("reference-style.json",{composition:"Сравнение рядом"});
  const result = spawnSync(process.execPath,[fileURLToPath(new URL("../src/cli.js", import.meta.url)), "scenes", "check"], {
    cwd:dir, encoding:"utf8", env:{...process.env,CUTROOM_MANAGED_REVIEW:"1"},
  });
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Вступление.*contrast.*opening.md/);
  assert.equal(JSON.parse(await read("opening.json")).selected,"contrast");
  assert.match(await read("opening.md"),/Смена состояния/);
  assert.deepEqual(JSON.parse(await read("scenes.json")),plan(demo));
  assert.deepEqual((await readdir(dir)).sort(),["opening.json","opening.md","reference","reference-style.json","request.json","scenes.json","timeline.json"]);
  await save("scenes.json",plan({...demo,device:"thing",overlays:["panel"]}));
  await save("opening.json",{selected:"detail"});
  await assert.rejects(ensureDirection(dir),/contrast\/process/);
  await save("scenes.json",plan({...demo,device:"contrast",overlays:["panel"]}));
  await ensureDirection(dir);
  await save("request.json",{...request,brief:"Вступление: автор"});
  await assert.rejects(ensureDirection(dir),/frame=author/);
  await save("scenes.json",plan({...demo,frame:"author",actionAt:undefined}));
  await ensureDirection(dir);
  assert.equal(JSON.parse(await read("opening.json")).selected,"author");
});

test("no boards for invalid plans, legacy edits, revisions or detector-only cuts", async t => {
  const {dir,save} = await fixture(t);
  for (const r of [{}, {...request,agent:"none"}, {...request,previousVersion:{number:1,scenesFormat:SCENES_FORMAT}},
    {output:{plan:"visual.json"},previousVersion:{mode:"visual"}}]) {
    await save("request.json",r);
    await ensureDirection(dir);
    assert.equal((await checkDirection(dir)).opening,undefined);
  }
  await save("request.json",request);
  assert.ok((await checkDirection(dir,plan())).problems.length);
  assert.match((await checkDirection(dir,plan({...demo,start:27,end:29,actionAt:28}))).problems.join(), /начало склейки/);
  assert.equal((await readdir(dir)).some(name => name.startsWith("opening.")),false);
});
