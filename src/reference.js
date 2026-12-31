import { renameSync, rmSync } from "node:fs";
import { lstat, mkdtemp, mkdir, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { videoDir } from "./config.js";
import { analyseVideo } from "./reference-frames.js";
import { downloadReference } from "./reference-url.js";

const maxBytes = 150 * 1024 * 1024;
const stored = (id) => path.join(videoDir(id), "reference.bin");
const busy = new Set();

function referenceError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

// A single rename publishes metadata, motion and image together, including to a
// worker in another process. Polling the video only needs the first JSON line.
export async function getReference(videoId) {
  let file;
  try {
    file = await open(stored(videoId), "r");
    const header = Buffer.alloc(2048);
    await file.read(header);
    return JSON.parse(header.toString("utf8", 0, header.indexOf(10)));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  } finally {
    await file?.close();
  }
}

export async function snapshotReference(videoId, versionDir) {
  const dir = path.join(versionDir, "reference");
  const data = await readFile(stored(videoId)).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  await rm(dir, { recursive: true, force: true });
  if (!data) return null;
  const first = data.indexOf(10), second = data.indexOf(10, first + 1);
  const reference = JSON.parse(data.toString("utf8", 0, first));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "motion.json"), data.subarray(first + 1, second));
  // Early snapshots stored the JPEG immediately after the motion line.
  let start = second + 1;
  if (data[start] === "{".charCodeAt(0)) {
    const end = data.indexOf(10, start);
    await writeFile(path.join(dir, "geometry.json"), data.subarray(start, end));
    start = end + 1;
  }
  if (data[start] !== 0xff || data[start + 1] !== 0xd8) throw new Error("Повреждён снимок референса");
  await writeFile(path.join(dir, "sheet.jpg"), data.subarray(start));
  return reference;
}

// Only serve the frozen pair. Never fall back to another version or to the
// current upload, and do not follow links created in an editor workspace.
export async function versionReference(versionDir) {
  const dir = path.join(versionDir, "reference");
  try {
    if (!(await lstat(versionDir)).isDirectory() || !(await lstat(dir)).isDirectory()) return null;
    const files = await readdir(dir, { withFileTypes: true });
    if (!["sheet.jpg", "geometry.json"].every(name => files.some(f => f.name === name && f.isFile()))) return null;
    return { sheet: path.join(dir, "sheet.jpg"), geometry: path.join(dir, "geometry.json") };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function saveStream(stream, target) {
  const tooLarge = () => referenceError("Референс больше 150 МБ. Загрузите файл поменьше.", 413);
  if (Number(stream.headers?.["content-length"]) > maxBytes) throw tooLarge();
  const file = await open(target, "wx", 0o600);
  try {
    let bytes = 0;
    for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw tooLarge();
      await file.writeFile(chunk);
    }
    if (!bytes) throw referenceError("Пустой референс. Загрузите видеофайл.");
  } finally {
    await file.close();
  }
}

export async function changeReference(videoId, input, checkWritable) {
  if (busy.has(videoId) || busy.size >= 2) throw referenceError("Подождите завершения загрузки референса.", 409);
  busy.add(videoId);
  let dir;
  try {
    if (!input) {
      rmSync(stored(videoId), { force: true });
      return null;
    }
    dir = await mkdtemp(path.join(videoDir(videoId), ".reference-"));
    const source = path.join(dir, "input");
    const kind = input.stream ? "file" : "url";
    let name;
    if (input.stream) {
      name = input.name.slice(0, 180);
      const timeout = setTimeout(() => input.stream.destroy(), 120_000);
      try {
        await saveStream(input.stream, source);
      } finally {
        clearTimeout(timeout);
      }
    } else {
      try {
        name = await downloadReference(input.url, stream => saveStream(stream, source));
      } catch (error) {
        if (error.status === 413) throw error;
        throw referenceError("Видео недоступно по публичной HTTPS-ссылке. Укажите прямую ссылку на видео или загрузите файл.");
      }
    }
    const { width, height, motion, geometry, sheet } = await analyseVideo(source, dir).catch(() => {
      throw referenceError("Не удалось прочитать видео. Загрузите файл MP4, MOV, M4V, WebM, MKV или AVI до 3 минут и 4K.");
    });
    const reference = { kind, name, duration: motion.duration, width, height, frames: motion.frames.length };
    const pending = path.join(dir, "ready");
    const header = [reference, motion, geometry].map(value => JSON.stringify(value)).join("\n") + "\n";
    await writeFile(pending, Buffer.concat([Buffer.from(header), sheet]));
    // Both the web UI and Telegram queue jobs in the app process. Do not
    // yield between checking for such a job and publishing the new snapshot.
    checkWritable();
    renameSync(pending, stored(videoId));
    return reference;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    busy.delete(videoId);
  }
}
