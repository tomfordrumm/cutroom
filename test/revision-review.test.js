import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { currentReview } from "../src/review-key.js";
import { inspectScene, selectScenes } from "../src/scene-review.js";
import { stageUsage } from "../src/stage-usage.js";

async function folder(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const size = { width: 720, height: 1280 };
test("second attempt changes a component after a text failure, invalidating a passing review", async t => {
  const dir = await folder(t);
  await mkdir(path.join(dir, "custom"));
  const file = path.join(dir, "custom/Demo.tsx");
  await writeFile(file, "old");
  const prior = await currentReview(dir, size, null, async () => ({ status: "pass" }));
  assert.equal(await currentReview(dir, size, prior, assert.fail), prior);
  await writeFile(file, "new");
  const final = await currentReview(dir, size, prior, async () => ({ status: "fail" }));
  assert.equal(final.status, "fail");
  assert.notEqual(final.key, prior.key);
  await assert.rejects(currentReview(dir, size, null, async () => {
    await writeFile(file, "changed");
    return {};
  }), /изменились/);
});

test("local review sees both boundaries, reuses only complete sheets, reports unresolved errors", async t => {
  const dir = await folder(t);
  const ranges = ["a","b","c","d"].map(id => ({ id }));
  assert.deepEqual(selectScenes(ranges, "b"), ranges.slice(0, 3));
  assert.deepEqual(selectScenes(ranges, "d"), ranges.slice(-2));
  assert.throws(() => selectScenes(ranges, "../a"));
  let calls = 0;
  const file = "frames/local/b/sheet.jpg";
  let expanded = false;
  const run = () => inspectScene(dir, "b", size, async (base, expand) => {
    expanded = expand;
    await mkdir(path.join(dir, base), { recursive: true });
    await writeFile(path.join(dir, file), "image");
    return ++calls;
  }, n => ({ images: [file], issues: n === 1 ? ["padding"] : [], failed: n === 1 }));
  assert.deepEqual((await run()).added, ["padding"]);
  const again = await run();
  assert.ok(again.cached && again.failed && again.repeated === 1);
  await rm(path.join(dir, file));
  assert.deepEqual((await run()).cleared, ["padding"]);
  await writeFile(path.join(dir, "scenes.json"), "{}");
  assert.equal((await run()).cached, false);
  assert.equal(calls, 3);
  assert.equal(expanded, false);
  await mkdir(path.join(dir, "custom"));
  await writeFile(path.join(dir, "custom/A.tsx"), "shared");
  await run();
  assert.equal(expanded, true);
});

test("usage deduplicates blocks, splits retries, keeps CLI totals and no prompt content", async t => {
  const file = path.join(await folder(t), "agent.log");
  const message = (id, command) => JSON.stringify({ type: "assistant", message: { id, usage: { cache_read_input_tokens: 40 },
    content: [{ type: "tool_use", input: { command } }] } });
  await writeFile(file, ["=== now claude ===", message("k","anything"), message("k","cutroom review --scene b"),
    "=== later claude ===", message("k","cat request.json"), "{bad json",
    "=== later codex ===", JSON.stringify({ type:"turn.completed", usage:{ input_tokens:10, cached_input_tokens:8, output_tokens:3 } })].join("\n"));
  const runs = await stageUsage(file);
  assert.equal(runs[0].phases.review.cacheRead, 40);
  assert.equal(runs[0].phases.inspect, undefined);
  assert.equal(runs[1].phases.inspect.calls, 1);
  assert.equal(runs[2].phases.turn.input, 2);
  assert.equal(runs[2].total.outputTokens, 3);
  assert.ok(!JSON.stringify(runs).includes("request.json"));
});
