// Shortcuts that must not change the result: smaller copies of clips and
// recordings, decoding only the kept stretches, answers the browser already has.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const work = await mkdtemp(path.join(tmpdir(), "cutroom-speed-"));
process.env.CUTROOM_DATA = work;
await mkdir(path.join(work, "db"), { recursive: true });
const { copySize, mediaAtSize } = await import("../src/media-copy.js");
const { ensureSourceCopy, readKeptOnly, readWindows } = await import("../src/source-copy.js");
const { encodingFor, jsonAnswer, matches } = await import("../src/http-cache.js");
const { imageSize, listPacks, readPack } = await import("../src/packs.js");
const { renderVideo } = await import("@openroughcut/core/render-video.js");

const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const packets = (file, entry = "pts_time") => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", `packet=${entry}`, "-of", "csv=p=0", file]).toString().trim().split("\n").map((line) => Number(line.split(",")[0])).sort((a, b) => a - b);
const videoSize = (file) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", file]).toString().trim();
/** A recording with a moving picture, a tone and a keyframe only every four seconds. */
const recording = (file, size, seconds) => ffmpeg("-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
  "-c:v", "libx264", "-preset", "ultrafast", "-g", "120", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file);

test("a clip is copied only when that saves work and loses nothing", () => {
  const clip = { width: 2160, height: 3840, seconds: 5, pixelFormat: "yuv420p", audio: "aac" };
  const frame = { width: 720, height: 1280 };
  assert.deepEqual(copySize(clip, frame), { width: 720, height: 1280 });
  // A landscape clip in a portrait frame still covers it.
  assert.deepEqual(copySize({ ...clip, width: 3840, height: 2160 }, frame), { width: 2276, height: 1280 });
  assert.equal(copySize({ ...clip, width: 720, height: 1280 }, frame), null, "already small");
  assert.equal(copySize({ ...clip, seconds: 600 }, frame), null, "long");
  assert.equal(copySize({ ...clip, pixelFormat: "yuva420p" }, frame), null, "alpha");
  assert.equal(copySize({ ...clip, transfer: "smpte2084" }, frame), null, "HDR");
  assert.equal(copySize({ ...clip, start: 0.5 }, frame), null, "late first frame");
  assert.equal(copySize({ ...clip, audio: "pcm_s16le" }, frame), null, "sound MP4 does not take");
});

test("the copy of a clip has the same frames at the same times and is made once", async () => {
  const big = path.join(work, "big.mp4"), small = path.join(work, "small.mp4"), picture = path.join(work, "p.png");
  recording(big, "1080x1920", 1);
  recording(small, "360x640", 1);
  await writeFile(picture, "x");
  const cache = path.join(work, "copies");
  const files = { "clips/big.mp4": big, "clips/small.mp4": small, "images/p.png": picture };
  const first = await mediaAtSize(files, { width: 360, height: 640 }, cache);
  assert.equal(first["clips/small.mp4"], small);
  assert.equal(first["images/p.png"], picture);
  assert.equal(videoSize(first["clips/big.mp4"]), "360x640");
  assert.deepEqual(packets(first["clips/big.mp4"]), packets(big));
  const made = (await stat(first["clips/big.mp4"])).ino;
  const second = await mediaAtSize(files, { width: 360, height: 640 }, cache);
  assert.equal((await stat(second["clips/big.mp4"])).ino, made);
  assert.deepEqual((await readdir(cache)).filter((name) => name.includes("partial")), []);
  // A clip FFmpeg cannot read is left to the renderer, which reports it.
  const broken = path.join(work, "broken.mp4");
  await writeFile(broken, "not a video");
  assert.equal((await mediaAtSize({ a: broken }, { width: 360, height: 640 }, cache)).a, broken);
});

test("kept ranges are read in a few windows, in order", () => {
  assert.deepEqual(readWindows([{ start: 1, end: 2 }, { start: 3, end: 5 }, { start: 20, end: 21 }]), [{ start: 1, end: 5 }, { start: 20, end: 21 }]);
  const many = Array.from({ length: 30 }, (_, i) => ({ start: i * 10 + (i % 2), end: i * 10 + 3 }));
  const windows = readWindows(many, 6);
  assert.equal(windows.length, 6);
  for (const range of many) assert.ok(windows.some((w) => w.start <= range.start && w.end >= range.end));
});

test("a cut that decodes only what it keeps is the same video", async () => {
  const source = path.join(work, "rec.mp4");
  recording(source, "320x240", 20);
  const media = { width: 320, height: 240, duration: 20, audioChannels: 1, frameRate: { numerator: 30, denominator: 1 } };
  const f = (n) => n / 30;
  const keeps = [{ start: f(3), end: f(40) }, { start: f(50), end: f(77) }, { start: f(301), end: f(333) }, { start: f(520), end: f(600) }];
  const options = { keeps, media, projectResolution: { width: 160, height: 120 }, platform: "linux" };
  await renderVideo(source, path.join(work, "whole.mp4"), options);
  await renderVideo(source, path.join(work, "kept.mp4"), { ...options, runCommand: readKeptOnly({ windows: 6, lead: 2 }) });
  assert.ok((await readFile(path.join(work, "whole.mp4"))).equals(await readFile(path.join(work, "kept.mp4"))));
});

test("the copy of a recording keeps every frame and its time; small recordings need none", async () => {
  const dir = path.join(work, "analysis");
  await mkdir(dir, { recursive: true });
  const source = path.join(work, "tall.mp4");
  recording(source, "1080x1920", 2);
  const media = { width: 1080, height: 1920, duration: 2 };
  const copy = await ensureSourceCopy(dir, source, media, { width: 720, height: 1280 });
  assert.equal(copy, path.join(dir, "source-preview.mp4"));
  assert.equal(videoSize(copy), "720x1280");
  assert.deepEqual(packets(copy), packets(source));
  const made = (await stat(copy)).mtimeMs;
  await ensureSourceCopy(dir, source, media, { width: 720, height: 1280 });
  assert.equal((await stat(copy)).mtimeMs, made);
  assert.equal(await ensureSourceCopy(dir, source, { ...media, width: 720, height: 1280 }, { width: 720, height: 1280 }), null);
});

test("an unchanged answer is not sent again, a changed one is compressed", async () => {
  const text = JSON.stringify({ videos: Array.from({ length: 200 }, (_, i) => ({ id: i, title: "Ролик" })) });
  const first = await jsonAnswer({ "accept-encoding": "gzip, deflate, br" }, text);
  assert.equal(first.status, 200);
  assert.equal(brotliDecompressSync(first.body).toString(), text);
  assert.deepEqual(await jsonAnswer({ "if-none-match": first.headers.etag }, text).then((a) => [a.status, a.body]), [304, null]);
  assert.equal((await jsonAnswer({ "if-none-match": first.headers.etag }, `${text} `)).status, 200);
  assert.equal(gunzipSync((await jsonAnswer({ "accept-encoding": "gzip" }, text)).body).toString(), text);
  assert.equal((await jsonAnswer({}, text)).body, text);
  assert.equal(encodingFor("br;q=0, gzip;q=0.5"), "gzip");
  assert.equal(encodingFor("identity"), null);
  assert.ok(matches('W/"a", "b"', '"a"') && !matches('"c"', '"a"'));
});

test("a pack is read again only after a change, and no caller can spoil another's copy", async () => {
  const [builtin] = await listPacks();
  const first = await readPack(builtin.dir);
  first.name = "испорчено";
  assert.notEqual((await readPack(builtin.dir)).name, "испорчено");
  const dir = path.join(work, "pack");
  const manifest = { format: "cutroom-pack-v1", id: "mine", name: "Мой", version: "1.0.0", cutroom: 1 };
  await mkdir(path.join(dir, "instructions"), { recursive: true });
  await writeFile(path.join(dir, "instructions", "README.md"), "# Вкус");
  await writeFile(path.join(dir, "pack.json"), JSON.stringify(manifest));
  assert.equal((await readPack(dir)).name, "Мой");
  await writeFile(path.join(dir, "pack.json"), JSON.stringify({ ...manifest, name: "Наш" }));
  await utimes(path.join(dir, "pack.json"), new Date(), new Date(Date.now() + 5000));
  assert.equal((await readPack(dir)).name, "Наш");
});

test("a picture's size comes from its first bytes, or from the whole file when they do not tell", async () => {
  const png = path.join(work, "a.png"), jpg = path.join(work, "a.jpg"), long = path.join(work, "long.jpg");
  ffmpeg("-f", "lavfi", "-i", "testsrc2=size=640x360", "-frames:v", "1", png);
  ffmpeg("-f", "lavfi", "-i", "testsrc2=size=640x360", "-frames:v", "1", jpg);
  const data = await readFile(jpg);
  // Two 60 KB comments ahead of the picture, like a camera's embedded preview.
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0xea, 0x62]), Buffer.alloc(0xea60)]);
  await writeFile(long, Buffer.concat([data.subarray(0, 2), comment, comment, data.subarray(2)]));
  for (const file of [png, jpg, long]) assert.deepEqual(await imageSize(file), { width: 640, height: 360 });
  assert.equal(await imageSize(path.join(work, "none.png")), null);
});
