// The ordinary pause detector can treat an unvoiced consonant as room
// tone. Listen deeper, but only where there is headroom above the noise.
export function tailThreshold(silences) {
  const { thresholdDb = -35, floorDb, speechDb } = silences ?? {};
  const quiet = Number.isFinite(speechDb) ? speechDb - 37 : thresholdDb - 15;
  const threshold = Math.round(Math.max(quiet, Number.isFinite(floorDb) ? floorDb + 7 : -80));
  return threshold <= thresholdDb - 4 ? threshold : null;
}

/**
 * Extend only a continuous ending into its first confirmed quiet interval.
 * Words include discarded takes and untimed blocks. Never cross an explicit
 * deletion or round up into another sound, even at fractional frame rates.
 */
export function speechTailKeeps({ keeps, frameRate, words, pauses, excluded = [], removals = [] }) {
  const fps = frameRate.numerator / frameRate.denominator;
  const tails = [];
  let w = 0, p = 0;
  for (const [i, keep] of keeps.entries()) {
    const edge = keep.endFrame / fps;
    while (w < words.length && (words[w].start + words[w].end) / 2 <= edge) w++;
    const last = words[w - 1];
    if (!last || (last.start + last.end) / 2 < keep.startFrame / fps ||
        edge - last.end > 0.45 || last.end - edge > 0.3) continue;

    // A gap since the last word means a new onset, not a trailing consonant.
    while (p < pauses.length && pauses[p].end <= Math.min(last.end, edge)) p++;
    const pause = pauses[p];
    if (!pause || pause.start <= edge || pause.start - edge > 0.3) continue;

    const limit = Math.min(pause.end - 0.01, (words[w]?.start ?? Infinity) - 0.06,
      (keeps[i + 1]?.startFrame ?? Infinity) / fps - 0.06);
    let endFrame = Math.min(Math.ceil((pause.start + 0.04) * fps), Math.floor(limit * fps));
    // Only consider a complete, isolated ending with room for the join fade.
    if (endFrame / fps < pause.start + 0.01) continue;
    // A later explicit remove can truncate even a confirmed ending. Keep the
    // available frames up to that boundary, rounded exactly as in buildPlan.
    for (const r of removals) {
      if (Math.round(r.end * fps) > keep.endFrame) endFrame = Math.min(endFrame, Math.round(r.start * fps));
    }
    if (endFrame <= keep.endFrame || excluded.some(r => r.start < endFrame / fps && r.end > edge)) continue;
    tails.push({ action: "keep", startFrame: keep.endFrame, endFrame, segment: i, signalEnd: pause.start });
  }
  return tails;
}

// placeWords retains the original start, even when the displayed program time
// is clamped at zero. A negative margin is an estimate, never an automatic cut.
export function speechEdges(timeline) {
  const edges = timeline.segments.map(() => ({}));
  let i = 0;
  for (const w of timeline.words ?? []) {
    if (![w.source, w.start, w.end].every(Number.isFinite)) continue;
    const sourceEnd = w.source + (w.end - w.start);
    const mid = (w.source + sourceEnd) / 2;
    while (i < edges.length && mid > timeline.segments[i].sourceEnd) i++;
    if (i === edges.length) break;
    const segment = timeline.segments[i];
    if (mid < segment.sourceStart) continue;
    const edge = edges[i];
    if (!edge.first) {
      edge.first = w.text;
      edge.lead = Math.round((w.source - segment.sourceStart) * 1000);
    }
    edge.last = w.text;
    // End relative to the program edge is accurate even if start was clamped.
    edge.tail = Math.round((segment.programEnd - w.end) * 1000);
  }
  return edges;
}

export function speechSummary(timeline) {
  const edges = speechEdges(timeline);
  const label = s => JSON.stringify(String(s).slice(0, 25));
  if (!edges.length || !edges.some(e => e.first)) return "Нет надёжных меток слов. Проверь границы по review.json.";
  // Don't invite a second trim by reporting a quiet consonant as empty air.
  for (const { segment, signalEnd } of timeline.speechTails ?? []) {
    const edge = edges[segment];
    if (edge?.last) edge.tail = Math.min(edge.tail, Math.round((timeline.segments[segment].sourceEnd - signalEnd) * 1000));
  }
  const source = timeline.speechTails?.length ? "по словам с учётом тихих окончаний по звуку" : "по меткам слов";
  const output = ["Паузы " + source + ", мс (≈, минус — возможный срез). Вход " + (edges[0].first ? label(edges[0].first) + " " + edges[0].lead : "?")];
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i-1], b = edges[i];
    const join = timeline.segments[i].programStart + " с ";
    output.push(join + (a.last && b.first
      ? label(a.last) + " " + a.tail + " + " + b.lead + " " + label(b.first) + " = " + (a.tail + b.lead)
      : "нет слов с обеих сторон, проверь вручную"));
  }
  const last = edges.at(-1);
  output.push("Выход " + (last.last ? label(last.last) + " " + last.tail : "?"));
  for (const { segment, signalEnd } of timeline.speechTails ?? []) {
    const end = timeline.segments[segment].sourceEnd;
    if (signalEnd > end) output.push(`В исходнике remove с ${end} с задевает окончание до ${signalEnd.toFixed(3)} с. Проверь свою подрезку паузы. Границы автора не меняй.`);
  }
  return output.join("\n");
}
