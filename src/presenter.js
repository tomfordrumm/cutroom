// A full-size clip seen through a mask is a camera, not an ordinary cutaway.
// Recognise the older clips/cam-*.mp4 convention only under a matching mask.
export function markPresenters(overlays) {
  for (const o of overlays) {
    if (o.type !== "video" || (o.props.position ?? "full") !== "full" || o.props.presenter !== undefined) continue;
    if (!/^clips\/(?:cam|camera|face|presenter|pip)(?:[-_.]|$)/i.test(o.props.file ?? "")) continue;
    if (overlays.some((m) => ["custom", "pack"].includes(m.type) && m.props?.fullFrame === true &&
      m.from === o.from && m.to <= o.to && m.to > o.from)) o.props = { ...o.props, presenter: true };
  }
}

// Inspect the final composite even on joins hidden by full-frame graphics.
// Reference frames on both sides, then the actual consecutive frames at the cut.
export function presenterFrames(o, overlays, timeline, fps) {
  const end = o.to - 1;
  const samples = [...new Set([0.18, 0.5, 0.82].map((t) => Math.round(o.from + t * (end - o.from))))];
  const joins = [];
  if (o.type === "video" && o.props.presenter === true) {
    const next = overlays.find((v) => v.type === "video" && v.props.presenter === true && v.from === o.to);
    const cuts = timeline.segments.slice(1).map((s) => Math.round(s.programStart * fps))
      .filter((f) => f > o.from && f < o.to);
    if (next) cuts.push(o.to);
    for (const f of cuts) {
      const limit = f === o.to ? next.to : o.to;
      const frames = [...new Set([f - 6, f - 2, f - 1, f, f + 1, f + 6]
        .map((n) => Math.max(o.from, Math.min(n, limit - 1))))];
      joins.push({ frame: f, frames });
    }
  }
  return { samples, joins };
}

export function inspectPresenter(plan, byFrame) {
  const issues = [];
  const add = (frame, status, message) => issues.push({ frame, status, message });
  for (const f of plan.samples) {
    if (!byFrame[f]?.box) add(f, "warn", "не удалось уверенно определить одно лицо в кружке, проверь кадр");
  }
  for (const { frame, frames } of plan.joins) {
    const heights = frames.map((f) => byFrame[f]?.box?.[3]);
    const a = heights[0], b = heights.at(-1);
    if (!a || !b || frames.length < 4) {
      add(frame, "warn", "стык кружка не удалось измерить, сравни соседние кадры");
      continue;
    }
    const inner = heights.slice(1, -1);
    if (inner.some((h) => h > Math.max(a, b) * 1.35 || h < Math.min(a, b) * 0.65)) {
      add(frame, "fail", "резкий скачок размера лица внутри кружка, проверь маску и прозрачность видео");
    } else if (inner.some((h) => !h)) {
      add(frame, "warn", "на стыке кружка теряется лицо, проверь двоение и кадрирование");
    } else if (Math.max(a, b) / Math.min(a, b) > 1.35 || Math.abs(byFrame[frame - 1].y - byFrame[frame].y) > 0.25 * Math.max(a, b)) {
      add(frame, "warn", "на стыке кружка меняется крупность или уровень глаз");
    }
  }
  return issues;
}
