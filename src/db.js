// SQLite through Node's built-in driver. Holds the queue, chat and settings;
// the editing projects themselves are files under /data/videos.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";

mkdirSync(path.dirname(config.paths.db), { recursive: true });
export const db = new DatabaseSync(config.paths.db);
// busy_timeout first: switching to WAL takes a lock too, and the agent's `cutroom`
// commands open the database next to the worker.
db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
db.exec(`
CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'draft',
  latest_version INTEGER,
  accepted_version INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  version INTEGER,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  version INTEGER,
  status TEXT NOT NULL DEFAULT 'queued',
  step TEXT,
  progress REAL,
  error TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// Every poll of the board and of a video looks its rows up by video.
db.exec("CREATE INDEX IF NOT EXISTS messages_video ON messages(video_id, id); CREATE INDEX IF NOT EXISTS jobs_video ON jobs(video_id, id);");

// Comments pinned to a moment or a stretch of a version: program time (what the
// author watched), source time (what the agent edits) and the words spoken there.
// A stretch also has an end; a point comment leaves the end columns empty.
// `attachments` is a JSON list of file names in the video's assets/ folder.
const messageColumns = db.prepare("PRAGMA table_info(messages)").all().map((column) => column.name);
for (const [name, type] of [
  ["ref_version", "INTEGER"], ["at_seconds", "REAL"], ["source_seconds", "REAL"], ["context", "TEXT"],
  ["end_seconds", "REAL"], ["source_end_seconds", "REAL"], ["attachments", "TEXT"],
]) {
  if (!messageColumns.includes(name)) db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${type}`);
}

// A job paused at the agent's usage limit (status 'paused') keeps in `resume`
// what it needs to continue: its version, the agent's session, the reset time.
const jobColumns = db.prepare("PRAGMA table_info(jobs)").all().map((column) => column.name);
if (!jobColumns.includes("resume")) db.exec("ALTER TABLE jobs ADD COLUMN resume TEXT");

// An archived video (`archived_at` set) is off the board; it shows under "Архив".
const videoColumns = db.prepare("PRAGMA table_info(videos)").all().map((column) => column.name);
if (!videoColumns.includes("archived_at")) db.exec("ALTER TABLE videos ADD COLUMN archived_at TEXT");

export const now = () => new Date().toISOString();

export function getSetting(key, fallback = null) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? JSON.parse(row.value) : fallback;
}

export function setSetting(key, value) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, JSON.stringify(value));
}

export function getVideo(id) {
  return db.prepare("SELECT * FROM videos WHERE id = ?").get(id) ?? null;
}

export function updateVideo(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  db.prepare(`UPDATE videos SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), now(), id);
}

export function addMessage(videoId, role, body, version = null, pin = {}, attachments = []) {
  db.prepare(`INSERT INTO messages (video_id, version, role, body, created_at, ref_version, at_seconds, source_seconds, context, end_seconds, source_end_seconds, attachments)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(videoId, version, role, body, now(), pin.refVersion ?? null, pin.atSeconds ?? null, pin.sourceSeconds ?? null, pin.context ?? null,
      pin.endSeconds ?? null, pin.sourceEndSeconds ?? null, attachments.length ? JSON.stringify(attachments) : null);
}

/** File names a message has attached, from its JSON column. */
export function messageAttachments(row) {
  try {
    const list = JSON.parse(row.attachments ?? "[]");
    return Array.isArray(list) ? list.filter((name) => typeof name === "string") : [];
  } catch {
    return [];
  }
}

/** The video's job in progress: queued, running or paused at the usage limit (its folder must not be replaced). */
export function activeJob(videoId) {
  return db.prepare("SELECT * FROM jobs WHERE video_id = ? AND status IN ('queued', 'running', 'paused') ORDER BY id DESC LIMIT 1").get(videoId) ?? null;
}

/** Put a paused job back in the queue; it continues where the agent stopped. */
export function resumeJob(id) {
  db.prepare("UPDATE jobs SET status = 'queued', cancel_requested = 0, step = ?, error = NULL WHERE id = ? AND status = 'paused'").run("Продолжаю после лимита", id);
}

/** Paused jobs whose limit has reset by `at` (ms): only Claude Code tells the reset time. */
export function pausedJobsDue(at = Date.now()) {
  return db.prepare("SELECT * FROM jobs WHERE status = 'paused' AND resume IS NOT NULL").all().filter((job) => {
    // A minute after the reset, so the first request does not race it.
    try { const reset = JSON.parse(job.resume).limit?.resetsAt; return Number.isFinite(reset) && reset > 0 && reset + 60_000 <= at; } catch { return false; }
  });
}

export function enqueueJob(videoId, kind, version = null) {
  // New work brings an archived video back to the board, where its progress shows.
  db.prepare("UPDATE videos SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL").run(videoId);
  const result = db.prepare("INSERT INTO jobs (video_id, kind, version, status, created_at) VALUES (?, ?, ?, 'queued', ?)")
    .run(videoId, kind, version, now());
  return Number(result.lastInsertRowid);
}

export function updateJob(id, fields) {
  const keys = Object.keys(fields);
  // SQLite takes null but not undefined: a progress call without a percent must not fail the job.
  db.prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((k) => fields[k] ?? null), id);
}

export function getJob(id) {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) ?? null;
}
