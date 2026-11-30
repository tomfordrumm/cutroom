import assert from "node:assert/strict";
import test from "node:test";
import { chooseThreshold, mergeRanges, noiseFloor, quietRuns, settleSilences, shortestSilence, storedSilences, transcriptWords, wordGaps } from "../src/silences.js";

// 100 ms windows: `quiet` of noise at `floor`, then `loud` of speech at `speech`, repeated.
function levels({ floor, speech, quiet = 10, loud = 20, times = 10 }) {
  const out = [];
  for (let i = 0; i < times; i++) out.push(...Array(quiet).fill(floor), ...Array(loud).fill(speech));
  return out;
}

// One Whisper segment with timed words: [[start, end], …] over "w0 w1 w2 …".
function segment(times) {
  const words = [];
  let text = "";
  times.forEach(([start, end], i) => {
    if (i) text += " ";
    const word = `слово${i}`;
    words.push({ startChar: text.length, endChar: text.length + word.length, start, end });
    text += word;
  });
  return { start: times[0][0], end: times.at(-1)[1], text, words, wordTimingBounds: { start: times[0][0], end: times.at(-1)[1] } };
}

const overlapsWord = (ranges, transcript) => ranges.some((r) => transcriptWords(transcript).some((w) => w.start < r.end && w.end > r.start));

test("a quiet room keeps the fixed threshold", () => {
  const choice = chooseThreshold(levels({ floor: -62, speech: -12 }), -35);
  assert.equal(choice.method, "fixed");
  assert.equal(choice.thresholdDb, -35);
});

test("street noise above the fixed threshold moves it over the noise, under speech", () => {
  const choice = chooseThreshold(levels({ floor: -28, speech: -8 }), -35);
  assert.equal(choice.method, "adaptive");
  assert.ok(choice.thresholdDb > -28 && choice.thresholdDb <= -16, `порог ${choice.thresholdDb}`);
});

test("a clean take with few pauses and a quiet phrase stays on the fixed threshold", () => {
  // Mostly speech, one phrase turned away at -26 dB, one 0.9 s pause of room tone.
  const audio = [...Array(40).fill(-8), ...Array(12).fill(-26), ...Array(9).fill(-58), ...Array(50).fill(-8)];
  assert.equal(chooseThreshold(audio, -35).method, "fixed");
});

test("quiet speech over a single real pause is not taken for the background", () => {
  // Street noise at -32 dB in one pause only; a soft passage at -21 dB comes back twice.
  const audio = [...Array(30).fill(-8), ...Array(6).fill(-21), ...Array(20).fill(-8), ...Array(9).fill(-32), ...Array(20).fill(-8), ...Array(6).fill(-21), ...Array(30).fill(-8)];
  assert.equal(noiseFloor(audio, -18), -21);
  assert.equal(chooseThreshold(audio, -35).method, "fixed");
});

test("one quiet opening line is not taken for the background", () => {
  // A 1.2 s line at -29 dB, then louder speech with no pause at all.
  const audio = [...Array(12).fill(-29), ...Array(100).fill(-10)];
  assert.equal(noiseFloor(audio, -20), null);
  assert.equal(chooseThreshold(audio, -35).method, "fixed");
});

test("a quiet lead-in that never comes back does not hide the street noise", () => {
  const audio = [...Array(40).fill(-75), ...levels({ floor: -28, speech: -8 })];
  assert.equal(chooseThreshold(audio, -35).method, "adaptive");
});

test("digital silence at the start does not hide the street noise", () => {
  const audio = [...Array(40).fill(-120), ...levels({ floor: -28, speech: -8 })];
  assert.equal(noiseFloor(audio), -28);
  assert.equal(chooseThreshold(audio, -35).method, "adaptive");
});

test("quiet windows keep the audio's own clock", () => {
  // Audio that starts 2 s into the source.
  assert.deepEqual(quietRuns([-5, -30, -30, -5], -20, [2, 2.1, 2.2, 2.3]), [{ start: 2.1, end: 2.3 }]);
});

test("a jump in the audio timestamps ends a quiet run", () => {
  assert.deepEqual(quietRuns([-30, -30, -30], -20, [1, 1.1, 5]), [{ start: 1, end: 1.2 }, { start: 5, end: 5.1 }]);
});

test("the adaptive threshold is never stricter than the fixed one", () => {
  assert.ok(chooseThreshold(levels({ floor: -33, speech: -10 }), -35).thresholdDb >= -35);
});

test("noise within 10 dB of speech keeps the fixed threshold: the sound cannot tell them apart", () => {
  assert.equal(chooseThreshold(levels({ floor: -9, speech: -4.5 }), -35).method, "fixed");
});

test("with modest room between noise and speech the threshold stays between them", () => {
  const choice = chooseThreshold(levels({ floor: -20, speech: -9 }), -35);
  assert.equal(choice.method, "adaptive");
  assert.ok(choice.thresholdDb > -20 && choice.thresholdDb < -9, `порог ${choice.thresholdDb}`);
});

test("no audio levels fall back to the fixed threshold", () => {
  assert.deepEqual(chooseThreshold([], -35), { method: "fixed", thresholdDb: -35, floorDb: null, speechDb: null });
});

test("one silencedetect pass serves every step of the analysis", () => {
  assert.equal(shortestSilence({ minimumSilence: 0.7 }), 0.18);
});

test("stored pauses answer each step with the pauses long enough for it", async () => {
  const detect = storedSilences([{ start: 0, end: 0.3 }, { start: 2, end: 3 }]);
  assert.deepEqual(await detect("x", { thresholdDb: -35, minimumSilence: 0.7 }), [{ start: 2, end: 3 }]);
  assert.equal((await detect("x", { thresholdDb: -35, minimumSilence: 0.18 })).length, 2);
});

test("pieces of one pause split by single loud samples join", () => {
  assert.deepEqual(mergeRanges([{ start: 0, end: 0.245 }, { start: 0.31, end: 0.541 }, { start: 0.541, end: 1.166 }], 0.1), [{ start: 0, end: 1.166 }]);
});

test("word gaps keep clear of the words and include the start and end", () => {
  const gaps = wordGaps([{ start: 1, end: 2 }, { start: 3, end: 4 }], 6, 0.5);
  assert.deepEqual(gaps, [{ start: 0, end: 0.92 }, { start: 2.08, end: 2.92 }, { start: 4.08, end: 6 }]);
});

test("a segment without word timing is speech from start to end", () => {
  const words = transcriptWords({ segments: [{ start: 1, end: 5, text: "без меток" }] });
  assert.deepEqual(words, [{ start: 1, end: 5 }]);
});

const talk = { segments: [segment([[0.5, 1], [1.1, 1.6], [1.7, 2.2], [3.4, 4], [4.1, 4.6], [6, 6.5], [6.6, 7]])] };
const opts = { transcript: talk, duration: 8, minimumSilence: 0.7, shortest: 0.18 };
const street = { method: "adaptive", thresholdDb: -22, floorDb: -28, speechDb: -8 };

test("the fixed threshold's pauses stand untouched, whatever the word gaps say", () => {
  const fixed = [{ start: 2.25, end: 3.35 }];
  const result = settleSilences({ method: "fixed", thresholdDb: -35, floorDb: -50, speechDb: -6 }, { fixed, adaptive: fixed }, { ...opts, levels: Array(80).fill(-31) });
  assert.equal(result.method, "fixed");
  assert.deepEqual(result.ranges, fixed);
});

test("adaptive pauses that match the words are kept", () => {
  const adaptive = [{ start: 2.3, end: 3.3 }, { start: 4.7, end: 5.9 }, { start: 7.1, end: 8 }];
  const result = settleSilences(street, { fixed: [], adaptive }, opts);
  assert.equal(result.method, "adaptive");
  assert.deepEqual(result.ranges, adaptive);
});

test("a soft phrase Whisper heard inside an adaptive pause is not cut", () => {
  // The second pass called 2.3–5.9 quiet, but Whisper heard words at 3.4–4.6.
  const result = settleSilences(street, { fixed: [], adaptive: [{ start: 2.3, end: 5.9 }] }, opts);
  assert.ok(!overlapsWord(result.ranges, talk), JSON.stringify(result.ranges));
  assert.ok(result.ranges.some((r) => r.start === 2.3 && r.end === 3.32), JSON.stringify(result.ranges));
});

test("when the sound finds no pauses, quiet word gaps are cut", () => {
  const audio = Array(80).fill(-27);
  for (const w of transcriptWords(talk)) for (let i = Math.floor(w.start * 10); i < Math.ceil(w.end * 10); i++) audio[i] = -8;
  const result = settleSilences(street, { fixed: [], adaptive: [] }, { ...opts, levels: audio });
  assert.equal(result.method, "words");
  assert.ok(result.ranges.some((r) => r.start <= 2.3 && r.end >= 3.3), JSON.stringify(result.ranges));
  assert.ok(!overlapsWord(result.ranges, talk));
});

test("in heavy noise a word gap over audible speech is not cut", () => {
  // Whisper squeezed every word into 0–4 s; the last phrase at 5–7 s is audible in the levels.
  const squeezed = { segments: [segment([[0.2, 0.8], [0.9, 1.5], [1.6, 2.2], [2.3, 3], [3.1, 4]])] };
  const audio = [...Array(42).fill(-5), ...Array(8).fill(-9), ...Array(20).fill(-5), ...Array(10).fill(-9)];
  const choice = { method: "adaptive", thresholdDb: -7, floorDb: -9, speechDb: -5 };
  const result = settleSilences(choice, { fixed: [], adaptive: [] }, { transcript: squeezed, duration: 8, minimumSilence: 0.7, shortest: 0.18, levels: audio });
  assert.equal(result.method, "words");
  assert.ok(result.ranges.every((r) => r.end <= 5 || r.start >= 7), JSON.stringify(result.ranges));
  assert.ok(result.ranges.some((r) => r.start >= 7 && r.end === 8), JSON.stringify(result.ranges));
});

test("without words the adaptive pauses stand", () => {
  const adaptive = [{ start: 1, end: 2 }];
  const result = settleSilences(street, { fixed: [], adaptive }, { ...opts, transcript: { segments: [] } });
  assert.equal(result.method, "adaptive");
  assert.deepEqual(result.ranges, adaptive);
});
