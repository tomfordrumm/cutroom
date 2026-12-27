import { createHash } from "node:crypto";
import { readFile, readdir, lstat } from "node:fs/promises";
import path from "node:path";

// A full review is only reusable inside the current job. Large media use
// file identity and change times. Small JSON and component files use content.
export async function reviewKey(dir, size) {
  const hash = createHash("sha256").update(JSON.stringify([size.width, size.height]));
  async function visit(name) {
    const file = path.join(dir, name);
    const info = await lstat(file, { bigint: true }).catch(e => {
      if (e.code !== "ENOENT") throw e;
    });
    hash.update(JSON.stringify(name));
    if (!info) return hash.update("missing");
    if (info.isDirectory()) {
      for (const child of (await readdir(file)).sort()) await visit(path.join(name, child));
    } else if (info.isFile() && info.size < 2_000_000n) {
      hash.update(createHash("sha256").update(await readFile(file)).digest());
    } else {
      hash.update([info.dev, info.ino, info.size, info.ctimeNs].join("/"));
    }
  }
  for (const name of ["context.json", "decisions.json", "overrides.json", "timeline.json", "graphics.json",
    "scenes.json", "faces.json", "custom", "pack", "media", "clips", "images", "out/cut.json", "out/cut.mp4"]) await visit(name);
  return hash.digest("hex");
}

export async function currentReview(dir, size, prior, check) {
  const key = await reviewKey(dir, size);
  if (prior?.key === key && !prior.scope) return prior;
  const report = await check();
  if (key !== await reviewKey(dir, size)) throw new Error("Во время проверки изменились входные файлы.");
  return { ...report, key };
}
