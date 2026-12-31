import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { sourceRangeToProgram } from "./timeline.js";
import { depthPlan } from "../gfx/src/library/depth-model.js";

// Use the original pixels even if the user later exports above preview resolution.
// An uninterrupted take also keeps temporal inference from bleeding through a cut.
export function matteWindow(timeline, start, end) {
  const fps = Math.round(timeline.frameRate.numerator / timeline.frameRate.denominator);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || !Number.isSafeInteger(fps) || fps <= 0)
    throw new Error("cutroom matte <начало> <конец> — секунды исходника, начало < конец.");
  const piece = timeline.segments.find(s => start >= s.sourceStart && end <= s.sourceEnd);
  if (!piece) throw new Error("Нужен один сохранённый фрагмент. Раздели по границам timeline.json и повтори cutroom matte.");
  const range = sourceRangeToProgram([piece], start, end);
  const from = Math.round(range.start * fps);
  const frames = Math.round(range.end * fps) - from;
  if (frames < 3 || frames > 60 * fps || end - start > 60) throw new Error("Длина силуэта — от 3 кадров до 60 секунд.");
  return { fps, frames, start, duration: frames / fps };
}

// Read the cheap grayscale companion, not the full VP9 a second time.
// One stable top for the take keeps the type still during a nod or gesture.
async function foregroundTop(mask) {
  const { stdout } = await promisify(execFile)("ffmpeg", [
    "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-threads", "1",
    "-i", mask, "-vf", "fps=5,scale=48:96:flags=area", "-pix_fmt", "gray", "-f", "rawvideo", "-",
  ], { encoding: "buffer", timeout: 15000 });
  let top = 96;
  for (let i = 0; i < stdout.length; i++) {
    if (i % 48 >= 6 && i % 48 < 42 && stdout[i] > 128)
      top = Math.min(top, Math.floor(i / 48) % 96);
  }
  return top === 96 ? undefined : top / 96;
}

export async function makeMatteOverlay(dir, version, timeline, start, end, render) {
  const window = matteWindow(timeline, start, end);
  const { width, height } = version.media;
  const scale = Math.min(1, 1920 / Math.max(width, height));
  const size = n => Math.max(2, 2 * Math.round(n * scale / 2));
  const { file, mask, frames, metrics, cached } = await render(dir, {
    input: version.sourcePath, start, duration: window.duration, fps: window.fps,
    width: size(width), height: size(height), quality: "full",
  });
  if (frames !== window.frames) throw new Error("Длина маски отличается от склейки. Сократи конец на один кадр.");
  const matte = { start, end, fps: window.fps, frames };
  if (metrics && (metrics.minCoverage < .025 || metrics.maxCoverage > .97)) matte.usable = false;
  if (mask && window.duration <= 10 && matte.usable !== false) {
    const top = await foregroundTop(path.join(dir, mask)).catch(() => undefined);
    if (top !== undefined) matte.top = top;
  }
  return {
    overlay: { id: "host-" + Math.round(start * 1000), type: "video", start, end,
      props: { file, position: "full", transparent: true, matte, backdrop: "theme" } },
    cached, metrics,
  };
}

export function checkMatte(o, timeline) {
  const { matte, file, position, from, backdrop, hostScale, hostX, hostDrop, hostCard } = o.props ?? {};
  const depth = o.type === "video" && o.props?.depth !== undefined;
  if (depth && !matte) throw Error(o.id + ": для depth возьми overlay из cutroom matte или оставь исходный план.");
  if (matte == null) return;
  if (o.type !== "video" || typeof file !== "string" || !/^clips\/matte-[\w-]+\.webm$/.test(file) ||
      position !== "full" || (from ?? 0) !== 0 || !["theme", "clear"].includes(backdrop) ||
      (o.props.volume ?? 0) !== 0 || !Number.isFinite(hostDrop ?? 0) || (hostDrop ?? 0) < 0 || (hostDrop ?? 0) > 0.45 ||
      !Number.isFinite(hostScale ?? 1) || (hostScale ?? 1) < 0.35 || (hostScale ?? 1) > 1 ||
      !Number.isFinite(hostX ?? 0) || Math.abs(hostX ?? 0) > 0.4)
    throw new Error(o.id + ": проверь параметры силуэта по guide/matting.md.");
  if (hostCard !== undefined && typeof hostCard !== "boolean") throw new Error(o.id + ": hostCard — true или false.");
  if (hostCard && ((hostDrop ?? 0) + 0.07 > 0.5 * (hostScale ?? 1) ||
      Math.abs(hostX ?? 0) + (hostScale ?? 1) / 2 > 0.49))
    throw new Error(o.id + ": карточка ведущего обрезана. Попробуй hostScale 0.84, hostDrop 0.17, hostX 0.");
  checkMatteRange(o, timeline);
  if (depth) {
    if (backdrop !== "theme" || hostCard || (hostScale ?? 1) !== 1 || (hostX ?? 0) !== 0 ||
        (hostDrop ?? 0) !== 0 || o.props.hideCaptions === true ||
        (matte.top !== undefined && !(Number.isFinite(matte.top) && matte.top >= 0 && matte.top <= 1)))
      throw Error(o.id + ": depth сам размещает ведущего. Сохрани исходные параметры cutroom matte и титры.");
    try { depthPlan(o.props, matte.frames / matte.fps); }
    catch (error) { throw Error(o.id + ": " + error.message); }
  }
}

export function checkMatteRange(o, timeline) {
  const { matte } = o.props;
  const w = matteWindow(timeline, o.start, o.end);
  if (matte.start !== o.start || matte.end !== o.end || w.frames !== matte.frames || w.fps !== matte.fps)
    throw new Error(o.id + ": изменились границы или частота. Повтори cutroom matte для нового интервала.");
}

// A renamed opaque clip would hide every card behind the host. Read the
// WebM metadata and count packets without decoding the full video.
export async function inspectOrbitMatte(file, matte) {
  try {
    const { stdout } = await promisify(execFile)("ffprobe", [
      "-v", "error", "-protocol_whitelist", "file,pipe", "-f", "matroska", "-select_streams", "v:0",
      "-count_packets", "-show_entries", "stream=codec_name,width,height,avg_frame_rate,nb_read_packets:stream_tags=alpha_mode",
      "-of", "json", file,
    ], { timeout: 30000 });
    const [stream] = JSON.parse(stdout).streams;
    const [n,d] = stream.avg_frame_rate.split("/").map(Number);
    if (stream.codec_name === "vp9" && stream.tags?.alpha_mode === "1" &&
        Number(stream.nb_read_packets) === matte.frames && n / d === matte.fps) return stream;
  } catch { /* Same recovery for unreadable media and an invalid alpha track. */ }
  throw Error(`OrbitCards: нужен прозрачный VP9 с частотой и длиной сцены. Повтори cutroom matte ${matte.start} ${matte.end} или оставь исходный план.`);
}
