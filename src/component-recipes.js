// Project a validated workflow onto a closed vocabulary. Never clone the old
// props (the source may contain personal text or unrelated, executable data).
import { workflowProblems } from "./workflow.js";
import { checkLibrary } from "./library-choice.js";

export function componentRecipe(source) {
  if (workflowProblems(source, {}).length) return null;
  const { step, workflowStyle } = source;
  if (step === "compose") return null; // arbitrary rows need the new scene's own content
  const props = { step, workflowStyle, title: "{title}" };
  if (["brief", "connect", "filter", "save", "open"].includes(step)) {
    props.items = source.items.map((_, i) => "{item" + (i + 1) + "}");
    if (source.names) props.names = props.items.map((_, i) => "{name" + (i + 1) + "}");
    if (source.sources) props.sources = props.items.map((_, i) => "{source" + (i + 1) + "}");
    if (step === "brief" && Number.isInteger(source.exclude)) props.exclude = source.exclude;
    if (step === "brief" && typeof source.portrait === "boolean") props.portrait = source.portrait;
    if (step === "open") props.body = "{body}";
  } else {
    if (step === "send" && source.lift === true) props.lift = true;
    props.body = "{body}";
    props.text = "{text}";
    if (step !== "document") props.button = "{button}";
  }
  return workflowProblems(props, {}).length ? null : { type: "workflow", props };
}

// These are recipes for the stock renderer, never references to an old
// component. Even the target, numbers, chosen index and matte must be new.
export function motionRecipe(name, source, seconds) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30 || !source) return null;
  try { checkLibrary(name, source, seconds); } catch { return null; }
  const slots = (values, key) => values.map((_, i) => "{" + key + (i + 1) + "}");
  const props = {};
  if (name === "WordShift" || name === "ClickCue") {
    const click = name === "ClickCue";
    const at = source.at ?? seconds * (click ? 0.55 : 0.45);
    if (Math.min(at, seconds - at) < (click ? 0.4 : 0.65)) return null;
    if (click) Object.assign(props, { x: "{x}", y: "{y}" });
    else {
      if (source.line) props.line = "{line}";
      Object.assign(props, { before: "{before}", after: "{after}" });
    }
    props.at = hundredths(at);
  } else if (name === "FocusSlot") {
    const searchAt = source.searchAt ?? seconds * 0.3;
    const revealAt = source.revealAt ?? seconds * 0.48;
    if (Math.min(searchAt, revealAt - searchAt) < 0.25 || seconds - revealAt < 1) return null;
    Object.assign(props, { title: "{title}", groups: slots(source.groups, "group"), selected: "{selected}",
      query: "{query}", searchAt: hundredths(searchAt), revealAt: hundredths(revealAt) });
    if (source.highlight) props.highlight = "{highlight}";
  } else if (name === "DualGauge") {
    Object.assign(props, { title: "{title}", before: "{before}", after: "{after}" });
  } else if (name === "OrbitCards") {
    Object.assign(props, { file: "{file}", matte: "{matte}", items: slots(source.items, "item"),
      selected: "{selected}", result: "{result}", at: hundredths(source.at ?? Math.min(seconds - 1.5, seconds * 0.57)) });
  } else return null;
  return { type: "custom", component: name, props };
}

const hundredths = value => Math.round(value * 100) / 100;

// Keep small staged compositions only. Each slot has a distinct placeholder
// already rejected by validateGraphics if the editor forgets to fill it.
export function stagedRecipe(source, seconds) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30 ||
      source?.step !== "compose" || workflowProblems(source, { duration: seconds }).length) return null;
  const cells = source.rows.flat();
  if (cells.length > 4 || cells.some(c => c.picture || c.kind === "bar") ||
      !cells.some(c => c.at > 0 || c.markAt > 0 || c.focusAt > 0)) return null;
  const props = { step: "compose", workflowStyle: source.workflowStyle };
  if (source.title) props.title = "{title}";
  if (source.lead !== undefined) props.lead = source.lead;
  let index = 0;
  props.rows = source.rows.map(row => row.map(c => {
    const cell = { kind: c.kind ?? "text", text: "{item" + (++index) + "}" };
    if (c.label) cell.label = "{name" + index + "}";
    if (c.mark) cell.mark = c.mark;
    if (c.markTarget) cell.markTarget = c.markTarget;
    for (const key of ["at", "markAt", "focusAt"]) if (c[key] !== undefined) cell[key] = hundredths(c[key]);
    return cell;
  }));
  return workflowProblems(props, { duration: seconds }).length ? null : { type: "workflow", props };
}
