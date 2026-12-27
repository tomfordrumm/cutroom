// Clips at the size they are drawn.
//
// The renderer decodes and hands Chrome the whole picture of a clip: a 4K clip
// under a 720p frame costs nine times the pixels for the same result. Such a
// clip is scaled once to cover the frame and kept in /data/cache/media; the
// renderer reads the copy. Frames, timing and sound stay the clip's own.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.js";

const run = promisify(execFile);
const VERSION = 1;
/** Longer recordings are read as they are: a few seconds of them are usually shown. */
const MAX_SECONDS = 90;
/** Below this gain in width the copy is not worth making. */
const WORTH = 0.75;
/** Copies nobody asked for lately go first once the folder is over this. */
const CACHE_BYTES = 2 * 1024 ** 3;
const KEEP_MS = 60 * 60 * 1000;
/** Sound that can be copied into MP4 as it is. */
const AUDIO = ["aac", "mp3"];

const even = (value) => Math.max(2, Math.ceil(value / 2 - 1e-6) * 2);

/**
 * The size of the copy that still covers a `size` frame, or null when the clip
 * is to be read as it is: small already, long, HDR (the renderer maps its
 * tones), with alpha, or stored in a way a copy could change.
 */
export function copySize({ width, height, seconds, start = 0, pixelFormat = "", transfer = "", audio = null }, size) {
  if (!(width > 0 && height > 0 && seconds > 0) || seconds > MAX_SECONDS) return null;
  if (Math.abs(start) > 0.001 || /^(yuva|gbrap|rgba|bgra|argb|abgr|ya)/.test(pixelFormat)) return null;
  if (["smpte2084", "arib-std-b67"].includes(transfer)) return null;
  if (audio && !AUDIO.includes(audio)) return null;
  const scale = Math.max(size.width / width, size.height / height);
  if (scale > WORTH) return null;
  return { width: even(width * scale), height: even(height * scale) };
}

async function probe(file) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,color_transfer,start_time:stream_side_data=rotation:format=duration", "-of", "json", file]);
  const { streams = [], format = {} } = JSON.parse(stdout);
  const video = streams.find((s) => s.codec_type === "video");
  if (!video) return {};
  // ffmpeg turns the picture itself; the sizes here are of the turned one.
  const turned = Math.abs(Number(video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0)) % 180 === 90;
  return {
    width: turned ? video.height : video.width, height: turned ? video.width : video.height,
    seconds: Number(format.duration), start: Number(video.start_time) || 0,
    pixelFormat: video.pix_fmt, transfer: video.color_transfer, audio: streams.find((s) => s.codec_type === "audio")?.codec_name ?? null,
  };
}

async function prune(dir) {
  const files = [];
  for (const name of await readdir(dir).catch(() => [])) {
    const info = await stat(path.join(dir, name)).catch(() => null);
    if (info?.isFile()) files.push({ file: path.join(dir, name), bytes: info.size, used: info.mtimeMs });
  }
  let total = files.reduce((sum, f) => sum + f.bytes, 0);
  for (const { file, bytes, used } of files.sort((a, b) => a.used - b.used)) {
    if (total <= CACHE_BYTES || Date.now() - used < KEEP_MS) break;
    await rm(file, { force: true });
    total -= bytes;
  }
}

/** The file to read instead of `file` in a frame of `size`: its copy, or itself. */
async function copyFor(file, size, dir) {
  const info = await stat(file);
  const key = createHash("sha256").update(JSON.stringify([VERSION, info.ino, info.size, info.mtimeMs, size.width, size.height])).digest("hex").slice(0, 32);
  const target = path.join(dir, `${key}.mp4`);
  const now = new Date();
  if (await utimes(target, now, now).then(() => true, () => false)) return target;
  const to = copySize(await probe(file), size);
  if (!to) return file;
  await mkdir(dir, { recursive: true });
  const partial = path.join(dir, `.${key}.${randomUUID()}.partial.mp4`);
  try {
    // Every frame at its own time, close to lossless; short GOPs make seeking cheap.
    await run("ffmpeg", ["-v", "error", "-y", "-i", file, "-map", "0:v:0", "-map", "0:a:0?", "-vf", `scale=${to.width}:${to.height}:flags=lanczos,setsar=1`,
      "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-g", "15", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", partial], { maxBuffer: 1024 * 1024 });
    await rename(partial, target);
  } finally {
    await rm(partial, { force: true });
  }
  await prune(dir);
  return target;
}

/**
 * { ref: path } of a version's media with large clips replaced by copies that
 * fit `size`. A clip that cannot be copied is used as it is.
 */
export async function mediaAtSize(files, size, dir = path.join(config.data, "cache", "media")) {
  const result = { ...files };
  const clips = Object.keys(files).filter((ref) => /\.(mp4|mov|m4v)$/i.test(files[ref]));
  // Two at a time: each decode already uses several cores.
  const next = async () => {
    for (let ref; (ref = clips.shift()) !== undefined;) result[ref] = await copyFor(files[ref], size, dir).catch(() => files[ref]);
  };
  await Promise.all([next(), next()]);
  return result;
}
