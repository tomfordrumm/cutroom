import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { measureLayers } from "../src/graphics.js";

test("one layer batch distinguishes transparent face gaps, actual coverage and missing alpha", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "cutroom-alpha-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync(process.env.CUTROOM_PYTHON ?? "/opt/cutroom/py/bin/python3", ["-c", `
import cv2, numpy as np
im = np.zeros((120, 100, 4), dtype=np.uint8)
im[5:20,10:90,3] = im[100:115,10:90,3] = 255
cv2.imwrite('gap.png', im)
im[40:80,25:75,3] = 80
cv2.imwrite('glow.png', im)
im[40:42,25:75,3] = 255
cv2.imwrite('partial.png', im)
im[40:80,25:75,3] = 255
cv2.imwrite('solid.png', im)
cv2.imwrite('opaque.png', im[:,:,:3])
`], { cwd: dir });
  const files = ["gap", "glow", "partial", "solid", "opaque", "gap"].map(name => path.join(dir,name+".png"));
  const face = [25,40,75,80];
  const result = await measureLayers(files, [face,face,face,face,face,null]);
  for (const sample of result.slice(0,4)) assert.deepEqual(sample.box,[10,5,90,115]);
  assert.deepEqual(result.map(sample => sample.covered), [0,0,0.05,1,1,null]);
  assert.deepEqual(result[4].box,[0,0,100,120]);
});
