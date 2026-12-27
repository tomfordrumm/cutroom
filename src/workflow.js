// Supported actions share a single, data-only overlay contract.
export const steps = ["connect", "filter", "save", "document", "open", "reply", "send"];

export function workflowProblems(props) {
  const { step, title, items, body, text, button } = props ?? {};
  const errors = [];
  if (!steps.includes(step)) return ["step: " + steps.join(", ")];
  const required = (key, value, max) => {
    if (typeof value !== "string" || !value.trim() || value.length > max)
      errors.push(key + ": нужен текст до " + max + " символов");
  };
  required("title", title, 30);
  if (["connect", "filter", "save", "open"].includes(step)) {
    if (step === "open") required("body", body, 90);
    const max = step === "connect" ? 4 : step === "filter" ? 2 : 3;
    if (!Array.isArray(items) || items.length < 2 || items.length > max) errors.push("items: от 2 до " + max);
    else items.forEach((s,i) => required("items[" + i + "]", s, step === "connect" ? 12 : 40));
  } else {
    required("body", body, step === "document" ? 64 : 90);
    required("text", text, step === "document" ? 24 : 100);
    if (step !== "document") required("button", button, 16);
  }
  return errors;
}
