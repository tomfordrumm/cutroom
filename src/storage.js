// Disk space for Settings → Место на диске and the board's warning.
//
// The disk is the one /data lives on (inside Docker, the host disk under the
// cutroom-data volume). Sizes count each file once: versions hard-link the
// materials they freeze, so a file with several links belongs to the first
// place it is met in — the library, then a video's recording and materials,
// then its versions.
import { statfsSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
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

/** Bytes under `dir`, skipping inodes already in `seen`. Missing folders are 0. */
export async function folderSize(dir, seen = new Set()) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  let bytes = 0;
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { bytes += await folderSize(file, seen); continue; }
    if (!entry.isFile()) continue;
    const info = await lstat(file).catch(() => null);
    if (!info) continue;
    const key = `${info.dev}:${info.ino}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Allocated blocks, as the disk counts them; size where blocks are not reported.
    bytes += info.blocks != null ? info.blocks * 512 : info.size;
  }
  return bytes;
}

const VIDEO_PARTS = ["sources", "assets", "versions"];

/** Where the space of /data goes, per video and in all. `videos` gives id → { title, stage, archived }. */
export async function storageUsage(videos, { data = config.data } = {}) {
  const seen = new Set();
  const library = await folderSize(path.join(data, "library"), seen);
  const videosDir = path.join(data, "videos");
  const rows = [];
  // Recordings and materials of every video before any version, so frozen links count as theirs.
  const ids = (await readdir(videosDir).catch(() => [])).filter((name) => /^\d+$/.test(name));
  const parts = Object.fromEntries(ids.map((id) => [id, {}]));
  for (const part of VIDEO_PARTS) {
    for (const id of ids) parts[id][part] = await folderSize(path.join(videosDir, id, part), seen);
  }
  for (const id of ids) {
    const rest = await folderSize(path.join(videosDir, id), seen);
    const video = videos.get(Number(id));
    const p = { ...parts[id], other: rest };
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
  const system = await folderSize(data, seen);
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
