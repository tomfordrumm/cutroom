import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.js";

const run = promisify(execFile);
const tool = path.join(config.root, "tools", "matte.py");
const timeoutSeconds = 30 * 60;

async function digest(file, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

async function revision(file) {
  const info = await stat(file, { bigint: true });
  if (!info.isFile()) throw new Error("Matte input must be a regular file");
  return [file, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

async function dimensions(source, width, height, signal) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe",
    "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation",
    "-of", "json", source], { signal, timeout: 30000 });
  const stream = JSON.parse(stdout).streams[0];
  if (!stream?.width || !stream.height) throw new Error("Matte requires a video stream");
  let { width: w, height: h } = stream;
  if (stream.side_data_list?.some(({ rotation }) => Math.abs(rotation) % 180 === 90)) [w, h] = [h, w];
  const scale = width ? width / w : height ? height / h : Math.min(1, 1920 / Math.max(w, h));
  width ??= 2 * Math.round(w * scale / 2);
  height ??= 2 * Math.round(h * scale / 2);
  if (![width, height].every((n) => Number.isInteger(n) && n >= 64 && n <= 1920 && n % 2 === 0)) {
    throw new Error("Matte width and height must be even, 64–1920 pixels");
  }
  if (Math.abs(width / height / (w / h) - 1) > 0.02) throw new Error("Matte aspect ratio differs from source");
  return { width, height };
}

// Only an explicit inset request can reduce the output or the network input.
// In particular a small source used full-screen keeps its old 928px inference.
export function matteInset(shape, insetWidth) {
  if (insetWidth === undefined) return shape;
  if (!Number.isInteger(insetWidth) || insetWidth % 2 || insetWidth < 192 || insetWidth > 1920)
    throw Error("CUTROOM_MATTE_INSET_WIDTH — чётная ширина врезки от 192 до 1920 пикселей.");
  if (insetWidth >= shape.width) return shape;
  const height = 2 * Math.round(shape.height * insetWidth / shape.width / 2);
  if (height < 64) throw Error("Слишком низкая врезка. Увеличь CUTROOM_MATTE_INSET_WIDTH.");
  return { width: insetWidth, height };
}

/** A trusted absolute path is for the version's original recording. Relative inputs stay inside dir. */
export async function renderMatte(dir, {
  input = "out/cut.mp4", start = 0, duration, fps = 30, width, height, signal, quality = "full",
  insetWidth = process.env.CUTROOM_MATTE_INSET_WIDTH === undefined ? undefined : Number(process.env.CUTROOM_MATTE_INSET_WIDTH),
} = {}) {
  signal?.throwIfAborted();
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0 || duration > 60) {
    throw new Error("Matte requires start >= 0 and duration in (0, 60] seconds");
  }
  if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new Error("Matte fps must be 1–60");
  if (!["draft", "full"].includes(quality)) throw new Error("Matte quality must be draft or full");
  const root = await realpath(dir);
  const source = await realpath(path.resolve(root, input));
  if (!path.isAbsolute(input) && !source.startsWith(root + path.sep)) throw new Error("Matte input escapes version");
  const original = await revision(source);
  const normal = await dimensions(source, width, height, signal);
  const shape = matteInset(normal, insetWidth);
  const inset = shape.width < normal.width;
  const frames = Math.max(1, Math.round(duration * fps));
  const engine = process.env.CUTROOM_RVM_MODEL ? "rvm" : "modnet";
  const model = path.resolve(process.env.CUTROOM_RVM_MODEL || process.env.CUTROOM_MATTE_MODEL ||
    path.join(config.root, "models", "modnet.onnx"));
  const [weights, code] = await Promise.all([digest(model, signal), digest(tool, signal)]);
  const params = { ...shape, fps, frames };
  const id = createHash("sha256").update(JSON.stringify([original, weights, code, engine, start,
    quality, params, inset])).digest("hex").slice(0, 24);
  const clips = path.join(root, "clips");
  await mkdir(clips, { recursive: true });
  if (await realpath(clips) !== clips) throw new Error("Matte output cannot be a symlink");
  const file = "clips/matte-" + id + ".webm";
  const mask = "clips/matte-" + id + "-mask.mp4";
  const videoPath = path.join(root, file);
  const maskPath = path.join(root, mask);
  const manifest = path.join(clips, ".matte-" + id + ".json");
  try {
    const saved = JSON.parse(await readFile(manifest, "utf8"));
    if (saved.video === await digest(videoPath, signal) && saved.mask === await digest(maskPath, signal)) {
      return { file, mask, ...params, cached: true, metrics: saved.metrics };
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }

  const temp = await mkdtemp(path.join(root, ".matte-"));
  try {
    const video = path.join(temp, "alpha.webm");
    const preview = path.join(temp, "mask.mp4");
    const metadata = path.join(temp, "manifest.json");
    const python = process.env.CUTROOM_PYTHON || "/opt/cutroom/py/bin/python3";
    const { stdout } = await run(python, [tool, source, model, video, preview, engine, quality,
      start, fps, shape.width, shape.height, frames, "--budget", timeoutSeconds,
      ...(inset ? ["--inset"] : [])].map(String), { signal, timeout: timeoutSeconds * 1000 });
    const metrics = JSON.parse(stdout);
    await writeFile(metadata, JSON.stringify({
      video: await digest(video, signal), mask: await digest(preview, signal), metrics,
    }));
    if (original !== await revision(source)) throw new Error("Matte input changed during render");
    signal?.throwIfAborted();
    await rename(video, videoPath);
    await rename(preview, maskPath);
    await rename(metadata, manifest);
    return { file, mask, ...params, cached: false, metrics };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
