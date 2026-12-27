import { access, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { reviewKey } from "./review-key.js";

export function selectScenes(ranges, sceneId) {
  if (!sceneId) return ranges;
  if (!/^[a-zA-Z0-9_-]+$/.test(sceneId)) throw new Error("Недопустимый ID сцены");
  const i = ranges.findIndex(s => s.id === sceneId);
  if (i < 0) throw new Error("Нет сцены на склейке: " + sceneId);
  return ranges.slice(Math.max(0, i - 1), i + 2);
}

export function changedIssues(current, previous = []) {
  const now = new Set(current), old = new Set(previous);
  return { added: [...now].filter(x => !old.has(x)), cleared: [...old].filter(x => !now.has(x)),
    repeated: [...now].filter(x => old.has(x)).length };
}

// Keep full-worker reports and sheets untouched. A local result can never
// satisfy the independent whole-video check.
export async function inspectScene(dir, id, size, render, evaluate) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Недопустимый ID сцены");
  const base = "frames/local/" + id;
  const file = path.join(dir, base, "report.json");
  const prev = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
  const key = await reviewKey(dir, size);
  const images = prev?.images ?? [];
  const cached = prev?.key === key && images.length > 0 &&
    await Promise.all(images.map(f => access(path.join(dir, f)))).then(() => true, () => false);
  // A failed new render must not leave the old key pointing to partial sheets.
  if (!cached) await rm(file, { force: true });
  const sharedKey = await reviewKey(dir, size, true);
  // A modified TSX file can be imported by other components. Do not guess its dependency graph.
  const expand = Boolean(prev && prev.sharedKey !== sharedKey);
  const result = cached ? prev : await evaluate(await render(base, expand));
  if (!cached) {
    if (await reviewKey(dir, size) !== key) throw new Error("Исходные файлы изменились во время проверки.");
    await writeFile(file, JSON.stringify({ ...result, key, sharedKey }, null, 2));
  }
  return { file: base + "/report.json", images: result.images, scenes: result.scenes, cached,
    failed: result.failed, ...changedIssues(result.issues, prev?.issues) };
}
