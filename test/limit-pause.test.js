// An edit that runs into the agent's usage limit pauses instead of failing, and
// continues in the same version with the agent's own session.
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.CUTROOM_DATA = await mkdtemp(path.join(tmpdir(), "cutroom-limit-pause-"));
await mkdir(path.join(process.env.CUTROOM_DATA, "db"), { recursive: true });
const { activeJob, db, enqueueJob, getJob, now, pausedJobsDue, resumeJob, updateJob } = await import("../src/db.js");
const { continueEdit } = await import("../src/video-actions.js");
const { commandFor } = await import("../src/agent.js");

function video() {
  const id = Number(db.prepare("INSERT INTO videos (title, brief, stage, created_at, updated_at) VALUES ('v', '', 'editing', ?, ?)").run(now(), now()).lastInsertRowid);
  return id;
}

function pausedJob(videoId, limit) {
  const id = enqueueJob(videoId, "edit");
  updateJob(id, { status: "paused", step: "лимит", resume: JSON.stringify({ version: 2, agent: "codex", sessionId: "s-1", attempt: 1, limit }) });
  return id;
}

test("a paused job still holds its video: no second edit replaces its folder", () => {
  const id = video();
  const job = pausedJob(id, { window: null, resetsAt: null, text: "limit" });
  assert.equal(activeJob(id).id, job);
});

test("Continue puts the paused job back in the queue, keeping what it needs to resume", () => {
  const id = video();
  const job = pausedJob(id, { window: null, resetsAt: null, text: "limit" });
  continueEdit(id);
  const row = getJob(job);
  assert.equal(row.status, "queued");
  assert.equal(JSON.parse(row.resume).sessionId, "s-1");
  assert.throws(() => continueEdit(id), /не на паузе/);
});

test("only paused jobs whose reset time has passed continue by themselves", () => {
  const id = video();
  const at = Date.parse("2026-11-30T12:00:00Z");
  const due = pausedJob(id, { window: "five_hour", resetsAt: at - 120_000, text: "" });
  const later = pausedJob(video(), { window: "five_hour", resetsAt: at + 3_600_000, text: "" });
  const unknown = pausedJob(video(), { window: null, resetsAt: null, text: "Try again later" });
  const ids = pausedJobsDue(at).map((job) => job.id);
  assert.ok(ids.includes(due));
  assert.ok(!ids.includes(later));
  assert.ok(!ids.includes(unknown));
  resumeJob(due);
  assert.ok(!pausedJobsDue(at).some((job) => job.id === due));
});

test("both agents continue their own session", () => {
  const [, codex] = commandFor("codex", "дальше", "/tmp/v", { resume: "thread-1" });
  assert.deepEqual(codex.slice(0, 2), ["exec", "resume"]);
  assert.deepEqual(codex.slice(-2), ["thread-1", "дальше"]);
  assert.ok(!codex.includes("-C"));
  const [, fresh] = commandFor("codex", "go", "/tmp/v");
  assert.equal(fresh[1], "--json");
  const [, claude] = commandFor("claude", "дальше", "/tmp/v", { resume: "session-1" });
  assert.equal(claude[claude.indexOf("--resume") + 1], "session-1");
});

test("a progress update without a percent clears it instead of failing the job", () => {
  const job = enqueueJob(video(), "final");
  updateJob(job, { step: "Рендер финала: склейка · 100%", progress: 100 });
  // The final render's "Собираю графику" has no percent: undefined reached SQLite and failed the render.
  updateJob(job, { step: "Рендер финала: собираю графику", progress: undefined });
  assert.equal(getJob(job).progress, null);
  assert.equal(getJob(job).step, "Рендер финала: собираю графику");
});
