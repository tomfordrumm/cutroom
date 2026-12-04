// Disk space by video, counting a hard-linked file once, and versions that
// inherit their frozen media as links instead of copies.
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.CUTROOM_DATA = await mkdtemp(path.join(tmpdir(), "cutroom-storage-"));
await mkdir(path.join(process.env.CUTROOM_DATA, "db"), { recursive: true });
const { diskSpace, folderSize, lowSpace, storageUsage } = await import("../src/storage.js");
const { linkTree } = await import("../src/edit-job.js");

const MB = 1024 * 1024;
async function file(p, bytes) {
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, Buffer.alloc(bytes, 1));
}
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 64 * 1024, `${actual} ≈ ${expected}`);

test("a file with several links counts once, where it is met first", async () => {
  const data = await mkdtemp(path.join(tmpdir(), "cutroom-usage-"));
  const v = path.join(data, "videos", "7");
  await file(path.join(v, "sources", "rec.mov"), 3 * MB);
  await file(path.join(v, "assets", "broll.mov"), 2 * MB);
  await file(path.join(v, "versions", "v001", "out", "cut.mp4"), 1 * MB);
  // v001 and v002 freeze the material as links to the same file.
  for (const version of ["v001", "v002"]) {
    await mkdir(path.join(v, "versions", version, "media", "assets"), { recursive: true });
    await link(path.join(v, "assets", "broll.mov"), path.join(v, "versions", version, "media", "assets", "broll.mov"));
  }
  await file(path.join(data, "library", "music", "song.mp3"), 1 * MB);
  await file(path.join(data, "models", "whisper.bin"), 4 * MB);

  const usage = await storageUsage(new Map([[7, { title: "Ролик", stage: "review", archived: false }]]), { data });
  const [row] = usage.videos;
  assert.equal(row.title, "Ролик");
  near(row.parts.sources, 3 * MB);
  near(row.parts.assets, 2 * MB);
  near(row.parts.versions, 1 * MB); // the two links add nothing
  near(row.bytes, 6 * MB);
  near(usage.totals.library, 1 * MB);
  near(usage.totals.system, 4 * MB);
  near(usage.totals.cutroom, 11 * MB);
});

test("videos come largest first; a folder without a row keeps its id", async () => {
  const data = await mkdtemp(path.join(tmpdir(), "cutroom-usage-"));
  await file(path.join(data, "videos", "1", "sources", "a.mov"), 1 * MB);
  await file(path.join(data, "videos", "2", "sources", "b.mov"), 2 * MB);
  const usage = await storageUsage(new Map([[1, { title: "Маленький", stage: "draft" }]]), { data });
  assert.deepEqual(usage.videos.map((v) => [v.id, v.title]), [[2, null], [1, "Маленький"]]);
  assert.equal(await folderSize(path.join(data, "nothing-here")), 0);
});

test("the disk under the data folder has a size, a free part and a low flag", () => {
  const disk = diskSpace(process.env.CUTROOM_DATA);
  assert.ok(disk.total > 0 && disk.free >= 0 && disk.free <= disk.total);
  assert.equal(typeof disk.low, "boolean");
});

test("low space is a tenth of the disk, but at least 10 GB and at most 50 GB", () => {
  const GB = 1024 ** 3;
  assert.equal(lowSpace(30 * GB, 96 * GB), false);
  assert.equal(lowSpace(9 * GB, 96 * GB), true);
  assert.equal(lowSpace(9.5 * GB, 40 * GB), true); // 10 GB floor on a small disk
  assert.equal(lowSpace(40 * GB, 500 * GB), true);
  assert.equal(lowSpace(60 * GB, 2000 * GB), false); // 50 GB cap on a big one
});

test("a new version links the previous version's media instead of copying it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cutroom-link-"));
  const from = path.join(root, "v001", "media");
  await file(path.join(from, "assets", "broll.mov"), 2 * MB);
  await file(path.join(from, "library", "music", "song.mp3"), 1 * MB);
  const to = path.join(root, "v002", "media");
  await linkTree(from, to);
  for (const rel of ["assets/broll.mov", "library/music/song.mp3"]) {
    const [a, b] = await Promise.all([stat(path.join(from, rel)), stat(path.join(to, rel))]);
    assert.equal(a.ino, b.ino, rel);
  }
  // Linking again over an existing tree is fine.
  await linkTree(from, to);
  assert.equal((await stat(path.join(to, "assets", "broll.mov"))).nlink, 2);
});
