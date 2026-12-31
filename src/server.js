// Web app: static UI, JSON API, resumable-friendly raw uploads, media with
// Range support, and a WebSocket terminal for signing the agents in.
import { createHmac, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { imagesSnapshot, setImageSettings } from "./images.js";
import { agentModels, agentStatus, AGENT_LABELS, EFFORTS, normalizeAgentModels } from "./agent.js";
import { DEFAULT_PACK, installPackZip, listPacks, packSummary, removePack, resolvePack } from "./packs.js";
import { AGENTS, config, versionName, videoDir } from "./config.js";
import { activeJob, addMessage, db, getSetting, getVideo, messageAttachments, now, setSetting, updateVideo } from "./db.js";
import { bindChat, disconnectTelegram, NOTIFY_EVENTS, sendTest, setToken, telegramState, updateTelegram } from "./notify.js";
import { isJobConcurrency, jobConcurrency, machine, MAX_CONCURRENCY } from "./queue.js";
import { normalizeSound, SOUND_DEFAULTS, SOUND_LIMITS } from "./sound.js";
import { backfillUsage, usageByVideo, usageSummary, videoUsage } from "./usage.js";
import { backfillProposals, decideProposal, videoProposals } from "./proposals.js";
import { addEntry, listDictionary, removeEntry, updateEntry } from "./dictionary.js";
import { enginesSnapshot, installOnetake, installOnetakePro, removeOnetake, setEngineEnabled } from "./engines.js";
import { assetsDir, builtinSounds, categoryDir, checkUpload, freeName, LIBRARY_CATEGORIES, listAssets, listLibrary, MEDIA_MIME, SOUNDS_DIR } from "./library.js";
import { isWhisperModel, modelDownloaded, WHISPER_MODELS, whisperModelId } from "./models.js";
import { listSources } from "./sources.js";
import { changeReference, getReference, versionReference } from "./reference.js";
import { cachedStorage, diskSpace, forgetStorage } from "./storage.js";
import { versionInfo, VERSION } from "./release.js";
import { buildDiagnostics, parseVideoIds } from "./diagnostics.js";
import { compressedFile, fileTag, jsonAnswer, matches } from "./http-cache.js";
import { attachTerminal } from "./terminal.js";
import { ensureWaveform, versionTimeline } from "./timeline.js";
import { acceptVersion, addComment, continueEdit, startEdit } from "./video-actions.js";
import { startTelegramBot } from "./telegram-bot.js";

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".mp4": "video/mp4", ".mov": "video/quicktime", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ...MEDIA_MIME,
  ".md": "text/markdown; charset=utf-8", ".log": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
};
const SESSION_DAYS = 30;

// ---------- helpers ---------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": typeof body === "object" && !Buffer.isBuffer(body) ? MIME[".json"] : MIME[".txt"], ...headers });
  res.end(payload);
}

/** The answer to a GET the interface repeats: nothing is sent when it has not changed. */
async function sendJson(req, res, body) {
  const answer = await jsonAnswer(req.headers, JSON.stringify(body));
  res.writeHead(answer.status, { ...(answer.body === null ? {} : { "content-type": MIME[".json"], "content-length": Buffer.byteLength(answer.body) }), ...answer.headers });
  res.end(req.method === "HEAD" ? undefined : answer.body ?? undefined);
}

async function readBody(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Слишком большой запрос");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new HttpError(400, "Неверный JSON"); }
}

function safeName(name) {
  const base = path.basename(String(name ?? "")).replace(/[^\p{L}\p{N}._ -]+/gu, "_").trim();
  if (!base || base.startsWith(".")) throw new HttpError(400, "Неверное имя файла");
  return base;
}

/** A video title made safe to save as a file on any OS. */
function downloadName(title, ext) {
  const base = String(title ?? "").replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").slice(0, 150).trim();
  return (base || "final") + ext;
}

async function serveFile(req, res, file, { download = false, filename = path.basename(file), forever = false, compress = false } = {}) {
  let info;
  try { info = await stat(file); } catch { throw new HttpError(404, "Файл не найден"); }
  if (!info.isFile()) throw new HttpError(404, "Файл не найден");
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers = { "content-type": type, "accept-ranges": "bytes", etag: fileTag(info), "cache-control": forever ? "public, max-age=31536000, immutable" : "no-cache" };
  if (download) headers["content-disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
  if (matches(req.headers["if-none-match"], headers.etag)) { res.writeHead(304, { etag: headers.etag, "cache-control": headers["cache-control"] }); res.end(); return; }
  // A part of a file that has changed since would not fit the parts the browser already has.
  const changed = req.headers["if-range"] && req.headers["if-range"] !== headers.etag;
  const range = changed ? null : /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : info.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : info.size - 1;
    start = Math.max(0, start); end = Math.min(info.size - 1, end);
    if (start > end) { res.writeHead(416, { "content-range": `bytes */${info.size}` }); res.end(); return; }
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${info.size}`, "content-length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    await pipeline(createReadStream(file, { start, end }), res).catch(() => {});
    return;
  }
  if (compress) {
    headers.vary = "accept-encoding";
    const packed = await compressedFile(file, info, req.headers["accept-encoding"]);
    if (packed) {
      res.writeHead(200, { ...headers, "accept-ranges": "none", "content-encoding": packed.encoding, "content-length": packed.body.length });
      res.end(req.method === "HEAD" ? undefined : packed.body);
      return;
    }
  }
  res.writeHead(200, { ...headers, "content-length": info.size });
  if (req.method === "HEAD") return res.end();
  await pipeline(createReadStream(file), res).catch(() => {});
}

async function receiveUpload(req, dir, name) {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, name);
  const partial = path.join(dir, `.${name}.partial`);
  try {
    await pipeline(req, createWriteStream(partial));
    await rename(partial, target);
  } catch (error) {
    await unlink(partial).catch(() => {});
    throw error;
  }
  return target;
}

// ---------- auth -------------------------------------------------------------

const sign = (value) => createHmac("sha256", config.secret).update(value).digest("base64url");

function sessionCookie(req) {
  const expires = String(Date.now() + SESSION_DAYS * 86_400_000);
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  return `cutroom=${expires}.${sign(expires)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86_400}${secure}`;
}

export function isAuthenticated(req) {
  if (!config.password) return true;
  const cookie = (req.headers.cookie ?? "").split(/;\s*/).find((part) => part.startsWith("cutroom="));
  if (!cookie) return false;
  const [expires, signature] = cookie.slice("cutroom=".length).split(".");
  if (!expires || !signature || Number(expires) < Date.now()) return false;
  const expected = Buffer.from(sign(expires));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function passwordMatches(candidate) {
  const a = createHmac("sha256", "cmp").update(String(candidate ?? "")).digest();
  const b = createHmac("sha256", "cmp").update(config.password).digest();
  return timingSafeEqual(a, b);
}

// ---------- domain -----------------------------------------------------------

async function versionsOf(videoId) {
  const dir = path.join(videoDir(videoId), "versions");
  const usage = videoUsage(videoId);
  const names = (await readdir(dir).catch(() => [])).filter((name) => /^v\d{3}$/.test(name)).sort();
  const versions = await Promise.all(names.map(async (name) => {
    const vdir = path.join(dir, name);
    const read = async (file) => { try { return JSON.parse(await readFile(path.join(vdir, file), "utf8")); } catch { return null; } };
    const edit = await read("edit.json");
    if (!edit) return null;
    const [build, outputs, snapshot] = await Promise.all([
      read("build.json"), readdir(path.join(vdir, "out")).catch(() => []), versionReference(vdir),
    ]);
    return {
      number: Number(name.slice(1)),
      name,
      createdAt: edit.createdAt,
      hasReference: Boolean(snapshot),
      durationSeconds: edit.output?.durationSeconds ?? null,
      removedSeconds: edit.output?.removedSeconds ?? null,
      agent: build?.agent ?? null,
      model: build?.agentRun?.usedModel ?? build?.agentRun?.model ?? null,
      buildSeconds: build?.seconds ?? null,
      // preview.mp4 and cut.mp4 are drawn at this size; final.mp4 is the full one
      previewSize: build?.preview?.width ? { width: build.preview.width, height: build.preview.height } : null,
      files: outputs.filter((file) => !file.startsWith(".")),
      stageUsage: build?.stageUsage ?? null,
      usage: usage.versions[Number(name.slice(1))] ?? null,
    };
  }));
  return versions.filter(Boolean);
}

function videoSummary(video, usage = null) {
  const job = activeJob(video.id) ?? db.prepare("SELECT * FROM jobs WHERE video_id = ? ORDER BY id DESC LIMIT 1").get(video.id) ?? null;
  return { ...video, job, usage: usage ?? videoUsage(video.id).total };
}

function requireVideo(id) {
  const video = getVideo(Number(id));
  if (!video) throw new HttpError(404, "Ролик не найден");
  return video;
}

function stateSnapshot() {
  return {
    onboarded: getSetting("onboarded", false),
    agent: getSetting("agent", "none"),
    agentLabels: AGENT_LABELS,
    agentStatus: agentStatus(),
    agentModels: normalizeAgentModels(getSetting("agentModels", {})),
    efforts: EFFORTS,
    pack: getSetting("pack", DEFAULT_PACK),
    defaults: getSetting("defaults", { language: "ru" }),
    whisperModel: whisperModelId(getSetting("whisperModel")),
    defaultMusic: getSetting("defaultMusic", null),
    jobConcurrency: jobConcurrency(getSetting("jobConcurrency")),
    sound: { ...SOUND_DEFAULTS, ...getSetting("sound", {}) },
    soundDefaults: SOUND_DEFAULTS,
    soundLimits: SOUND_LIMITS,
    maxConcurrency: MAX_CONCURRENCY,
    machine: machine(),
    disk: diskSpace(),
    authRequired: Boolean(config.password),
    version: VERSION,
  };
}

async function tasteSnapshot() {
  const refs = await readdir(path.join(config.paths.taste, "refs")).catch(() => []);
  return {
    profile: await readFile(path.join(config.paths.taste, "profile.md"), "utf8").catch(() => ""),
    answers: getSetting("onboarding", {}),
    refs: refs.filter((name) => !name.startsWith(".")),
  };
}

function composeProfile(answers, refs) {
  const block = (title, text) => (String(text ?? "").trim() ? `## ${title}\n\n${String(text).trim()}\n` : "");
  return [
    "# Профиль вкуса",
    "",
    `Собран на онбординге ${now().slice(0, 10)}. Это постоянные правила автора: меняются только по его явному указанию, не по одной правке в ролике.`,
    "",
    block("Как я монтирую", answers.editing),
    block("Бренд и оформление", answers.brand),
    block("Пожелания к роликам по умолчанию", answers.defaults),
    refs.length ? `## Референсы\n\n${refs.map((name) => `- ${path.join(config.paths.taste, "refs", name)}`).join("\n")}\n\n${String(answers.refsNote ?? "").trim()}\n` : "",
  ].filter(Boolean).join("\n");
}

// ---------- routes -----------------------------------------------------------

const routes = [];
const route = (method, pattern, handler, { open = false } = {}) => {
  const keys = [];
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, key) => { keys.push(key); return "([^/]+)"; })}$`);
  routes.push({ method, regex, keys, handler, open });
};

route("GET", "/healthz", (req, res) => send(res, 200, { ok: true }), { open: true });

route("GET", "/api/session", (req, res) => sendJson(req, res, { authenticated: isAuthenticated(req), authRequired: Boolean(config.password) }), { open: true });
route("POST", "/api/login", async (req, res) => {
  const { password } = await readBody(req);
  if (!config.password || passwordMatches(password)) return send(res, 200, { ok: true }, { "set-cookie": sessionCookie(req) });
  await new Promise((resolve) => setTimeout(resolve, 600));
  throw new HttpError(401, "Неверный пароль");
}, { open: true });
route("POST", "/api/logout", (req, res) => send(res, 200, { ok: true }, { "set-cookie": "cutroom=; Path=/; Max-Age=0" }));

route("GET", "/api/state", (req, res) => sendJson(req, res, stateSnapshot()));

route("PUT", "/api/settings", async (req, res) => {
  const body = await readBody(req);
  if (body.agent !== undefined) {
    if (!AGENTS.includes(body.agent)) throw new HttpError(400, "Неизвестный агент");
    setSetting("agent", body.agent);
  }
  if (body.agentModels) {
    try {
      const current = normalizeAgentModels(getSetting("agentModels", {}));
      const merged = { ...current };
      for (const [agent, entry] of Object.entries(body.agentModels)) merged[agent] = { ...current[agent], ...entry };
      setSetting("agentModels", normalizeAgentModels(merged));
    } catch (error) {
      throw new HttpError(400, error.message);
    }
  }
  if (body.pack !== undefined) {
    const pack = (await listPacks()).find((p) => p.id === body.pack && !p.error);
    if (!pack) throw new HttpError(400, "Такого пакета вкуса нет");
    setSetting("pack", pack.id);
  }
  if (body.whisperModel !== undefined) {
    if (!isWhisperModel(body.whisperModel)) throw new HttpError(400, "Неизвестная модель распознавания");
    setSetting("whisperModel", body.whisperModel);
  }
  if (body.defaultMusic !== undefined) {
    if (body.defaultMusic !== null && !(await listLibrary()).music.some((f) => f.name === body.defaultMusic)) throw new HttpError(400, "Такого трека нет в библиотеке");
    setSetting("defaultMusic", body.defaultMusic);
  }
  if (body.sound !== undefined) {
    try { setSetting("sound", normalizeSound(body.sound === null ? {} : { ...getSetting("sound", {}), ...body.sound })); } catch (error) { throw new HttpError(400, error.message); }
  }
  if (body.jobConcurrency !== undefined) {
    if (!isJobConcurrency(body.jobConcurrency)) throw new HttpError(400, `Одновременно можно от 1 до ${MAX_CONCURRENCY} роликов`);
    setSetting("jobConcurrency", body.jobConcurrency);
  }
  if (body.claudePlanUsd !== undefined) {
    // What the Claude plan costs a month (or the part of it Cutroom uses); null goes back to the signed-in account's plan.
    const usd = body.claudePlanUsd === null || body.claudePlanUsd === "" ? null : Number(body.claudePlanUsd);
    if (usd !== null && !(usd > 0 && usd <= 100000)) throw new HttpError(400, "Цена подписки — число долларов в месяц больше нуля");
    setSetting("claudePlanUsd", usd);
  }
  if (body.defaults) setSetting("defaults", { ...getSetting("defaults", {}), ...body.defaults });
  if (body.onboarded !== undefined) setSetting("onboarded", Boolean(body.onboarded));
  send(res, 200, stateSnapshot());
});

// ---------- telegram ---------------------------------------------------------

const telegramSnapshot = () => ({ ...telegramState(), eventLabels: NOTIFY_EVENTS });
const telegram = async (action) => {
  try { await action(); } catch (error) { throw new HttpError(400, error.message); }
  return telegramSnapshot();
};

route("GET", "/api/telegram", (req, res) => sendJson(req, res, telegramSnapshot()));
route("POST", "/api/telegram/token", async (req, res) => {
  const { token, publicUrl } = await readBody(req);
  send(res, 200, await telegram(async () => {
    await setToken(token);
    // The page's own address is the best guess for links until the author sets one.
    if (publicUrl && !telegramState().publicUrl) updateTelegram({ publicUrl });
  }));
});
route("POST", "/api/telegram/bind", async (req, res) => send(res, 200, await telegram(() => bindChat())));
route("POST", "/api/telegram/test", async (req, res) => send(res, 200, await telegram(() => sendTest())));
route("PUT", "/api/telegram", async (req, res) => {
  const body = await readBody(req);
  send(res, 200, await telegram(() => updateTelegram(body)));
});
route("DELETE", "/api/telegram", (req, res) => { disconnectTelegram(); send(res, 200, telegramSnapshot()); });

async function packsSnapshot() {
  const packs = await listPacks();
  return { active: (await resolvePack(getSetting("pack", DEFAULT_PACK), packs))?.id ?? null, packs: packs.map(packSummary) };
}
route("GET", "/api/packs", async (req, res) => sendJson(req, res, await packsSnapshot()));
route("PUT", "/api/packs/upload", async (req, res) => {
  const dir = path.join(config.data, "packs", ".uploads");
  const file = await receiveUpload(req, dir, `${Date.now()}.zip`);
  try {
    const pack = await installPackZip(file);
    send(res, 200, { installed: packSummary(pack), ...(await packsSnapshot()) });
  } catch (error) {
    throw new HttpError(400, error.message);
  } finally {
    await unlink(file).catch(() => {});
  }
});
route("DELETE", "/api/packs/:id", async (req, res, { params }) => {
  try { await removePack(params.id); } catch (error) { throw new HttpError(400, error.message); }
  if (getSetting("pack", DEFAULT_PACK) === params.id) setSetting("pack", DEFAULT_PACK);
  send(res, 200, await packsSnapshot());
});

// Clip engines: HyperFrames ships in the image, onetake is installed by the author after reading its licence.
route("GET", "/api/images", async (req, res) => sendJson(req, res, imagesSnapshot()));
route("PUT", "/api/images", async (req, res) => {
  const body = await readBody(req);
  try { send(res, 200, setImageSettings({ enabled: body.enabled, limit: body.limit })); } catch (error) { throw new HttpError(400, error.message); }
});
route("GET", "/api/agents/:agent/models", async (req, res, { params }) => {
  if (!(params.agent in EFFORTS)) throw new HttpError(404, "Неизвестный агент");
  send(res, 200, await agentModels(params.agent));
});
route("GET", "/api/engines", async (req, res) => sendJson(req, res, enginesSnapshot()));
route("PUT", "/api/engines/:id", async (req, res, { params }) => {
  const body = await readBody(req);
  try { setEngineEnabled(params.id, body.enabled === true); } catch (error) { throw new HttpError(400, error.message); }
  send(res, 200, enginesSnapshot());
});
route("POST", "/api/engines/onetake/install", async (req, res) => {
  const body = await readBody(req);
  try { send(res, 200, installOnetake({ acceptLicense: body.acceptLicense === true })); } catch (error) { throw new HttpError(400, error.message); }
});
route("PUT", "/api/engines/onetake/pro", async (req, res) => {
  const file = await receiveUpload(req, path.join(config.data, "engines", ".uploads"), `${Date.now()}.zip`);
  try {
    send(res, 200, await installOnetakePro(file));
  } catch (error) {
    throw new HttpError(400, error.message);
  } finally {
    await unlink(file).catch(() => {});
  }
});
route("DELETE", "/api/engines/onetake", async (req, res) => {
  try { send(res, 200, await removeOnetake()); } catch (error) { throw new HttpError(400, error.message); }
});

async function dictionarySnapshot() {
  const titles = new Map(db.prepare("SELECT id, title FROM videos").all().map((v) => [v.id, v.title]));
  const current = whisperModelId(getSetting("whisperModel"));
  return {
    entries: listDictionary().map((entry) => ({ ...entry, videoTitle: entry.videoId ? titles.get(entry.videoId) ?? null : null })),
    model: current,
    models: await Promise.all(WHISPER_MODELS.map(async (model) => ({ ...model, downloaded: await modelDownloaded(model.id) }))),
  };
}
const dictionaryFields = (body) => ({
  from: body.from === undefined ? undefined : body.from,
  to: body.to,
  videoId: body.videoId === undefined ? undefined : body.videoId == null ? null : requireVideo(body.videoId).id,
  status: body.status,
});
route("GET", "/api/dictionary", async (req, res) => sendJson(req, res, await dictionarySnapshot()));
route("POST", "/api/dictionary", async (req, res) => {
  const body = await readBody(req);
  const fields = dictionaryFields(body);
  try { addEntry({ from: fields.from, to: fields.to, videoId: fields.videoId ?? null }); } catch (error) { throw new HttpError(400, error.message); }
  send(res, 200, await dictionarySnapshot());
});
route("PATCH", "/api/dictionary/:id", async (req, res, { params }) => {
  const body = await readBody(req);
  try { updateEntry(Number(params.id), dictionaryFields(body)); } catch (error) { throw new HttpError(400, error.message); }
  send(res, 200, await dictionarySnapshot());
});
route("DELETE", "/api/dictionary/:id", async (req, res, { params }) => {
  removeEntry(Number(params.id));
  send(res, 200, await dictionarySnapshot());
});

async function librarySnapshot() {
  const files = await listLibrary();
  const defaultMusic = getSetting("defaultMusic", null);
  return {
    categories: Object.entries(LIBRARY_CATEGORIES).map(([id, { label }]) => ({ id, label, files: files[id] })),
    defaultMusic: files.music.some((f) => f.name === defaultMusic) ? defaultMusic : null,
    // Cutroom's own effects: the agent picks them next to the author's library.
    builtinSounds: Object.entries(builtinSounds().roles ?? {}).map(([role, info]) => ({ role, description: info.description, files: (info.files ?? []).map((f) => ({ name: f.file, duration: f.duration })) })),
  };
}
const libraryCategory = (id) => {
  if (!LIBRARY_CATEGORIES[id]) throw new HttpError(404, "Нет такого раздела библиотеки");
  return id;
};
route("GET", "/api/library", async (req, res) => sendJson(req, res, await librarySnapshot()));
route("PUT", "/api/library/:category", async (req, res, { params, query }) => {
  const category = libraryCategory(params.category);
  const name = safeName(query.get("name"));
  try { checkUpload(category, name); } catch (error) { throw new HttpError(400, error.message); }
  await receiveUpload(req, categoryDir(category), name);
  send(res, 200, await librarySnapshot());
});
route("DELETE", "/api/library/:category/:file", async (req, res, { params }) => {
  const category = libraryCategory(params.category);
  const name = safeName(decodeURIComponent(params.file));
  await unlink(path.join(categoryDir(category), name)).catch(() => {});
  if (category === "music" && getSetting("defaultMusic", null) === name) setSetting("defaultMusic", null);
  send(res, 200, await librarySnapshot());
});
route("GET", "/media/sounds/:role/:file", async (req, res, { params }) => {
  if (!builtinSounds().roles?.[params.role]) throw new HttpError(404, "Нет такой роли");
  await serveFile(req, res, path.join(SOUNDS_DIR, params.role, safeName(decodeURIComponent(params.file))));
});
route("GET", "/media/library/:category/:file", async (req, res, { params }) => {
  await serveFile(req, res, path.join(categoryDir(libraryCategory(params.category)), safeName(decodeURIComponent(params.file))));
});

route("GET", "/api/taste", async (req, res) => sendJson(req, res, await tasteSnapshot()));
route("PUT", "/api/taste", async (req, res) => {
  const body = await readBody(req);
  await mkdir(config.paths.taste, { recursive: true });
  if (body.answers) {
    setSetting("onboarding", body.answers);
    const refs = (await readdir(path.join(config.paths.taste, "refs")).catch(() => [])).filter((n) => !n.startsWith("."));
    await writeFile(path.join(config.paths.taste, "profile.md"), composeProfile(body.answers, refs));
  } else if (typeof body.profile === "string") {
    await writeFile(path.join(config.paths.taste, "profile.md"), body.profile);
  }
  send(res, 200, await tasteSnapshot());
});
route("PUT", "/api/taste/refs", async (req, res, { query }) => {
  await receiveUpload(req, path.join(config.paths.taste, "refs"), safeName(query.get("name")));
  send(res, 200, await tasteSnapshot());
});

route("GET", "/api/videos", (req, res) => {
  const usage = usageByVideo();
  const videos = db.prepare("SELECT * FROM videos ORDER BY updated_at DESC").all().map((video) => videoSummary(video, usage.get(video.id) ?? videoUsage(video.id).total));
  return sendJson(req, res, { videos });
});
route("GET", "/api/version", async (req, res, { query }) => sendJson(req, res, await versionInfo({ refresh: query.get("refresh") === "1" })));
route("GET", "/api/usage", (req, res) => sendJson(req, res, usageSummary()));
route("GET", "/api/storage", async (req, res, { query }) => {
  const videos = () => new Map(db.prepare("SELECT id, title, stage, archived_at FROM videos").all().map((v) => [v.id, { title: v.title, stage: v.stage, archived: Boolean(v.archived_at) }]));
  await sendJson(req, res, await cachedStorage(videos, { fresh: query.get("fresh") === "1" }));
});
// Logs, agent answers, revisions and failed jobs as one archive; no media, no sign-ins or tokens.
route("GET", "/api/diagnostics", async (req, res, { query }) => {
  const archive = await buildDiagnostics({ videoIds: parseVideoIds(query.get("videos")) });
  try {
    await serveFile(req, res, archive.file, { download: true });
  } finally {
    await archive.cleanup();
  }
});
route("POST", "/api/videos", async (req, res) => {
  const { title, brief = "" } = await readBody(req);
  if (!String(title ?? "").trim()) throw new HttpError(400, "Нужно название");
  const stamp = now();
  const result = db.prepare("INSERT INTO videos (title, brief, stage, created_at, updated_at) VALUES (?, ?, 'draft', ?, ?)").run(String(title).trim(), String(brief), stamp, stamp);
  const id = Number(result.lastInsertRowid);
  await mkdir(path.join(videoDir(id), "sources"), { recursive: true });
  send(res, 201, videoSummary(getVideo(id)));
});
route("GET", "/api/videos/:id", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const messages = db.prepare("SELECT * FROM messages WHERE video_id = ? ORDER BY id").all(video.id)
    .map((message) => ({ ...message, region: JSON.parse(message.region), attachments: messageAttachments(message) }));
  const [sources, assets, versions, reference] = await Promise.all([listSources(video.id), listAssets(video.id), versionsOf(video.id), getReference(video.id)]);
  await sendJson(req, res, { ...videoSummary(video), sources, assets, versions, reference, messages, proposals: videoProposals(video.id) });
});
route("GET", "/api/videos/:id/reference", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  await sendJson(req, res, { reference: await getReference(video.id) });
});
async function setReference(req, res, { params, query }) {
  const { id } = requireVideo(params.id);
  const checkWritable = () => {
    if (activeJob(id)) throw new HttpError(409, "Идёт монтаж, изменение референса подождёт");
  };
  checkWritable();
  let input = null;
  if (req.method === "PUT") input = { stream: req, name: safeName(query.get("name")) };
  if (req.method === "POST") {
    const timeout = setTimeout(() => req.destroy(), 10_000);
    try {
      input = { url: (await readBody(req, 16_384))?.url };
    } finally {
      clearTimeout(timeout);
    }
  }
  const reference = await changeReference(id, input, checkWritable);
  db.prepare("UPDATE videos SET updated_at = ? WHERE id = ?").run(now(), id);
  forgetStorage();
  send(res, 200, { reference });
}
route("PUT", "/api/videos/:id/reference", setReference);
route("POST", "/api/videos/:id/reference", setReference);
route("DELETE", "/api/videos/:id/reference", setReference);
route("PATCH", "/api/videos/:id", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const body = await readBody(req);
  const fields = {};
  if (typeof body.title === "string" && body.title.trim()) fields.title = body.title.trim();
  if (typeof body.brief === "string") fields.brief = body.brief;
  updateVideo(video.id, fields);
  send(res, 200, videoSummary(getVideo(video.id)));
});
route("DELETE", "/api/videos/:id", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  if (activeJob(video.id)) throw new HttpError(409, "Сначала остановите монтаж");
  // Everything of a video lives in its folder: recording, materials, analysis,
  // versions with previews and finals, frozen media. Files go first, so a
  // failure leaves the video in the list rather than a folder nobody sees.
  // The row's messages, jobs and video-only dictionary entries follow by cascade;
  // the shared library is not touched.
  try {
    await rm(videoDir(video.id), { recursive: true, force: true });
  } catch (error) {
    throw new HttpError(500, `Не удалось удалить файлы ролика: ${error.message}`);
  }
  db.prepare("DELETE FROM videos WHERE id = ?").run(video.id);
  forgetStorage();
  send(res, 200, { ok: true });
});
route("PUT", "/api/videos/:id/sources", async (req, res, { params, query }) => {
  const video = requireVideo(params.id);
  if (activeJob(video.id)) throw new HttpError(409, "Идёт монтаж, загрузка подождёт");
  const name = safeName(query.get("name"));
  const dir = path.join(videoDir(video.id), "sources");
  // One recording per video in this version: a new upload replaces the old one.
  for (const old of await listSources(video.id)) if (old !== name) await unlink(path.join(dir, old)).catch(() => {});
  await receiveUpload(req, dir, name);
  addMessage(video.id, "system", `Загружен исходник ${name}.`);
  updateVideo(video.id, {});
  send(res, 200, { sources: await listSources(video.id) });
});
// Materials attached to the video: pictures, clips, audio the edit may use.
// `unique=1` (files attached to a comment) keeps an existing material with the
// same name and stores the upload as "name 2.png"; the answer gives the name used.
route("PUT", "/api/videos/:id/assets", async (req, res, { params, query }) => {
  const video = requireVideo(params.id);
  let name = safeName(query.get("name"));
  try { checkUpload(null, name); } catch (error) { throw new HttpError(400, error.message); }
  if (query.get("unique") === "1") name = await freeName(assetsDir(video.id), name);
  await receiveUpload(req, assetsDir(video.id), name);
  updateVideo(video.id, {});
  send(res, 200, { name, assets: await listAssets(video.id) });
});
route("DELETE", "/api/videos/:id/assets/:file", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  await unlink(path.join(assetsDir(video.id), safeName(decodeURIComponent(params.file)))).catch(() => {});
  send(res, 200, { assets: await listAssets(video.id) });
});
route("GET", "/media/videos/:id/assets/:file", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  await serveFile(req, res, path.join(assetsDir(video.id), safeName(decodeURIComponent(params.file))));
});

route("POST", "/api/videos/:id/messages", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const { body, refVersion, atSeconds, endSeconds, region, attachments = [] } = await readBody(req);
  await addComment(video.id, { body, refVersion, atSeconds, endSeconds, region, attachments }, safeName);
  send(res, 201, { ok: true });
});
// Only comments not yet sent to an edit can be removed; sent ones belong to a version's request.
// The author's yes or no to a word for the dictionary or a line for the taste profile.
route("POST", "/api/videos/:id/proposals/:kind/:proposalId", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const { accept } = await readBody(req);
  if (typeof accept !== "boolean") throw new HttpError(400, "Нужен ответ: accept true или false");
  const proposal = await decideProposal(video.id, params.kind, Number(params.proposalId), accept);
  if (!proposal) throw new HttpError(404, "Предложение не найдено");
  updateVideo(video.id, {});
  send(res, 200, proposal);
});
route("DELETE", "/api/videos/:id/messages/:messageId", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const message = db.prepare("SELECT version, attachments FROM messages WHERE id = ? AND video_id = ? AND role = 'user'").get(Number(params.messageId), video.id);
  if (!message) throw new HttpError(404, "Правка не найдена");
  if (message.version != null) throw new HttpError(409, "Эта правка уже ушла в версию");
  db.prepare("DELETE FROM messages WHERE id = ?").run(Number(params.messageId));
  // Files uploaded with the comment go with it, unless another comment uses them too.
  const stillUsed = new Set(db.prepare("SELECT attachments FROM messages WHERE video_id = ? AND attachments IS NOT NULL").all(video.id).flatMap(messageAttachments));
  for (const name of messageAttachments(message)) {
    if (!stillUsed.has(name)) await unlink(path.join(assetsDir(video.id), safeName(name))).catch(() => {});
  }
  updateVideo(video.id, {});
  send(res, 200, { ok: true });
});
route("POST", "/api/videos/:id/edit", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  send(res, 202, videoSummary(await startEdit(video.id)));
});
route("POST", "/api/videos/:id/resume", (req, res, { params }) => {
  const video = requireVideo(params.id);
  send(res, 202, videoSummary(continueEdit(video.id)));
});
route("POST", "/api/videos/:id/cancel", (req, res, { params }) => {
  const video = requireVideo(params.id);
  const job = activeJob(video.id);
  if (!job) throw new HttpError(409, "Нечего отменять");
  // A paused job holds no process: stop it like a queued one. Its folder stays as the agent left it.
  if (job.status === "queued" || job.status === "paused") {
    db.prepare("UPDATE jobs SET status = 'cancelled', finished_at = ? WHERE id = ?").run(now(), job.id);
    if (job.kind === "edit") updateVideo(video.id, { stage: video.latest_version ? "review" : "draft" });
  } else {
    db.prepare("UPDATE jobs SET cancel_requested = 1 WHERE id = ?").run(job.id);
  }
  send(res, 200, { ok: true });
});
route("POST", "/api/videos/:id/accept", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const { version = video.latest_version } = await readBody(req);
  send(res, 200, videoSummary(acceptVersion(video.id, version)));
});
route("POST", "/api/videos/:id/archive", (req, res, { params }) => {
  const video = requireVideo(params.id);
  if (activeJob(video.id)) throw new HttpError(409, "Сначала остановите монтаж");
  if (!video.archived_at) updateVideo(video.id, { archived_at: now() });
  send(res, 200, videoSummary(getVideo(video.id)));
});
route("POST", "/api/videos/:id/unarchive", (req, res, { params }) => {
  const video = requireVideo(params.id);
  if (video.archived_at) updateVideo(video.id, { archived_at: null });
  send(res, 200, videoSummary(getVideo(video.id)));
});
route("POST", "/api/videos/:id/reopen", (req, res, { params }) => {
  const video = requireVideo(params.id);
  // Back to work means back on the board.
  updateVideo(video.id, { stage: video.latest_version ? "review" : "draft", accepted_version: null, archived_at: null });
  send(res, 200, videoSummary(getVideo(video.id)));
});
route("GET", "/api/videos/:id/versions/:version/timeline", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const number = Number(params.version);
  const timeline = await versionTimeline(video.id, number).catch(() => { throw new HttpError(404, "Нет такой версии"); });
  const waveform = await ensureWaveform(video.id, number).catch((error) => { console.error(error); return null; });
  await sendJson(req, res, { ...timeline, waveform: waveform ? `/media/videos/${video.id}/versions/${number}/waveform.png` : null });
});
route("GET", "/api/videos/:id/versions/:version/log", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  const file = path.join(videoDir(video.id), "versions", versionName(Number(params.version)), "agent.log");
  const text = await readFile(file, "utf8").catch(() => "Лог агента пуст.");
  send(res, 200, text.slice(-200_000));
});

async function requireVersionReference(params) {
  const video = requireVideo(params.id);
  const number = Number(params.version);
  if (!Number.isSafeInteger(number) || number < 1) throw new HttpError(404, "Нет такой версии");
  const files = await versionReference(path.join(videoDir(video.id), "versions", versionName(number)));
  if (!files) throw new HttpError(404, "У этой версии нет снимка референса");
  return files;
}
route("GET", "/api/videos/:id/versions/:version/reference", async (req, res, { params }) => {
  const files = await requireVersionReference(params);
  await sendJson(req, res, JSON.parse(await readFile(files.geometry, "utf8")));
});
route("GET", "/media/videos/:id/versions/:version/reference\\.jpg", async (req, res, { params }) => {
  const files = await requireVersionReference(params);
  await serveFile(req, res, files.sheet);
});
route("GET", "/media/videos/:id/versions/:version/:file", async (req, res, { params, query }) => {
  const video = requireVideo(params.id);
  const name = safeName(decodeURIComponent(params.file));
  const vdir = path.join(videoDir(video.id), "versions", versionName(Number(params.version)));
  const inOut = path.join(vdir, "out", name);
  const file = (await stat(inOut).catch(() => null)) ? inOut : path.join(vdir, name);
  // The final file is saved under the video's own title, not as "final.mp4".
  const filename = name === "final.mp4" ? downloadName(video.title, ".mp4") : name;
  await serveFile(req, res, file, { download: query.has("download"), filename });
});
route("GET", "/media/videos/:id/sources/:file", async (req, res, { params }) => {
  const video = requireVideo(params.id);
  await serveFile(req, res, path.join(videoDir(video.id), "sources", safeName(decodeURIComponent(params.file))));
});

async function serveStatic(req, res, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = path.resolve(config.paths.public, relative);
  if (!file.startsWith(config.paths.public)) throw new HttpError(404, "Не найдено");
  const found = await stat(file).catch(() => null);
  // Single-page app: unknown paths without an extension get index.html.
  if (!found && !path.extname(relative)) return serveFile(req, res, path.join(config.paths.public, "index.html"), { compress: true });
  // The build names files under assets/ after their content: a new version is a new name.
  return serveFile(req, res, file, { compress: true, forever: Boolean(found) && relative.startsWith("assets/") });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    const method = req.method === "HEAD" ? "GET" : req.method;
    for (const r of routes) {
      if (r.method !== method) continue;
      const match = r.regex.exec(url.pathname);
      if (!match) continue;
      if (!r.open && !isAuthenticated(req)) throw new HttpError(401, "Нужен вход");
      const params = Object.fromEntries(r.keys.map((key, i) => [key, match[i + 1]]));
      await r.handler(req, res, { params, query: url.searchParams });
      return;
    }
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/")) throw new HttpError(404, "Не найдено");
    if (method !== "GET") throw new HttpError(405, "Метод не поддерживается");
    await serveStatic(req, res, url.pathname);
  } catch (error) {
    const status = error.status ?? 500;
    if (status === 500) console.error(error);
    if (!res.headersSent) send(res, status, { error: error.message });
    else res.destroy();
  }
});

server.requestTimeout = 0; // large uploads
attachTerminal(server, { isAuthenticated });
server.listen(config.port, () => console.log(`Cutroom on http://0.0.0.0:${config.port}${config.password ? "" : " (no password set)"}`));
// Buttons and replies in Telegram: one long poll, here and not in the worker.
startTelegramBot();
// Versions made before runs were recorded: read their agent logs once.
backfillProposals().then((added) => { if (added) console.log(`Proposals: ${added} earlier taste proposals read from replies.`); }).catch((error) => console.log(`Proposals backfill failed: ${error.message}`));
backfillUsage().then((added) => { if (added) console.log(`Usage: ${added} earlier agent runs read from logs.`); }).catch((error) => console.log(`Usage backfill failed: ${error.message}`));
