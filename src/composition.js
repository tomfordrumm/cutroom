// A small declarative subset of the kit. No arbitrary CSS, remote URLs or code.
const kinds = ["text", "hero", "note", "ask", "answer", "bar"];
const marks = ["ring", "underline", "strike", "highlight"];
const objects = ["bag", "box", "sheet", "bottle"];
const fields = new Set(["id", "focusAt", "kind", "text", "label", "picture", "scale", "value", "mark", "markTarget", "at", "markAt"]);

export function compositionText(props) {
  if (props?.step !== "compose" || !Array.isArray(props.rows)) return [];
  return props.rows.flatMap(row => Array.isArray(row)
    ? row.flatMap(item => [item?.label, item?.text].filter(x => typeof x === "string")) : []);
}

export function compositionProblems(rows, { duration = Infinity, illustrations } = {}) {
  const errors = [];
  if (!Array.isArray(rows) || !rows.length || rows.length > 5) return ["compose: rows — от 1 до 5 рядов"];
  let count = 0;
  const ids = new Set();
  for (const [i,row] of rows.entries()) {
    if (!Array.isArray(row) || !row.length || row.length > 3) {
      errors.push("rows[" + i + "]: от 1 до 3 элементов");
      continue;
    }
    count += row.length;
    for (const [j,item] of row.entries()) {
      const bad = msg => errors.push("rows[" + i + "][" + j + "]: " + msg);
      if (!item || typeof item !== "object" || Array.isArray(item)) { bad("нужен объект с text"); continue; }
      for (const key of Object.keys(item)) if (!fields.has(key)) bad("неизвестное поле " + key);
      const { text, label, kind = "text", picture, scale, value, mark, at = 0, markAt = at } = item;
      if (item.id !== undefined) {
        if (typeof item.id !== "string" || !item.id.trim() || item.id.length > 64 || ids.has(item.id))
          bad("id: уникальная строка до 64 символов");
        else ids.add(item.id);
      }
      if (item.focusAt !== undefined && (!Number.isFinite(item.focusAt) || item.focusAt < at || item.focusAt >= duration))
        bad("focusAt вне времени показа");
      if (typeof text !== "string" || !text.trim() || text.length > 80) bad("text: до 80 символов");
      if (label !== undefined && (typeof label !== "string" || !label.trim() || label.length > 24)) bad("label: до 24 символов");
      if (!kinds.includes(kind)) bad("kind: " + kinds.join(", "));
      if (item.markTarget !== undefined && (item.markTarget !== "label" || !label || mark !== "strike"))
        bad("markTarget: label только для зачёркивания подписи");
      if (mark !== undefined && !marks.includes(mark)) bad("mark: " + marks.join(", "));
      if (picture !== undefined && !objects.includes(picture)) {
        if (typeof picture !== "string" || !/^pack:[a-zA-Z0-9_-]+$/.test(picture)) bad("picture: " + objects.join(", ") + ", pack:ID");
        else if (illustrations && !illustrations.some(p => p.id === picture.slice(5))) bad("нет иллюстрации " + picture);
      }
      if (scale !== undefined && (!picture || !Number.isFinite(scale) || scale < 0.6 || scale > 1)) bad("scale: 0.6–1 только с picture");
      if (kind === "bar" ? !Number.isFinite(value) || value < 0 : value !== undefined) bad("value: число ≥ 0 только для bar");
      if (!Number.isFinite(at) || at < 0 || at >= duration) bad("at вне длительности действия");
      if (item.markAt !== undefined && (!mark || !Number.isFinite(markAt) || markAt < at || markAt >= duration))
        bad("markAt: нужна отметка в пределах показа элемента");
    }
  }
  if (count > 10) errors.push("compose: максимум 10 элементов");
  return errors;
}
