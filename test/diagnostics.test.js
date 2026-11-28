import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

// A database and data folder of their own, before the modules open them.
process.env.CUTROOM_DATA = await mkdtemp(path.join(tmpdir(), "cutroom-diagnostics-"));
await mkdir(path.join(process.env.CUTROOM_DATA, "db"), { recursive: true });
const { db, now, setSetting } = await import("../src/db.js");
const { config, videoDir } = await import("../src/config.js");
const { buildDiagnostics, exportedSettings, parseVideoIds, redact } = await import("../src/diagnostics.js");

const TOKEN = "123456789:AAH-telegram-secret-token-value-0123456789";
const video = (title) => Number(db.prepare("INSERT INTO videos (title, brief, created_at, updated_at) VALUES (?, ?, ?, ?)").run(title, "бриф", now(), now()).lastInsertRowid);
const put = async (file, text) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };

test("the Telegram token never leaves; what is switched on does", () => {
  setSetting("telegram", { token: TOKEN, chatId: 42, events: { review: true } });
  setSetting("agent", "claude");
  const settings = exportedSettings();
  assert.deepEqual(settings.telegram, { configured: true, connected: true, events: { review: true } });
  assert.equal(settings.agent, "claude");
  assert.ok(!JSON.stringify(settings).includes(TOKEN));
});

test("keys and tokens in logs are hidden", () => {
  const text = `bot${TOKEN}/send key sk-ant-api03-abcdefghijklmnopqrstuvwx "access_token": "eyJhbGciOi.secret" Bearer abcdefghijklmnopqrstuvwxyz012345`;
  const out = redact(text, [TOKEN]);
  assert.ok(!out.includes(TOKEN));
  assert.ok(!out.includes("sk-ant-api03"));
  assert.ok(!out.includes("eyJhbGciOi"));
  assert.ok(!out.includes("abcdefghijklmnopqrstuvwxyz012345"));
  assert.match(out, /"access_token": "\[скрыто\]/);
  assert.equal(redact("u12 0:15 убери кашель", []), "u12 0:15 убери кашель");
  const image = `{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"${"/9j/4AAQ".repeat(500)}"}}`;
  assert.equal(redact(image, []), '{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"[картинка вырезана, 3 КБ]"}}');
});

test("video ids from the query", () => {
  assert.equal(parseVideoIds(null), null);
  assert.equal(parseVideoIds("all"), null);
  assert.deepEqual(parseVideoIds("3, 1,3,x"), [3, 1]);
  assert.deepEqual(parseVideoIds("x"), []);
});

test("the archive has text of the chosen videos and no media", async () => {
  setSetting("telegram", { token: TOKEN, chatId: 42 });
  const a = video("Первый");
  const b = video("Второй");
  db.prepare("INSERT INTO messages (video_id, version, role, body, created_at) VALUES (?, 1, 'user', '0:15 убери кашель', ?)").run(a, now());
  db.prepare("INSERT INTO jobs (video_id, kind, version, status, error, created_at) VALUES (?, 'edit', 1, 'failed', 'Claude Code завершился с кодом 1', ?)").run(a, now());
  const v = path.join(videoDir(a), "versions", "v001");
  await put(path.join(v, "agent.log"), `{"type":"result"} ${TOKEN}\n`);
  await put(path.join(v, "decisions.json"), "{}");
  await put(path.join(v, "CLAUDE.md"), "copy");
  await put(path.join(v, "custom", "Shelves.tsx"), "export const X = 1");
  await put(path.join(v, "out", "preview.mp4"), "video");
  await put(path.join(v, ".gfx", "bundle", "121.bundle.js"), "bundle");
  await put(path.join(v, "out", "report.json"), "{}");
  await put(path.join(v, "images", "char.png"), "png");
  await put(path.join(v, "media", "library", "track.json"), "{}");
  await put(path.join(v, "pack", "pack.json"), '{"id":"base"}');
  await put(path.join(v, "pack", "instructions", "rules.md"), "pack rules");
  await put(path.join(videoDir(a), "sources", "IMG.MOV"), "mov");
  await put(path.join(videoDir(a), "analysis", "x", "asr.json"), "{}");
  await put(path.join(config.paths.taste, "profile.md"), "# Профиль вкуса");
  await put(path.join(config.data, "home", ".claude", ".credentials.json"), "secret");

  const archive = await buildDiagnostics({ videoIds: [a] });
  try {
    const { stdout } = await promisify(execFile)("tar", ["-tzf", archive.file]);
    const files = stdout.split("\n").filter((line) => line && !line.endsWith("/")).map((line) => line.split("/").slice(1).join("/")).sort();
    assert.deepEqual(files, [
      "README.md", "cutroom.json", "taste/profile.md",
      `videos/${a}/analysis/x/asr.json`,
      `videos/${a}/versions/v001/agent.log`, `videos/${a}/versions/v001/custom/Shelves.tsx`, `videos/${a}/versions/v001/decisions.json`,
      `videos/${a}/versions/v001/out/report.json`, `videos/${a}/versions/v001/pack/pack.json`,
      `videos/${a}/video.json`,
    ].sort());
    const out = await mkdtemp(path.join(tmpdir(), "cutroom-diagnostics-out-"));
    await promisify(execFile)("tar", ["-xzf", archive.file, "-C", out]);
    const root = path.join(out, archive.name.replace(/\.tar\.gz$/, ""));
    const record = JSON.parse(await readFile(path.join(root, "videos", String(a), "video.json"), "utf8"));
    assert.equal(record.messages[0].body, "0:15 убери кашель");
    assert.equal(record.jobs[0].error, "Claude Code завершился с кодом 1");
    assert.deepEqual(record.sources, ["IMG.MOV"]);
    const log = await readFile(path.join(root, "videos", String(a), "versions", "v001", "agent.log"), "utf8");
    assert.ok(!log.includes(TOKEN));
    const summary = await readFile(path.join(root, "cutroom.json"), "utf8");
    assert.ok(!summary.includes(TOKEN));
    assert.deepEqual(JSON.parse(summary).videos.map((x) => x.id), [a]);
    assert.ok(!files.some((file) => file.startsWith(`videos/${b}/`)));
  } finally {
    await archive.cleanup();
  }
});

test("unknown videos are an error, not an empty archive", async () => {
  await assert.rejects(buildDiagnostics({ videoIds: [9999] }), /Нет таких роликов/);
});
