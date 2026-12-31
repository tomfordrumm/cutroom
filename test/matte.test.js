import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { config } from "../src/config.js";
import { matteInset, renderMatte } from "../src/matte.js";

async function version(t) {
  const parent = await mkdtemp(path.join(tmpdir(), "cutroom-matte-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "v001");
  await mkdir(path.join(dir, "out"), { recursive: true });
  return dir;
}

test("inset width is explicit, never upscales and keeps even pixels in either orientation", () => {
  const shape = { width: 720, height: 1280 };
  assert.deepEqual(matteInset(shape), shape);
  assert.deepEqual(matteInset(shape, 1080), shape);
  assert.deepEqual(matteInset(shape, 360), { width: 360, height: 640 });
  assert.deepEqual(matteInset({ width: 1920, height: 1080 }, 360), { width: 360, height: 202 });
  for (const width of ["360", 0, 100, 359, 360.5, 1922, Infinity, NaN])
    assert.throws(() => matteInset(shape, width), /CUTROOM_MATTE_INSET_WIDTH/);
  assert.throws(() => matteInset({ width: 1920, height: 320 }, 192), /низкая/);
});

test("matte rejects unbounded work, invalid time and quality before starting inference", async () => {
  for (const opts of [{ duration: 0 }, { duration: 61 }, { duration: NaN }, { start: -1 }, { start: Infinity }]) {
    await assert.rejects(renderMatte(".", { duration: 1, ...opts }), /duration/);
  }
  for (const fps of [0, "25", 120, Infinity]) {
    await assert.rejects(renderMatte(".", { duration: 1, fps }), /fps/);
  }
  await assert.rejects(renderMatte(".", { duration: 1, quality: "4k" }), /quality/);
  await assert.rejects(renderMatte(".", { duration: 1, signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("matte keeps relative input references inside a version, including symlinks", async (t) => {
  const dir = await version(t);
  const external = path.join(dir, "../external.mp4");
  await writeFile(external, "dummy");
  await symlink(external, path.join(dir, "out/cut.mp4"));
  for (const input of ["../external.mp4", "out/cut.mp4"]) {
    await assert.rejects(renderMatte(dir, { input, duration: 1 }), /escapes version/);
  }
  assert.deepEqual(await readdir(dir), ["out"]);
});

const model = process.env.CUTROOM_RVM_MODEL || process.env.CUTROOM_MATTE_MODEL ||
  path.join(config.root, "models/modnet.onnx");
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...args]);

test("offline matte produces a decodable alpha stream, repairs cached files and rejects short reads",
  { skip: !existsSync(model) && "Set CUTROOM_MATTE_MODEL to exercise ONNX inference" }, async (t) => {
    const dir = await version(t);
    const input = path.join(dir, "out/cut.mp4");
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=160x96:r=25:d=0.28", "-c:v", "libx264", input);
    const opts = { start: 0.04, duration: 0.16, fps: 25, quality: "draft" };
    await assert.rejects(renderMatte(dir, { ...opts, width: 161 }), /even/);
    await assert.rejects(renderMatte(dir, { ...opts, width: 128, height: 128 }), /aspect ratio/);
    const result = await renderMatte(dir, opts);
    assert.deepEqual([result.width, result.height, result.frames, result.cached], [160, 96, 4, false]);
    assert.ok(result.metrics.minCoverage >= 0 && result.metrics.maxCoverage <= 1);
    const alpha = ffmpeg("-c:v", "libvpx-vp9", "-i", path.join(dir, result.file),
      "-vf", "alphaextract", "-f", "rawvideo", "-pix_fmt", "gray", "-");
    const mask = ffmpeg("-i", path.join(dir, result.mask), "-f", "rawvideo", "-pix_fmt", "gray", "-");
    assert.equal(alpha.length, 160 * 96 * 4);
    assert.equal(mask.length, alpha.length);
    assert.ok(alpha.reduce((sum, a, i) => sum + Math.abs(a - mask[i]), 0) / alpha.length < 5);
    assert.deepEqual(await renderMatte(dir, { ...opts, input }), { ...result, cached: true });
    await writeFile(path.join(dir, result.mask), "truncated");
    assert.equal((await renderMatte(dir, opts)).cached, false);
    await assert.rejects(renderMatte(dir, { ...opts, duration: 1 }), /Short source/);
    assert.deepEqual((await readdir(dir)).sort(), ["clips", "out"]);
  });

test("matte removes isolated spots and keeps hair, fingers and hands at the frame edge",
  { skip: !existsSync(model) && "Use the Cutroom vision environment for mask regressions" }, () => {
    const python = process.env.CUTROOM_PYTHON || "/opt/cutroom/py/bin/python3";
    execFileSync(python, ["-B", "-m", "unittest", "discover", "-s", "test", "-p", "matte_mask.py"],
      { cwd: config.root, stdio: "pipe" });
  });
