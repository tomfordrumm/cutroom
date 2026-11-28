// Diagnostics export: one .tar.gz with what it takes to see how the agent did on
// this install — agent logs, its answers, the author's revisions, failed jobs and
// usage — so the owner can send it to whoever improves Cutroom.
//
// Text only. Recordings, renders, pictures, library files and fonts stay on the
// server, and so do the agent's sign-in (HOME) and the Telegram bot token.
import { execFile } from "node:child_process";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { config, videoDir } from "./config.js";
import { db, getSetting, now } from "./db.js";
import { agentStatus } from "./agent.js";
import { machine } from "./queue.js";
import { VERSION } from "./release.js";
import "./dictionary.js";
import "./proposals.js";
import "./usage.js";

const TEXT = new Set([".json", ".jsonl", ".md", ".log", ".txt", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".css", ".html", ".srt", ".vtt", ".ass", ".yml", ".yaml"]);
// Copies, caches and tools inside a version that say nothing about this edit:
// media/ links the library, pack/ is the style pack (pack.json is kept), guide/ is
// Cutroom's own instructions, CLAUDE.md repeats AGENTS.md. Hidden folders are
// caches and skills (.gfx alone is a few hundred MB of Remotion bundles).
const SKIP_DIRS = new Set(["media", "pack", "guide", "node_modules", "venv"]);
const SKIP_FILES = new Set(["CLAUDE.md"]);
const MAX_FILE = 20 * 1024 * 1024;

/** Settings as they shape an edit; the Telegram block keeps only what is switched on. */
export function exportedSettings() {
  const rows = db.prepare("SELECT key, value FROM settings ORDER BY key").all();
  const settings = {};
  for (const { key, value } of rows) {
    let parsed;
    try { parsed = JSON.parse(value); } catch { parsed = value; }
    if (key === "telegram") {
      settings.telegram = { configured: Boolean(parsed?.token), connected: Boolean(parsed?.token && parsed?.chatId), events: parsed?.events ?? null };
      continue;
    }
    settings[key] = parsed;
  }
  return settings;
}

/** Strings that must not leave the server, should a log have caught one. */
export function secrets() {
  const list = [getSetting("telegram", null)?.token, config.password, process.env.CUTROOM_SECRET];
  return list.filter((value) => typeof value === "string" && value.length >= 8);
}

const PATTERNS = [
  /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, // Telegram bot token
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g, // Anthropic key
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g, // OpenAI key
  /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/g, // GitHub token
  /("(?:access_token|refresh_token|id_token|api_key|apiKey|authorization)"\s*:\s*")[^"]+/gi,
  /(\bBearer\s+)[A-Za-z0-9._~+/=-]{20,}/g,
];

// Pictures the agent looked at sit in its log as base64: frames with the author's face.
const BASE64 = /"(?:data:[\w/+.-]+;base64,)?[A-Za-z0-9+/]{1000,}={0,2}"/g;

export function redact(text, known = secrets()) {
  let out = text.replace(BASE64, (match) => `"[картинка вырезана, ${Math.round((match.length * 3) / 4 / 1024)} КБ]"`);
  for (const secret of known) out = out.split(secret).join("[скрыто]");
  for (const pattern of PATTERNS) out = out.replace(pattern, (match, prefix) => (typeof prefix === "string" && match.startsWith(prefix) ? `${prefix}[скрыто]` : "[скрыто]"));
  return out;
}

async function readCapped(file, size) {
  if (size <= MAX_FILE) return readFile(file, "utf8");
  // A huge log keeps its end: that is where a run fails.
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(MAX_FILE);
    await handle.read(buffer, 0, MAX_FILE, size - MAX_FILE);
    return `[начало файла обрезано: ${Math.round(size / 1024 / 1024)} МБ, оставлены последние ${MAX_FILE / 1024 / 1024} МБ]\n${buffer.toString("utf8")}`;
  } finally {
    await handle.close();
  }
}

async function copyText(from, to, known) {
  const info = await stat(from).catch(() => null);
  if (!info?.isFile()) return 0;
  await mkdir(path.dirname(to), { recursive: true });
  await writeFile(to, redact(await readCapped(from, info.size), known));
  return 1;
}

/** Text files of a directory, recursively, minus SKIP_DIRS. */
async function copyTree(from, to, known) {
  let count = 0;
  const entries = await readdir(from, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) count += await copyTree(source, path.join(to, entry.name), known);
    } else if (entry.isFile() && TEXT.has(path.extname(entry.name).toLowerCase()) && !SKIP_FILES.has(entry.name)) {
      count += await copyText(source, path.join(to, entry.name), known);
    }
  }
  return count;
}

const rows = (sql, ...params) => db.prepare(sql).all(...params).map((row) => ({ ...row }));

async function exportVideo(video, target, known) {
  const dir = videoDir(video.id);
  const record = {
    video,
    messages: rows("SELECT * FROM messages WHERE video_id = ? ORDER BY id", video.id),
    jobs: rows("SELECT * FROM jobs WHERE video_id = ? ORDER BY id", video.id),
    agentRuns: rows("SELECT * FROM agent_runs WHERE video_id = ? ORDER BY id", video.id),
    dictionary: rows("SELECT * FROM dictionary WHERE video_id = ? OR origin_video_id = ? ORDER BY id", video.id, video.id),
    tasteProposals: rows("SELECT * FROM taste_proposals WHERE video_id = ? ORDER BY id", video.id),
    sources: (await readdir(path.join(dir, "sources")).catch(() => [])).filter((name) => !name.startsWith(".")),
    assets: (await readdir(path.join(dir, "assets")).catch(() => [])).filter((name) => !name.startsWith(".")),
  };
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "video.json"), redact(JSON.stringify(record, null, 2), known));
  let files = 1;
  // The detector's analysis: transcription, takes, faces, sounds.
  files += await copyTree(path.join(dir, "analysis"), path.join(target, "analysis"), known);
  const versions = (await readdir(path.join(dir, "versions")).catch(() => [])).filter((name) => /^v\d{3}$/.test(name)).sort();
  for (const name of versions) {
    const from = path.join(dir, "versions", name);
    const to = path.join(target, "versions", name);
    files += await copyTree(from, to, known);
    files += await copyText(path.join(from, "pack", "pack.json"), path.join(to, "pack", "pack.json"), known);
  }
  return { id: video.id, title: video.title, versions: versions.length, files };
}

function readme(summary) {
  const lines = [
    "# Диагностика Cutroom",
    "",
    `Выгружено ${summary.exportedAt}, Cutroom ${summary.version}.`,
    "",
    "## Что внутри",
    "",
    "- `cutroom.json` — версия, сервер, подключённые агенты, настройки, общий словарь и предложения в профиль.",
    "- `taste/profile.md` — профиль вкуса автора.",
    "- `videos/<id>/video.json` — ролик, бриф, чат с правками, задачи монтажа с ошибками, прогоны агента с токенами.",
    "- `videos/<id>/analysis/` — расшифровка Whisper и разбор детектора: паузы, дубли, лицо, звуки.",
    "- `videos/<id>/versions/vNNN/` — что агент получил (`request.json`, `AGENTS.md`, `transcript.md`, `layout.md`, `media.md`), его лог (`agent.log`), ответ (`decisions.json`, `graphics.json`, `custom/`, `reply.md`) и проверки (`review.json`, `build.json`, `out/*.json`).",
    "",
    "## Чего здесь нет",
    "",
    "- Видео, звука, картинок, кадров и шрифтов: исходников, превью, финалов, файлов библиотеки и материалов ролика. Есть только их имена.",
    "- Входа агента в подписку (`/data/home`), токена Telegram-бота, пароля Cutroom.",
    "",
    "Строки, похожие на ключи и токены, заменены на `[скрыто]`. Расшифровка речи, бриф и правки автора остаются как есть.",
    "",
    "## Ролики",
    "",
    ...summary.videos.map((v) => `- ${v.id}: ${v.title} — версий ${v.versions}`),
    "",
  ];
  return lines.join("\n");
}

/** Builds the archive; returns its path and a cleanup for the caller. */
export async function buildDiagnostics({ videoIds = null } = {}) {
  const stamp = now().replace(/[:.]/g, "-");
  const work = path.join(config.data, "tmp", `diagnostics-${stamp}-${process.pid}`);
  const name = `cutroom-diagnostics-${stamp.slice(0, 19)}`;
  const root = path.join(work, name);
  const cleanup = () => rm(work, { recursive: true, force: true });
  try {
    await mkdir(root, { recursive: true });
    const known = secrets();
    const all = rows("SELECT * FROM videos ORDER BY id");
    const wanted = videoIds ? all.filter((video) => videoIds.includes(video.id)) : all;
    if (videoIds && !wanted.length) throw Object.assign(new Error("Нет таких роликов"), { status: 404 });

    const videos = [];
    for (const video of wanted) videos.push(await exportVideo(video, path.join(root, "videos", String(video.id)), known));

    const summary = {
      version: VERSION,
      revision: process.env.CUTROOM_REVISION ?? null,
      image: process.env.CUTROOM_IMAGE ?? null,
      exportedAt: now(),
      node: process.version,
      machine: machine(),
      agents: agentStatus(),
      settings: exportedSettings(),
      dictionary: rows("SELECT * FROM dictionary WHERE video_id IS NULL ORDER BY id"),
      tasteProposals: rows("SELECT id, video_id, version, text, status, created_at, decided_at FROM taste_proposals ORDER BY id"),
      videos,
    };
    await writeFile(path.join(root, "cutroom.json"), redact(JSON.stringify(summary, null, 2), known));
    await copyText(path.join(config.paths.taste, "profile.md"), path.join(root, "taste", "profile.md"), known);
    await writeFile(path.join(root, "README.md"), readme(summary));

    const file = path.join(work, `${name}.tar.gz`);
    await promisify(execFile)("tar", ["-czf", file, "-C", work, name]);
    return { file, name: `${name}.tar.gz`, videos: videos.length, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Parses "?videos=1,2,3"; null means every video. */
export function parseVideoIds(value) {
  if (value == null || value === "" || value === "all") return null;
  const ids = String(value).split(",").map((part) => Number(part.trim())).filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(ids)];
}
