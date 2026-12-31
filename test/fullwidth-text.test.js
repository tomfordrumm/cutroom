import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fullwidthWarnings } from "../src/fullwidth-text.js";

async function check(t, source, props = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "glyph-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "custom"));
  const file = path.join(dir, "custom", "Panel.tsx");
  await writeFile(file, source);
  await writeFile(path.join(dir, "custom", "Unused.tsx"), "export default () => <b>！</b>");
  const layers = ["one", "two"].map(id => ({ id, type: "custom", component: "Panel", props }));
  const original = structuredClone(layers);
  const warnings = await fullwidthWarnings(dir, layers, ["Panel", "Unused"]);
  assert.deepEqual(layers, original);
  assert.equal(await readFile(file, "utf8"), source);
  return warnings;
}

test("reused JSX reports a literal once with its line, nested props identify each affected layer", async t => {
  const warnings = await check(t, "export default () => (\n  <span>＝</span>\n)", { labels: { price: ["Итого", "＝ 250"] } });
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /one\.props\.labels\.price\[1\]/);
  assert.match(warnings[1], /two\.props/);
  assert.match(warnings[2], /custom\/Panel\.tsx:2/);
  for (const warning of warnings) assert.match(warning, /U\+FF1D.*ASCII «=»/);
});

test("visible text includes numeric JSX entities and literal JSX children", async t => {
  const warnings = await check(t, String.raw`export default () => <><i>&#xFF0B;</i><b>{"\uFF1D"}</b></>`);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /ASCII «\+»/);
  assert.match(warnings[1], /ASCII «=»/);
});

test("ignore metadata, resources, expressions, comments, unused files and ordinary math", async t => {
  const code = `// ＝
    const a = "＝";
    export default () => <div data-price="＝" style={{content:"＝"}}>
      <img src="pictures/＝.png" />{a === "＝" ? 1 : 0}{/* ＝ */}100 + 25 = 125 ≠ 0
    </div>`;
  assert.deepEqual(await check(t, code, { files: { title: "＝" }, expression: "a＝b",
    text: "https://example.org?q＝1", labels: { file: "＝", path: "＝" }, caption: "img/＝.png" }), []);
});

test("CJK text, including signs split across spans, retains its typography", async t => {
  assert.deepEqual(await check(t, "export default () => <><b>合計</b><i>＝</i></>", { labels: ["가격", "＝", "１００"] }), []);
});

test("unsupported TSX never blocks independent caption diagnostics", async t => {
  const warnings = await check(t, "const broken = <b>＝", { title: "Вопрос？" });
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /ASCII «\?»/);
});

test("CJK context can cross the boundary between JSX and the layer's labels", async t => {
  assert.deepEqual(await check(t, "export default () => <b>＝</b>", { title: "合計" }), []);
  assert.deepEqual(await check(t, "export default () => <b>合計</b>", { labels: ["＝"] }), []);
});

test("multiline JSX reports the line containing the sign, not the opening tag", async t => {
  const warnings = await check(t, "export default () => <b>\n   ＝\n</b>");
  assert.match(warnings[0], /Panel\.tsx:2:/);
});
