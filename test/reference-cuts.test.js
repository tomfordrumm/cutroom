import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { weakTransitions } from "../src/graphics.js";

test("a reference may explain a timed contrast reversal, not an arbitrary weak join", () => {
  const match = JSON.parse(execFileSync(process.env.CUTROOM_PYTHON ?? "/opt/cutroom/py/bin/python3", ["-c", `
import sys, tempfile, json
from pathlib import Path
import cv2, numpy as np
sys.path.insert(0, 'tools')
from reference_cuts import take_step, read_steps
a = np.full((90,60),20,np.uint8)
b = a.copy()
b[:60] = 220
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp)
    assert not read_steps(path)
    cv2.imwrite(str(path/'sheet.jpg'), np.hstack([a,b]))
    layout = dict(duration=10,frames=[dict(x=i*60,y=0,w=60,h=90,t=t) for i,t in enumerate([4.917,5])])
    (path/'geometry.json').write_text(json.dumps(layout))
    motion = dict(duration=10,frames=[dict(t=4.917,change=0),dict(t=5,change=0.6)],cuts=[5])
    (path/'motion.json').write_text(json.dumps(motion))
    steps = read_steps(path)
    assert take_step(steps,.3,a,b) is None
    assert take_step(steps,.5,b,a) is None
    assert take_step(steps,.5,a,b[::-1]) is None
    assert take_step(steps,.5,a,a) is None
    print(json.dumps(take_step(steps,.49,a,b)))
    assert take_step(steps,.5,a,b) is None
    motion["cuts"] = []
    (path/'motion.json').write_text(json.dumps(motion))
    assert not read_steps(path)
`], { encoding: "utf8" }));
  assert.equal(match, 5);
  const join = { from: "a", to: "b", carry: 0.06 };
  assert.equal(weakTransitions([join]).length, 1);
  assert.deepEqual(weakTransitions([{ ...join, referenceCut: match }]), []);
});
