import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { reviewDirection, SCENES_FORMAT } from "../src/direction.js";
import { reviewScenes, critiqueProblems } from "../src/scenes.js";

const plan = (...scenes) => ({ format: SCENES_FORMAT, scenes });
const timeline = { segments: [
  { sourceStart: 0, sourceEnd: 4, programStart: 0, programEnd: 4 },
  { sourceStart: 8, sourceEnd: 12, programStart: 4, programEnd: 8 },
] };
const live = { id: "h", start: 0, end: 2, purpose: "hook", question: "Где заказ?",
  idea: "Неожиданная находка", frame: "author", show: "Автор смотрит в камеру", adds: "Видно удивление", text: [] };
const demo = { ...live, id: "d", start: 2, end: 4, purpose: "demonstration", frame: "graphic",
  role: "заказчик", before: "пустой список", action: "открывает архив", result: "видит чек",
  basis: "material", source: "запись 2–4" };
const review = (scenes, overlays = []) => reviewScenes({ graphics: { overlays }, scenes, speech: [], timeline });
const errors = (s) => reviewDirection(plan(s), timeline).problems.join(" ");

test("v3 plans are checked before components exist, then bindings are mandatory", () => {
  assert.deepEqual(reviewDirection(plan(live, demo), timeline).problems, []);
  const { problems } = review(plan(live, demo));
  assert.match(problems.join(" "), /overlays/);
  assert.match(problems.join(" "), /device/);
  const card = { type: "custom", id: "c", start: 2, end: 4, props: {} };
  const full = { ...demo, overlays: ["c"], device: "thing" };
  assert.deepEqual(review(plan(live, full), [card]).problems, []);
  assert.match(review(plan(live, { ...full, action: "" }), [card]).problems.join(" "), /action/);
});

test("author beats do not require graphics, dummy overlays or text", () => {
  assert.deepEqual(review(plan(live)).problems, []);
  assert.equal(review(plan(live)).scenes[0].purpose, "hook");
  assert.match(errors({ ...live, overlays: ["dummy"] }), /чистый план/);
  assert.match(errors({ ...live, text: ["метка"] }), /чистый план/);
  assert.match(errors({ ...live, purpose: "foo" }), /purpose/);
  assert.match(errors({ ...live, question: " " }), /question/);
  assert.match(errors({ ...live, start: 4, end: 8 }), /вырезана/);
  assert.match(reviewDirection(plan(live, live)).problems.join(" "), /уникальный/);
});

test("every purpose has its own check, with a specific source for evidence", () => {
  for (const [purpose, field] of Object.entries({ evidence: "quote", reaction: "emotion", explanation: "cause", reveal: "answer", cta: "target", intrigue: "secret" })) {
    assert.match(errors({ ...live, purpose }), new RegExp(field));
  }
  assert.match(errors({ ...demo, source: "" }), /source/);
  assert.match(errors({ ...demo, result: demo.action }), /перемену/);
  const proof = { ...demo, purpose: "evidence", quote: "Чек №1" };
  assert.match(errors({ ...proof, basis: "example" }), /не доказывает/);
  assert.equal(errors(proof), "");
  assert.equal(reviewDirection(plan({ ...demo, result: "галочка" })).warnings.length, 1);
  assert.equal(reviewDirection(plan({ ...demo, text: ["1 2 3 4 5 6 7 8 9 10 11"] })).warnings.length, 1);
});

test("withhold until the exact source time, including unbound titles, across cuts", () => {
  const hidden = { ...live, purpose: "intrigue", secret: ["Чёрный чек"], revealAt: 8 };
  const answer = { ...live, id: "r", purpose: "reveal", answer: "Чёрный чек", start: 8, end: 10 };
  assert.deepEqual(review(plan(hidden, answer)).problems, []);
  assert.match(errors({ ...hidden, revealAt: 6 }), /revealAt/);
  assert.match(reviewDirection(plan(hidden, { ...demo, text: ["Черный", "чек!"] })).problems.join(" "), /выдаёт/);
  const title = { id: "title", type: "title", start: 1, end: 2, props: { text: "Черный чек" } };
  assert.match(review(plan(hidden, answer), [title]).problems.join(" "), /выдаёт/);
  assert.deepEqual(review(plan(hidden, answer), [{ ...title, start: 8, end: 9 }]).problems, []);
});

test("object, example and cause can all link different beats", () => {
  const story = plan(live, { ...live, id: "b", start: 2, end: 4 }, { ...live, id: "c", start: 8, end: 11 });
  assert.match(review(story).problems.join(" "), /link/);
  for (const link of ["object", "example", "cause"]) assert.deepEqual(review({ ...story, link, thread: "заказ и оплата" }).problems, []);
});

test("CLI checks only the plan and the cut. Review names each v3 scene", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "direction-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  await writeFile(path.join(cwd, "timeline.json"), JSON.stringify(timeline));
  const check = async (value) => {
    await writeFile(path.join(cwd, "scenes.json"), JSON.stringify(value));
    return spawnSync(process.execPath, [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "scenes", "check"], { cwd, encoding: "utf8" });
  };
  const ok = await check(plan(live, demo));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal((await check(demo)).status, 2);
  assert.equal((await check(plan({ ...demo, result: "" }))).status, 2);
  const scenes = review(plan(live, demo)).scenes;
  await writeFile(path.join(cwd, "critique.md"), "- [h] Вопрос открыт.\n- [d]");
  assert.match((await critiqueProblems(cwd, 2, scenes)).join(" "), /\[id\] сцены d/);
  await writeFile(path.join(cwd, "critique.md"), "- [h] Вопрос открыт.\n- [d] Чек виден.");
  assert.deepEqual(await critiqueProblems(cwd, 2, scenes), []);
});

test("new jobs and v3 revisions cannot bypass the plan, legacy versions stay usable", async (t) => {
  const { ensureDirection } = await import("../src/direction.js");
  const dir = await mkdtemp(path.join(tmpdir(), "gate-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const write = (file, data) => writeFile(path.join(dir, file), JSON.stringify(data));
  const output = { scenesFormat: SCENES_FORMAT };
  await write("timeline.json", timeline);
  await ensureDirection(dir);
  await write("request.json", { output });
  await assert.rejects(ensureDirection(dir), /scenes check/);
  await write("scenes.json", { format: "cutroom-scenes-v2", scenes: [] });
  await assert.rejects(ensureDirection(dir), /scenes check/);
  await write("request.json", { output, previousVersion: { scenesFormat: "cutroom-scenes-v2" } });
  await ensureDirection(dir);
  await write("request.json", { output, previousVersion: { scenesFormat: SCENES_FORMAT } });
  await assert.rejects(ensureDirection(dir), /scenes check/);
  await write("scenes.json", plan(live, demo));
  await ensureDirection(dir);
});

test("premature mock graphics are flagged at planning and rejected at binding", () => {
  const draft = plan({ ...demo, device: "phone", overlays: [{ type: "label" }] });
  assert.match(reviewDirection(draft).warnings.join(" "), /массив строк/);
  assert.match(review(draft).problems.join(" "), /device/);
});

test("reading a client post and reply can exceed the label limit, with a timed warning", () => {
  const messages = ["200 заявок в день. Не успеваем отвечать.", "Покажу, как ИИ ответит клиенту и передаст заявку менеджеру."];
  const s = { ...demo, reading: "message", text: messages, device: "thing", overlays: ["post"] };
  const post = { type: "custom", id: "post", start: 2, end: 4, props: {} };
  const report = review(plan(live, s), [post]);
  assert.deepEqual(report.problems, []);
  assert.match(report.warnings.join(" "), /материала за 2.0 с/);
  assert.match(review(plan(live, { ...s, reading: undefined }), [post]).problems.join(" "), /на экране/);
  assert.match(review(plan(live, s), [{ ...post, type: "title" }]).problems.join(" "), /плашки/);
  assert.match(errors({ ...s, purpose: "hook" }), /reading/);
  assert.match(errors({ ...s, reading: "anything" }), /reading/);
  const speech = [{stem:"успева", start:2,end:3}];
  const undeclared = reviewScenes({ graphics: { overlays: [post] }, scenes: plan(live, s), speech, timeline,
    custom: [{ text: "Другая строка", file: "Post.tsx" }] });
  assert.match(undeclared.problems.join(" "), /нет в scenes/);
});

test("actionAt belongs to a kept instant in a graphic demonstration",()=>{
  assert.equal(errors({...demo,actionAt:3}),"");
  for(const actionAt of ["3",2,4,NaN]) assert.match(errors({...demo,actionAt}),/actionAt/);
  for(const actionAt of [4,6]) assert.match(errors({...demo,end:10,actionAt}),/вырезанный/);
  assert.equal(errors({...demo,end:10,actionAt:8}),"");
  assert.match(errors({...live,actionAt:1}),/actionAt/);
});

test("time labels count once in both passes without swallowing genuine extra words", async () => {
  const { readingWords } = await import("../src/direction.js");
  assert.equal(readingWords("Завтра к 15:00"),3);
  assert.equal(readingWords("в 9:05:04 и 19:45"),4);
  assert.equal(readingWords("99:99"),2);
  const props = {step:"send", workflowStyle:"tech", title:"Пример переписки", body:"Когда будет готов заказ?",
    text:"Завтра к 15:00", button:"Отправить"};
  const scene = {...live,frame:"graphic",device:"example",overlays:["a"],text:[props.title,props.body,props.text,props.button]};
  const options = {graphics:{overlays:[{id:"a",type:"workflow",start:0,end:2,props}]},scenes:plan(scene),timeline,speech:[]};
  assert.deepEqual(reviewDirection(options.scenes,timeline).warnings,[]);
  assert.deepEqual(reviewScenes(options).problems,[]);
  scene.text.push("Лишнее");
  assert.match(reviewDirection(options.scenes,timeline).warnings.join(),/11 слов/);
  assert.match(reviewScenes(options).problems.join(),/11 слов/);
});

test("word shifts contribute screen copy, including both states", async () => {
  const {overlayText} = await import("../src/scenes.js");
  for(const type of ["pack","custom"]) assert.deepEqual(overlayText({
    type, component:"WordShift",props:{line:"Ищу",before:"клиента",after:"его пост"}
  }),["Ищу","клиента","его пост"]);
});

test("formatted gauge values count once and separate labels stay separate", async () => {
  const { readingWords } = await import("../src/direction.js");
  assert.equal(readingWords("Токены на план монтажа Было Стало 35\u202f906 25\u202f627 −29%"),9);
  assert.equal(readingWords("1\u00a0000\u00a0000 и 12\u2009345"),3);
  assert.equal(readingWords("35 906 25 627"),4);
  assert.equal(readingWords("12\u202f34 5\u202f6789"),4);
});
