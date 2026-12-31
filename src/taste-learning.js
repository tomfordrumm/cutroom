// Accepted versions are the library. Rebuild the small view on demand, so a
// reopen, deletion or different accepted version needs no second write or sync.
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { config, videoDir, versionName } from "./config.js";
import { db, getSetting } from "./db.js";
import { feedbackHints, memoryOff, rateExample, tastePolicy, tasteScope } from "./taste-memory.js";
import { segmentsFromKeeps, sourceRangeToProgram, sourceToProgram } from "./timeline.js";
import { kitHint, usedKit } from "./kit-learning.js";
import { componentRecipe } from "./component-recipes.js";
import { workflowProblems } from "./workflow.js";

const intents = {
  kit: /экран|интерфейс|курсор|указател|кнопк|нажати|нажм|клик|иконк|знач[ок]|приложени|screen|cursor|button|click|icon\b/i,
  brief: /критери|бриф|техзадан|brief|настройк/i,
  connect: /подключ|интеграц|связать|connect/i,
  filter: /отсе[ив]|отбор|фильтр|исключ|подходящ|filter/i,
  save: /сохран|записать|таблиц|save/i,
  document: /документ|файл|отч[её]т|document|pdf/i,
  open: /откры[тв]|карточк|open/i,
  reply: /ответ|сообщени|письм|переписк|чат|reply|chat\b/i,
  send: /отправ|выслать|рассыл|send/i,
  contrast: /сравн|против|разниц|было.*стало|до и после|compar/i,
  number: /процент|числ|цифр|статист|\d+\s*%|percent/i,
  process: /этап|последоват|шаг|процесс|step/i,
  evidence: /доказ|цитат|подтвер|источник|пример|evidence/i,
  demonstration: /покаж|показыв|демонстр|инструкци|как (?:это|сделать)|demo/i,
  explanation: /почему|объясн|причин|why|explain/i,
  thing: /экран|интерфейс|покаж|моуш[еэ]н|приложени|демонстр|screen|motion/i,
  example: /пример|сценари|допустим|представ|example/i,
  metaphor: /метафор|аналогия|сравни.*с |metaphor/i,
  text: /надпис|ключевое слово|текстов|типографик|typography/i,
  hook: /хук|завязк|перв\S* секунд|hook/i,
  cta: /призыв|подпис|комментар|cta\b/i,
};

function requested({ video, comments, packet }, brief) {
  const hints = [video.title, brief, ...(comments ?? []).slice(-8).map(c => c.body)];
  const speech = (packet?.units ?? []).slice(0, 300).map(u => u.text);
  const join = parts => parts.map(s => typeof s === "string" ? s.slice(0, 1000) : "").join(" ").slice(0, 16000);
  const priority = join(hints), text = join(speech);
  return Object.fromEntries(Object.entries(intents).map(([key, test]) =>
    [key, test.test(priority) ? 2 : test.test(text) ? 1 : 0]));
}

async function json(dir, name) {
  const file = await open(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 512 * 1024) throw Error("Not a compact project file");
    return JSON.parse(await file.readFile("utf8"));
  } finally { await file.close(); }
}

function sameFrame(a, b) {
  return [a.width, a.height, b.width, b.height].every(n => Number.isFinite(n) && n > 0) &&
    Math.abs(a.width / a.height / (b.width / b.height) - 1) < 0.04;
}

const builtins = { chat: "reply", stat: "number", list: "process", title: "hook", action: "cta" };
const purposes = ["hook", "intrigue", "demonstration", "evidence", "explanation", "reveal", "reaction", "cta"];
const devices = ["thing", "example", "metaphor", "contrast", "number", "process", "text"];

function componentOf(o, graphics, pack, duration) {
  if (o.type === "workflow") {
    const props = { workflowStyle: graphics.workflowStyle, ...o.props };
    if (workflowProblems(props, { duration }).length) return null;
    const { step, workflowStyle, items, rows } = props;
    // compositionProblems has validated every kind and mark as a closed enum.
    const shape = rows?.map(row => row.map(c => (c.kind ?? "text") + (c.mark ? "+" + c.mark : "")).join("/")).join(" → ");
    const fields = [Array.isArray(items) && items.length <= 4 ? "строк " + items.length : null,
      typeof props.body === "string" && "body", typeof props.text === "string" && "text",
      typeof props.button === "string" && "button"].filter(Boolean);
    const focus = Number.isInteger(props.exclude) ? "отсев строки " + (props.exclude + 1)
      : props.highlights?.length ? "подсветка" : null;
    const slots = [shape || fields.join(" + "), focus, step === "send" && props.lift === true ? "lift" : null].filter(Boolean).join(", ");
    return { task: step, template: componentRecipe(props), label: ["workflow", step, workflowStyle, slots].filter(Boolean).join(" · ") };
  }
  if (o.type === "pack" && typeof o.component === "string" && /^[A-Z][A-Za-z0-9]{0,47}$/.test(o.component) &&
      Array.isArray(pack?.components) && pack.components.includes(o.component)) {
    return { label: "pack " + o.component };
  }
  if (typeof o.type === "string" && Object.hasOwn(builtins, o.type)) return { task: builtins[o.type], label: o.type };
  return null;
}

function safePlan(scene) {
  return purposes.includes(scene?.purpose) && devices.includes(scene?.device) &&
    ["author", "graphic"].includes(scene.frame);
}

// Old editions can teach pacing and continuity. Never import an old renderer,
// infer a story purpose from an arbitrary label, or carry over words or props.
function olderEdition(version, current) {
  const pattern = /^([1-9]\d{0,3})\.(\d{1,5})\.(\d{1,5})$/;
  const a = pattern.exec(version), b = pattern.exec(current);
  return Boolean(a && b && a[1] === b[1] &&
    (+a[2] < +b[2] || (a[2] === b[2] && +a[3] < +b[3])));
}

const paceLabels = { thing:"показ предмета", example:"пример", contrast:"контраст",
  number:"число", text:"ключевое слово", metaphor:"метафора", process:"процесс", hook:"вводный титр" };

function timingSamples(id, plan, graphics, segments) {
  const buckets = new Map();
  function add(item, device) {
    if (!Number.isFinite(item.start) || !Number.isFinite(item.end) || item.start < 0 || item.end <= item.start) return;
    const range = sourceRangeToProgram(segments, item.start, item.end);
    const duration = range?.end - range?.start;
    if (!(duration >= 0.5 && duration <= 30)) return;
    if (!buckets.has(device)) buckets.set(device, []);
    buckets.get(device).push(duration);
  }
  for (const scene of plan.scenes.slice(0,128)) {
    if (devices.includes(scene?.device) && Array.isArray(scene.overlays) && scene.overlays.length)
      add(scene, scene.device);
  }
  for (const o of graphics.overlays) {
    if (o?.type !== "title" || !Number.isFinite(o.start)) continue;
    const at = sourceToProgram(segments, o.start);
    if (at != null && at <= 2) add(o, "hook");
  }
  return [...buckets].map(([device, values]) => ({
    id, device, timing: true, label: "Темп · " + paceLabels[device], seconds: median(values),
  }));
}

function median(values) {
  values.sort((a,b) => a-b);
  const mid = Math.floor(values.length/2);
  return Math.round((values.length % 2 ? values[mid] : (values[mid-1]+values[mid])/2)*10)/10;
}

async function edition(root, id, n, { media, pack }, policy) {
  const dir = path.join(videoDir(id), "versions", versionName(n));
  if (await realpath(dir) !== path.join(root, String(id), "versions", versionName(n))) return null;
  const edit = await json(dir, "edit.json");
  const sameVersion = (edit.pack?.version ?? null) === (pack?.version ?? null);
  if (edit.format !== "cutroom-edit-v1" || edit.version !== n || !sameFrame(edit.source, media) ||
      (edit.pack?.id ?? null) !== (pack?.id ?? null) || (!sameVersion && !olderEdition(edit.pack?.version, pack?.version))) return null;
  if (!Number.isFinite(edit.source.durationSeconds) || edit.source.durationSeconds <= 0 ||
      (media.duration > 0 && (media.duration <= 180) !== (edit.source.durationSeconds <= 180))) return null;
  // Only legacy, anonymous examples can lack a timestamp. They cannot
  // contribute personal feedback or survive an explicit history cutoff.
  if (edit.createdAt == null) {
    if (policy.project || policy.revision || policy.cutoff) return null;
  } else if (!(Date.parse(edit.createdAt) >= policy.since)) return null;
  // A rename must not move past feedback to another client. Compare both
  // the live database brief and the version's snapshot. A visual-only
  // request omits the brief, so it cannot establish a shared project.
  const request = await json(dir, "request.json").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if ((!request && edit.createdAt != null) || (request && request.video?.id !== id) || tasteScope(request?.brief)?.key !== policy.key ||
      memoryOff(request?.brief) || request?.reference || request?.comments?.some(c => memoryOff(c.body))) return null;
  return { dir, edit, sameVersion };
}

async function examples({ dir, edit, sameVersion }, id, { pack }, accepted, kitBudget) {
  if (accepted) {
    const build = await json(dir, "build.json");
    const last = build.fullChecks?.at(-1);
    if (build.preview?.graphics !== true || build.layoutReview?.status !== "pass" || edit.scenes?.problems?.length ||
        last?.error || last?.defects?.length || last?.problems?.length) return null;
  }
  const graphics = await json(dir, "graphics.json");
  if (graphics.format !== "cutroom-graphics-v1" || !Array.isArray(graphics.overlays) || graphics.overlays.length > 256 ||
      !edit.cut?.keeps?.length || edit.cut.keeps.length > 2000) return null;
  const segments = segmentsFromKeeps(edit.cut.keeps, edit.source.frameRate);
  const plan = edit.scenes?.count ? await json(dir, "scenes.json") : null;
  const legacy = plan?.format === "cutroom-scenes-v2" || (!sameVersion && plan?.format === "cutroom-scenes-v3");
  const results = [];
  if (accepted && kitBudget && (sameVersion || legacy)) {
    const kit = await usedKit(dir, graphics.overlays, segments, kitBudget).catch(() => []);
    if (kit.length) results.push({ id, kit });
  }
  if (legacy) {
    return accepted ? results.concat(timingSamples(id, plan, graphics, segments)) : [];
  }
  if (!sameVersion) return [];
  const scenes = plan?.format === "cutroom-scenes-v3" ? plan.scenes.slice(0, 128).filter(safePlan) : [];
  const byOverlay = new Map(scenes.flatMap(s => (s.overlays ?? []).map(oid => [oid, s])));
  function record(item, scene, overlay) {
    const { start, end } = item;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > edit.source.durationSeconds + 0.1) return;
    const range = sourceRangeToProgram(segments, start, end);
    const duration = range?.end - range?.start;
    if (!(duration >= 0.5 && duration <= 30)) return;
    const component = overlay && componentOf(overlay, graphics, pack, duration);
    if (overlay && !component) return;
    const { purpose, device, frame, actionAt } = scene ?? {};
    const action = Number.isFinite(actionAt) ? sourceToProgram(segments, actionAt) : null;
    const at = action != null && action > range.start && action < range.end
      ? Math.round((action - range.start) / duration * 10) * 10 : null;
    const reading = ["card", "document", "message"].includes(scene?.reading) ? scene.reading : null;
    const label = [purpose, device, component?.label ?? frame, reading].filter(Boolean).join(" · ");
    results.push({ id, start, end, key: item.id, overlay: Boolean(overlay), label, purpose, device,
      task: component?.task, template: component?.template, seconds: Math.round(duration * 10) / 10, at });
  }
  for (const o of graphics.overlays) record(o, byOverlay.get(o.id), o);
  // A custom scene can teach direction and timing, never a component name or source.
  for (const scene of scenes) record(scene, scene);
  return results;
}

function attachCorrections(current, previous, pins) {
  for (const sample of current) {
    const before = previous.find(p => p.overlay === sample.overlay && p.key === sample.key &&
      p.purpose === sample.purpose && p.start < sample.end && sample.start < p.end);
    if (!before || !sample.key || !pins.some(p => p.source_seconds < before.end && (p.source_end_seconds ?? p.source_seconds) >= before.start)) continue;
    if (before.label !== sample.label) sample.change = "после замечания изменена подача";
    else if (Math.abs(before.seconds - sample.seconds) >= 0.4) sample.change = "было " + before.seconds + " с до замечания";
    else if (before.at && sample.at && before.at !== sample.at) sample.change = "после замечания перенесено действие";
  }
}

function render(candidates, scores, templates, ratings, budget) {
  const groups = new Map();
  const hint = kitHint(candidates);
  for (const sample of candidates) {
    if (sample.kit || ratings.get(sample.label) === false) continue;
    const { label, task, device, purpose } = sample;
    // A broad "show the interface" match alone should not suggest an opening or a CTA.
    if (["hook", "cta"].includes(purpose) && !scores[purpose] && !scores[task]) continue;
    const direct = scores[task] || 0;
    const relevance = direct || Math.max(scores[device] || 0, scores[purpose] || 0);
    if (!relevance || (task && task !== "compose" && !direct)) continue;
    const group = groups.get(label) ?? new Map();
    if (!group.has(sample.id) || sample.change) group.set(sample.id, sample);
    groups.set(label, group);
    sample.liked = ratings.get(label);
    sample.rank = (sample.timing ? -10 : 0) + relevance * 20 + (direct ? 10 : 0) + (sample.overlay ? 4 : 0) + (sample.change ? 3 : 0) + (sample.liked ? 6 : 0);
  }
  const ranked = [...groups.values()].map(group => {
    const best = [...group.values()].sort((a,b) => b.rank - a.rank)[0];
    if (best.timing) best.seconds = median([...group.values()].map(s => s.seconds));
    return { ...best, count: group.size, rank: best.rank + Math.min(group.size - 1, 5) };
  }).sort((a,b) => b.rank - a.rank);
  let result = hint, lines = 0;
  const heading = "\n\n## Примеры из принятых монтажей\nОриентиры, если подходят по смыслу. Задание автора и профиль важнее. Подставь материал текущего ролика.\n";
  const used = new Set();
  for (const s of ranked) {
    const kind = s.task || s.purpose || s.device;
    if (used.has(kind)) continue;
    const detail = [(s.timing ? "медиана " : "") + s.seconds + " с", s.at && s.at < 100 ? "действие на " + s.at + "%" : null,
      s.change, s.liked ? "автор отметил подачу" : null, s.count > 1 ? "роликов с приёмом " + s.count : null];
    const line = "- " + s.label + " — " + detail.filter(Boolean).join(", ") + ".\n";
    if (line.length > 210) continue;
    if (heading.length + result.length + line.length > budget) continue;
    result += line;
    if (s.template) templates.push({ seconds: s.seconds, overlay: s.template });
    used.add(kind);
    if (s.purpose) used.add(s.purpose); // Suppress a generic fallback, not another matching step.
    if (++lines === 3) break;
  }
  return result ? heading + result : "";
}

export async function learnedTaste(context) {
  return (await learnedLibrary(context)).text;
}

// No separate cache to invalidate. Only read messages submitted for finished
// editions. Messages awaiting a job, assistant replies and later rejected
// revisions cannot vote. Bound the number and size of rows before reading them.
async function history(row, context, policy, root, messages, kitBudget) {
  const { id, n } = row;
  const local = context.revision;
  const personal = local || policy.project;
  const read = version => edition(root, id, version, context, policy).catch(() => null);
  const latest = await read(n);
  if (!latest) return null;
  const samples = local ? [] : await examples(latest, id, context, true, kitBudget);
  if (!samples) return null;
  const source = { id, n, samples, feedback: [], examples: [], rejected: [], editions: new Set([n]) };
  const rows = messages.all(id, personal ? Math.max(1, n - 3) : n, n, new Date(policy.since).toISOString());
  const skipped = new Set(rows.filter(m => memoryOff(m.body)).map(m => m.version));
  if (skipped.has(n)) return null;
  if (!rows.length) return source;
  const pins = rows.filter(m => m.version === n && m.ref_version === n - 1 && m.source_seconds != null);
  const versions = new Map([[n, latest]]);
  const version = async number => {
    if (skipped.has(number)) return null;
    if (!versions.has(number)) versions.set(number, await read(number));
    return versions.get(number);
  };
  if (pins.length && !local && n > 1) {
    const before = await version(n - 1);
    if (before?.sameVersion && latest.sameVersion) {
      const previous = await examples(before, id, context, false).catch(() => null) ?? [];
      attachCorrections(samples, previous, pins);
      if (personal) source.examples = pins.map(pin => rateExample(previous, samples, pin)).filter(Boolean);
    }
  }
  if (personal && latest.sameVersion) {
    for (const message of rows) {
      if (!(await version(message.version))?.sameVersion) continue;
      if (message.ref_version != null && (message.ref_version < 1 || message.ref_version !== message.version - 1 ||
          !(await version(message.ref_version))?.sameVersion)) continue;
      source.editions.add(message.version);
      source.feedback.push(message);
    }
  }
  return source;
}

export async function learnedLibrary(context) {
  const empty = { text: "", templates: [] };
  try {
    const policy = tastePolicy(context);
    if (!policy || getSetting("tasteLearning", true) === false) return empty;
    const scores = requested(context, policy.content);
    if (!context.revision && !policy.project && !Object.values(scores).some(Boolean)) return empty;
    const list = db.prepare(context.revision
      ? "SELECT id, brief, latest_version AS n FROM videos WHERE id = ? AND latest_version >= 1"
      : `SELECT id, brief, accepted_version AS n FROM videos
         WHERE stage = 'accepted' AND accepted_version BETWEEN 1 AND latest_version AND id <> ?
         ORDER BY updated_at DESC, id DESC LIMIT 24`);
    const compatible = () => list.all(context.video.id).filter(row =>
      tasteScope(row.brief)?.key === policy.key && !memoryOff(row.brief));
    const messages = db.prepare(`SELECT version, ref_version, source_seconds, source_end_seconds, region, body FROM messages
      WHERE video_id = ? AND role = 'user' AND version BETWEEN ? AND ? AND julianday(created_at) >= julianday(?)
        AND length(body) <= 2000 ORDER BY id DESC LIMIT 32`);
    const root = await realpath(config.paths.videos);
    const sources = [];
    const kitBudget = scores.kit ? { left: 48 } : null;
    for (const row of compatible()) {
      const source = await history(row, context, policy, root, messages, kitBudget).catch(() => null);
      if (source) sources.push(source);
    }
    const live = new Map(compatible().map(row => [row.id, row.n]));
    const valid = sources.filter(s => live.get(s.id) === s.n);
    if (!valid.length || getSetting("tasteLearning", true) === false) return empty;
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='taste_proposals'").get()) {
      const rejected = db.prepare("SELECT version, text FROM taste_proposals WHERE video_id = ? AND status = 'rejected' ORDER BY id DESC LIMIT 32");
      for (const source of valid) source.rejected = rejected.all(source.id).filter(r => source.editions.has(r.version)).map(r => r.text);
    }
    const templates = [];
    const hints = feedbackHints(valid, policy, context.profile);
    const text = hints.text + render(valid.flatMap(s => s.samples), scores, templates, hints.ratings, 900 - hints.text.length);
    return { text, templates };
  } catch {
    // An optional hint must never block a new edit.
    return empty;
  }
}
