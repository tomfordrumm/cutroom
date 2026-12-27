// Plan-only checks. No graphics, renderer or model required. Times are source seconds.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sourceRangeToProgram } from "./timeline.js";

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
    if (purpose === "demonstration" && filled(s.result)) {
      if ([s.before, s.action].some((v) => filled(v) && v.trim() === s.result.trim())) fail("result должен показывать перемену для пользователя.");
      if (/галочк|логотип|стрелк|пунктир|соединя/i.test(s.result)) warnings.push(`${id}: что изменилось для пользователя, если убрать графические обозначения?`);
    }
    if (!["author", "graphic"].includes(s.frame)) fail("frame — author или graphic.");
    if (!Array.isArray(s.text) || !s.text.every(filled)) fail("text — массив непустых экранных строк или [].");
    else {
      displayed.push({ id, start: s.start, text: s.text });
      const n = tokens([...new Set(s.text)].join(" ")).length;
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
  const { problems } = await checkDirection(dir, plan);
  if (problems.length) throw new Error("cutroom scenes check — исправь план до графики:\n" + problems.join("\n"));
}

export async function checkDirection(dir, plan) {
  if (plan === undefined) plan = await optionalJson(dir, "scenes.json");
  const timeline = await optionalJson(dir, "timeline.json");
  if (!timeline) throw new Error("Сначала выполни cutroom cut.");
  return reviewDirection(plan, timeline);
}
