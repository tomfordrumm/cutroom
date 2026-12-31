import test from "node:test";
import assert from "node:assert/strict";
import { videoWordAccent } from "../src/theme.js";

test("reference words remain readable against the dark outline without changing bright accents", () => {
  for (const hex of ["#ae0048", "#277def", "#000", "#a00", "#00000000"]) {
    const newColor = videoWordAccent(hex);
    const [r, g, b] = newColor.slice(1).match(/../g).map(c => parseInt(c,16) / 255);
    const linear = c => ((c + .055) / 1.055) ** 2.4;
    assert.ok(.2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b) >= .3);
    if (hex === "#ae0048") assert.ok(r > b && b > g);
    assert.equal(videoWordAccent(newColor), newColor);
  }
  for (const color of ["#fff", "#FFD84D", "#4be0b3"]) assert.equal(videoWordAccent(color), color);
  assert.equal(videoWordAccent(undefined), undefined);
});
