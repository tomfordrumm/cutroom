// Disk space for Settings → Место на диске and the board's warning.
//
// The disk is the one /data lives on (inside Docker, the host disk under the
// cutroom-data volume). Sizes count each file once: versions hard-link the
// materials they freeze, so a file with several links belongs to the first
// place it is met in — the library, then a video's recording and materials,
// then its versions.
import { lstatSync, readdirSync, statfsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { config } from "./config.js";

const GB = 1024 ** 3;

/**
 * Low under a tenth of the disk, but never under 10 GB (a final render and a
 * new recording need a few) nor over 50 GB (a tenth of a big disk is still
 * room for many videos).
 */
export function lowSpace(free, total) {
  return free < Math.min(Math.max(10 * GB, total * 0.1), 50 * GB);
}

/** Total and free bytes of the disk under /data. */
export function diskSpace(dir = config.data) {
  try {
    const stats = statfsSync(dir);
    const total = stats.blocks * stats.bsize;
    const free = stats.bavail * stats.bsize;
    return { total, free, low: lowSpace(free, total) };
  } catch {
    return null;
  }
}

/** Synchronous calls per file are many times cheaper than promises; the loop gets a turn between batches. */
const BATCH_MS = 8;

/** Every file under `dir` as { place, key, bytes }, `place` being the folders on the way (at most `depth`). */
async function scan(dir, depth = 0) {
  const files = [];
  const folders = [{ dir, place: [] }];
  let since = performance.now();
  for (let folder; (folder = folders.pop());) {
    let entries;
    try { entries = readdirSync(folder.dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const file = path.join(folder.dir, entry.name);
      if (entry.isDirectory()) { folders.push({ dir: file, place: folder.place.length < depth ? [...folder.place, entry.name] : folder.place }); continue; }
      if (!entry.isFile()) continue;
      let info;
      try { info = lstatSync(file); } catch { continue; }
      // Allocated blocks, as the disk counts them; size where blocks are not reported.
      files.push({ place: folder.place, key: `${info.dev}:${info.ino}`, bytes: info.blocks != null ? info.blocks * 512 : info.size });
      if (performance.now() - since > BATCH_MS) { await setImmediate(); since = performance.now(); }
    }
  }
  return files;
}

/** Bytes of the files, skipping inodes already in `seen`. */
function count(files, seen) {
  let bytes = 0;
  for (const file of files ?? []) {
    if (seen.has(file.key)) continue;
    seen.add(file.key);
    bytes += file.bytes;
  }
  return bytes;
}

/** Bytes under `dir`, skipping inodes already in `seen`. Missing folders are 0. */
export async function folderSize(dir, seen = new Set()) {
  return count(await scan(dir), seen);
}

const VIDEO_PARTS = ["sources", "assets", "versions"];

/** Where the space of /data goes, per video and in all. `videos` gives id → { title, stage, archived }. */
export async function storageUsage(videos, { data = config.data } = {}) {
  // One walk; what follows only decides whose each file is.
  const groups = { library: [], system: [] };
  const byVideo = new Map();
  for (const file of await scan(data, 3)) {
    const [top, id, part] = file.place;
    if (top === "library") groups.library.push(file);
    else if (top === "videos" && /^\d+$/.test(id ?? "")) {
      if (!byVideo.has(id)) byVideo.set(id, {});
      const parts = byVideo.get(id);
      (parts[VIDEO_PARTS.includes(part) ? part : "other"] ??= []).push(file);
    } else groups.system.push(file);
  }
  const seen = new Set();
  const library = count(groups.library, seen);
  const rows = [];
  // Recordings and materials of every video before any version, so frozen links count as theirs.
  const ids = (await readdir(path.join(data, "videos")).catch(() => [])).filter((name) => /^\d+$/.test(name));
  const parts = Object.fromEntries(ids.map((id) => [id, {}]));
  for (const part of [...VIDEO_PARTS, "other"]) {
    for (const id of ids) parts[id][part] = count(byVideo.get(id)?.[part], seen);
  }
  for (const id of ids) {
    const video = videos.get(Number(id));
    const p = parts[id];
    rows.push({
      id: Number(id),
      title: video?.title ?? null,
      stage: video?.stage ?? null,
      archived: Boolean(video?.archived),
      bytes: p.sources + p.assets + p.versions + p.other,
      parts: p,
    });
  }
  rows.sort((a, b) => b.bytes - a.bytes);
  // Models, engines, the agents' home, the database: everything else under /data.
  const system = count(groups.system, seen);
  const videoBytes = rows.reduce((sum, row) => sum + row.bytes, 0);
  return { videos: rows, totals: { videos: videoBytes, library, system, cutroom: videoBytes + library + system } };
}

// The walk reads every file's metadata: once a minute is plenty for a settings page.
let cached = null;
export async function cachedStorage(loadVideos, { fresh = false, maxAge = 60_000 } = {}) {
  if (!fresh && cached && Date.now() - cached.at < maxAge) return cached.promise;
  const promise = storageUsage(loadVideos()).then((usage) => ({ ...usage, disk: diskSpace(), measuredAt: new Date().toISOString() }));
  cached = { at: Date.now(), promise };
  promise.catch(() => { if (cached?.promise === promise) cached = null; });
  return promise;
}

export function forgetStorage() { cached = null; }
