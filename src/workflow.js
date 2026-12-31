import { compositionProblems } from "./composition.js";

// Supported actions share a single, data-only overlay contract.
export const steps = ["connect", "brief", "filter", "save", "document", "open", "reply", "send", "compose"];

export const workflowStyles = ["realistic", "editorial", "tech"];

export function workflowStyleError(style) {
  return style === undefined || workflowStyles.includes(style) ? null : "workflowStyle: " + workflowStyles.join(", ");
}

export function workflowProblems(props, options) {
  const { step, title, items, body, text, button } = props ?? {};
  const errors = [];
  if (!steps.includes(step)) return ["step: " + steps.join(", ")];
  const required = (key, value, max) => {
    if (typeof value !== "string" || !value.trim() || value.length > max)
      errors.push(key + ": нужен текст до " + max + " символов");
  };
  if (step !== "compose" || title !== undefined) required("title", title, 44);
  const { lead, rows } = props;
  if (lead !== undefined && (step !== "compose" || !Array.isArray(rows) ||
      !Number.isInteger(lead) || lead < 0 || lead > rows.length))
    errors.push("lead: номер ряда compose с 1 или 0 для равноправного сравнения");
  const { sources, highlights, portrait, workflowStyle, names, exclude } = props;
  if (props.lift !== undefined && (typeof props.lift !== "boolean" || step !== "send" || !["realistic","tech"].includes(workflowStyle)))
    errors.push("lift: true или false только для send в realistic или tech");
  const styleError = workflowStyleError(workflowStyle);
  if (styleError) errors.push(styleError);
  if (names !== undefined) {
    if (!workflowStyle || !["filter", "save", "open"].includes(step) || !Array.isArray(names) || names.length !== items?.length)
      errors.push("names: по одному имени на строку filter/save/open с workflowStyle");
    else names.forEach(s => required("name", s, 24));
  }
  if (exclude !== undefined && (!workflowStyle || step !== "brief" || !Number.isInteger(exclude) || exclude < 0 || exclude >= items?.length))
    errors.push("exclude: индекс исключаемой строки brief с workflowStyle, начиная с нуля");
  if (portrait != null && (step !== "brief" || typeof portrait !== "boolean")) errors.push("portrait только для brief");
  if (sources != null) {
    if (!["filter","save","open"].includes(step) || !Array.isArray(sources) || sources.length !== items?.length)
      errors.push("sources: по источнику на каждую строку filter/save/open");
    else sources.forEach(s => required("source",s,16));
  }
  if (highlights != null && (!Array.isArray(highlights) || highlights.length > 2 ||
      highlights.some((s,i) => typeof s !== "string" || !s.trim() || !(i ? text : body)?.toLowerCase?.().includes(s.toLowerCase()))))
    errors.push("highlights: дословный фрагмент body и при наличии text");
  if (step === "compose") {
    if (!workflowStyle) errors.push("compose: нужен workflowStyle");
    for (const k of ["items","body","text","button","highlights","sources"])
      if (props[k] !== undefined) errors.push("compose: перенеси " + k + " в rows");
    return errors.concat(compositionProblems(props.rows, options));
  }
  if (props.rows !== undefined) errors.push("rows только для compose");
  if (step === "brief") {
    if (!Array.isArray(items) || items.length < 2 || items.length > 3) errors.push("brief: 2–3 строки");
    else items.forEach(item => required("item", item, 54));
    return errors;
  }
  if (["connect", "filter", "save", "open"].includes(step)) {
    if (step === "open") required("body", body, 90);
    const max = step === "connect" ? 4 : step === "filter" ? 2 : 3;
    if (!Array.isArray(items) || items.length < 2 || items.length > max) errors.push("items: от 2 до " + max);
    else items.forEach((s,i) => required("items[" + i + "]", s, step === "connect" ? 12 : 48));
  } else {
    required("body", body, step === "document" ? 64 : 90);
    required("text", text, step === "document" ? 24 : 100);
    if (step !== "document") required("button", button, 16);
  }
  return errors;
}
