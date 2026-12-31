import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { readFile, readdir, lstat } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

// A full review is only reusable inside the current job. Bind mounts can change
// inode numbers between opens. Hash content, streaming large media in bounded chunks.
export async function reviewKey(dir, size, sharedOnly = false) {
  const hash = createHash("sha256").update(JSON.stringify([size.width, size.height]));
  async function visit(name, root = dir) {
    const file = path.join(root, name);
    const info = await lstat(file, { bigint: true }).catch(e => {
      if (e.code !== "ENOENT") throw e;
    });
    hash.update(JSON.stringify(name));
    if (!info) return hash.update("missing");
    if (info.isDirectory()) {
      for (const child of (await readdir(file)).sort()) {
        // The first presenter check imports eyes.py. Python may create this
        // directory during the review. The source files themselves stay hashed.
        if (root === config.root && name === "tools" && child === "__pycache__") continue;
        await visit(path.join(name, child), root);
      }
    } else if (info.isFile() && info.size < 2_000_000n) {
      hash.update(createHash("sha256").update(await readFile(file)).digest());
    } else {
      if (info.isFile()) {
        const content = createHash("sha256");
        for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) content.update(chunk);
        hash.update(content.digest());
      } else {
        hash.update([info.dev, info.ino, info.size, info.ctimeNs].join("/"));
      }
    }
  }
  for (const name of sharedOnly ? ["custom", "pack"] : ["context.json", "decisions.json", "overrides.json", "timeline.json", "graphics.json",
    "scenes.json", "faces.json", "custom", "pack", "media", "clips", "images", "out/cut.json", "out/cut.mp4"]) await visit(name);
  if (!sharedOnly) for (const name of ["gfx/src", "src", "tools"]) await visit(name, config.root);
  return hash.digest("hex");
}

export async function currentReview(dir, size, prior, check) {
  const key = await reviewKey(dir, size);
  if (prior?.key === key && !prior.scope) return prior;
  const report = await check();
  if (key !== await reviewKey(dir, size)) throw new Error("Во время проверки изменились входные файлы.");
  return { ...report, key };
}
