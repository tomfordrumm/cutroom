// Fixed 820 x 560 artboard. Fit all three states once so the search outline
// is the exact footprint of the result, regardless of caption or host size.
export function focusSlotPlan(props, seconds) {
  const clean = value => typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
  const title = clean(props.title), query = clean(props.query), highlight = clean(props.highlight);
  const groups = Array.isArray(props.groups) ? props.groups.map(clean) : [];
  const selected = props.selected ?? groups.length - 1;
  if (!title || !query || groups.length < 1 || groups.length > 3 || groups.some(s => !s))
    throw new Error("FocusSlot: нужны title, query и 1–3 непустые подписи groups");
  if (!Number.isInteger(selected) || selected < 0 || selected >= groups.length)
    throw new Error("FocusSlot: selected — номер группы с нуля");
  if (highlight && !query.includes(highlight))
    throw new Error("FocusSlot: highlight должен точно совпадать с частью query");
  const icons = props.icons ?? groups.map(() => "group");
  if (!Array.isArray(icons) || icons.length !== groups.length ||
      icons.some(name => !["design", "home", "paw", "group"].includes(name)))
    throw new Error("FocusSlot: по одной иконке на группу (design, home, paw, group)");
  const limit = props.bottomLimit ?? 0.45;
  if (!Number.isFinite(limit) || limit < 0.3 || limit > 1)
    throw new Error("FocusSlot: bottomLimit от 0.3 до 1");
  const search = props.searchAt ?? seconds * 0.3;
  const reveal = props.revealAt ?? seconds * 0.48;
  if (!Number.isFinite(search) || !Number.isFinite(reveal) || !(0 < search && search < reveal && reveal < seconds))
    throw new Error("FocusSlot: нужны 0 < searchAt < revealAt < длительности элемента");
  return { title, groups, selected, icons, query, highlight, search, reveal, limit };
}

export function focusSlotBox(width, height, safe, limit, captions) {
  let top = safe.top, bottom = Math.min(height - safe.bottom, limit * height);
  if (captions && captions.y < bottom && captions.y + captions.h > top) {
    if (captions.y - top >= bottom - captions.y - captions.h) bottom = captions.y;
    else top = captions.y + captions.h;
  }
  const room = width - safe.left - safe.right;
  const u = Math.min(width, height) / 1080;
  const scale = Math.min((room - 16 * u) / 820, (bottom - top - 16 * u) / 560, u * 1.12);
  if (!(scale > 0)) throw new Error("FocusSlot: нет места между титрами и ведущим");
  return { left: safe.left + (room - scale * 820) / 2, top: top + (bottom - top - scale * 560) / 2, scale };
}

// Prefer a balanced two-line setting without breaking the underline. The
// width callback measures one em in the loaded display font.
export function focusSlotText(query, highlight, width) {
  const mark = highlight ? query.indexOf(highlight) : -1;
  const choices = [[query]];
  for (let i = 0; i < query.length; i++) {
    if (query[i] === " " && !(mark >= 0 && i > mark && i < mark + highlight.length))
      choices.push([query.slice(0, i), query.slice(i + 1)]);
  }
  const rank = lines => {
    const widths = lines.map(width);
    const size = Math.min(93, 718 / Math.max(...widths));
    const imbalance = lines.length === 2 ? Math.abs(widths[0] - widths[1]) : 0;
    return { lines, size, score: size - 1.6 * imbalance };
  };
  return choices.map(rank).sort((a, b) => b.score - a.score)[0];
}
