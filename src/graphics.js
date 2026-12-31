// Motion graphics of a version: graphics.json (times in source seconds, so
// they survive a recut) drawn by the Remotion template in gfx/ over the cut.
//
//   graphics.json        theme, captions, overlays, audio — written by the agent
//   custom/<Name>.tsx    optional components written by the agent
//   graphics.placed.json overlays on program time (for the UI timeline)
import { fullwidthWarnings } from "./fullwidth-text.js";
import { reviewPictureChoices } from "./illustration-choice.js";
import { workflowProblems, workflowStyleError } from "./workflow.js";
import { actionFrames } from "./action-frames.js";
import { selectScenes } from "./scene-review.js";
import { libraryNames, checkLibrary } from "./library-choice.js";
import { orbitFace, orbitStage } from "../gfx/src/library/OrbitCards-model.js";
import { checkMatte, checkMatteRange, inspectOrbitMatte } from "./matte-overlay.js";
import { inspectPresenter, markPresenters, presenterFrames } from "./presenter.js";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "./config.js";
import { zoomFor, cameraPlan, readEyes, planPushes } from "./camera.js";
import { CUT_ROLES, CUT_TRANSITIONS, cutWarnings, isCutKind, PUNCH, PUNCH_LIMITS, punchFraming, punchWarnings } from "./cut-kinds.js";
import { exists, loadVersion, readJson, writeJson } from "./cut.js";
import { captionWords } from "./caption-words.js";
import { facesOnProgram } from "./faces.js";
import { versionPack } from "./packs.js";
import { CAPTIONS_DEFAULTS, validateCaptions, validateTheme, videoWordAccent } from "./theme.js";
import { MEDIA_MIME, resolveRef, versionVideoId } from "./library.js";
import { mediaAtSize } from "./media-copy.js";
import { measureTracks, trackGains } from "./sound.js";
import { sourceRangeToProgram, sourceToProgram } from "./timeline.js";

export const GRAPHICS_FORMAT = "cutroom-graphics-v1";
export const OVERLAY_TYPES = ["title", "fullscreen", "list", "stat", "lowerThird", "callout", "action", "workflow", "chat", "sticker", "zoom", "image", "video", "custom", "pack"];
export const AUDIO_TYPES = ["music", "sfx"];
// `volume` and `pauseVolume`: with sound settings frozen in the version they
// are multipliers (≤ 1) of the author's level relative to the voice; the
// numbers below are the linear volumes of older versions without them.
export const AUDIO_DEFAULTS = {
  // At 0.08 a mastered track sat about 10 dB under a talking-head voice in testing; 0.05 is 4 dB lower.
  music: { volume: 0.05, pauseVolume: 0.1, fadeIn: 0.5, fadeOut: 1.5, loop: true },
  sfx: { volume: 0.5, fadeIn: 0, fadeOut: 0.05 },
};
const TEMPLATE_SRC = path.join(config.root, "gfx", "src");
const NODE_MODULES = path.join(config.root, "node_modules");
const PYTHON = process.env.CUTROOM_PYTHON ?? "/opt/cutroom/py/bin/python3";
const VISION = path.join(config.root, "tools", "vision.py");
// Recorded at image build (Dockerfile); undefined lets Remotion find or fetch its own.
const BROWSER = (() => {
  try { return readFileSync(path.join(config.root, ".browser-path"), "utf8").trim() || undefined; } catch { return undefined; }
})();

// Left to itself, Remotion gives its compositor's frame cache half the free
// memory. On a 2-core 8 GB server without swap it grew to 3 GB beside Chrome
// and the kernel killed it (Compositor quit with signal SIGKILL). The cache and
// the Chrome tabs are bounded here; CUTROOM_RENDER_* in .env override.
export function renderLimits({ env = process.env, totalMem = os.totalmem(), cpus = os.availableParallelism(), jobs = 1 } = {}) {
  const GB = 1024 ** 3;
  const number = (name) => {
    const value = Number(env[name]);
    return Number.isInteger(value) && value > 0 ? value : null;
  };
  const cacheMb = number("CUTROOM_RENDER_CACHE_MB") ?? (totalMem < 12 * GB ? 512 : 1024);
  // A tab of Chrome with its share of the compositor: well under 1 GB as measured (three tabs over a 4K
  // clip took 2 GB in all), counted as 2 GB with room for WebGL and the app beside it. More than four
  // tabs is slower: they wait for the same compositor. Edits that may run at once share the memory.
  const tabs = Math.max(Math.floor(totalMem / (4 * GB)), Math.floor(totalMem / (2 * GB * jobs)));
  const concurrency = Math.min(cpus, number("CUTROOM_RENDER_CONCURRENCY") ?? Math.max(1, Math.min(4, Math.floor(cpus / 2), tabs)));
  return { concurrency, offthreadVideoCacheSizeInBytes: cacheMb * 1024 ** 2 };
}
// Video seeks can exceed the browser default when several editors render at once.
// This limit is per frame and applies to review stills as well as the final video.
const { concurrency: _tabs, ...COMPOSITOR } = { ...renderLimits(), timeoutInMilliseconds: 90000 };
void _tabs;
/** Tabs for one render, by the queue setting as it is now. */
async function renderTabs() {
  let jobs = 1;
  try {
    const [{ getSetting }, { jobConcurrency }] = await Promise.all([import("./db.js"), import("./queue.js")]);
    jobs = jobConcurrency(getSetting("jobConcurrency"));
  } catch { /* no database here: this render is alone */ }
  return renderLimits({ jobs }).concurrency;
}

// Loaded when something is drawn: most commands only read and check files.
const renderer = () => import("@remotion/renderer");
const require = createRequire(import.meta.url);
export async function customComponents(dir) {
  const names = await readdir(path.join(dir, "custom")).catch(() => []);
  return names.filter((name) => /^[A-Za-z][\w-]*\.tsx$/.test(name)).map((name) => name.replace(/\.tsx$/, ""));
}

/** graphics.json of the version, or null. Throws on invalid JSON. */
export async function readGraphics(dir) {
  const file = path.join(dir, "graphics.json");
  if (!(await exists(file))) return null;
  try { return JSON.parse(await readFile(file, "utf8")); } catch (error) { throw new Error(`graphics.json: неверный JSON (${error.message}).`); }
}

const finite = (value) => typeof value === "number" && Number.isFinite(value);

/** A file reference of graphics.json: problems are pushed, the resolved file returned. */
function checkFile(ref, kinds, where, problems, media) {
  if (typeof ref !== "string" || !ref.trim()) { problems.push(`${where}: нужен file — ссылка из media.md.`); return null; }
  if (!media) return { ref: ref.trim(), file: null };
  const resolved = resolveRef(ref, media);
  if (resolved.error) { problems.push(`${where}: ${resolved.error}.`); return null; }
  if (!kinds.includes(resolved.kind)) { problems.push(`${where}: «${resolved.ref}» — ${resolved.kind}, а нужен ${kinds.join(" или ")}.`); return null; }
  return resolved;
}

function validateAudio(list, { duration, problems, media, ids }) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) { problems.push("audio должен быть массивом."); return []; }
  const result = [];
  list.forEach((a, i) => {
    const where = `audio[${i}]${a?.id ? ` (${a.id})` : ""}`;
    const id = typeof a?.id === "string" && a.id ? a.id : `a${i + 1}`;
    if (ids.has(id)) problems.push(`${where}: id ${id} повторяется.`);
    ids.add(id);
    if (!AUDIO_TYPES.includes(a?.type)) { problems.push(`${where}: type должен быть music или sfx.`); return; }
    const file = checkFile(a.file, ["audio"], where, problems, media);
    if (!file) return;
    const defaults = AUDIO_DEFAULTS[a.type];
    // Volumes stay null when not given: the level then comes from the version's sound settings.
    const level = (key, max = 1) => {
      if (a[key] === undefined) return ["volume", "pauseVolume"].includes(key) ? null : defaults[key];
      if (!finite(a[key]) || a[key] < 0 || a[key] > max) { problems.push(`${where}: ${key} — число от 0 до ${max}.`); return defaults[key]; }
      return a[key];
    };
    const entry = { id, type: a.type, file: file.ref, volume: level("volume"), fadeIn: level("fadeIn", 10), fadeOut: level("fadeOut", 10), offset: level("offset", 36000) ?? 0 };
    if (a.type === "music") {
      const start = a.start === undefined ? 0 : Number(a.start);
      const end = a.end === undefined ? duration : Number(a.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || start > duration) {
        problems.push(`${where}: start/end — секунды исходника, 0 ≤ start < end ≤ ${duration.toFixed(2)}; без них музыка идёт весь ролик.`);
        return;
      }
      Object.assign(entry, { start, end: Math.min(end, duration), pauseVolume: level("pauseVolume"), loop: a.loop === undefined ? defaults.loop : a.loop === true });
    } else {
      const at = Number(a.at);
      if (!Number.isFinite(at) || at < 0 || at > duration) { problems.push(`${where}: at — секунда исходника, где звучит эффект (0…${duration.toFixed(2)}).`); return; }
      if (a.duration !== undefined && (!finite(a.duration) || a.duration <= 0)) { problems.push(`${where}: duration — секунды, больше 0.`); return; }
      Object.assign(entry, { at, duration: a.duration ?? null });
    }
    result.push(entry);
  });
  return result;
}

/**
 * Normalized graphics or an Error listing every problem. `pack` is the
 * version's taste pack: its components (type "pack") and default captions.
 * `media` ({ videoId, versionDir }) resolves file references; without it they are not checked.
 */
export function validateGraphics(raw, { duration, custom = [], pack = null, media = null }) {
  const problems = [];
  if (raw?.format !== GRAPHICS_FORMAT) problems.push(`format должен быть "${GRAPHICS_FORMAT}".`);
  const styleError = workflowStyleError(raw?.workflowStyle);
  if (styleError) problems.push(styleError);
  // The look: a named theme of the pack, then graphics.json's own overrides on top.
  const looks = pack?.looks ?? {};
  let look = null;
  if (raw?.look !== undefined) {
    if (looks[raw.look]) look = raw.look;
    else problems.push(`look: в пакете ${Object.keys(looks).length ? `есть стили ${Object.keys(looks).join(", ")}` : "нет стилей"}, «${raw.look}» нет.`);
  } else look = pack?.defaultLook ?? null;
  const theme = { ...(look ? looks[look].theme : {}), ...validateTheme(raw?.theme, problems, "theme") };
  // No "captions" key: the pack's captions. null/false or style "off": none.
  let captions = null;
  if (raw?.captions === undefined) captions = pack?.captions ? { ...pack.captions } : null;
  else if (raw.captions && raw.captions !== false) captions = { ...CAPTIONS_DEFAULTS, ...(pack?.captions ?? {}), ...validateCaptions(raw.captions, problems, "captions") };
  if (captions?.style === "off") captions = null;
  const packComponents = pack?.components ?? [];
  const overlays = [];
  const ids = new Set();
  (Array.isArray(raw?.overlays) ? raw.overlays : raw?.overlays === undefined ? [] : (problems.push("overlays должен быть массивом."), [])).forEach((o, i) => {
    const where = `overlays[${i}]${o?.id ? ` (${o.id})` : ""}`;
    const id = typeof o?.id === "string" && o.id ? o.id : `o${i + 1}`;
    if (ids.has(id)) problems.push(`${where}: id ${id} повторяется.`);
    ids.add(id);
    if (!OVERLAY_TYPES.includes(o?.type)) { problems.push(`${where}: type должен быть одним из ${OVERLAY_TYPES.join(", ")}.`); return; }
    const library = o.type === "custom" && !custom.includes(o.component) && libraryNames.includes(o.component);
    if (o.type === "custom" && !library && !custom.includes(o.component)) {
      problems.push(`${where}: нет custom/${o.component ?? "?"}.tsx (есть: ${custom.join(", ") || "ничего"}).`);
      return;
    }
    if (o.type === "pack" && !packComponents.includes(o.component)) {
      problems.push(`${where}: в пакете вкуса нет компонента ${o.component ?? "?"} (есть: ${packComponents.join(", ") || "ничего"}).`);
      return;
    }
    const start = Number(o.start), end = Number(o.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || start > duration) {
      problems.push(`${where}: start/end — секунды исходника, 0 ≤ start < end ≤ ${duration.toFixed(2)}.`);
      return;
    }
    if (o.props !== undefined && (typeof o.props !== "object" || Array.isArray(o.props))) { problems.push(`${where}: props должен быть объектом.`); return; }
    if (library) {
      try { checkLibrary(o.component, o.props ?? {}, Math.min(end, duration)-start); }
      catch (err) { problems.push(where + ": " + err.message); return; }
      if (o.component === "OrbitCards") {
        if (captions && captions.position !== "bottom") {
          problems.push(where + ": OrbitCards нужны нижние титры (position: bottom).");
          return;
        }
        if (!checkFile(o.props.file, ["video"], where + " OrbitCards (повтори cutroom matte " + start + " " + end + ")", problems, media)) return;
        o = { ...o, props: { ...o.props, backdrop: "video" } };
      }
      if (o.component !== "ClickCue") o = {...o,props:{...o.props,fullFrame:true}};
    }
    if (o.type === "workflow") {
      if (/\{(?:title|body|text|button|(?:item|source|name)[1-4])\}/.test(JSON.stringify(o.props ?? {})))
        problems.push(where + ": заполни пустые поля шаблона из recipes.json материалом текущего ролика.");
      // Materialize the default without touching the saved plan or other overlay types.
      if (raw.workflowStyle !== undefined && o.props?.workflowStyle === undefined)
        o = { ...o, props: { ...o.props, workflowStyle: raw.workflowStyle } };
      for (const msg of workflowProblems(o.props, { duration: Math.min(end, duration) - start, illustrations: pack?.illustrations ?? [] })) problems.push(where + ": " + msg);
    }
    if (o.type === "zoom" && o.props?.mode === "push") {
      for (const [key, min, max] of [["scale", 1, 1.5], ["x", 0, 1], ["y", 0, 1]]) {
        const value = o.props[key];
        if (value !== undefined && (!Number.isFinite(value) || value < min || value > max)) problems.push(`${where}: ${key} от ${min} до ${max}.`);
      }
    }
    if (o.type === "image" || o.type === "video") {
      const file = checkFile(o.props?.file, [o.type], `${where}.props`, problems, media);
      if (!file) return;
      // A clip rendered with alpha (.webm) is drawn over the video, not on a black frame.
      const alpha = o.type === "video" && file.ref.startsWith("clips/") && /\.webm$/i.test(file.ref);
      o = { ...o, props: { ...o.props, file: file.ref, ...(alpha ? { transparent: true } : {}) } };
    }
    if (o.type === "sticker" && o.props?.file !== undefined) {
      // A picture generated for this video instead of one from the pack.
      if (!String(o.props.file).startsWith("images/")) { problems.push(`${where}: props.file у sticker — сгенерированная картинка images/<имя>.png; иллюстрации пакета — через props.id.`); return; }
      const file = checkFile(o.props.file, ["image"], `${where}.props`, problems, media);
      if (!file) return;
      o = { ...o, props: { ...o.props, file: file.ref } };
    } else if (o.type === "sticker") {
      const known = (pack?.illustrations ?? []).map((i) => i.id);
      if (!known.length) { problems.push(`${where}: в пакете вкуса нет иллюстраций, sticker недоступен.`); return; }
      if (!known.includes(o.props?.id)) { problems.push(`${where}: props.id — id иллюстрации из illustrations.md, «${o.props?.id ?? ""}» нет.`); return; }
    }
    if ((o.type === "custom" || o.type === "pack") && o.props?.files !== undefined) {
      // Pictures a component draws itself (BeforeAfter): name → file reference; the component gets URLs.
      const files = o.props.files;
      if (!files || typeof files !== "object" || Array.isArray(files)) { problems.push(`${where}: props.files — объект { имя: "images/…" | "assets/…" | "library/other/…" }.`); return; }
      const resolved = {};
      for (const [name, ref] of Object.entries(files)) {
        const file = checkFile(ref, ["image"], `${where}.props.files.${name}`, problems, media);
        if (!file) return;
        resolved[name] = file.ref;
      }
      o = { ...o, props: { ...o.props, files: resolved } };
    }
    if (o.type === "chat" && !chatValid(o.props, where, problems, { start, end })) return;
    overlays.push({ id, type: o.type, component: o.type === "custom" || o.type === "pack" ? o.component : undefined, start, end: Math.min(end, duration), props: o.props ?? {} });
  });
  const audio = validateAudio(raw?.audio, { duration, problems, media, ids });
  const cuts = validateCuts(raw?.cuts, { duration, problems });
  if (problems.length) throw new Error(`graphics.json не прошёл проверку:\n- ${problems.join("\n- ")}`);
  return { format: GRAPHICS_FORMAT, look, theme, captions, overlays, audio, cuts };
}

export { CUT_TRANSITIONS };
const DIRECTIONS = ["left", "right", "up", "down"];

/**
 * graphics.json `cuts`: [{ at, kind, role?, seconds?, direction?, blur?, seed?, x?, y? }], `at` a source second at a join.
 * `kind: "punch"` is no transition: { at, kind, role?, scale?, x?, y? }, a cut to a closer framing (src/cut-kinds.js).
 */
function validateCuts(list, { duration, problems }) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) { problems.push("cuts должен быть массивом."); return []; }
  return list.flatMap((c, i) => {
    const where = `cuts #${i + 1}`;
    const at = Number(c?.at);
    if (!Number.isFinite(at) || at < 0 || at > duration) { problems.push(`${where}: at — секунда исходника у стыка (0–${duration.toFixed(2)}).`); return []; }
    if (!isCutKind(c?.kind)) { problems.push(`${where}: kind — один из ${[PUNCH, ...Object.keys(CUT_TRANSITIONS)].join(", ")}.`); return []; }
    if (c.role !== undefined && !CUT_ROLES.includes(c.role)) { problems.push(`${where}: role — ${CUT_ROLES.join(", ")}.`); return []; }
    if (c.kind === PUNCH) {
      const [min, max] = PUNCH_LIMITS;
      if (c.scale !== undefined && !(Number(c.scale) >= min && Number(c.scale) <= max)) { problems.push(`${where}: scale — насколько крупнее план, ${min}–${max}.`); return []; }
      for (const axis of ["x", "y"]) if (c[axis] !== undefined && !(Number(c[axis]) >= 0 && Number(c[axis]) <= 1)) { problems.push(`${where}: ${axis} — доля кадра 0–1.`); return []; }
      const point = (key) => (c[key] === undefined ? undefined : Number(c[key]));
      return [{ at, kind: PUNCH, role: c.role ?? "jump", seconds: 0, scale: point("scale"), x: point("x"), y: point("y") }];
    }
    const seconds = c.seconds === undefined ? CUT_TRANSITIONS[c.kind] : Number(c.seconds);
    if (!(seconds >= 0.1 && seconds <= 2)) { problems.push(`${where}: seconds — длина перехода, 0,1–2 с.`); return []; }
    if (c.direction !== undefined && !DIRECTIONS.includes(c.direction)) { problems.push(`${where}: direction — ${DIRECTIONS.join(", ")}.`); return []; }
    if (c.blur !== undefined && !(Number(c.blur) >= 0 && Number(c.blur) <= 80)) { problems.push(`${where}: blur — 0–80.`); return []; }
    for (const axis of ["x", "y"]) {
      if (c[axis] !== undefined && !(Number(c[axis]) >= 0 && Number(c[axis]) <= 1)) { problems.push(`${where}: ${axis} — доля кадра 0–1.`); return []; }
    }
    const point = (axis) => (c[axis] === undefined ? undefined : Number(c[axis]));
    return [{ at, kind: c.kind, role: c.role, seconds, direction: c.direction, blur: c.blur === undefined ? undefined : Number(c.blur), seed: c.seed, x: point("x"), y: point("y") }];
  });
}

/** Centre of the author's face near program second `t` as { x, y } of the frame, or {} without one. */
export function faceAt(faces, t) {
  let best = null;
  for (const sample of faces ?? []) if (sample.box && Math.abs(sample.t - t) < 0.6 && (!best || Math.abs(sample.t - t) < Math.abs(best.t - t))) best = sample;
  if (!best) return {};
  const [x, y, w, h] = best.box;
  return { x: Math.round((x + w / 2) * 1000) / 1000, y: Math.round((y + h / 2) * 1000) / 1000 };
}

/** How far from a join `at` may be and still name it, seconds of source. */
const JOIN_REACH = 0.5;

/**
 * The join each cut names: `a` is the segment before it. A join is the end of
 * one segment and the start of the next; the nearest within JOIN_REACH wins.
 */
export function placeCuts(cuts, segments) {
  const warnings = [];
  const joins = [];
  const taken = new Set();
  for (const cut of cuts ?? []) {
    let best = null;
    for (let a = 0; a < segments.length - 1; a++) {
      const distance = Math.min(Math.abs(cut.at - segments[a].sourceEnd), Math.abs(cut.at - segments[a + 1].sourceStart));
      if (distance <= JOIN_REACH && (!best || distance < best.distance)) best = { a, distance };
    }
    if (!best) { warnings.push(`cuts: у ${cut.at} с исходника нет стыка ближе ${JOIN_REACH} с, переход не показан.`); continue; }
    if (taken.has(best.a)) { warnings.push(`cuts: на стыке у ${cut.at} с уже есть переход, второй не показан.`); continue; }
    taken.add(best.a);
    joins.push({ ...cut, a: best.a, programAt: segments[best.a + 1].programStart });
  }
  return { joins: joins.sort((x, y) => x.a - y.a), warnings };
}

/**
 * The composition's `video` from a pieces manifest: composition frames per
 * piece and a window per transition, centred on the join and limited by the
 * handles and by half of each piece, so windows never overlap.
 */
export function piecesVideo(manifest, urls, joins, fps) {
  const pieces = manifest.pieces.map((p) => ({
    url: urls[p.file],
    from: Math.round(p.programStart * fps),
    to: Math.round(p.programEnd * fps),
    offset: (p.handleBefore - p.programStart) * fps,
    head: Math.floor(p.handleBefore * fps + 1e-6),
    tail: Math.floor(p.handleAfter * fps + 1e-6),
  }));
  const transitions = [];
  const warnings = [];
  for (const join of joins) {
    const left = pieces[join.a], right = pieces[join.a + 1];
    if (!left || !right || join.kind === PUNCH) continue;
    const frames = Math.max(2, Math.round(join.seconds * fps));
    const before = Math.min(Math.floor(frames / 2), right.head, Math.floor((left.to - left.from) / 2));
    const after = Math.min(frames - Math.floor(frames / 2), left.tail, Math.floor((right.to - right.from) / 2));
    if (before + after < 2) { warnings.push(`cuts: на стыке ${join.programAt} с склейки нет запаса кадров, переход не показан.`); continue; }
    if (before + after < frames) warnings.push(`cuts: на стыке ${join.programAt} с склейки переход укорочен до ${before + after} кадров: не хватило запаса или куска.`);
    transitions.push({ a: join.a, start: right.from - before, end: right.from + after, kind: join.kind, direction: join.direction, blur: join.blur, seed: join.seed, x: join.x, y: join.y });
  }
  return { video: { pieces: pieces.map(({ url, from, to, offset }) => ({ url, from, to, offset })), transitions }, warnings };
}

/** A chat's messages: role, text and when each appears (source seconds inside the element). */
function chatValid(props, where, problems, { start, end }) {
  const messages = props?.messages;
  if (!Array.isArray(messages) || !messages.length) { problems.push(`${where}: props.messages — массив сообщений { role, text, type: [начало, конец] | at }.`); return false; }
  let ok = true;
  messages.forEach((m, i) => {
    const at = `${where}.messages[${i}]`;
    if (!["user", "assistant"].includes(m?.role)) { problems.push(`${at}.role: user или assistant.`); ok = false; }
    if (typeof m?.text !== "string" || !m.text.trim()) { problems.push(`${at}.text: текст сообщения.`); ok = false; }
    const inside = (t) => finite(t) && t >= start - 0.01 && t <= end + 0.01;
    if (m?.type !== undefined) {
      if (m.role !== "user") { problems.push(`${at}.type: набор в поле ввода бывает только у user.`); ok = false; }
      else if (!Array.isArray(m.type) || m.type.length !== 2 || !inside(m.type[0]) || !inside(m.type[1]) || m.type[1] <= m.type[0]) { problems.push(`${at}.type: [начало, конец] набора — секунды исходника внутри элемента (${start}–${end}).`); ok = false; }
    } else if (!inside(m?.at)) { problems.push(`${at}.at: секунда исходника внутри элемента (${start}–${end}), когда сообщение появляется; у вопроса, который набирается, вместо at — type.`); ok = false; }
  });
  return ok;
}

const nodeLabel = (value) => (typeof value === "string" ? value : value?.label ?? "");
const label = (o) => String(o.type === "action"
  ? [nodeLabel(o.props.subject), o.props.action, nodeLabel(o.props.object), nodeLabel(o.props.result)].filter(Boolean).join(" → ")
  : o.type === "chat" ? `${o.props.app ?? "чат"}: ${(o.props.messages ?? []).map((m) => m.text).join(" / ")}`
  : o.type === "sticker" ? `${o.props.id ?? o.props.file}${o.props.caption ? `: ${o.props.caption}` : ""}`
  : o.type === "custom" && o.component === "OrbitCards" && o.props.matte ? o.props.items[o.props.selected] + " → " + o.props.result
  : o.props.text ?? o.props.title ?? o.props.value ?? (o.props.file ? path.basename(String(o.props.file)) : null) ?? o.component ?? o.type).slice(0, 60);

/** Files a graphics.json uses (references), for freezing into the version. */
export function graphicsMediaRefs(graphics) {
  return [
    ...graphics.overlays.filter((o) => o.type === "image" || o.type === "video" || (o.type === "custom" && o.component === "OrbitCards" && o.props.matte) || (o.type === "sticker" && o.props.file)).map((o) => o.props.file),
    ...graphics.overlays.flatMap((o) => (o.type === "custom" || o.type === "pack") && o.props?.files ? Object.values(o.props.files) : []),
    ...(graphics.audio ?? []).map((a) => a.file),
  ].filter((ref, i, all) => all.indexOf(ref) === i);
}

/** Overlays on program time and frames; overlays lying wholly in cut parts are dropped with a warning. */
export function placeGraphics(graphics, timeline, fps) {
  const warnings = [];
  const overlays = graphics.overlays.flatMap((o) => {
    const range = sourceRangeToProgram(timeline.segments, o.start, o.end);
    if (!range) { warnings.push(`${o.id}: ${o.start}–${o.end} с исходника целиком вырезано, элемент не показан.`); return []; }
    const from = Math.round(range.start * fps), to = Math.round(range.end * fps);
    if (to - from < 3) { warnings.push(`${o.id}: после склейки остаётся меньше 0,1 с.`); return []; }
    // Moments inside a chat are source seconds too: frames of the element after the cut.
    const local = (t) => {
      let at = sourceToProgram(timeline.segments, t);
      if (at === null) {
        // Inside a cut: the next moment that stays.
        at = timeline.segments.find((seg) => seg.sourceStart >= t)?.programStart ?? range.end;
        warnings.push(`${o.id}: момент ${t} с исходника внутри чата вырезан, сообщение сдвинуто к следующему оставшемуся.`);
      }
      return Math.max(0, Math.min(to - from, Math.round((at - range.start) * fps)));
    };
    const props = o.type === "chat"
      ? { ...o.props, messages: o.props.messages.map((m) => ({ ...m, frames: m.type ? { typeFrom: local(m.type[0]), typeTo: local(m.type[1]) } : { at: local(m.at) } })) }
      : o.props;
    return [{ ...o, props, from, to, programStart: range.start, programEnd: range.end, label: label(o) }];
  });
  // Music plays on without cuts from where its source interval begins; a sound effect sits on its source second.
  const total = Math.round(timeline.duration * fps);
  const audio = (graphics.audio ?? []).flatMap((a) => {
    if (a.type === "music") {
      const range = sourceRangeToProgram(timeline.segments, a.start, a.end);
      if (!range) { warnings.push(`${a.id}: музыка целиком в вырезанной части.`); return []; }
      return [{ ...a, from: Math.round(range.start * fps), to: Math.round(range.end * fps), programStart: range.start, programEnd: range.end }];
    }
    const at = sourceToProgram(timeline.segments, a.at);
    if (at === null) { warnings.push(`${a.id}: момент ${a.at} с исходника вырезан, эффект не звучит.`); return []; }
    const from = Math.round(at * fps);
    const to = a.duration ? Math.min(total, from + Math.max(1, Math.round(a.duration * fps))) : total;
    return to > from ? [{ ...a, from, to, programStart: at, programEnd: to / fps }] : [];
  });
  markPresenters(overlays);
  return { overlays, audio, warnings };
}

export const timelineFps = (timeline) => Math.round(timeline.frameRate.numerator / timeline.frameRate.denominator);

async function filesUnder(root) {
  const result = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) result.push(path.join(entry.parentPath ?? entry.path, entry.name));
  }
  return result.sort();
}

const fontFormat = (file) => ({ woff2: "woff2", woff: "woff", ttf: "truetype", otf: "opentype" })[path.extname(file).slice(1).toLowerCase()];

/** Write the version's pack into the bundle source: info.json, fonts.css, components/, fonts/. */
async function writePackSource(srcDir, pack) {
  const target = path.join(srcDir, "pack");
  if (!pack) return;
  for (const sub of ["components", "fonts", "assets", "illustrations"]) {
    if (await exists(path.join(pack.dir, sub))) await cp(path.join(pack.dir, sub), path.join(target, sub), { recursive: true });
  }
  const pictures = pack.illustrations ?? [];
  await writeFile(path.join(target, "illustrations.ts"), [
    "// Generated from the pack's illustrations.json.",
    'import type { IllustrationAsset } from "./illustrations.types"',
    ...pictures.map((item, i) => `import i${i} from ${JSON.stringify(`./${item.file}`)}`),
    "export type { IllustrationAsset }",
    `export const ILLUSTRATIONS: Record<string, IllustrationAsset> = {${pictures.map((item, i) => `\n  ${JSON.stringify(item.id)}: { src: i${i} as unknown as string, width: ${item.width}, height: ${item.height}${item.anchor ? `, anchor: ${JSON.stringify(item.anchor)}` : ""} },`).join("")}\n}`,
    "",
  ].join("\n"));
  await writeFile(path.join(target, "info.json"), JSON.stringify({
    id: pack.id, name: pack.name, version: pack.version, theme: pack.theme, captions: pack.captions, replaces: pack.replaces, fullFrame: pack.fullFrame,
    fonts: pack.fonts.map(({ family, weight, style }) => ({ family, weight, style })),
  }));
  await writeFile(path.join(target, "fonts.css"), pack.fonts.map((font) =>
    `@font-face { font-family: ${JSON.stringify(font.family)}; src: url(${JSON.stringify(`./${font.file}`)}) format("${fontFormat(font.file)}"); font-weight: ${font.weight}; font-style: ${font.style}; font-display: block;${font.unicodeRange ? ` unicode-range: ${font.unicodeRange};` : ""} }`).join("\n"));
}

/** Remotion bundle of the template plus this version's pack and custom components, cached by content. */
async function bundleFor(dir, onProgress = () => {}) {
  const gfxDir = path.join(dir, ".gfx");
  const bundleDir = path.join(gfxDir, "bundle");
  const hash = createHash("sha256");
  for (const file of await filesUnder(TEMPLATE_SRC)) hash.update(file).update(await readFile(file));
  const custom = await customComponents(dir);
  for (const name of custom) hash.update(name).update(await readFile(path.join(dir, "custom", `${name}.tsx`)));
  const pack = await versionPack(dir);
  if (pack) for (const file of await filesUnder(pack.dir)) hash.update(path.relative(pack.dir, file)).update(await readFile(file));
  const key = hash.digest("hex");
  const stampFile = path.join(gfxDir, "bundle.hash");
  if ((await exists(path.join(bundleDir, "index.html"))) && (await readFile(stampFile, "utf8").catch(() => "")) === key) return bundleDir;

  onProgress("Собираю графику");
  await rm(gfxDir, { recursive: true, force: true });
  await mkdir(gfxDir, { recursive: true });
  const srcDir = path.join(gfxDir, "src");
  await cp(TEMPLATE_SRC, srcDir, { recursive: true });
  for (const name of custom) await cp(path.join(dir, "custom", `${name}.tsx`), path.join(srcDir, "custom", `${name}.tsx`));
  await writePackSource(srcDir, pack);
  // Rspack comes with Remotion's bundler and builds the same bundle several times faster than its webpack.
  const { bundle } = await import("@remotion/bundler");
  const { ProvidePlugin } = require("@rspack/core");
  await bundle({ entryPoint: path.join(srcDir, "index.tsx"), outDir: bundleDir, rootDir: gfxDir, enableCaching: false, rspack: true, rspackOverride: (defaults) => ({
    ...defaults,
    // JSX compiles to React.createElement: components work without importing React themselves.
    plugins: [...(defaults.plugins ?? []), new ProvidePlugin({ React: "react" })],
    resolve: {
      ...defaults.resolve,
      alias: { ...(defaults.resolve?.alias ?? {}), cutroom$: path.join(srcDir, "api.ts") },
      modules: [...(defaults.resolve?.modules ?? ["node_modules"]), NODE_MODULES],
    },
  }) });
  await writeFile(stampFile, key);
  return bundleDir;
}

/** Serve files over HTTP with Range support for the renderer's decoders: { name: path } → { urls, close }. */
async function serveFiles(files) {
  const names = Object.keys(files);
  const sizes = Object.fromEntries(await Promise.all(names.map(async (name) => [name, (await stat(files[name])).size])));
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://localhost").pathname.slice(1));
    if (!Object.hasOwn(files, name)) { res.writeHead(404); res.end(); return; }
    const file = files[name];
    const size = sizes[name];
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    const headers = { "content-type": MEDIA_MIME[path.extname(file).toLowerCase()] ?? "video/mp4", "accept-ranges": "bytes" };
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : size - Number(range[2]);
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
      createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { ...headers, "content-length": size });
      createReadStream(file).pipe(res);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  return {
    urls: Object.fromEntries(names.map((name) => [name, base + encodeURIComponent(name)])),
    // The render is over: a connection left open by its decoder must not hold it up.
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

/** Everything a render needs: validated graphics placed on the version's timeline. */
export async function prepareGraphics(dir, duration) {
  const raw = await readGraphics(dir);
  if (!raw) return null;
  const pack = await versionPack(dir);
  const media = { videoId: await versionVideoId(dir), versionDir: dir };
  const custom = await customComponents(dir);
  const graphics = validateGraphics(raw, { duration, custom, pack, media });
  if (graphics.captions?.style === "plain" && await exists(path.join(dir, "reference", "motion.json"))) {
    const accent = videoWordAccent(graphics.theme.accent ?? pack?.theme?.accent);
    if (accent) graphics.captions.videoAccent = accent;
  }
  const timeline = await readJson(path.join(dir, "timeline.json"));
  const fps = timelineFps(timeline);
  const isOrbit = o => o.type === "custom" && o.component === "OrbitCards" && !custom.includes(o.component);
  for (const o of graphics.overlays) {
    if (isOrbit(o)) checkMatteRange(o, timeline);
    else checkMatte(o, timeline);
  }
  const { overlays, audio, warnings: placing } = placeGraphics(graphics, timeline, fps);
  for (const o of overlays) {
    if (o.type === "custom" && !custom.includes(o.component) && libraryNames.includes(o.component))
      checkLibrary(o.component, o.props, (o.to - o.from) / fps);
  }
  const pictureIssues = reviewPictureChoices(overlays, fps);
  const { joins, warnings: joining } = placeCuts(graphics.cuts, timeline.segments);
  // A full-frame graphic over any part of a transition hides it: scenes often start or end right at a join.
  const hidden = joins.flatMap((join) => {
    const cover = overlays.find((o) => isFullFrame(o, pack) && o.programStart < join.programAt + join.seconds / 2 && o.programEnd > join.programAt - join.seconds / 2);
    if (!cover) return [];
    return [join.kind === PUNCH
      ? `cuts: стык у ${join.at} с закрыт полноэкранным ${cover.id} — смена плана punch под ним не видна. Убери punch или поставь на открытый стык.`
      : `cuts: стык у ${join.at} с закрыт полноэкранным ${cover.id} — переход ${join.kind} не будет виден целиком. Убери его или поставь на открытый стык.`];
  });
  const faces = facesOnProgram(await readJson(path.join(dir, "faces.json")).catch(() => null), timeline.segments);
  const framing = punchFraming(joins, timeline.segments, faces);
  const warnings = [...placing, ...pictureIssues.map(x => x.id + ": " + x.message), ...joining, ...cutWarnings(joins, pack?.cuts ?? null), ...hidden, ...punchWarnings(joins, framing)];
  warnings.push(...await fullwidthWarnings(dir, overlays, custom));
  planPushes(overlays, timeline.segments, fps, warnings);
  let unavailable;
  const samples = await readEyes(dir, timeline, fps).catch((error) => {
    unavailable = error.code === "ENOENT" ? "нет склейки или детектора" : error.message.split("\n")[0].slice(0, 150);
    return {};
  });
  const camera = cameraPlan({ timeline, fps, framing, joins, overlays, faces, samples,
    hidden: (frame) => overlays.some((o) => isFullFrame(o, pack) && o.from <= frame && frame < o.to) });
  if (unavailable) camera.warnings.push(`Проверка глаз пропущена (${unavailable}).`);
  warnings.push(...camera.warnings);
  const mediaFiles = Object.fromEntries(graphicsMediaRefs(graphics).map((ref) => [ref, resolveRef(ref, media).file]));
  for (const o of overlays.filter(isOrbit)) {
    const { width, height } = await inspectOrbitMatte(mediaFiles[o.props.file], o.props.matte);
    const face = orbitFace(faces, o.from, o.to, fps, width, height);
    if (!face) warnings.push(o.id + ": лицо не найдено. Проверь боковой проход и подбородок вручную.");
    const bottom = height - safeArea(width, height).bottom - (graphics.captions ? 170 * width / 1080 : 0);
    orbitStage(width, height, bottom, face);
  }
  const levels = await audioLevels(dir, audio, mediaFiles);
  await writeJson(path.join(dir, "graphics.placed.json"), {
    fps,
    warnings,
    overlays: overlays.map(({ id, type, component, label: text, programStart, programEnd, start, end }) => ({
      id, type, component, label: text, start: programStart, end: programEnd, sourceStart: start, sourceEnd: end,
    })),
    audio: audio.map(({ id, type, file, programStart, programEnd, volume, pauseVolume }) => ({ id, type, file, start: programStart, end: programEnd, volume, pauseVolume })),
    sound: levels,
    cuts: joins.map(({ at, kind, role, seconds, programAt }) => ({ at, kind, role, seconds, start: programAt })),
    framing, camera,
  });
  // Use only the dictionary frozen into this version. Old standalone
  // exports may have the local packet but no analysis directory.
  const transcript = graphics.captions ? await loadVersion(dir).then(v=>v.packet.transcript)
    .catch(()=>readJson(path.join(dir,"review.json")).then(p=>p.transcript).catch(()=>null)) : null;
  return { graphics, timeline, captionWords:captionWords(transcript,timeline), fps, overlays, audio, joins, framing, camera, warnings, pictureIssues, faces, pack, mediaFiles, sound: levels };
}

/**
 * Turns the agent's volumes into linear Remotion volumes, in place. With
 * sound settings: relative to the measured voice and each file's loudness.
 * Without (older versions): the linear volumes as written, defaults filled.
 */
async function audioLevels(dir, audio, mediaFiles) {
  const context = await readJson(path.join(dir, "context.json")).catch(() => ({}));
  const settings = context.sound ?? null;
  const voiceLufs = settings ? (await readJson(path.join(dir, "out", "cut.json")).catch(() => ({}))).voiceLufs ?? null : null;
  const loudness = settings && voiceLufs != null && audio.length
    ? await measureTracks(dir, Object.fromEntries(audio.map((a) => [a.file, { file: mediaFiles[a.file], type: a.type }])))
    : {};
  for (const track of audio) {
    const defaults = AUDIO_DEFAULTS[track.type];
    const gains = settings && voiceLufs != null
      ? trackGains({ type: track.type, fileLufs: loudness[track.file], voiceLufs, settings, volume: track.volume ?? 1, pauseVolume: track.pauseVolume ?? 1 })
      : null;
    track.volume = gains?.volume ?? track.volume ?? defaults.volume;
    if (track.type === "music") track.pauseVolume = gains?.pauseVolume ?? track.pauseVolume ?? defaults.pauseVolume;
  }
  return settings ? { settings, voiceLufs, files: loudness } : null;
}

/** Props as the template gets them: file references become URLs the renderer can fetch. */
function overlayProps(type, props, mediaUrls) {
  if ((type === "custom" || type === "pack") && props.files) {
    return { ...props, files: Object.fromEntries(Object.entries(props.files).map(([name, ref]) => [name, mediaUrls[ref]])) };
  }
  return props.file ? { ...props, src: mediaUrls[props.file] } : props;
}

function inputProps(prepared, { videoUrl, video = null, audioUrl = null, mediaUrls = {}, width, height, isolate = null }) {
  const { graphics, timeline, fps, overlays, faces, audio } = prepared;
  return {
    videoUrl,
    video,
    audioUrl,
    width,
    height,
    fps,
    durationInFrames: Math.max(1, Math.round(timeline.duration * fps)),
    theme: graphics.theme,
    captions: graphics.captions,
    words: prepared.captionWords,
    overlays: overlays.map(({ id, type, component, from, to, props }) => ({ id, type, component, from, to, props: overlayProps(type, props, mediaUrls) })),
    faces: faces.map(({ t, box }) => ({ t, box })),
    // Close pieces after punch cuts, in composition frames like the pieces.
    framing: (prepared.framing ?? []).map(({ piece, start, end, scale, x, y }) => ({ piece, from: Math.round(start * fps), to: Math.round(end * fps), scale, x, y })),
    audio: audio.map(({ id, type, file, from, to, volume, pauseVolume, fadeIn, fadeOut, offset, loop }) => ({ id, type, src: mediaUrls[file], from, to, volume, pauseVolume, fadeIn, fadeOut, offset, loop })),
    musicDuck: prepared.sound?.settings?.duck ?? null,
    isolate,
  };
}

/**
 * `base` is the joined video (a path), or { pieces, voice }: a pieces folder
 * of core renderPieces and the joined sound to play under it (null for stills).
 * `extra` is added to the props of the composition `id`.
 */
async function withComposition(dir, prepared, base, size, onProgress, fn, { id = "Cutroom", extra = {}, browser = undefined } = {}) {
  const [serveUrl, mediaFiles, { selectComposition }] = await Promise.all([bundleFor(dir, onProgress), mediaAtSize(prepared.mediaFiles, size), renderer()]);
  const split = typeof base === "string" ? null : base;
  const manifest = split ? await readJson(path.join(split.pieces, "manifest.json")) : null;
  if (manifest && manifest.pieces.length !== prepared.timeline.segments.length) throw new Error("Куски видео не совпадают со склейкой: пересоберите их.");
  const pieceFiles = manifest ? Object.fromEntries(manifest.pieces.map((p) => [`pieces/${p.file}`, path.join(split.pieces, p.file)])) : {};
  // The cut and every file graphics.json uses, under names the renderer can fetch.
  const server = await serveFiles({ ...(split ? { ...(split.voice ? { "voice.m4a": split.voice } : {}), ...pieceFiles } : { "video.mp4": base }), ...mediaFiles });
  try {
    const { "video.mp4": videoUrl = null, "voice.m4a": audioUrl = null, ...urls } = server.urls;
    const mediaUrls = Object.fromEntries(Object.entries(urls).filter(([name]) => !Object.hasOwn(pieceFiles, name)));
    // Without its own point, a cut centres on the author's face at the join.
    const joins = prepared.joins.map((join) => ({ ...join, ...faceAt(prepared.faces, join.programAt), ...Object.fromEntries(["x", "y"].filter((k) => join[k] !== undefined).map((k) => [k, join[k]])) }));
    const pieces = manifest ? piecesVideo(manifest, Object.fromEntries(manifest.pieces.map((p) => [p.file, urls[`pieces/${p.file}`]])), joins, prepared.fps) : null;
    if (pieces) prepared.warnings.push(...pieces.warnings);
    const inputs = inputProps(prepared, { videoUrl, video: pieces?.video ?? null, audioUrl, mediaUrls, ...size }), props = { ...inputs, ...extra };
    const composition = await selectComposition({ serveUrl, id, inputProps: props, logLevel: "error", browserExecutable: BROWSER, puppeteerInstance: await browser, ...COMPOSITOR });
    return await fn({ serveUrl, composition, props });
  } finally {
    await server.close();
  }
}

/**
 * Many stills in one render: `shots` are { frame, output, isolate? }, each
 * written as a PNG. Over out/cut.mp4 unless `base` says otherwise. Returns the
 * inner insets measured in each shot with an isolated overlay (null: not measured).
 */
async function renderShots(dir, prepared, size, shots, { onProgress = () => {}, base = path.join(dir, "out", "cut.mp4") } = {}) {
  if (!shots.length) return [];
  const { openBrowser, renderFrames } = await renderer();
  const last = Math.max(0, Math.round(prepared.timeline.duration * prepared.fps) - 1);
  // The same picture is drawn once; neighbours in time stay neighbours, so the decoder rarely seeks.
  const drawn = new Map();
  shots.forEach(({ frame, isolate = null }, i) => {
    const shot = { frame: Math.min(last, Math.max(0, frame)), isolate };
    const key = JSON.stringify(shot);
    if (!drawn.has(key)) drawn.set(key, { shot, wanted: [] });
    drawn.get(key).wanted.push(i);
  });
  const list = [...drawn.values()].sort((a, b) => Number(Boolean(a.shot.isolate)) - Number(Boolean(b.shot.isolate)) || a.shot.frame - b.shot.frame);
  const insets = shots.map(() => null);
  const opening = openBrowser("chrome", { browserExecutable: BROWSER, logLevel: "error" });
  opening.catch(() => {});
  try {
    await withComposition(dir, prepared, base, size, onProgress, async ({ serveUrl, composition, props }) => {
      const writes = [];
      let told = 0;
      await renderFrames({
        composition, serveUrl, inputProps: props, frames: list.map((_, i) => i), outputDir: null, imageFormat: "png", muted: true, logLevel: "error",
        browserExecutable: BROWSER, puppeteerInstance: await opening, concurrency: Math.min(await renderTabs(), list.length), ...COMPOSITOR,
        onStart: () => {},
        onFrameUpdate: (done) => {
          const quarter = Math.floor((done / list.length) * 4);
          if (list.length >= 12 && quarter > told && quarter < 4) { told = quarter; onProgress(`Кадры графики · ${quarter * 25}%`); }
        },
        onFrameBuffer: (buffer, i) => { for (const n of list[i].wanted) writes.push(writeFile(shots[n].output, buffer)); },
        onBrowserLog: ({ text }) => {
          if (!text?.startsWith("CUTROOM_INSETS:")) return;
          try {
            const result = JSON.parse(text.slice("CUTROOM_INSETS:".length));
            const entry = list[result.shot];
            if (entry?.shot.frame === result.frame && entry.shot.isolate && Array.isArray(result.measures)) for (const n of entry.wanted) insets[n] = result.measures;
          } catch { /* Ignore unrelated component logs. */ }
        },
      });
      await Promise.all(writes);
    }, { id: "Shots", extra: { shots: list.map(({ shot }) => shot), audio: [] }, browser: opening });
  } finally {
    await opening.then((browser) => browser.close({ silent: true })).catch(() => {});
  }
  return insets;
}

/** The kind of the cut whose transition covers program second `t`, or null. */
export function transitionAt(joins, t) {
  return joins.find((join) => join.kind !== PUNCH && Math.abs(t - join.programAt) <= join.seconds / 2 + 1e-6)?.kind ?? null;
}

/**
 * PNG frames at program seconds, over out/cut.mp4. A frame inside a transition
 * on a join is drawn over the cut's pieces instead (`pieces()` gives their
 * folder), so it shows the transition. Returns the written paths and, per
 * frame, the transition it shows.
 */
export async function renderStills(dir, seconds, { duration, size, onProgress, pieces = null } = {}) {
  const prepared = await prepareGraphics(dir, duration);
  if (!prepared) throw new Error("Нет graphics.json.");
  const framesDir = path.join(dir, "frames");
  await mkdir(framesDir, { recursive: true });
  const transitions = seconds.map((t) => (pieces ? transitionAt(prepared.joins, t) : null));
  const base = transitions.some(Boolean) ? { pieces: await pieces(), voice: null } : undefined;
  const written = seconds.map((t) => path.join(framesDir, `gfx-${t.toFixed(2)}.png`));
  await renderShots(dir, prepared, size, seconds.map((t, i) => ({ frame: Math.round(t * prepared.fps), output: written[i] })), { onProgress, base });
  return { written, transitions, warnings: prepared.warnings };
}

// ---------- layout review ----------------------------------------------------

/** Same insets as gfx/src/layout.ts safeArea. */
export function safeArea(width, height) {
  if (height > width * 1.2) return { top: height * 0.13, bottom: height * 0.198, left: width * 0.111, right: width * 0.111 };
  if (width > height * 1.2) return { top: height * 0.05, bottom: height * 0.05, left: width * 0.05, right: width * 0.05 };
  return { top: height * 0.06, bottom: height * 0.06, left: width * 0.06, right: width * 0.06 };
}

/** Face box in pixels at a program frame (nearest sample within 0.4 s), zoom applied. */
function faceBox(prepared, frame, { width, height }) {
  const t = frame / prepared.fps;
  let best = null;
  for (const sample of prepared.faces) if (Math.abs(sample.t - t) < 0.4 && (!best || Math.abs(sample.t - t) < Math.abs(best.t - t))) best = sample;
  if (!best?.box) return null;
  const zoom = zoomFor(prepared, frame);
  const ox = zoom.x * width, oy = zoom.y * height;
  const [x, y, w, h] = best.box;
  const x0 = ox + (x * width - ox) * zoom.scale, y0 = oy + (y * height - oy) * zoom.scale;
  return [x0, y0, x0 + w * width * zoom.scale, y0 + h * height * zoom.scale];
}

/** A graphic meant to cover the whole frame: built-in fullscreen, a pack's full-frame component or props.fullFrame. */
export const isFullFrame = (o, pack) => o.type === "workflow" || o.type === "fullscreen" || o.props?.fullFrame === true
  || ((o.type === "image" || o.type === "video") && (o.props?.position ?? "full") === "full")
  || (o.type === "pack" && (pack?.fullFrame ?? []).includes(o.component))
  || (pack?.replaces?.[o.type] && (pack?.fullFrame ?? []).includes(pack.replaces[o.type]));

// Below this share of the previous frame's content still in place, a boundary reads as a slide change.
// Real carries (morph, zoomThrough, iris, the same object changing) keep most of the frame;
// an unmoving window whose contents are swapped scores 0.2–0.5. An error: the agent gets a second pass.
export const CARRY_SCORE = 0.4;

/** Boundaries between back-to-back full-frame scenes that read as a slide change. */
export function weakTransitions(transitions) {
  return (transitions ?? []).filter((t) => t.carry !== null && t.carry !== undefined && t.carry < CARRY_SCORE && !Number.isFinite(t.referenceCut))
    .map((t) => `${t.from} → ${t.to}: стык как смена слайда — от прежнего кадра остаётся ${Math.round(t.carry * 100)}% (нужно от ${Math.round(CARRY_SCORE * 100)}%). Кадры: frames/review/carry-${t.from}-a.png и -b.png. Пусть предмет переживёт границу: morph, zoomThrough, iris или тот же предмет меняет состояние на глазах; первые кадры следующей сцены рисуют конец прошлой. Или верни автора в кадр между ними.`);
}

/** Scenes of scenes.json on program frames, in order; `full` when one of their graphics covers the frame. */
async function sceneRanges(dir, prepared) {
  const raw = await readJson(path.join(dir, "scenes.json")).catch(() => null);
  const list = Array.isArray(raw) ? raw : raw?.scenes;
  if (!Array.isArray(list)) return [];
  const result = [];
  for (const scene of list) {
    const range = sourceRangeToProgram(prepared.timeline.segments, Number(scene?.start), Number(scene?.end));
    if (!range) continue;
    const from = Math.round(range.start * prepared.fps), to = Math.round(range.end * prepared.fps);
    if (to - from < 3) continue;
    const ids = Array.isArray(scene.overlays) ? scene.overlays : [];
    const full = prepared.overlays.some((o) => ids.includes(o.id) && isFullFrame(o, prepared.pack));
    result.push({ id: String(scene.id ?? `s${result.length + 1}`), from, to, programStart: range.start, programEnd: range.end, full,
      samples:actionFrames(scene, from, to, prepared) });
  }
  return result.sort((a, b) => a.from - b.from);
}

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const intersect = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];

export async function measureLayers(files, faces) {
  if (!files.length) return [];
  const regions = faces.map(face => face?.map(Math.round) ?? null);
  const { stdout } = await promisify(execFile)(PYTHON, [VISION, "bbox", "--faces", JSON.stringify(regions), ...files], { maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout).map((item, i) => {
    const box = item?.box ?? null, face = faces[i];
    // A measured zero is significant: separate elements can straddle the face.
    const covered = item?.faceCoverage ?? (box && face ? area(intersect(box, face)) / Math.max(1, area(face)) : null);
    return { box, face, covered };
  });
}

const presenterGroups = (plan) => [plan.samples, ...plan.joins.map((j) => j.frames)];

/** The presenter's circle in the drawn frames/review/presenter-<frame>.png of `plan`. */
async function checkPresenter(o, plan, prepared, work, entry) {
  const groups = presenterGroups(plan);
  entry.presenter = plan;
  const model = process.env.CUTROOM_FACE_MODEL ?? path.join(config.root, "models", "face_detection_yunet_2023mar.onnx");
  try {
    const { stdout } = await promisify(execFile)(PYTHON, [path.join(config.root, "tools", "presenter.py"), model, work, JSON.stringify(groups), `presenter-${o.from}-sheet`], { timeout: 30000 });
    entry.presenter.sheets = groups.map((_, i) => `frames/review/presenter-${o.from}-sheet-${i}.jpg`);
    entry.presenter.issues = inspectPresenter(plan, JSON.parse(stdout));
  } catch {
    entry.presenter.issues = [{ frame: plan.samples[0], status: "warn", message: "нет замера лица в кружке, проверь кадры frames/review/presenter-*.png" }];
  }
  for (const n of new Set(groups.flat())) {
    const issues = entry.presenter.issues.filter((i) => i.frame === n);
    entry.samples.push({ seconds: n / prepared.fps, status: issues.some((i) => i.status === "fail") ? "fail" : issues.length ? "warn" : "pass",
      problems: issues.map((i) => i.message), box: null, face: null, captions: null, insets: [] });
  }
}

/**
 * Check where every graphic actually lands: render it alone on a transparent
 * frame, measure it, and compare with the face, the captions and the platform
 * safe zone. Also renders a contact sheet of the graphics over the video.
 */
export async function reviewGraphics(dir, { duration, size, sceneId = null, expand = false, onProgress = () => {} }) {
  const prepared = await prepareGraphics(dir, duration);
  if (!prepared) throw new Error("Нет graphics.json.");
  const { width, height } = size;
  const u = Math.min(width, height) / 1080;
  const safe = safeArea(width, height);
  const allScenes = await sceneRanges(dir, prepared);
  const nearby = selectScenes(allScenes, sceneId);
  const scenes = expand ? allScenes : nearby;
  const base = sceneId ? "frames/local/" + sceneId : "frames";
  const work = path.join(dir, base, "review");
  await rm(work, { recursive: true, force: true });
  for (const name of await readdir(path.join(dir, base)).catch(() => [])) if (/^(scenes|review)-sheet-\d+\.jpg$/.test(name)) await rm(path.join(dir, base, name), { force: true });
  await mkdir(work, { recursive: true });
  const checked = prepared.overlays.filter(o => o.type !== "zoom" &&
    (!sceneId || expand || scenes.some(s => s.from < o.to && o.from < s.to)));
  const report = { checkedAt: new Date().toISOString(), size, camera: prepared.camera, faces: prepared.faces.length > 0, overlays: [], sheets: [] };

  report.pictureIssues = prepared.pictureIssues.filter(issue => checked.some(o => o.id === issue.id));

  // Every still of the review is known up front and drawn in one render.
  const shots = [];
  const shoot = (frame, output, isolate = null) => shots.push({ frame, output, isolate }) - 1;
  const captioned = Boolean(prepared.graphics.captions);
  const plans = checked.map((o, i) => {
    const length = o.to - o.from;
    const still = `${base}/review/full-${String(i + 1).padStart(2, "0")}.png`;
    shoot(o.from + Math.round(length * 0.5), path.join(dir, still));
    if (o.type === "video" && o.props.presenter === true && (o.props.position ?? "full") === "full") {
      const presenter = presenterFrames(o, prepared.overlays, prepared.timeline, prepared.fps);
      for (const n of new Set(presenterGroups(presenter).flat())) shoot(n, path.join(work, `presenter-${n}.png`));
      return { o, still, presenter, samples: [] };
    }
    const frames = [...new Set([0.15, 0.5, 0.85].map((t) => o.from + Math.floor(length * t)))].filter((f) => f > o.from && f < o.to);
    if (!frames.length) frames.push(o.from + Math.floor(length / 2));
    return { o, still, presenter: null, samples: frames.map((frame) => {
      const base = path.join(work, `${o.id}-${frame}`);
      const layer = shoot(frame, `${base}-layer.png`, { layer: "overlay", id: o.id });
      return { frame, layer, captions: captioned ? shoot(frame, `${base}-captions.png`, { layer: "captions" }) : null };
    }) };
  });
  // One row per scene, either an overview or the states around an action.
  scenes.forEach((scene, i) => scene.samples.frames.forEach((frame, j) =>
    shoot(frame, path.join(work, `scene-${String(i * 3 + j + 1).padStart(3, "0")}.png`))));
  // What survives each back-to-back boundary between full-frame scenes.
  const pairs = [];
  for (let i = 0; i + 1 < scenes.length; i++) {
    const a = scenes[i], b = scenes[i + 1];
    if (!a.full || !b.full || b.from - a.to > Math.round(prepared.fps * 0.3)) continue;
    const before = path.join(work, `carry-${a.id}-a.png`), after = path.join(work, `carry-${a.id}-b.png`);
    shoot(a.to - 3, before);
    shoot(b.from + 3, after);
    pairs.push({ from: a.id, to: b.id, at: b.programStart, files: [before, after] });
  }
  onProgress(`Рисую кадры для проверки: ${shots.length}`);
  const insetsOf = await renderShots(dir, prepared, size, shots, { onProgress });
  onProgress("Проверяю раскладку");
  const layers = shots.flatMap(({ isolate }, i) => (isolate ? [i] : []));
  const folder = path.join(dir, "reference");
  const referenceArgs = pairs.length && await exists(path.join(folder, "geometry.json"))
    ? ["--reference", JSON.stringify({ folder, positions: pairs.map(p => p.at / prepared.timeline.duration) })] : [];
  const [measurements, carried] = await Promise.all([
    measureLayers(layers.map(i => shots[i].output),
      layers.map(i => shots[i].isolate.layer === "overlay" ? faceBox(prepared, shots[i].frame, size) : null)),
    pairs.length ? promisify(execFile)(PYTHON, [VISION, "carry", ...referenceArgs, ...pairs.flatMap((p) => p.files)], { maxBuffer: 8 * 1024 * 1024 }) : null,
  ]);
  const measured = new Map(layers.map((i, k) => [i, measurements[k]]));

  const entries = plans.map(({ o }) => ({ id: o.id, type: o.type, component: o.component ?? null, samples: [] }));
  await Promise.all(plans.map(({ o, presenter }, i) => (presenter ? checkPresenter(o, presenter, prepared, work, entries[i]) : null)));
  for (const [i, { o, still, samples }] of plans.entries()) {
    const entry = entries[i];
    for (const { frame, layer, captions: captionsShot } of samples) {
      const insets = insetsOf[layer];
      const { box, face, covered } = measured.get(layer);
      const captions = measured.get(captionsShot)?.box;
      const problems = [];
      let status = "pass";
      const fail = (text) => { problems.push(text); status = "fail"; };
      const warn = (text) => { problems.push(text); if (status === "pass") status = "warn"; };
      if (!insets) warn("не удалось измерить внутренние отступы");
      for (const { panel, bottom, min, explicit } of insets ?? []) {
        if (bottom < min) (explicit ? fail : warn)(`панель ${panel}: отступ снизу ${bottom}, нужно ≥ ${min} (шкала 1080)`);
      }
      if (!box) warn("элемент не виден в этом кадре");
      else if (area(box) > width * height * 0.8) {
        if (!isFullFrame(o, prepared.pack) && o.props.hideCaptions !== true) warn("элемент на весь кадр: закрывает автора, субтитры поверх — так задумано?");
      } else {
        const underFull = prepared.overlays.some((x) => x !== o && isFullFrame(x, prepared.pack) && frame >= x.from && frame < x.to);
        if (underFull) { /* a full-frame graphic hides the presenter here */ }
        else if (face) {
          if (covered > 0.04) fail(`закрывает лицо на ${Math.round(covered * 100)}%`);
        } else if (prepared.faces.length) warn("лицо в этот момент не найдено — проверь кадр глазами");
        if (captions && area(intersect(box, [captions[0] - 8 * u, captions[1] - 8 * u, captions[2] + 8 * u, captions[3] + 8 * u])) > 0) fail("наезжает на субтитры");
        const out = [];
        const slack = 12 * u;
        if (box[1] < safe.top - slack) out.push("сверху");
        if (box[3] > height - safe.bottom + slack) out.push("снизу");
        if (box[0] < safe.left - slack) out.push("слева");
        if (box[2] > width - safe.right + slack) out.push("справа");
        if (out.length) warn(`выходит за безопасную зону площадки ${out.join(", ")}`);
      }
      entry.samples.push({ insets, seconds: Math.round((frame / prepared.fps) * 100) / 100, status, problems, box, face: face?.map(Math.round) ?? null, captions });
    }
    entry.status = entry.samples.some((s) => s.status === "fail") ? "fail" : entry.samples.some((s) => s.status === "warn") ? "warn" : "pass";
    entry.still = still;
    report.overlays.push(entry);
  }
  report.scenes = scenes.map(({ id, programStart, programEnd, samples }) => ({ id, start: programStart, end: programEnd, samples }));
  if (carried) {
    const data = JSON.parse(carried.stdout);
    const scores = data.scores ?? data;
    report.transitions = pairs.map((p, i) => ({ from: p.from, to: p.to, carry: scores[i],
      ...(Number.isFinite(data.matches?.[i]) && scores[i] < CARRY_SCORE ? { referenceCut: data.matches[i] } : {}) }));
  }

  if (report.overlays.length) {
    const portrait = height > width;
    const cols = Math.min(portrait ? 4 : 2, report.overlays.length);
    const rows = Math.min(3, Math.ceil(report.overlays.length / cols));
    const sheet = path.join(dir, base, "review-sheet-%d.jpg");
    await promisify(execFile)("ffmpeg", ["-v", "error", "-y", "-framerate", "1", "-i", path.join(work, "full-%02d.png"),
      "-vf", `scale=${portrait ? -2 : 640}:${portrait ? 640 : -2},tile=${cols}x${rows}:padding=12:margin=12:color=white`, "-q:v", "3", sheet]);
    report.sheets = (await readdir(path.join(dir, base))).filter((name) => /^review-sheet-\d+\.jpg$/.test(name)).sort().map((name) => `${base}/${name}`);
  }
  if (report.scenes?.length) {
    const portrait = height > width;
    const rows = Math.min(portrait ? 3 : 4, report.scenes.length);
    await promisify(execFile)("ffmpeg", ["-v", "error", "-y", "-framerate", "1", "-i", path.join(work, "scene-%03d.png"),
      "-vf", `scale=${portrait ? -2 : 560}:${portrait ? 560 : -2},tile=3x${rows}:padding=10:margin=10:color=white`, "-q:v", "3", path.join(dir, base, "scenes-sheet-%d.jpg")]);
    report.sceneSheets = (await readdir(path.join(dir, base))).filter((name) => /^scenes-sheet-\d+\.jpg$/.test(name)).sort().map((name) => `${base}/${name}`);
  }
  report.status = report.overlays.some((o) => o.status === "fail") ? "fail" : report.pictureIssues.length || report.camera.warnings.length || report.overlays.some((o) => o.status === "warn") ? "warn" : "pass";
  if (sceneId) {
    report.scope = sceneId;
    for (const o of report.overlays) if (o.presenter?.sheets) {
      o.presenter.sheets = o.presenter.sheets.map(f => f.replace("frames/", base + "/"));
    }
  } else await writeJson(path.join(dir, "gfx-review.json"), report);
  return report;
}

// ---------- catalogues for the agent ---------------------------------------------

const MOVES = JSON.parse(readFileSync(path.join(TEMPLATE_SRC, "moves-gallery.json"), "utf8"));
const GALLERY_FRAMES = [0, 4, 8, 13, 19, 29];

/**
 * A sheet of the move library: a row per move, six frames over its time.
 * Cached by the library's source, so it is rendered once per Cutroom version.
 */
export async function renderMovesSheet(dir, { onProgress = () => {} } = {}) {
  const hash = createHash("sha256");
  for (const name of ["moves.ts", "MovesGallery.tsx", "moves-gallery.json", "kit.tsx"]) hash.update(await readFile(path.join(TEMPLATE_SRC, name)));
  const key = hash.digest("hex").slice(0, 16);
  const cacheDir = path.join(config.data, "cache");
  const cached = path.join(cacheDir, `moves-${key}.jpg`);
  const target = path.join(dir, "frames", "moves-sheet.jpg");
  await mkdir(path.dirname(target), { recursive: true });
  if (!(await exists(cached))) {
    const serveUrl = await bundleFor(dir, onProgress);
    const work = path.join(dir, "frames", "moves");
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    const { openBrowser, renderFrames, selectComposition } = await renderer();
    const browser = await openBrowser("chrome", { browserExecutable: BROWSER, logLevel: "error" });
    const common = { serveUrl, inputProps: { frames: GALLERY_FRAMES }, logLevel: "error", browserExecutable: BROWSER, puppeteerInstance: browser, ...COMPOSITOR };
    onProgress(`Рисую движения: ${MOVES.length}`);
    try {
      const composition = await selectComposition({ ...common, id: "MovesSheet" });
      const writes = [];
      await renderFrames({
        ...common, composition, outputDir: null, imageFormat: "png", muted: true, concurrency: await renderTabs(), onStart: () => {}, onFrameUpdate: () => {},
        onFrameBuffer: (buffer, i) => { writes.push(writeFile(path.join(work, `m-${String(i + 1).padStart(3, "0")}.png`), buffer)); },
      });
      await Promise.all(writes);
    } finally {
      await browser.close({ silent: true }).catch(() => {});
    }
    await mkdir(cacheDir, { recursive: true });
    await promisify(execFile)("ffmpeg", ["-v", "error", "-y", "-framerate", "1", "-i", path.join(work, "m-%03d.png"), "-vf", `scale=270:270,tile=${GALLERY_FRAMES.length}x${MOVES.length}:padding=4:margin=6:color=white`, "-frames:v", "1", "-q:v", "3", cached]);
    await rm(work, { recursive: true, force: true });
  }
  await cp(cached, target);
  return { sheet: path.relative(dir, target), moves: MOVES };
}

/** A labelled contact sheet of the version pack's illustrations, by group. */
export async function renderIllustrationsSheet(dir) {
  const pack = await versionPack(dir);
  const items = pack?.illustrations ?? [];
  if (!items.length) return { sheets: [], count: 0 };
  const groups = [...new Set(items.map((i) => i.group ?? "прочее"))];
  const sheets = [];
  await mkdir(path.join(dir, "frames"), { recursive: true });
  for (const [n, group] of groups.entries()) {
    const list = items.filter((i) => (i.group ?? "прочее") === group);
    const out = path.join(dir, "frames", `illustrations-${n + 1}.jpg`);
    await promisify(execFile)(PYTHON, [VISION, "sheet", out, "6", ...list.map((i) => `${path.join(pack.dir, i.file)}:${i.id}`)], { maxBuffer: 8 * 1024 * 1024 });
    sheets.push({ group, file: path.relative(dir, out), count: list.length });
  }
  return { sheets, count: items.length };
}

/** The cut with graphics as MP4. `baseVideo` is the cut at the output size. */
/** `baseVideo` is the joined video, or { pieces, voice } (see withComposition); `frameRange` [first, last] renders a part. */
export async function renderGraphicsVideo(dir, { baseVideo, outPath, size, duration, frameRange = null, signal, onProgress = () => {} }) {
  const prepared = await prepareGraphics(dir, duration);
  if (!prepared) throw new Error("Нет graphics.json.");
  const partial = path.join(path.dirname(outPath), `.${path.basename(outPath)}.partial.mp4`);
  const { makeCancelSignal, renderMedia } = await renderer();
  const concurrency = await renderTabs();
  const cancel = makeCancelSignal();
  const abort = () => cancel.cancel();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await withComposition(dir, prepared, baseVideo, size, onProgress, ({ serveUrl, composition, props }) => renderMedia({
      composition,
      serveUrl,
      codec: "h264",
      crf: 20,
      outputLocation: partial,
      inputProps: props,
      ...(frameRange ? { frameRange } : {}),
      cancelSignal: cancel.cancelSignal,
      logLevel: "error",
      browserExecutable: BROWSER,
      concurrency,
      ...COMPOSITOR,
      onProgress: ({ progress }) => onProgress("Рендер графики", Math.round(progress * 100)),
    }));
    await rename(partial, outPath);
    return { warnings: prepared.warnings, overlays: prepared.overlays.length };
  } finally {
    signal?.removeEventListener("abort", abort);
    await unlink(partial).catch(() => {});
  }
}
