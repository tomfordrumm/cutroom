// The options circulate, then the chosen card brakes and opens. Time is local to
// the kept take. The final state is identical on every frame of the hold.
export function orbitPlan(props, seconds) {
  const clean = s => typeof s === "string" ? s.trim().replace(/\s+/gu, " ") : "";
  const items = Array.isArray(props.items) ? props.items.map(clean) : [];
  const { selected, file, matte, at = Math.min(seconds - 1.5, seconds * 0.57) } = props;
  const result = clean(props.result);
  if (typeof file !== "string" || !/^clips\/matte-[\w-]+\.webm$/.test(file) || !matte ||
      !Number.isInteger(matte.frames) || !Number.isInteger(matte.fps) || matte.fps < 1 || matte.fps > 60 ||
      !Number.isFinite(matte.start) || !Number.isFinite(matte.end) || matte.start < 0 ||
      Math.abs(matte.end - matte.start - seconds) > 1 / matte.fps ||
      Math.abs(matte.frames - seconds * matte.fps) > 1 || props.files !== undefined)
    throw Error("OrbitCards: возьми file и matte из overlay.props команды cutroom matte START END. Без силуэта оставь исходный план ведущего.");
  if (items.length < 3 || items.length > 5 || items.some(s => !s || s.length > 12) || new Set(items.map(s => s.toLowerCase())).size !== items.length)
    throw Error("OrbitCards: нужны 3–5 разных подписей items до 12 символов.");
  if (!Number.isInteger(selected) || selected < 0 || selected >= items.length)
    throw Error("OrbitCards: selected — номер выбранной карточки с нуля.");
  if (!result || result.length > 24 || result.split(" ").length > 5)
    throw Error("OrbitCards: result — короткий вывод до 5 слов и 24 символов.");
  if (!Number.isFinite(at) || at < 1.8 - 1e-6 || seconds - at < 1.5 - 1e-6)
    throw Error("OrbitCards: at в секундах от начала слоя. Оставь ≥1,8 с для движения и ≥1,5 с для раскрытия и чтения.");
  const icons = props.icons ?? items.map(() => "card");
  if (!Array.isArray(icons) || icons.length !== items.length || icons.some(v => !["chat","post","job","card"].includes(v)))
    throw Error("OrbitCards: по одной пиктограмме icons на карточку (chat, post, job, card).");
  return { items, selected, result, at, icons };
}

const smooth = x => {
  const p = Math.min(1, Math.max(0, x));
  return p * p * (3 - 2 * p);
};

// Both preflight and rendering use the raw matte coordinates. Punch-ins
// on the underlying footage do not move the matte.
export function orbitFace(faces, from, to, fps, width, height) {
  const boxes = faces.filter(f => f.box && from <= f.t * fps && f.t * fps < to).map(f => f.box);
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map(b => b[0])), top = Math.min(...boxes.map(b => b[1]));
  const right = Math.max(...boxes.map(b => b[0] + b[2])), bottom = Math.max(...boxes.map(b => b[1] + b[3]));
  return { x: left * width, y: top * height, w: (right - left) * width, h: (bottom - top) * height };
}

// Keep the entire sequence in one stable layout. Unknown faces get a
// conservative talking-head estimate. Never move a card through a caption.
export function orbitStage(width, height, bottomLimit, face) {
  const u = width / 1080;
  const lift = Math.min(.115 * height, face ? Math.max(0, face.y - .125 * height) : .09 * height);
  if (face && (face.x < .21 * width || face.x + face.w > .79 * width))
    throw Error("OrbitCards: лицо попадает в боковую дугу. Выбери план с ведущим по центру.");
  const bottom = Math.min(.72 * height, bottomLimit) - 26 * u;
  const top = Math.max(.52 * height, (face ? face.y + face.h : .64 * height) - lift + 36 * u);
  const size = Math.min(u, (bottom - top) / 300);
  if (height < width * 1.5 || size < .78 * u)
    throw Error("OrbitCards: мало места под лицом. Нужен вертикальный план и нижние титры. Если тесно, оставь исходный план.");
  return { width, height, size, lift, cy: bottom - 150 * size };
}

// Project the rail and its riders from the same angular coordinate. The
// shoulders go behind the near arc, while the far arc climbs behind the head.
export function orbitPoint({ width, height, cy }, angle) {
  const z = Math.cos(angle), side = Math.sin(angle);
  const perspective = 1 / (1 - .29 * z);
  const x = width * (.5 + .375 * side / (1 - .13 * z));
  const drop = z < 0 ? .215 + .205 * (-z) : .215 * (1 - z) ** 2.45;
  return { x, y: cy - height * drop, z, perspective };
}

export function orbitFrame({ items, selected, at }, t, stage) {
  const p = Math.min(1, Math.max(0, t / at));
  // Start with the option preceding the answer in front, regardless of count.
  const turn = 2 * Math.PI * (1 - 1 / items.length) * (smooth(p) - 1);
  const open = smooth((t - at + .13) / .4);
  return items.map((label, i) => {
    const angle = turn + (i - selected) * Math.PI * 2 / items.length;
    const point = orbitPoint(stage, angle);
    const side = Math.sin(angle);
    const scale = stage.size * point.perspective * .71 * (1 - .16 * side ** 2);
    return { label, i, ...point, scale,
      yaw: -side * 76, roll: side * 11, pitch: -6 * (1 - point.z),
      open: i === selected ? open : 0, opacity: i === selected ? 1 : 1 - smooth((p - .78) / .22) };
  }).sort((a,b) => a.z - b.z);
}
