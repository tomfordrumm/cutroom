// The cut of one version, built from the files in its folder. No database:
// the worker and the agent (through `cutroom cut`) call the same code.
//
//   context.json     written by the worker: source, analysis, settings, media
//   decisions.json   take decisions (openroughcut-decisions-v1)
//   overrides.json   keep/remove by source time (optional)
//   → timeline.json  kept pieces, words and units on program time
//   → out/cut.mp4    the cut at preview size, without graphics
//   → out/cut.json   stamp: which plan (inputs) and files (answer) the video is
//
// One process renders out/cut.mp4: `cutroom cut-video`, run under `flock
// out/cut.lock`. The kernel holds that lock and drops it when the process (and
// the ffmpeg it started) is gone, so there is no stale lock to recover. The
// renderer renders, then checks the files again and renders again until the
// video fits them. `cutroom cut` starts it without waiting for the lock: if it
// is taken, a renderer is already running and will see the change. Whoever
// needs the video starts it waiting for the lock: it queues in the kernel and,
// once it runs, finds the video fresh and stops, or renders.
// out/cut.stop (a cancelled job) makes every renderer stop at once.
//
// `cutroom cut` starts it in the background and returns: the agent's command
// timeout must not cut the render short (Codex kills long commands, and the
// agent then polls them, each poll a full model call). `cutroom frame` and
// `cutroom gfx` start it detached too and wait, so a timeout loses no work.
// The worker waits for it in the foreground.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { packetWithDictionary } from "./dictionary-text.js";
import { analyze, applyDecisions, buildPlan, detectSilences, exportPlan } from "@openroughcut/core";
import { applyManualOverrides } from "@openroughcut/core/edit-plan.js";
import { run } from "@openroughcut/core/process.js";
import { renderPieces } from "@openroughcut/core/render-pieces.js";
import { renderVideo } from "@openroughcut/core/render-video.js";
import { storedSilences, transcriptWords } from "./silences.js";
import { speechTailKeeps, tailThreshold } from "./speech-edges.js";
import { measureLoudness } from "./sound.js";
import { ensureSourceCopy, readKeptOnly } from "./source-copy.js";
import { placeUnits, placeWords, segmentsFromKeeps } from "./timeline.js";
import { wordCutOverrides } from "./word-cuts.js";

/** Written whole or not at all: other processes (the agent's commands, the worker) read these files. */
export async function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, file);
}
export const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const readJsonOrNull = async (file) => { try { return await readJson(file); } catch { return null; } };
export async function exists(file) { try { await stat(file); return true; } catch { return false; } }
async function readText(file) { try { return await readFile(file, "utf8"); } catch { return ""; } }
/** The file's text, or null when there is no such file. Any other error (and an empty file) is the caller's to see. */
async function readTextOrMissing(file) {
  try { return await readFile(file, "utf8"); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

export function previewResolution(media) {
  const scale = Math.min(1, 1280 / Math.max(media.width, media.height));
  const even = (value) => Math.max(2, Math.round(value * scale / 2) * 2);
  return { width: even(media.width), height: even(media.height), choice: "preview" };
}

/** Same frame with the short side at `size` px (final graphics render). */
export function shortSideResolution(media, size = 1080) {
  const scale = Math.min(1, size / Math.min(media.width, media.height));
  const even = (value) => Math.max(2, Math.round(value * scale / 2) * 2);
  return { width: even(media.width), height: even(media.height), choice: `short-${size}` };
}

/**
 * The files the cut depends on, read once. The plan is built from these very
 * texts and `key` is their hash, so a stamp never pairs one edit's key with
 * another edit's plan.
 */
async function readSnapshot(dir) {
  const texts = {};
  for (const name of ["context.json", "decisions.json", "overrides.json"]) texts[name] = await readTextOrMissing(path.join(dir, name));
  const hash = createHash("sha256");
  for (const [name, text] of Object.entries(texts)) hash.update(`${name}\0${text === null ? "\u0000missing" : text}\0`);
  return { texts, key: hash.digest("hex") };
}

const parse = (text, name) => {
  try { return JSON.parse(text); } catch (error) { throw new Error(`${name}: ${error.message}`); }
};

/** The version's inputs: the shared analysis with the dictionary frozen into this version. */
export async function loadVersion(dir, snapshot = null) {
  const context = snapshot ? parse(snapshot.texts["context.json"] ?? "", "context.json") : await readJson(path.join(dir, "context.json"));
  const raw = await readJson(path.join(context.analysisDir, "review.json"));
  const { packet } = packetWithDictionary(raw, context.dictionary ?? []);
  // Pauses measured once with the analysis; older analyses read them from the audio each time.
  const silences = await readJsonOrNull(path.join(context.analysisDir, "silences.json"));
  return { ...context, packet, silences };
}

function validateOverrides(value, duration) {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : value?.overrides;
  if (!Array.isArray(list)) throw new Error("overrides.json должен быть массивом или { overrides: [...] }.");
  return list.map((entry, index) => {
    const start = Number(entry?.start);
    const end = Number(entry?.end);
    if (!["keep", "remove"].includes(entry?.action)) throw new Error(`overrides #${index + 1}: action должен быть keep или remove.`);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || start > duration) {
      throw new Error(`overrides #${index + 1}: неверный интервал ${entry?.start}–${entry?.end} (длительность ${duration.toFixed(2)} с).`);
    }
    return { action: entry.action, start, end: Math.min(end, duration), reason: typeof entry.reason === "string" ? entry.reason : null };
  });
}

/** Decisions, overrides and reply of the version, validated. Throws with a readable reason. */
export async function readAnswer(dir, packet, duration, snapshot = null) {
  const decisionsText = snapshot ? snapshot.texts["decisions.json"] : await readTextOrMissing(path.join(dir, "decisions.json"));
  if (decisionsText === null) throw new Error("Нет decisions.json.");
  const decisions = parse(decisionsText, "decisions.json");
  decisions.review ??= "review.json";
  const speech = applyDecisions(packet, decisions);
  // Only a missing overrides.json means none: an empty or broken one is an error, not "no manual cuts".
  const overridesText = snapshot ? snapshot.texts["overrides.json"] : await readTextOrMissing(path.join(dir, "overrides.json"));
  const overrides = validateOverrides(overridesText === null ? [] : parse(overridesText, "overrides.json"), duration);
  const reply = (await readText(path.join(dir, "reply.md"))).trim();
  return { decisions, speech, overrides, reply };
}

// The preview cut is a working copy: a faster x264 preset at the same quality target, with a keyframe every
// half a second or so: stills and the player jump around in it, and every jump decodes from the last keyframe.
export const previewRun = (command, args, options) => run(command, args.flatMap((arg, i) => (args[i - 1] === "-preset" && arg === "medium" ? ["superfast", "-g", "15"] : [arg])), options);

/** For renderVideo over the recording itself: only the kept stretches are decoded. */
export const readRecording = (next = run) => readKeptOnly({ windows: 6, lead: 2, threads: Math.max(4, Math.min(8, os.availableParallelism())), next });

/**
 * What the graphics are drawn over is encoded once more after that: a faster preset at a higher quality,
 * with close keyframes for the renderer's jumps between tabs.
 */
export const baseRun = (command, args, options) => run(command, args.flatMap((arg, i) => (args[i - 1] === "-preset" && arg === "medium" ? ["superfast", "-g", "15"] : args[i - 1] === "-crf" && arg === "18" ? ["14"] : [arg])), options);

/** The recording's copy at the preview size, or null to read the recording. */
export const previewSource = ({ analysisDir, sourcePath, media }, { signal, onProgress = () => {} } = {}) =>
  ensureSourceCopy(analysisDir, sourcePath, media, previewResolution(media), { signal, onProgress: (percent) => onProgress(`Готовлю запись для превью · ${percent}%`, percent) });

const lockPath = (dir) => path.join(dir, "out", "cut.lock");
const stampPath = (dir) => path.join(dir, "out", "cut.json");
const renderInfoPath = (dir) => path.join(dir, "out", "cut-render.json");
const stopPath = (dir) => path.join(dir, "out", "cut.stop");
/** The timeline of the video in out/cut.mp4: timeline.json can be newer, written by a `cut` in between. */
const renderedTimelinePath = (dir) => path.join(dir, "out", "cut.timeline.json");
/** How long anyone queues for the lock before giving up: a stuck renderer must not hold the worker forever. */
const WAIT_SECONDS = 1800;
const hashOf = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "cli.js");
/** flock's exit code when the lock is taken (`-E`), so it is not mistaken for a failed render. */
const LOCK_TAKEN = 75;
const alive = (group) => { try { process.kill(-group, 0); return true; } catch (error) { return error.code === "EPERM"; } };
const hasFlock = () => spawnSync("flock", ["--version"], { stdio: "ignore" }).status === 0;

const isFresh = async (dir, stamp, inputs) => stamp?.inputs === inputs && stamp.voiceLufs !== undefined && await exists(path.join(dir, "out", "cut.mp4"));

// One audio-only pass per recording, shared by the CLI and the worker.
async function tailPauses(version, signal) {
  const thresholdDb = tailThreshold(version.silences);
  if (thresholdDb == null) return [];
  const file = path.join(version.analysisDir, "tail-pauses-v1.json");
  const saved = await readJsonOrNull(file);
  if (saved?.thresholdDb === thresholdDb && Array.isArray(saved.ranges)) return saved.ranges;
  const ranges = await detectSilences(version.sourcePath, { thresholdDb, minimumSilence: 0.06 }, { signal });
  await writeJson(file, { thresholdDb, ranges });
  return ranges;
}

/**
 * Build the plan and timeline from one snapshot of the files. With `render`,
 * also make out/cut.mp4 fit it (through the renderer process) and return its
 * loudness.
 */
export async function buildCut(dir, { signal, onProgress = () => {}, render = true } = {}) {
  const snapshot = await readSnapshot(dir);
  const version = await loadVersion(dir, snapshot);
  const { sourcePath, media, settings, packet, silences } = version;
  const answer = await readAnswer(dir, packet, media.duration, snapshot);
  onProgress("Собираю план монтажа", null);
  const analysis = await analyze(sourcePath, silences ? { ...settings, thresholdDb: silences.thresholdDb } : settings, {
    signal, media, speech: answer.speech,
    dependencies: silences ? { detectSilences: storedSilences(silences.ranges) } : {},
  });
  const agentOverrides = answer.overrides.map(({ action, start, end }) => ({ action, start, end }));
  let plan = buildPlan(analysis, agentOverrides);
  // Gag pauses and lone fillers (src/word-cuts.js), for versions frozen with them: worked out on what the
  // plain cut keeps, placed before the agent's overrides so its own keep or remove wins.
  let wordCuts = null;
  if (version.wordCuts && plan.keeps.length) {
    const fps = media.frameRate.numerator / media.frameRate.denominator;
    wordCuts = wordCutOverrides({
      transcript: packet.transcript,
      plainKeeps: plan.keeps.map(({ startFrame, endFrame }) => ({ start: startFrame / fps, end: endFrame / fps })),
      silences: silences?.ranges ?? null,
      sounds: (analysis.nonVerbal?.applied ?? []).map(({ start, end }) => ({ start, end })),
      settings: { ...version.wordCuts, language: settings.language, minimumSilence: settings.minimumSilence },
      agentOverrides,
    });
    if (wordCuts.overrides.length) plan = buildPlan(analysis, [...wordCuts.overrides.map(({ action, start, end }) => ({ action, start, end })), ...agentOverrides]);
  }
  if (!plan.keeps.length) throw new Error("План монтажа вырезает всю запись.");

  // Preserve old versions' exact cuts, including visual-only revisions. Finish
  // speech edits before placing any words, scenes, graphics or render stamps.
  let tails = [];
  if (version.wordCuts?.version >= 2 && packet.transcript?.segments?.length) {
    const removals = agentOverrides.filter(o => o.action === "remove");
    tails = speechTailKeeps({
      keeps: plan.keeps, frameRate: media.frameRate,
      words: transcriptWords(packet.transcript),
      pauses: await tailPauses(version, signal),
      // v2 rejected the entire tail if even its quiet margin hit a removal.
      removals: version.wordCuts.version >= 3 ? removals : [],
      excluded: [
        ...(version.wordCuts.version === 2 ? removals : []), ...wordCuts.fillers,
        ...analysis.appliedTextEdits, ...analysis.nonVerbal.applied,
      ],
    });
    if (tails.length) plan = { ...plan, ...applyManualOverrides(plan.removals, tails, plan.durationFrames) };
  }

  const segments = segmentsFromKeeps(plan.keeps, media.frameRate);
  const timeline = {
    duration: segments.at(-1)?.programEnd ?? 0,
    frameRate: media.frameRate,
    segments,
    words: placeWords(packet.transcript, segments),
    units: placeUnits(packet.units, segments),
    ...(tails.length ? { speechTails: tails.map(({ segment, signalEnd }) => ({ segment, signalEnd })) } : {}),
  };
  await writeJson(path.join(dir, "timeline.json"), timeline);

  const cutPath = path.join(dir, "out", "cut.mp4");
  const inputs = createHash("sha256").update(JSON.stringify([plan.keeps, media.width, media.height])).digest("hex");
  const result = { version, answer, analysis, plan, wordCuts, timeline, inputs, key: snapshot.key, cutPath };
  let stamp = await readJsonOrNull(stampPath(dir));
  if (render && !(await isFresh(dir, stamp, inputs))) {
    await ensureRendered(dir, { signal, onProgress, detached: false });
    stamp = await readJsonOrNull(stampPath(dir));
    if (!(await isFresh(dir, stamp, inputs))) throw new Error("Решения монтажа изменились во время рендера склейки.");
  }
  return { ...result, fresh: await isFresh(dir, stamp, inputs), voiceLufs: stamp?.voiceLufs ?? null };
}

/** Render out/cut.mp4 of `cut` (a buildCut result). Only the holder of out/cut.lock calls this. */
async function renderCut(dir, cut, { signal, onProgress }) {
  const { version: { sourcePath, media }, plan, inputs, key, cutPath, timeline } = cut;
  let stamp = await readJsonOrNull(stampPath(dir));
  if (stamp?.inputs !== inputs || !(await exists(cutPath))) {
    // The video is about to change: no stamp until the new one is whole.
    await rm(stampPath(dir), { force: true });
    // A stopped render leaves its temporary file behind; nobody else is rendering.
    for (const name of await readdir(path.join(dir, "out")).catch(() => [])) {
      if (/^\.cut\.mp4\..+\.partial\.mp4$/.test(name)) await rm(path.join(dir, "out", name), { force: true });
    }
    onProgress("Рендер склейки", 0);
    // The picture from the recording's small copy, the sound from the recording.
    const copy = await previewSource(cut.version, { signal, onProgress });
    const renderPreview = (input, output, options) => renderVideo(copy ?? input, output, { ...options, runCommand: copy ? readKeptOnly({ soundFrom: input, next: previewRun }) : readRecording(previewRun) });
    await exportPlan(plan, {
      format: "mp4", inputPath: sourcePath, outputPath: cutPath, media, projectResolution: previewResolution(media), signal,
      dependencies: { renderVideo: renderPreview },
      onProgress: ({ percent }) => onProgress(`Рендер склейки · ${percent}%`, percent),
    });
    await writeJson(renderedTimelinePath(dir), timeline);
    stamp = { inputs, ...previewResolution(media), answer: key, timeline: hashOf(timeline) };
    await writeJson(stampPath(dir), stamp);
  }
  // The voice as recorded, after the cut: music, effects and the master gain follow it.
  if (stamp.voiceLufs === undefined) {
    onProgress("Измеряю громкость голоса", null);
    stamp = { ...stamp, voiceLufs: (await measureLoudness(cutPath, { signal }))?.lufs ?? null };
  }
  await writeJson(stampPath(dir), { ...stamp, answer: key });
}

/** A fresh video whose stamp names other files (the same plan, other text): record the files it fits now. */
async function restamp(dir, cut) {
  const stamp = await readJsonOrNull(stampPath(dir));
  if (stamp.answer === cut.key && stamp.timeline === hashOf(cut.timeline)) return;
  await writeJson(renderedTimelinePath(dir), cut.timeline);
  await writeJson(stampPath(dir), { ...stamp, answer: cut.key, timeline: hashOf(cut.timeline) });
}

/**
 * `cutroom cut-video`: the renderer. Runs under the lock; renders until the
 * video fits the files as they are when it checks last.
 */
export async function runRenderer(dir, { onProgress = () => {} } = {}) {
  // Who to stop on cancel: flock started this process in its own process group.
  // Written before the stop check, so a cancel either sees this or stops it.
  await writeJson(renderInfoPath(dir), { pid: process.pid, group: process.ppid, background: process.env.CUTROOM_RENDER_BACKGROUND === "1" });
  try {
    for (let pass = 0; ; pass++) {
      if (await exists(stopPath(dir))) return;
      const cut = await buildCut(dir, { onProgress, render: false });
      if (cut.fresh) { await restamp(dir, cut); return; }
      if (pass === 10) throw new Error("Решения монтажа менялись во время каждого рендера склейки.");
      await renderCut(dir, cut, { onProgress });
    }
  } finally {
    await rm(renderInfoPath(dir), { force: true });
  }
}

/**
 * Start the renderer. With `wait` it queues for the lock; without, it gives up
 * at once with LOCK_TAKEN when a renderer is running. Resolves with its exit
 * code once it is done. A detached renderer outlives the command that started it.
 */
function startRenderer(dir, { wait, detached, keep = true, signal, onProgress = () => {} }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error("Отменено")); return; }
    const log = openSync(path.join(dir, "out", "cut-render.log"), "a");
    const args = [...(wait ? ["-w", String(WAIT_SECONDS)] : ["-n"]), "-E", String(LOCK_TAKEN), lockPath(dir), process.execPath, CLI, "cut-video"];
    let child;
    try {
      child = spawn("flock", args, {
        cwd: dir, detached: true,
        env: { ...process.env, CUTROOM_RENDER_BACKGROUND: detached ? "1" : "0" },
        stdio: ["ignore", log, detached ? log : "pipe"],
      });
    } finally {
      // The child has its own copy; this process must not keep one per launch.
      closeSync(log);
    }
    if (!detached) {
      // The worker shows the renderer's progress; it goes to the log as well.
      let buffer = "";
      child.stderr.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
          const line = buffer.slice(0, i);
          const percent = /· (\d+)%$/.exec(line);
          onProgress(line, percent ? Number(percent[1]) : null);
        }
      });
    }
    const abort = () => { try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ } };
    if (!detached) {
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    }
    child.on("error", reject);
    child.on("exit", (code) => { signal?.removeEventListener("abort", abort); resolve(code); });
    // Only a renderer nobody waits for may let this process exit before it.
    if (!keep) child.unref();
  });
}

async function renderLogTail(dir) {
  return (await readText(path.join(dir, "out", "cut-render.log"))).trim().split("\n").slice(-3).join("\n");
}

/**
 * Make out/cut.mp4 fit the files: start the renderer (or wait for the running
 * one) and check again, until the stamp matches the files as they are now.
 */
async function ensureRendered(dir, { signal, onProgress = () => {}, detached }) {
  await mkdir(path.join(dir, "out"), { recursive: true });
  if (!hasFlock()) {
    // A development checkout without util-linux: render here, unguarded.
    await runRenderer(dir, { onProgress });
    return;
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    const snapshot = await readSnapshot(dir);
    const stamp = await readJsonOrNull(stampPath(dir));
    if (stamp?.answer === snapshot.key && stamp.voiceLufs !== undefined && await exists(path.join(dir, "out", "cut.mp4"))) {
      // A `cut` of other files may have rewritten timeline.json meanwhile: frames follow the video's own.
      const rendered = await readJsonOrNull(renderedTimelinePath(dir));
      if (rendered && hashOf(await readJsonOrNull(path.join(dir, "timeline.json"))) !== stamp.timeline) await writeJson(path.join(dir, "timeline.json"), rendered);
      return;
    }
    if (await exists(stopPath(dir))) throw new Error("Монтаж отменён.");
    if (attempt === 0) onProgress("Жду рендер склейки", null);
    const code = await startRenderer(dir, { wait: true, detached, signal, onProgress });
    signal?.throwIfAborted();
    if (code === LOCK_TAKEN) throw new Error(`Рендер склейки занят дольше ${WAIT_SECONDS / 60} минут.`);
    if (code !== 0) {
      const tail = await renderLogTail(dir);
      throw new Error(`Видео склейки не собралось${tail ? `: ${tail}` : ""}.`);
    }
  }
  throw new Error("Видео склейки не успевает за изменениями решений. Запусти команду ещё раз.");
}

/**
 * `cutroom cut`: start the renderer in the background for the plan just built.
 * It queues behind a running one, so a change made after that one's last
 * check is not lost. Returns "fresh", "started", "deferred" (no flock: frame
 * and gfx render it) or "stopped" (the job was cancelled).
 */
export async function startCutRender(dir, { fresh }) {
  if (fresh) return "fresh";
  await mkdir(path.join(dir, "out"), { recursive: true });
  if (await exists(stopPath(dir))) return "stopped";
  if (!hasFlock()) return "deferred";
  startRenderer(dir, { wait: true, detached: true, keep: false }).catch(() => {});
  return "started";
}

/**
 * out/cut.mp4 for the current files, for `cutroom frame` and `cutroom gfx`.
 * The renderer is detached: if a timeout kills this command, the render goes
 * on and the next call waits for it.
 */
/**
 * The cut as separate pieces with handles at the preview size (core
 * renderPieces), for stills that fall inside a transition. Kept in
 * out/.cut-pieces until the plan or the size changes. Returns the folder.
 */
export async function ensureCutPieces(dir, { signal, onProgress = () => {} } = {}) {
  const { version, plan } = await buildCut(dir, { render: false, signal });
  const { sourcePath, media } = version;
  const target = path.join(dir, "out", ".cut-pieces");
  const stamp = `${target}.json`;
  const key = hashOf({ keeps: plan.keeps, size: previewResolution(media) });
  if ((await readJsonOrNull(stamp))?.key === key && (await exists(path.join(target, "manifest.json")))) return target;
  await rm(stamp, { force: true });
  onProgress("Куски склейки для кадров перехода", 0);
  await renderPieces(await previewSource(version, { signal }) ?? sourcePath, target, {
    keeps: plan.keeps, media, projectResolution: previewResolution(media), signal, runCommand: previewRun,
    onProgress: ({ percent } = {}) => (percent == null ? null : onProgress(`Куски склейки · ${percent}%`, percent)),
  });
  await writeJson(stamp, { key });
  return target;
}

export async function ensureCutVideo(dir, { signal, onProgress = () => {} } = {}) {
  await ensureRendered(dir, { signal, onProgress, detached: true });
}

/**
 * Stop the version's renderer and wait until it and its ffmpeg are gone (a
 * cancelled job, a folder about to be replaced). Throws if it would not stop:
 * the folder must not be reused under a live render.
 */
export async function stopCutRender(dir) {
  if (!(await exists(lockPath(dir))) || !hasFlock()) return;
  // Renderers still queued for the lock stop as soon as they get it.
  await writeFile(stopPath(dir), "").catch(() => {});
  const free = () => spawnSync("flock", ["-n", lockPath(dir), "true"]).status === 0;
  // The holder writes who it is right after taking the lock.
  let info = null;
  for (let i = 0; i < 50 && !free() && !(info = await readJsonOrNull(renderInfoPath(dir))); i++) await sleep(100);
  if (free() && !(info && alive(info.group))) return;
  if (!info) throw new Error("Рендер склейки держит папку, но не назвался: не могу его остановить.");
  // The group leader is the flock process; check it still is one before signalling the group.
  if (await exists("/proc/self")) {
    const command = await readFile(`/proc/${info.group}/cmdline`, "utf8").catch(() => "");
    if (command && !command.includes("flock")) return;
  }
  const kill = (sig) => { try { process.kill(-info.group, sig); } catch { /* gone */ } };
  // Gone means the lock is free and nothing of the group (ffmpeg included) is left.
  const gone = () => free() && !alive(info.group);
  kill("SIGTERM");
  for (let i = 0; i < 100 && !gone(); i++) await sleep(100);
  if (!gone()) { kill("SIGKILL"); for (let i = 0; i < 50 && !gone(); i++) await sleep(100); }
  if (!gone()) throw new Error("Рендер склейки не остановился.");
}
