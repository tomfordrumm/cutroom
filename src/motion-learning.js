// A derived library. The accepted version is the only persistent record.
// Rebuilding on first edit also withdraws reopened, replaced or deleted work.
import path from "node:path";
import { realpath } from "node:fs/promises";
import { config, videoDir, versionName } from "./config.js";
import { db, getSetting } from "./db.js";
import { memoryOff, tastePolicy, tasteScope } from "./taste-memory.js";
import { inspectCustom, readCompactFile } from "./kit-learning.js";
import { motionRecipe, stagedRecipe } from "./component-recipes.js";
import { segmentsFromKeeps, sourceRangeToProgram } from "./timeline.js";

const intents = {
  click: /клик|нажа[лт]|нажм|курсор|click|tap\b/i,
  shift: /замен\S* слов|смен\S* слов|меняется слово|wordshift|replace a word/i,
  search: /поиск|найти|ищ[еу]|search|focusslot/i,
  compare: /сравн\S* (?:цифр|числ|показател)|было.{0,30}стало|dualgauge|compare numbers/i,
  orbit: /орбит|обл[её]т|вокруг (?:автора|ведущ)|orbit/i,
  chat: /переписк|диалог|(?:^|\s)чат(?:[еау]|$|\s)|вопрос.{0,20}ответ|chat\b/i,
  mark: /подчерк|выдели|обвест|зачерк|highlight|underline/i,
  type: /набра[лт]|набор текст|печата|typing|typeon/i,
  count: /сч[её]тчик|числ|цифр|процент|countup|counter/i,
  words: /по словам|появлени\S* слов|ключев\S* фраз|wordrise/i,
  morph: /превра[тщ]|морф|трансформац|morph/i,
  gather: /соб[ие]р|сборк|по частям|gather/i,
};
const components = new Map([
  ["ClickCue","click"], ["WordShift","shift"], ["FocusSlot","search"],
  ["DualGauge","compare"], ["OrbitCards","orbit"],
]);
const primitives = new Map([
  ["cursorPath","click"], ["typeOn","type"], ["countUp","count"], ["wordRise","words"],
  ["morph","morph"], ["gather","gather"], ["sweep","mark"],
]);
const labels = {
  click:"клик по видимой цели", shift:"смена слова", search:"поиск", compare:"сравнение целых чисел",
  orbit:"облёт карточек с новым cutroom matte", chat:"диалог", mark:"акцент на тексте",
  type:"набор текста", count:"счётчик", words:"появление слов", morph:"превращение", gather:"сборка",
};

const emptyList = value => Array.isArray(value) && !value.length;
function passed(edit, build) {
  const last = Array.isArray(build.fullChecks) && build.fullChecks.at(-1);
  if (!emptyList(edit.scenes?.problems) || !emptyList(edit.graphics?.warnings) ||
      build.preview?.graphics !== true || build.layoutReview?.status !== "pass" || build.layoutReview.error ||
      !last || last.error || last.layout !== "pass" || !emptyList(last.problems) || !emptyList(last.defects) ||
      (build.referenceCheck && !emptyList(build.referenceCheck.problems))) return false;
  const screen = last.screen;
  if (screen?.status === "clean") return emptyList(screen.flagged) && !screen.decisions?.length;
  return screen?.status === "reviewed" && Array.isArray(screen.decisions) && screen.decisions.length > 0 &&
    screen.decisions.every(d => d.code === "pass") &&
    Array.isArray(screen.flagged) && screen.flagged.length > 0 &&
    screen.flagged.every(f => typeof f.id === "string" && screen.decisions.some(d => d.id === f.id));
}

function compatible(edit, n, { pack, media, packet }) {
  const source = edit.source;
  return edit.format === "cutroom-edit-v1" && edit.version === n &&
    (edit.pack?.id ?? null) === (pack?.id ?? null) && (edit.pack?.version ?? null) === (pack?.version ?? null) &&
    [media.width, media.height, source.width, source.height, source.durationSeconds].every(x => Number.isFinite(x) && x > 0) &&
    (!(media.duration > 0) || (media.duration <= 180) === (source.durationSeconds <= 180)) &&
    Math.abs(source.width / source.height / (media.width / media.height) - 1) < 0.04 &&
    typeof source.sampleSha256 === "string" && /^[\da-f]{64}$/.test(source.sampleSha256) &&
    source.sampleSha256 !== packet?.input?.sampleSha256;
}

async function observations(dir, edit, graphics, placed, plan, pack, budget) {
  if (graphics.format !== "cutroom-graphics-v1" || !Array.isArray(graphics.overlays) || graphics.overlays.length > 256 ||
      !Array.isArray(placed.overlays) || placed.overlays.length > 256 || placed.overlays.length !== edit.graphics.overlays ||
      !Array.isArray(edit.graphics.custom) || plan.format !== "cutroom-scenes-v3" || !Array.isArray(plan.scenes) ||
      plan.scenes.length > 128 || plan.scenes.length !== edit.scenes.count) return [];
  const visible = new Map(placed.overlays.map(o => [o.id, o]));
  const keeps = edit.cut?.keeps;
  if (!Array.isArray(keeps) || !keeps.length || keeps.length > 2000 ||
      visible.size !== placed.overlays.length || new Set(graphics.overlays.map(o => o.id)).size !== graphics.overlays.length) return [];
  const segments = segmentsFromKeeps(keeps, edit.source.frameRate);
  const scenes = plan.scenes.filter(s => s?.frame === "graphic" && Array.isArray(s.overlays) &&
    Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.start < s.end);
  const result = [], files = new Map();
  for (const o of graphics.overlays) {
    const p = visible.get(o?.id);
    if (!p || typeof o.id !== "string" || !o.id || p.type !== o.type || p.component !== o.component ||
        p.sourceStart !== o.start || p.sourceEnd !== o.end || ![p.start,p.end,o.start,o.end].every(Number.isFinite) ||
        p.start < 0 || o.start < 0 || o.end > edit.source.durationSeconds + 0.1 ||
        !scenes.some(s => s.start < o.end && o.start < s.end && s.overlays.includes(o.id))) continue;
    const range = sourceRangeToProgram(segments, o.start, o.end);
    if (!range || p.start !== range.start || p.end !== range.end) continue;
    const seconds = Math.round((p.end - p.start) * 100) / 100;
    if (seconds < 1 || seconds > 30 || seconds > o.end - o.start + 0.02) continue;
    if (o.type === "workflow" && o.props?.step === "compose") {
      const overlay = stagedRecipe({ workflowStyle: graphics.workflowStyle, ...o.props }, seconds);
      if (!overlay) continue;
      const cells = overlay.props.rows.flat();
      const task = cells.some(c => c.kind === "ask") && cells.some(c => c.kind === "answer") ? "chat"
        : cells.some(c => c.mark) ? "mark" : null;
      if (task) result.push({ task, seconds, overlay });
      continue;
    }
    const name = o.component;
    if (o.type === "custom" && edit.graphics.custom.includes(name)) {
      if (!files.has(name) && files.size < 8 && budget.left > 0) {
        budget.left--;
        files.set(name, await inspectCustom(dir, name).catch(() => []));
      }
      const calls = files.get(name);
      if (!calls?.length || calls.length > 5) continue;
      const task = [...primitives].find(([key]) => calls.includes(key))?.[1];
      if (task) result.push({ task, seconds, calls });
      continue;
    }
    // Only the two stock forwarding components have a known pack contract.
    const stock = o.type === "pack" && pack?.id === "base" && pack.components?.includes(name) &&
      ["ClickCue", "WordShift"].includes(name);
    if (!components.has(name) || !(stock || o.type === "custom")) continue;
    const overlay = motionRecipe(name, o.props, seconds);
    if (overlay) result.push({ task: components.get(name), seconds, overlay });
  }
  return result;
}

async function samples(root, { id, n }, context, policy, budget) {
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(n) || n < 1) return [];
  const dir = path.join(videoDir(id), "versions", versionName(n));
  if (await realpath(dir) !== path.join(root, String(id), "versions", versionName(n))) return [];
  const json = async name => JSON.parse(await readCompactFile(path.join(dir, name + ".json"), 512 * 1024));
  const edit = await json("edit");
  if (!compatible(edit, n, context) || !(Date.parse(edit.createdAt) >= policy.since)) return [];
  const request = await json("request");
  if (request.video?.id !== id || request.reference || tasteScope(request.brief)?.key !== policy.key ||
      memoryOff(request.brief) || request.comments?.some(c => memoryOff(c.body)) || !passed(edit, await json("build"))) return [];
  const rows = await observations(dir, edit, await json("graphics"), await json("graphics.placed"),
    await json("scenes"), context.pack, budget);
  return rows.map(row => ({ row, id, n, source: edit.source.sampleSha256 }));
}

// Structural identity ignores copy, aliases, timing jitter and project IDs.
// Pick a real example near the median rather than averaging interdependent cues.
function group(samples) {
  const groups = new Map();
  for (const { row, source } of samples) {
    const cells = row.overlay?.props.rows?.flat() ?? [];
    // Two rows appearing in reverse order are different techniques.
    const times = cells.flatMap(c => [c.at, c.markAt, c.focusAt].filter(Number.isFinite));
    const beats = [...new Set([0, ...times])].sort((a,b) => a-b);
    const key = JSON.stringify(row.overlay ?? row.calls, (key, value) => {
      if (!["at", "searchAt", "revealAt", "markAt", "focusAt"].includes(key)) return value;
      return cells.length && value > 0 ? beats.indexOf(value) : undefined;
    });
    if (!groups.has(key)) groups.set(key, new Map());
    const sources = groups.get(key);
    if (!sources.has(source)) sources.set(source, row);
  }
  return [...groups.values()].map(sources => {
    const rows = [...sources.values()].sort((a,b) => a.seconds - b.seconds);
    return { ...rows[Math.floor(rows.length / 2)], count: rows.length, status: rows.length >= 2 ? "ready" : "candidate" };
  }).sort((a,b) => b.count - a.count);
}

export async function motionCatalog(context) {
  const policy = tastePolicy(context);
  if (!policy || context.revision || getSetting("tasteLearning", true) === false) return [];
  const list = db.prepare(`SELECT id, brief, accepted_version AS n FROM videos
    WHERE stage = 'accepted' AND accepted_version BETWEEN 1 AND latest_version AND id <> ?
    ORDER BY updated_at DESC, id DESC LIMIT 24`);
  const compatibleRows = () => list.all(context.video.id).filter(row =>
    tasteScope(row.brief)?.key === policy.key && !memoryOff(row.brief));
  const versions = compatibleRows();
  if (!versions.length) return [];
  const root = await realpath(config.paths.videos);
  const rows = [], budget = { left: 48 };
  for (const version of versions)
    rows.push(...await samples(root, version, context, policy, budget).catch(() => []));
  const live = new Map(compatibleRows().map(v => [v.id,v.n]));
  if (getSetting("tasteLearning", true) === false) return [];
  return group(rows.filter(s => live.get(s.id) === s.n));
}

function requested({ video, comments, packet, profile }) {
  const join = parts => parts.filter(s => typeof s === "string").map(s => s.slice(0,1000)).join(" ").slice(0,16000);
  const brief = join([video.brief, ...(comments ?? []).slice(-8).map(c => c.body)]);
  const words = join([video.title, ...(packet?.units ?? []).slice(0,300).map(u => u.text)]);
  const rules = [brief, profile?.slice(0,16000)].join("\n");
  if (/(?:без|не надо|не делай|убери|никак\S*)\s+(?:анимац|график|моуш|эффект)|только (?:лицо|автор|ведущ)|no (?:animation|graphics)/i.test(rules)) return [];
  const scores = new Map();
  for (const [task, pattern] of Object.entries(intents)) {
    if (rules.split(/[.!?,;\n]/).some(s => /(?:^|\s)(?:не|без|никак\S*|убери|no|avoid|without)\s/i.test(s) && pattern.test(s))) continue;
    if (pattern.test(brief)) scores.set(task, 2);
    else if (pattern.test(words)) scores.set(task, 1);
  }
  return [...scores].sort((a,b) => b[1] - a[1]).map(([task]) => task);
}

export async function withLearnedMotions(library, context) {
  try {
    if (library.text.includes("## Движения из принятых монтажей")) return library;
    const tasks = requested(context);
    if (!tasks.length) return library;
    const entries = (await motionCatalog(context)).filter(e => e.status === "ready");
    const templates = [...library.templates], lines = [];
    const heading = "\n\n## Движения из принятых монтажей\nЕсли уместно, подстрой время под новую речь. Координаты и числа бери из текущего материала. См. guide/motion.md.\n";
    for (const task of tasks) {
      const match = entries.find(e => e.task === task);
      if (!match) continue;
      const { overlay, calls, count, seconds } = match;
      const name = overlay?.component ?? overlay?.props.step;
      if (overlay && (templates.some(t => (t.overlay.component ?? t.overlay.props.step) === name) ||
          library.text.includes("pack " + name))) continue;
      const technique = name ?? calls.map(c => "moves." + c).join(" + ");
      const line = "- " + labels[task] + " — " + technique + ", " + seconds + " с. Разных исходников — " + count + ".\n";
      if (library.text.length + heading.length + lines.join("").length + line.length > 900) continue;
      if (overlay) templates.push({ seconds, overlay });
      lines.push(line);
      if (lines.length === 2) break;
    }
    if (!lines.length) return library;
    return { ...library, templates, text: library.text + heading + lines.join("") };
  } catch {
    return library; // Optional history must never block editing.
  }
}
