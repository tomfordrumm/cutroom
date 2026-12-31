import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

// Optional read optimisation for a full edit. Never follow a link left by an
// earlier attempt or make an oversized version depend on this fast path.
async function load(dir, name) {
  const file = await open(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return null;
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

const batch = "Объедини чтение независимых обязательных файлов в один шаг, по возможности параллельно. Если вывод обрезан, дочитай пропущенную часть. Справочники открывай по нужным разделам.";

// request.json is the immutable original. For a revision the previous
// overlays are also in the editable graphics.json. Point at that copy only
// when verified, keeping the global settings and all other request fields.
export async function editorPrompt(dir, prompt) {
  if (!prompt.includes("request.json")) return prompt;
  try {
    const [request, copy] = await Promise.all([
      load(dir, "request.json"),
      load(dir, "graphics.json").catch(() => null),
    ]);
    if (request?.previousVersion === null) return prompt + "\n" + batch;
    const previous = request?.previousVersion;
    if (!previous || previous.mode === "visual") return prompt;
    const layers = previous.graphics?.overlays;
    if (!Array.isArray(layers) || "overlayIndex" in previous.graphics || "overlaysFile" in previous.graphics) return prompt;
    const length = JSON.stringify(layers).length;
    if (length < 2048) return prompt;
    if (!isDeepStrictEqual(layers, copy?.overlays)) return prompt;
    const index = layers.map(({ id, type, component, start, end }) => ({ id, type, component, start, end }));
    if (length - JSON.stringify(index).length < 1024) return prompt;
    delete previous.graphics.overlays;
    previous.graphics.overlayIndex = index;
    previous.graphics.overlaysFile = "graphics.json";
    // A retry or an existing file must never silently reuse a stale index.
    await writeFile(path.join(dir, "request-brief.json"), JSON.stringify(request) + "\n", { flag: "wx" });
    return prompt.replace("request.json", "request-brief.json") + "\n" +
      "Читай request-brief.json вместо request.json. Все данные задания сохранены. Для прежних слоёв дан overlayIndex, их точные копии уже в graphics.json. Выбирай оттуда нужные слои по id, сохрани остальные. Исходный снимок до правок доступен в request.json при необходимости. " + batch;
  } catch {
    // Missing, unreadable, malformed or already prepared: the original request
    // and the usual editor instructions are still authoritative.
    return prompt;
  }
}
