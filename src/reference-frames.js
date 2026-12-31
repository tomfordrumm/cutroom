import { execFile } from "node:child_process";
import { open, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { measureMotion } from "./reference-motion.js";

const run = promisify(execFile);
const fps = 12, maxSeconds = 180, maxPixels = 4096 * 2304;
const seconds = i => Number((i / fps).toFixed(3));
const isCut = (changes, i) => changes[i] > Math.max(0.13, changes[i-1]*1.8, (changes[i+1] ?? 0)*1.8);

// Keep context throughout the clip and spend the remaining slots on sequences
// around local peaks (before, during, after), including small, fast movements.
export function sampleIndices(changes, anchors = []) {
  const count = 35;
  const n = changes.length;
  if (n <= count) return changes.map((_, i) => i);
  const chosen = new Set();
  const spread = Math.ceil(count * 0.4);
  for (let i = 0; i < spread; i++) chosen.add(Math.round(i * (n - 1) / (spread - 1)));
  for (const i of anchors) if (chosen.size < count && i >= 0 && i < n) chosen.add(i);
  const peaks = changes.map((_, i) => i)
    .filter(i => changes[i] > 0.002 && changes[i] >= changes[i-1] && changes[i] >= (changes[i+1] ?? 0))
    .sort((a, b) => changes[b] - changes[a]);
  // An isolated hard cut only needs a pair. Reserve space for two real
  // movement sequences even when stronger hard cuts dominate the clip.
  const centers = [];
  for (const motionOnly of [true, false]) {
    for (const i of peaks) {
      if (chosen.size >= count || (motionOnly && centers.length === 2)) break;
      if (motionOnly && isCut(changes, i)) continue;
      if (centers.some(j => Math.abs(i-j) < Math.min(fps, n / 10))) continue;
      centers.push(i);
      const sequence = isCut(changes, i) ? [i, i-1] : [i, i-1, i+1, i-2, i+2];
      for (const j of sequence) if (j >= 0 && j < n && chosen.size < count) chosen.add(j);
    }
  }
  while (chosen.size < count) {
    const sorted = [...chosen].sort((a,b) => a-b);
    let gap = 0, middle;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i-1] > gap) {
        gap = sorted[i] - sorted[i-1];
        middle = sorted[i-1] + Math.floor(gap/2);
      }
    }
    chosen.add(middle);
  }
  return [...chosen].sort((a,b) => a-b);
}

async function makeSheet(dir, indices, width, height, duration) {
  const portrait = height > width;
  const rows = Math.ceil(indices.length / (portrait ? 7 : 5));
  const cols = Math.ceil(indices.length / rows);
  const w = Math.max(136, width + 4), h = height + 28;
  // YUV420 padding starts on an even pixel. Use exactly the same origin
  // for rendering and for the per-version comparison viewer.
  const left = 2 * Math.floor((w - width) / 4);
  const geometry = {
    duration,
    frames: indices.map((i, k) => ({
      t: seconds(i), x: k % cols * w + left, y: 38 + Math.floor(k / cols) * h, w: width, h: height,
    })),
  };
  const filters = [
    "select='" + indices.map(i => "eq(n," + i + ")").join("+") + "'",
    `pad=${w}:${h}:${left}:2:color=0x141820`, `tile=${cols}x${rows}:color=0x141820`,
    "pad=iw:ih+36:0:36:color=0x141820",
    `drawtext=text='Duration ${duration}s':fontsize=19:fontcolor=white:x=8:y=7`,
    ...indices.map((i, k) => `drawtext=text='#${k+1}   ${seconds(i)}s':fontsize=16:fontcolor=white:x=${k%cols*w+6}:y=${36+Math.floor(k/cols)*h+height+6}`),
  ];
  await run("ffmpeg", ["-v", "error", "-nostdin", "-filter_threads", "1", "-f", "rawvideo", "-pixel_format", "yuv420p",
    "-video_size", width+"x"+height, "-i", "frames.yuv", "-vf", filters.join(","), "-frames:v", "1", "-q:v", "2", "sheet.jpg"],
    { cwd: dir, timeout: 15_000, killSignal: "SIGKILL" });
  return { sheet: await readFile(path.join(dir, "sheet.jpg")), geometry };
}

export async function analyseVideo(source, dir) {
  // Restrict both probes and decoding to self-contained local video containers.
  const input = ["-v", "error", "-max_alloc", "134217728", "-protocol_whitelist", "file",
    "-format_whitelist", "mov,matroska,webm,avi", "-max_streams", "32", "-max_pixels", String(maxPixels), "-threads", "2", "-i", source];
  const { stdout } = await run("ffprobe", ["-select_streams", "V:0", "-show_entries",
    "stream=width,height,duration,sample_aspect_ratio:stream_side_data=rotation:format=duration", "-of", "json", ...input],
    { timeout: 10_000, killSignal: "SIGKILL" });
  const { streams: [stream], format } = JSON.parse(stdout);
  let { width, height } = stream;
  const duration = Number(Number(stream.duration ?? format.duration).toFixed(3));
  if (!(duration > 0 && duration <= maxSeconds && width * height <= maxPixels)) throw new Error("Video limits");
  const [a,b] = stream.sample_aspect_ratio?.split(":").map(Number) ?? [];
  let ratio = a && b ? a/b : 1;
  if (stream.side_data_list?.some(s => Math.abs(s.rotation) % 180 === 90)) {
    [width, height] = [height, width];
    ratio = 1/ratio;
  }
  const aspect = width * ratio / height;
  if (!(aspect >= 0.25 && aspect <= 4)) throw new Error("Aspect ratio");
  const w = Math.round(Math.min(aspect > 1 ? 320 : 208, 288 * aspect) / 2) * 2;
  const h = Math.round(w / aspect / 2) * 2;
  const raw = path.join(dir, "frames.yuv");
  await run("ffmpeg", ["-nostdin", "-xerror", "-filter_threads", "1", ...input, "-map", "0:V:0", "-an", "-sn", "-dn",
    "-vf", `setpts=PTS-STARTPTS,fps=${fps}:round=up,scale=${w}:${h}:flags=area,setsar=1`,
    "-frames:v", String(maxSeconds * fps + 1), "-threads", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", raw],
    { timeout: 75_000, killSignal: "SIGKILL" });
  const bytes = w*h*1.5;
  const n = (await stat(raw)).size / bytes;
  if (!Number.isInteger(n) || n < 2 || n > maxSeconds*fps || Math.abs(n/fps - duration) > 0.5) throw new Error("Frame count");
  const changes = [], peaks = [];
  const file = await open(raw, "r");
  try {
    let prev = Buffer.alloc(bytes), curr = Buffer.alloc(bytes);
    for (let i = 0; i < n; i++) {
      if ((await file.read(curr)).bytesRead !== bytes) throw new Error("Missing frame");
      // Sample all three planes. The change is relative to the preceding
      // 1/12 s sample, even if that sample is omitted from the sheet.
      let sum = 0;
      for (let j = 0; j < bytes; j += 7) sum += Math.abs(curr[j] - prev[j]);
      changes.push(i ? Number((sum / Math.ceil(bytes/7) / 255).toFixed(4)) : 0);
      [prev,curr] = [curr,prev];
    }
  } finally {
    await file.close();
  }
  for (let i = 1; i < n; i++) {
    if (isCut(changes, i)) peaks.push(i);
  }
  const { anchors, cuts, detail } = await measureMotion(dir, w, h, peaks, seconds);
  // Preserve adjacent frames for checking actual high-contrast joins even
  // when the measured gestures and gradual transitions fill most slots.
  const strong = cuts.map(t => Math.round(t*fps)).sort((a,b) => changes[b]-changes[a]);
  for (const i of strong.slice(0, 2)) {
    if (new Set([...anchors, i-1, i]).size <= 21) anchors.push(i-1, i);
  }
  const indices = sampleIndices(changes, anchors);
  const frames = indices.map(i => ({ t: seconds(i), change: changes[i] }));
  const { sheet, geometry } = await makeSheet(dir, indices, w, h, duration);
  return { width, height, motion: { duration, frames, cuts, ...detail }, sheet, geometry };
}
