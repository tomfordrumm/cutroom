// The worker and the render use the same local clock (seconds from the layer).
export function depthPlan(props, seconds) {
  const { depth, text, at, icon, direction } = props;
  if (!["flyby", "headline"].includes(depth))
    throw Error("depth — flyby или headline.");
  if (typeof text !== "string" || !text.trim() || text.trim().length > 12 || /[\r\n]/.test(text))
    throw Error("depth: нужна одна короткая подпись text до 12 символов.");
  const flight = depth === "flyby";
  const stop = at ?? Math.min(seconds - 1, flight ? 2.5 : .6);
  if (!Number.isFinite(seconds) || !Number.isFinite(stop) || stop < (flight ? 1.8 : .4) - 1e-6 || seconds - stop < 1 - 1e-6)
    throw Error("depth: оставь до at ≥1,8 с для flyby или ≥0,4 с для headline и ещё ≥1 с на чтение.");
  if (icon !== undefined && (!flight || !["mail", "job", "check", "search"].includes(icon)))
    throw Error("depth: icon только для flyby — mail, job, check или search.");
  if (direction !== undefined && (!flight || !["left", "right"].includes(direction)))
    throw Error("depth: direction только для flyby — left или right.");
  return { text: text.trim(), at: stop };
}

const smooth = t => {
  const p = Math.min(1, Math.max(0, t));
  return p * p * (3 - 2 * p);
};

// Raw camera coordinates, never the zoom of the footage underneath. Use one
// union for the whole take so a seek, head turn or missed sample cannot move
// the stage. A long observation gap disables the effect for the entire take.
export function depthStage({ width, height, safe, captions, faces, fps }, from, to, matte, depth) {
  if (!matte || matte.usable === false || matte.fps !== fps || matte.frames !== to - from ||
      width > height || height > 2.4 * width || !(fps > 0)) return null;
  let left = 1, right = 0, top = 1, bottom = 0, last = from / fps;
  for (const { t, box, count } of faces) {
    if (t * fps < from || t * fps >= to) continue;
    if (count > 1) return null;
    if (!box) continue;
    if (t - last > .55) return null;
    last = t;
    const [x, y, w, h] = box;
    if (!(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1)) return null;
    left = Math.min(left, x);
    right = Math.max(right, x + w);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + h);
  }
  if (!bottom || to / fps - last > .55) return null;
  const u = width / 1080;
  const floor = Math.min(height - safe.bottom, captions?.y ?? height) - 20 * u;
  // Older mattes have no measured crown. Allow for hair above the detector.
  const crown = Math.min(top, matte.top ?? Math.max(0, top - .38 * (bottom - top))) * height;
  if (!(crown >= 0 && floor > 0)) return null;
  if (depth === "headline") {
    const shift = Math.min(.18 * height, floor - bottom * height - 24 * u);
    const room = crown + shift - safe.top;
    if (room < 78 * u || shift < 0) return null;
    const band = Math.min(room, 235 * u);
    return { shift: Math.max(0, safe.top + band - crown), band, y: safe.top + band / 2, width, height };
  }
  if (depth !== "flyby" || left < .19 || right > .81) return null;
  const lift = Math.min(.115 * height, Math.max(0, crown - .04 * height));
  const chin = bottom * height - lift;
  const size = Math.min(u, (floor - chin - 38 * u) / 230);
  if (size < .74 * u) return null;
  return { width, height, shift: -lift, size, floor, chin, y: floor - 116 * size,
    ear: Math.max(.19 * height, (top + bottom) * height / 2 - lift) };
}

// A closed loop around the host. Near the ears the prop is edge-on and
// narrow. It descends before it turns towards the lens and unfolds.
export function flybyFrame(stage, time, at, direction = "right") {
  const p = smooth(time / at);
  const a = 2 * Math.PI * p;
  const side = Math.sin(a) * (direction === "left" ? -1 : 1);
  const z = Math.cos(a);
  const perspective = .67 / (1 - .33 * z);
  const open = smooth(1 + (time - at) / .46);
  const x = stage.width * (.5 + .416 * side / (1 - .10 * z));
  const near = smooth((z + .34) / .87);
  const rear = stage.ear - .112 * stage.height * Math.max(0, -z);
  const y = rear + (stage.y - rear) * near;
  return {
    x, y, z, open, scale: stage.size * perspective, yaw: -side * 72,
    roll: side * 9, pitch: -8 * (1 - z), width: 246 + 502 * open, height: 184,
    drift: -side * 26 * stage.size,
  };
}

export function headlineFrame(stage, time, at) {
  const p = smooth(time / at);
  return { y: stage.y + (1 - p) * stage.height * .22, scale: .76 + .24 * p,
    pitch: (1 - p) * -31, opacity: smooth(time / Math.min(.16, at * .4)) };
}
