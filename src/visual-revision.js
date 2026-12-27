// An explicit visual-only request is scoped against the previous version.
// The agent's editable request.json is never an authority for these locks.
import { cp, readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";
import path from "node:path";
import { versionName, videoDir } from "./config.js";
import { sourceRangeToProgram, wordsAround } from "./timeline.js";

const json = async (dir, name) => JSON.parse(await readFile(path.join(dir, name), "utf8"));
const optional = async promise => promise.catch(e => { if (e.code !== "ENOENT") throw e; return null; });
const locked = name => { throw new Error("Визуальная правка: защищено " + name + ". Верни исходное значение."); };
const marker = /^\/visual(?=\s|$)/i;
export const isVisual = comments => comments.some(c => marker.test(c.body?.trimStart()));

export async function visualScope(video, comments, versions = null) {
  if (!isVisual(comments)) return null;
  if (!video?.latest_version) throw new Error("/visual требует предыдущую версию.");
  const number = video.latest_version;
  const from = path.join(versions ?? path.join(videoDir(video.id), "versions"), versionName(number));
  const [map, timeline, graphics, context] = await Promise.all(
    ["scenes.json", "timeline.json", "graphics.json", "context.json"].map(f => json(from, f)));
  if (!Array.isArray(timeline.words) || !Array.isArray(timeline.segments)) throw new Error("Нет таймлайна для /visual.");
  if (!Array.isArray(map.scenes) || !map.scenes.length || !Array.isArray(graphics.overlays)) throw new Error("Нет карты сцен для /visual.");
  const targets = new Set();
  for (const comment of comments) {
    const line = (comment.body ?? "").trimStart().split("\n")[0];
    if (!marker.test(line)) continue;
    const ids = line.slice(7).trim().split(/[,\s]+/).filter(Boolean);
    if (!ids.length) {
      const at = comment.at;
      if (!at || at.version !== versionName(number)) throw new Error("Укажи ID после /visual или отметь время в последней версии.");
      for (const s of map.scenes) {
        const r = sourceRangeToProgram(timeline.segments, s.start, s.end);
        if (r && r.end > at.programSeconds && (at.programEndSeconds == null ? r.start <= at.programSeconds : r.start < at.programEndSeconds)) ids.push(s.id);
      }
      if (!ids.length) throw new Error("В указанном месте нет сцены.");
    }
    for (const id of ids) {
      if (!map.scenes.some(s => s.id === id)) throw new Error("Нет сцены " + id + ". ID перечисляются в первой строке /visual, задание — со следующей строки.");
      targets.add(id);
    }
  }
  const scenes = map.scenes.flatMap((s, i, all) => {
    const edit = targets.has(s.id);
    if (!edit && !targets.has(all[i-1]?.id) && !targets.has(all[i+1]?.id)) return [];
    const r = sourceRangeToProgram(timeline.segments, s.start, s.end);
    return [{ id: s.id, edit, start: s.start, end: s.end, overlays: s.overlays, show: s.show,
      ...(edit ? { text:s.text, layers: graphics.overlays.filter(o => s.overlays?.includes(o.id)).map(o => ({
        id:o.id, type:o.type, component:o.component, stage:o.props?.stage, start:o.start, end:o.end,
        ...(o.type === "workflow" ? {props:o.props} : {}),
      })) } : {}),
      program: r, words: r ? wordsAround(timeline, r.start, 0, r.end) : "" }];
  });
  return { from, targets, map, graphics, context, timeline, brief: { number, mode: "visual", scenesFormat: map.format, ...(graphics.workflowStyle && { workflowStyle:graphics.workflowStyle }), scenes } };
}

export async function seedVisual(scope, dir) {
  // Independent copies: neither a code edit nor an in-place media write
  // should modify a file in the accepted version.
  for (const name of ["pack","media","timeline.json","out/cut.mp4","out/cut.json","out/cut.timeline.json","critique.md"]) {
    const src = path.join(scope.from, name);
    if (await optional(stat(src))) await cp(src, path.join(dir,name), { recursive: true, force: true });
  }
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function protectTree(from, dir, name) {
  for (const entry of (await optional(readdir(path.join(from, name), { withFileTypes: true }))) ?? []) {
    if (name === "images" && entry.name.startsWith(".work-")) continue;
    const relative = path.join(name, entry.name);
    if (entry.isDirectory()) await protectTree(from, dir, relative);
    else if (entry.isFile() && await digest(path.join(from, relative)) !== await optional(digest(path.join(dir, relative)))) locked(relative);
  }
}

export function protectedLayers({map:{scenes}, graphics:{overlays}, targets}) {
  const fixed = new Set();
  for (const s of scenes) if (!targets.has(s.id)) {
    for (const id of s.overlays ?? []) fixed.add(id);
  }
  // A single mask may span several adjacent scenes, while only the first
  // scene owns its id. Never cross an unselected scene or an uncovered gap.
  const free = (o, list) => {
    if (fixed.has(o.id) || !Number.isFinite(o.start) || !Number.isFinite(o.end)) return false;
    const touched = list.filter(s => s.start < o.end && s.end > o.start).sort((a,b) => a.start - b.start);
    if (!touched.some(s => s.overlays?.includes(o.id))) return false;
    let covered = o.start;
    for (const s of touched) {
      if (!targets.has(s.id) || s.start > covered) return false;
      covered = Math.max(covered, s.end);
    }
    return covered >= o.end;
  };
  for (const o of overlays) {
    if (!free(o, scenes) || o.type === "zoom" || o.component === "CaptionPage" || Array.isArray(o.props?.words)) fixed.add(o.id);
  }
  return { fixed, free };
}

export function checkScope({ map, graphics, targets }, nextMap, nextGraphics) {
  const { scenes, ...meta } = map;
  const { scenes: next, ...after } = nextMap;
  // The synopsis is descriptive. Only the data plan may refresh it.
  if (typeof after.thread === "string" && after.thread.trim()) meta.thread = after.thread;
  if (!same(meta, after) || !same(scenes.map(s => s.id), next.map(s => s.id))) locked("карта и порядок сцен");
  const { overlays, ...global } = graphics;
  const { overlays: updated, ...settings } = nextGraphics;
  if (!same(global, settings)) locked("звук, субтитры, оформление и переходы");
  const { fixed, free } = protectedLayers({map, graphics, targets});
  scenes.forEach((s,i) => {
    if (!targets.has(s.id) && !same(s,next[i])) locked(s.id);
    for (const k of ["start", "end", "purpose"]) if (s[k] !== next[i][k]) locked(s.id + "." + k);
  });
  if (!same(overlays.filter(o => fixed.has(o.id)), updated.filter(o => fixed.has(o.id)))) locked("слои соседей, камера и субтитры");
  for (const o of updated) {
    if (!fixed.has(o.id) && (!free(o, next) || o.type === "zoom" || o.component === "CaptionPage" || Array.isArray(o.props?.words))) locked(o.id);
  }
}

export async function assertVisual(scope, dir) {
  if (!scope) return;
  checkScope(scope, await json(dir, "scenes.json"), await json(dir, "graphics.json"));
  for (const f of ["decisions.json","overrides.json","context.json"]) {
    if (!same(await optional(json(scope.from,f)), await optional(json(dir,f)))) locked(f);
  }
  if (await optional(stat(path.join(dir, "dictionary.json")))) locked("словарь");
  for (const name of ["custom", "pack", "media", "clips", "images"]) await protectTree(scope.from, dir, name);
}

export function checkTimeline(scope, timeline) {
  if (scope && (!same(scope.timeline.segments, timeline.segments) || !same(scope.timeline.words, timeline.words))) locked("склейка или слова");
}
