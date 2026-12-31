// Plan-only checks. No graphics, renderer or model required. Times are source seconds.
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { actionTime } from "./action-frames.js";
import { sourceRangeToProgram } from "./timeline.js";
import { chooseOpening, openingMarkdown, openingNote } from "./opening.js";
import { STYLE_FILE } from "./reference-style.js";

export const SCENES_FORMAT = "cutroom-scenes-v3";
export const MAX_WORDS = 10;
// Only the content the viewer is meant to read, never a hook or a title.
export function isReadingScene(s) {
  return ["demonstration", "evidence"].includes(s.purpose) && s.frame === "graphic" &&
    ["card", "message", "document"].includes(s.reading);
}
const fields = {
  hook: [], intrigue: [], demonstration: ["role", "before", "action", "result"],
  evidence: ["quote"], explanation: ["cause", "effect"], reveal: ["answer"],
  reaction: ["emotion"], cta: ["action", "target"],
};
const filled = (s) => typeof s === "string" && s.trim().length > 0;
const tokens = (s) => String(s).toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) ?? [];
// A clock or one typographically grouped counter is one reading unit. Keep the original
// tokenization for secret matching and transcript comparisons.
export const readingWords = value => tokens(String(value).replace(
  /(?<![\p{L}\p{N}:])(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?![\p{L}\p{N}:])/gu, "0"
).replace(
  /(?<![\p{L}\p{N}])\d{1,3}(?:[\u00a0\u202f\u2009]\d{3})+(?![\p{L}\p{N}])/gu, "0"
)).length;
const contains = (text, phrase) => {
  const part = tokens(phrase).join(" ");
  return part && (" " + tokens(text).join(" ") + " ").includes(" " + part + " ");
};

export function reviewDirection(plan, timeline, extraText = []) {
  const problems = [], warnings = [];
  if (plan?.format !== SCENES_FORMAT) {
    return { problems: [`Нужна карта ${SCENES_FORMAT} в scenes.json. См. guide/direction.md.`], warnings };
  }
  const scenes = plan.scenes;
  if (!Array.isArray(scenes) || !scenes.length) return { problems: ["В scenes нужен хотя бы один план, включая живой кадр."], warnings };
  if (scenes.length >= 3 || plan.link != null) {
    if (!["object", "example", "cause"].includes(plan.link) || !filled(plan.thread)) {
      problems.push("Укажи link (object, example или cause) и thread — чем связаны сцены.");
    }
  }
  const ids = new Set(), hidden = [], displayed = [...extraText];
  const ranges = timeline?.segments;
  if (timeline && (!Array.isArray(ranges) || !ranges.length)) return { problems: ["Нет склейки. Выполни cutroom cut."], warnings };
  for (const [i, scene] of scenes.entries()) {
    const s = scene ?? {};
    const id = filled(s.id) ? s.id.trim() : `scenes[${i}]`;
    const fail = (why) => problems.push(`${id}: ${why}`);
    if (!filled(s.id) || /[\[\]\n]/.test(id) || ids.has(id)) fail("нужен уникальный id.");
    ids.add(id);
    if (!Number.isFinite(s.start) || s.start < 0 || !Number.isFinite(s.end) || s.end <= s.start) {
      fail("start и end — секунды исходника, 0 ≤ start < end.");
    } else if (ranges && !sourceRangeToProgram(ranges, s.start, s.end)) {
      fail("сцена целиком вырезана из склейки.");
    }
    const purpose = s.purpose;
    const valid = filled(purpose) && Object.hasOwn(fields, purpose);
    if (!valid) fail(`purpose — одна из задач: ${Object.keys(fields).join(", ")}.`);
    const required = ["question", "idea", "show", "adds", ...(valid ? fields[purpose] : [])];
    if (["evidence", "demonstration"].includes(purpose) || s.basis != null) {
      required.push("source");
      if (!["brief", "material", "example"].includes(s.basis)) fail("укажи basis (brief, material или example).");
      if (s.basis === "example" && purpose === "evidence") fail("пример не доказывает событие. Используй источник или explanation.");
    }
    if (purpose === "evidence" && s.basis === "brief") warnings.push(`${id}: сверь утверждение из брифа с доступным источником. Чужое заявление не подтверждает само себя.`);
    const missing = required.filter((key) => !filled(s[key]));
    if (missing.length) fail(`заполни ${missing.join(", ")}. См. guide/direction.md.`);
    if (s.actionAt != null) {
      if (purpose !== "demonstration" || s.frame !== "graphic" ||
          !Number.isFinite(s.actionAt) || s.actionAt <= s.start || s.actionAt >= s.end)
        fail("actionAt — секунда исходника внутри графической demonstration.");
      else if (ranges && actionTime(ranges, s.actionAt) == null)
        fail("actionAt попал в вырезанный фрагмент. Укажи видимое действие на склейке.");
    }
    if (purpose === "demonstration" && filled(s.result)) {
      if ([s.before, s.action].some((v) => filled(v) && v.trim() === s.result.trim())) fail("result должен показывать перемену для пользователя.");
      if (/галочк|логотип|стрелк|пунктир|соединя/i.test(s.result)) warnings.push(`${id}: что изменилось для пользователя, если убрать графические обозначения?`);
    }
    if (!["author", "graphic"].includes(s.frame)) fail("frame — author или graphic.");
    if (!Array.isArray(s.text) || !s.text.every(filled)) fail("text — массив непустых экранных строк или [].");
    else {
      displayed.push({ id, start: s.start, text: s.text });
      const n = readingWords([...new Set(s.text)].join(" "));
      if (n > MAX_WORDS && !isReadingScene(s)) warnings.push(`${id}: в плане ${n} слов. Лимит плашек — ${MAX_WORDS}. Для поста, переписки или документа укажи reading в карте и сохрани смысл. См. guide/direction.md.`);
    }
    if (s.reading != null && !isReadingScene(s)) fail("reading: card, message или document только для показа материала в demonstration/evidence.");
    if (s.frame === "graphic" && s.overlays != null &&
        (!Array.isArray(s.overlays) || !s.overlays.every(filled))) {
      warnings.push(`${id}: отложи device и overlays до графики. В итоговой карте overlays — массив строк с id из graphics.json, не объекты.`);
    }
    if (s.frame === "author" && (s.text?.length || (s.overlays != null && (!Array.isArray(s.overlays) || s.overlays.length)))) {
      fail("чистый план автора требует пустых text и overlays.");
    }
    if (purpose === "intrigue" || s.secret != null || s.revealAt != null) {
      if (!Array.isArray(s.secret) || !s.secret.length || !s.secret.every((v) => filled(v) && tokens(v).length)) {
        fail("secret — массив точных фраз, скрытых до ответа.");
      } else if (!Number.isFinite(s.revealAt) || s.revealAt < s.end || (ranges && !ranges.some((r) => r.sourceStart <= s.revealAt && s.revealAt < r.sourceEnd))) {
        fail("revealAt должен попасть в склейку не раньше конца сцены.");
      } else hidden.push(s);
    }
  }
  // Also inspect actual overlays, even when a title does not need its own scene.
  for (const s of hidden) for (const item of displayed) {
    if (item.start >= s.revealAt) continue;
    for (const phrase of s.secret) {
      if (contains(item.text.join(" "), phrase)) problems.push(`${item.id}: «${phrase}» выдаёт ответ до ${s.revealAt} с (${s.id}).`);
    }
  }
  return { problems: [...new Set(problems)], warnings };
}

async function optionalJson(dir, name) {
  try {
    return JSON.parse(await readFile(path.join(dir, name), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`${name}: ${error.message}`);
  }
}

// Never retrofit a running pre-v3 job or force a redesign for a local legacy revision.
export async function ensureDirection(dir) {
  const request = await optionalJson(dir, "request.json");
  const plan = await optionalJson(dir, "scenes.json");
  const required = request?.output?.scenesFormat === SCENES_FORMAT &&
    (!request.previousVersion || request.previousVersion.scenesFormat === SCENES_FORMAT);
  if (!required && plan?.format !== SCENES_FORMAT) return;
  const { problems } = await checkDirection(dir, plan, { request, enforce:true });
  if (problems.length) throw new Error("cutroom scenes check — исправь план до графики:\n" + problems.join("\n"));
}

async function publish(dir, name, text) {
  const target = path.join(dir, name);
  const temporary = target + "." + randomUUID() + ".tmp";
  await writeFile(temporary, text, { flag:"wx" });
  await rename(temporary, target);
}

export async function checkDirection(dir, plan, { request, enforce = false } = {}) {
  if (plan === undefined) plan = await optionalJson(dir, "scenes.json");
  const timeline = await optionalJson(dir, "timeline.json");
  if (!timeline) throw new Error("Сначала выполни cutroom cut.");
  const report = reviewDirection(plan, timeline);
  if (report.problems.length) return report;
  if (request === undefined) request = await optionalJson(dir, "request.json");
  if (request?.output?.scenesFormat !== SCENES_FORMAT || request.previousVersion || request.agent === "none") return report;

  // Regenerate from the current cut even on retries. Neither a stale board nor
  // editing the generated file can select another version's opening.
  const [style, motion] = request.reference
    ? await Promise.all([optionalJson(dir, STYLE_FILE), optionalJson(dir, "reference/motion.json")]) : [];
  const board = chooseOpening(plan, timeline, request, style, motion);
  if (!board) {
    report.problems.push("Добавь в карту начало склейки (первые 6 с), даже если там только автор. См. guide/direction.md.");
    return report;
  }
  await publish(dir, "opening.md", openingMarkdown(board));
  await publish(dir, "opening.json", JSON.stringify(board, null, 2) + "\n");
  const { message, mismatch } = openingNote(board, plan);
  if (!board.selected || (enforce && mismatch)) report.problems.push(message);
  else report.warnings.push(message);
  return { ...report, opening:board };
}
