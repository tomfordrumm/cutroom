import test from "node:test";
import assert from "node:assert/strict";
import { speechSummary, speechTailKeeps, tailThreshold } from "../src/speech-edges.js";

const ending = {
  keeps: [{ startFrame: 3072, endFrame: 3138 }],
  frameRate: { numerator: 30, denominator: 1 },
  words: [{ start: 103.714, end: 104.394 }],
  pauses: [{ start: 104.774, end: 109 }],
};

test("a faint ending past both the word mark and cut survives, with only the final quiet reported", () => {
  const [tail] = speechTailKeeps(ending);
  const end = tail.endFrame / 30;
  assert.ok(end >= 104.774 && end <= 104.85);
  const summary = speechSummary({
    segments: [{ sourceStart: 102.4, sourceEnd: end, programEnd: end - 102.4 }],
    words: [{ text: "додумался", start: 1.314, end: 1.994, source: 103.714 }],
    speechTails: [tail],
  });
  assert.match(summary, /"додумался" 59$/);
});

test("no extension past a pause, across a removed word, or without a close confirmed stop", () => {
  for (const patch of [
    { pauses: [{ start: 104.48, end: 104.55 }, ...ending.pauses] },
    { pauses: [{ start: 104.55, end: 105 }] },
    { pauses: [{ start: 105.3, end: 106 }] },
    { pauses: [] },
    { words: [...ending.words, { start: 104.7, end: 104.9 }] },
    { words: [] },
    { excluded: [{ start: 104.6, end: 105 }] },
  ]) assert.deepEqual(speechTailKeeps({ ...ending, ...patch }), []);
  assert.equal(tailThreshold({ thresholdDb: -35, floorDb: -38, speechDb: -14 }), null);
});

test("rounding to fractional video frames cannot eat the onset of the next word", () => {
  const fps = 30000 / 1001;
  const [tail] = speechTailKeeps({
    ...ending, frameRate: { numerator: 30000, denominator: 1001 },
    words: [...ending.words, { start: 104.87, end: 105.1 }],
    pauses: [{ start: 104.774, end: 104.86 }],
  });
  assert.ok(tail.endFrame / fps >= 104.774 && tail.endFrame / fps <= 104.81);
});

test("a later pause trim preserves the available consonant up to the exact remove frame", () => {
  const cut = {
    keeps: [{ startFrame: 1124, endFrame: 2077 }, { startFrame: 2096, endFrame: 2163 }],
    frameRate: ending.frameRate,
    words: [{ start: 68.58, end: 69.01 }, { start: 69.871, end: 70.441 }],
    pauses: [{ start: 69.3634, end: 69.9645 }],
  };
  const remove = { start: 69.33, end: 69.77 };
  const [tail] = speechTailKeeps({ ...cut, removals: [{ start: 72.1, end: 77 }, remove] });
  assert.deepEqual([tail.startFrame, tail.endFrame], [2077, 2080]);
  assert.match(speechSummary({
    segments: [{ sourceStart: 37.467, sourceEnd: 69.333, programEnd: 31.866 }],
    words: [{ text: "исправить", start: 31.113, end: 31.543, source: 68.58 }],
    speechTails: [tail],
  }), /remove .*69\.333.*69\.363/);
  assert.deepEqual(speechTailKeeps({ ...cut, removals: [{ ...remove, start: 69.23 }] }), []);
  assert.deepEqual(speechTailKeeps({ ...cut, excluded: [remove] }), []);
  assert.equal(speechTailKeeps(cut)[0].endFrame, 2083);
});
