// Measure the two *actual* frames of a join. Never use a face from the other
// take as a substitute. Keep one fixed crop per piece, even if the actor moves.
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, stat, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.js";
import { composeScale } from "./cut-kinds.js";
import { zoomScale } from "../gfx/src/zoom.ts";

const PYTHON = process.env.CUTROOM_PYTHON ?? "/opt/cutroom/py/bin/python3";
const MODEL = process.env.CUTROOM_FACE_MODEL ?? path.join(config.root, "models", "face_detection_yunet_2023mar.onnx");
const read = async (file) => JSON.parse(await readFile(file, "utf8"));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(x, lo));
const round = (x) => Math.round(x * 10000) / 10000;
const wide = { scale: 1, x: 0.5, y: 0.5 };
const projected = (v, s, axis) => s[axis] + (v - s[axis]) * s.scale;
export const EYE_TOLERANCE = 0.015;

export function shotAt(framing, frame, fps) {
  return framing?.find((p) => Math.round(p.start * fps) <= frame && frame < Math.round(p.end * fps)) ?? wide;
}

export function zoomFor({ framing, fps, overlays }, frame) {
  const shot = shotAt(framing, frame, fps);
  const z = overlays.find((o) => o.type === "zoom" && frame >= o.from && frame < o.to);
  if (!z) return shot;
  const { x, y } = z.props;
  return composeScale({ scale: zoomScale(frame, z.from, z.to, z.props),
    x: typeof x === "number" ? x : 0.5, y: typeof y === "number" ? y : 0.4 }, shot);
}

export async function readEyes(dir, timeline, fps) {
  const frames = timeline.segments.slice(1).flatMap((s) => {
    const i = Math.round(s.programStart * fps);
    return [i - 1, i];
  });
  if (!frames.length) return {};
  const out = path.join(dir, "out");
  const file = path.join(out, "cut.mp4");
  const rendered = await read(path.join(out, "cut.timeline.json"));
  if (JSON.stringify(rendered.segments) !== JSON.stringify(timeline.segments) ||
      JSON.stringify(rendered.frameRate) !== JSON.stringify(timeline.frameRate)) throw new Error("Склейка ещё обновляется");
  const { size, mtimeMs } = await stat(file);
  const key = JSON.stringify([1, size, mtimeMs, fps, timeline.segments, MODEL]);
  const cache = path.join(out, "eye-joins.json");
  const old = await read(cache).catch(() => null);
  if (old?.key === key && old.samples) return old.samples;
  const { stdout } = await promisify(execFile)(PYTHON, [path.join(config.root, "tools", "eyes.py"), file, MODEL, JSON.stringify(frames)],
    { timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
  const samples = JSON.parse(stdout);
  const temp = cache + "." + randomUUID() + ".tmp";
  await writeFile(temp, JSON.stringify({ key, samples }));
  await rename(temp, cache);
  return samples;
}

// A push takes the requested interval to arrive, then holds up to the join.
export function planPushes(overlays, segments, fps, warnings) {
  for (const z of overlays.filter((o) => o.type === "zoom" && o.props.mode === "push")) {
    const end = segments.map((s) => Math.round(s.programEnd * fps)).find((n) => n > z.from);
    if (!end) continue;
    if (z.to > end) warnings.push(`${z.id}: плавный наезд ограничен ближайшей склейкой.`);
    const rampEnd = Math.min(z.to, end);
    if (overlays.some((o) => o !== z && o.type === "zoom" && o.from < end && o.to > z.from)) {
      throw new Error(`${z.id}: наезд до склейки пересекает другой zoom. Оставь один наезд в этом дубле.`);
    }
    z.props = { ...z.props, rampEnd };
    z.to = end;
    z.programEnd = end / fps;
  }
}

// Solve for the fixed origin that equalises eye height, averaging when a
// close take is between two different wide shots. Protect the face and frame.
function align(shot, pairs, boxes, bounds = [0, 1]) {
  if (!pairs.length) return;
  const k = shot.scale;
  const ideal = pairs.reduce((sum, [eye, target]) => sum + (k * eye - target) / (k - 1), 0) / pairs.length;
  let [lo, hi] = bounds;
  for (const [, y, , h] of boxes) {
    lo = Math.max(lo, (k * (y + h) - 0.98) / (k - 1));
    hi = Math.min(hi, (k * (y - 0.18 * h) - 0.02) / (k - 1));
  }
  if (lo <= hi) shot.y = round(clamp(ideal, lo, hi));
}

export function cameraPlan({ timeline, fps, framing, joins, overlays, faces, samples, hidden }) {
  const warnings = [], cuts = [];
  const ctx = { fps, overlays, framing };
  const boundaries = timeline.segments.slice(1).map((s, a) => {
    const n = Math.round(s.programStart * fps);
    const l = samples[n - 1], r = samples[n];
    const join = joins.find((j) => j.a === a);
    const skip = hidden(n - 1) || hidden(n) ? "covered" : join && join.kind !== "punch" ? "transition"
      : l?.skip || r?.skip || (!l || !r ? "missing" : null);
    return { n, l, r, skip, a };
  });
  // For a push ending on a plain cut, the final scale is also a fixed crop.
  // Keep its anchor on the face. Defer to the punch solver if either side is close.
  for (const z of overlays.filter((o) => o.type === "zoom" && o.props.mode === "push")) {
    const b = boundaries.find((cut) => cut.n === z.to);
    if (!b || b.skip || shotAt(framing, b.n - 1, fps) !== wide || shotAt(framing, b.n, fps) !== wide) continue;
    const { box, x, y } = b.l;
    const scale = zoomScale(b.n - 1, z.from, z.to, z.props);
    if (scale <= 1 || z.props.y !== undefined) continue;
    const shot = { scale, y };
    const inside = faces.filter((f) => f.t * fps >= z.from && f.t * fps < z.to && f.box && f.count === 1);
    align(shot, [[y, b.r.y]], [box, ...inside.map((f) => f.box)], [Math.max(0, box[1]), Math.min(1, box[1] + box[3])]);
    z.props = { ...z.props, x: z.props.x ?? x, y: shot.y };
  }
  for (const shot of framing) {
    const request = joins.find((j) => j.a === shot.piece - 1);
    if (request?.y !== undefined) continue;
    const pairs = [], boxes = [];
    for (const [b, enter] of [[boundaries[shot.piece - 1], true], [boundaries[shot.piece], false]]) {
      if (!b || b.skip) continue;
      const frame = enter ? b.n : b.n - 1;
      const other = enter ? b.n - 1 : b.n;
      const point = enter ? b.r : b.l;
      const target = projected((enter ? b.l : b.r).y, zoomFor(ctx, other), "y");
      const outer = zoomFor({ ...ctx, framing: [] }, frame);
      pairs.push([point.y, outer.y + (target - outer.y) / outer.scale]);
      boxes.push(point.box);
    }
    const inside = faces.filter((f) => f.t >= shot.start && f.t < shot.end && f.box && f.count === 1);
    align(shot, pairs, [...boxes, ...inside.map((f) => f.box)]);
  }
  for (const { n, l, r, skip, a } of boundaries) {
    const at = timeline.segments[a + 1].programStart;
    if (skip) {
      cuts.push({ at, frame: n, skip });
      continue;
    }
    const before = zoomFor(ctx, n - 1), after = zoomFor(ctx, n);
    const left = projected(l.y, before, "y"), right = projected(r.y, after, "y");
    const delta = right - left;
    const warn = Math.abs(delta) > EYE_TOLERANCE;
    if (warn) warnings.push(`Стык ${at} с: глаза смещаются на ${(delta * 100).toFixed(1)}% высоты. Сравни кадры ${n - 1}/${n}, проверь крупность и центр.`);
    cuts.push({ at, frame: n, left: round(left), right: round(right), delta: round(delta), rawDelta: round(r.y - l.y),
      scaleBefore: before.scale, scaleAfter: after.scale, warn });
  }
  const pushes = overlays.filter((o) => o.type === "zoom" && o.props.mode === "push")
    .map(({ id, from, to, props }) => ({ id, from, to, rampEnd: props.rampEnd, x: props.x ?? 0.5, y: props.y ?? 0.4, scale: props.scale ?? 1.09 }));
  return { cuts, pushes, warnings };
}
