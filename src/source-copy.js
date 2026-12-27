// A small copy of a recording, for everything that looks at it at preview size.
//
//   <analysis>/source-preview.mp4    the picture at the preview size, no sound
//   <analysis>/source-preview.json   which recording it was made of, or why there is none
//
// A 4K HEVC recording decodes at about twice real time, and the face track and
// every preview cut used to decode the whole of it again. It is decoded once
// into this copy; the cuts read the copy and take the sound from the recording.
// The final render always reads the recording itself.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { run } from "@openroughcut/core/process.js";
import { diskSpace } from "./storage.js";

const VERSION = 1;
const NAME = "source-preview";
/** The preview size's long side (src/cut.js previewResolution). */
const LONG_SIDE = 1280;

const probe = async (file) => {
  const { stdout } = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=start_time,nb_frames:format=start_time", "-of", "json", file]);
  const { streams: [video] = [], format } = JSON.parse(stdout);
  return { start: Number(video?.start_time) || 0, fileStart: Number(format?.start_time) || 0, frames: Number(video?.nb_frames) || null };
};

/** Encoder settings of the copy: close to lossless at its size, a keyframe every half a second or so. */
export function copyArguments(input, output, { width, height }) {
  return ["-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:2", "-i", input, "-map", "0:v:0", "-an", "-sn", "-dn",
    "-vf", `scale=${width}:${height},setsar=1,format=yuv420p`,
    // Every frame at its own time: the cut picks frames by time.
    "-fps_mode", "passthrough", "-enc_time_base:v", "-1",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-g", "15", "-movflags", "+faststart", output];
}

/**
 * The recording's copy at `size`, made on the first call. null: read the
 * recording itself (it is small already, the disk is nearly full, or a copy
 * would not have the same frames at the same times).
 */
export async function ensureSourceCopy(analysisDir, sourcePath, media, size, { signal, onProgress = () => {} } = {}) {
  if (Math.max(media.width, media.height) <= LONG_SIDE) return null;
  const target = path.join(analysisDir, `${NAME}.mp4`), stampFile = path.join(analysisDir, `${NAME}.json`);
  const info = await stat(sourcePath);
  const key = JSON.stringify([VERSION, info.size, info.mtimeMs, size.width, size.height]);
  const stamp = await readFile(stampFile, "utf8").then(JSON.parse).catch(() => null);
  if (stamp?.key === key) {
    if (!stamp.copy) return null;
    if (await stat(target).then(() => true, () => false)) return target;
  }
  if (diskSpace(analysisDir)?.low) return null;
  const partial = path.join(analysisDir, `.${NAME}.${randomUUID()}.partial.mp4`);
  try {
    const source = await probe(sourcePath);
    // Reading a file starts its clock at the first stream: with the sound first, a copy without sound would shift.
    let copy = Math.abs(source.start - source.fileStart) < 0.001;
    if (copy) {
      await run("ffmpeg", copyArguments(sourcePath, partial, size), { signal, onStderrLine: (line) => {
        const time = /^out_time_(?:us|ms)=(\d+)$/.exec(line);
        if (time && media.duration > 0) onProgress(Math.min(99, Math.round(Number(time[1]) / 1e4 / media.duration)));
      } });
      const made = await probe(partial);
      copy = made.frames > 0 && (source.frames === null || made.frames === source.frames);
      if (copy) await rename(partial, target);
    }
    const temporary = `${stampFile}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ key, copy, width: size.width, height: size.height })}\n`);
    await rename(temporary, stampFile);
    return copy ? target : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.error(`source copy: ${error.message.split("\n").slice(-1)[0]}`);
    return null;
  } finally {
    await rm(partial, { force: true });
  }
}

/**
 * Runs the core's FFmpeg command for a preview: the picture of the copy given
 * to it as input, the sound of the recording `soundFrom`.
 */
export function withSoundFrom(soundFrom, next = run) {
  return async (command, args, options) => {
    const at = args.findIndex((arg) => arg === "-/filter_complex" || arg === "-filter_complex_script");
    const input = args.indexOf("-i");
    if (at < 0 || input < 0) return next(command, args, options);
    const graph = args[at + 1];
    const text = await readFile(graph, "utf8");
    // The core may run the same graph twice (an older spelling of the option): it is rewritten once.
    if (text.includes("[0:a:0]")) await writeFile(graph, text.replaceAll("[0:a:0]", "[1:a:0]"));
    else if (!text.includes("[1:a:0]")) return next(command, args, options);
    return next(command, [...args.slice(0, input + 2), "-i", soundFrom, ...args.slice(input + 2)], options);
  };
}
