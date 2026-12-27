import test from "node:test";
import assert from "node:assert/strict";
import { faceAt, piecesVideo, placeCuts, validateGraphics } from "../src/graphics.js";

const segments = [
  { programStart: 0, programEnd: 4, sourceStart: 1, sourceEnd: 5 },
  { programStart: 4, programEnd: 6, sourceStart: 8, sourceEnd: 10 },
  { programStart: 6, programEnd: 10, sourceStart: 12, sourceEnd: 16 },
];

test("cuts are checked: a known kind, a length and a source second", () => {
  const graphics = validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "whip", direction: "up" }, { at: 12, kind: "dissolve", seconds: 0.6 }] }, { duration: 20 });
  assert.deepEqual(graphics.cuts.map(({ kind, seconds }) => [kind, seconds]), [["whip", 0.4], ["dissolve", 0.6]]);
  assert.throws(() => validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "spiral" }] }, { duration: 20 }), /kind/);
  assert.throws(() => validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "whip", seconds: 5 }] }, { duration: 20 }), /seconds/);
  assert.throws(() => validateGraphics({ format: "cutroom-graphics-v1", cuts: { at: 5 } }, { duration: 20 }), /массивом/);
  assert.deepEqual(validateGraphics({ format: "cutroom-graphics-v1" }, { duration: 20 }).cuts, []);
});

test("a cut names the nearest join by either side of it", () => {
  const { joins, warnings } = placeCuts([
    { at: 11.8, kind: "whip", seconds: 0.4 }, // start of the third piece
    { at: 5.2, kind: "dissolve", seconds: 0.4 }, // end of the first piece
    { at: 9.9, kind: "lightLeak", seconds: 0.4 }, // the same join again
    { at: 14, kind: "whip", seconds: 0.4 }, // no join near
  ], segments);
  assert.deepEqual(joins.map(({ a, kind, programAt }) => [a, kind, programAt]), [[0, "dissolve", 4], [1, "whip", 6]]);
  assert.equal(warnings.length, 2);
});

test("transition windows sit on the join, inside the handles and half of each piece", () => {
  const manifest = { pieces: [
    { file: "piece-000.mp4", programStart: 0, programEnd: 4, handleBefore: 0.5, handleAfter: 0.5 },
    { file: "piece-001.mp4", programStart: 4, programEnd: 6, handleBefore: 0.1, handleAfter: 0.5 },
    { file: "piece-002.mp4", programStart: 6, programEnd: 6.2, handleBefore: 0.5, handleAfter: 0 },
  ] };
  const urls = { "piece-000.mp4": "u0", "piece-001.mp4": "u1", "piece-002.mp4": "u2" };
  const joins = [{ a: 0, kind: "dissolve", seconds: 0.4, programAt: 4 }, { a: 1, kind: "whip", seconds: 1, programAt: 6 }];
  const { video, warnings } = piecesVideo(manifest, urls, joins, 30);
  assert.deepEqual(video.pieces.map(({ url, from, to }) => [url, from, to]), [["u0", 0, 120], ["u1", 120, 180], ["u2", 180, 186]]);
  // Frame 120 of the composition is the first kept frame of piece 1: its own frame 3 (0.1 s of handle).
  assert.equal(Math.round(video.pieces[1].offset + 120), 3);
  // 12 frames wanted; only 3 frames of handle before piece 1.
  assert.deepEqual(video.transitions[0], { a: 0, start: 117, end: 126, kind: "dissolve", direction: undefined, blur: undefined, seed: undefined, x: undefined, y: undefined });
  // A 6-frame piece gives at most 3 frames to the transition into it.
  assert.deepEqual([video.transitions[1].start, video.transitions[1].end], [165, 183]);
  assert.equal(warnings.length, 2);
});

test("a cut may name its own point; otherwise it centres on the face at the join", () => {
  const graphics = validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "iris", x: 0.3, y: 0.25 }, { at: 12, kind: "lensZoom" }] }, { duration: 20 });
  assert.deepEqual(graphics.cuts.map(({ x, y }) => [x, y]), [[0.3, 0.25], [undefined, undefined]]);
  assert.throws(() => validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "iris", x: 2 }] }, { duration: 20 }), /x — доля/);
  const faces = [{ t: 3.9, box: [0.2, 0.1, 0.4, 0.3] }, { t: 8, box: [0.5, 0.5, 0.1, 0.1] }];
  assert.deepEqual(faceAt(faces, 4), { x: 0.4, y: 0.25 });
  assert.deepEqual(faceAt(faces, 6), {});
});

test("every cut kind the worker accepts is one gfx can draw", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (file) => readFile(new URL(`../gfx/src/library/${file}`, import.meta.url), "utf8");
  const keys = (source, name) => source.match(new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\}\\s*(?:satisfies|\\n)`))[1]
    .split(/[\n,]/).map((part) => part.trim().match(/^(\w+)\s*(?::|$)/)?.[1]).filter(Boolean);
  const base = (await read("transitions.tsx")).match(/export type TransitionKind = ([^\n]*)/)[1].match(/"(\w+)"/g).map((k) => k.slice(1, -1));
  const drawn = [...base, ...keys(await read("transitions-more.tsx"), "MORE_CUTS"), ...keys(await read("shader-cuts.ts"), "SHADER_CUTS")];
  const { CUT_TRANSITIONS } = await import("../src/graphics.js");
  assert.deepEqual(Object.keys(CUT_TRANSITIONS).sort(), [...new Set(drawn)].sort());
});

test("a pack's palette names known kinds per role", async () => {
  const { readCutPalette } = await import("../src/cut-kinds.js");
  const problems = [];
  assert.deepEqual(readCutPalette({ jump: ["flash", "flash"], turn: ["whip"], accentMax: 1 }, problems), { jump: ["flash"], turn: ["whip"], accent: [], accentMax: 1 });
  assert.deepEqual(problems, []);
  assert.equal(readCutPalette(undefined, problems), null);
  readCutPalette({ jump: ["swoosh"], outro: [], accentMax: 40 }, problems);
  assert.equal(problems.length, 3);
  const { readPack } = await import("../src/packs.js");
  const base = await readPack(new URL("../packs/base", import.meta.url).pathname);
  assert.equal(base.cuts.jump[0], "flash");
  assert.equal(base.cuts.accentMax, 2);
});

test("placed cuts are checked against the palette, the accent limit and repeats", async () => {
  const { cutWarnings } = await import("../src/cut-kinds.js");
  const palette = { jump: ["flash"], turn: ["whip", "dissolve"], accent: ["iris"], accentMax: 1 };
  const join = (a, kind, role) => ({ a, at: a * 10, kind, role });
  assert.deepEqual(cutWarnings([join(0, "flash"), join(2, "whip"), join(4, "iris")], palette), []);
  const warnings = cutWarnings([join(0, "burn"), join(1, "whip", "jump"), join(2, "iris"), join(3, "iris", "accent")], palette);
  assert.match(warnings[0], /burn нет в палитре/);
  assert.match(warnings[1], /whip нет в палитре пакета для jump \(flash\)/);
  assert.ok(warnings.some((w) => /акцентных переходов 2/.test(w)));
  assert.ok(warnings.some((w) => /iris уже стоит/.test(w)));
  // No palette: only the repeat is advice.
  assert.equal(cutWarnings([join(0, "burn"), join(1, "burn")], null).length, 1);
  assert.throws(() => validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "whip", role: "outro" }] }, { duration: 20 }), /role/);
});

test("every join says where it is and what was cut out around it", async () => {
  const { describeJoins } = await import("../src/timeline.js");
  const units = [
    { id: "u1", sourceStart: 1, sourceEnd: 10 }, // spans the first join: a jump cut in one phrase
    { id: "u2", sourceStart: 12, sourceEnd: 13 },
    { id: "u5", sourceStart: 30, sourceEnd: 34 }, // u3 and u4 dropped
  ];
  const segs = [
    { programStart: 0, programEnd: 3, sourceStart: 1, sourceEnd: 4 },
    { programStart: 3, programEnd: 9, sourceStart: 5, sourceEnd: 13 },
    { programStart: 9, programEnd: 13, sourceStart: 30, sourceEnd: 34 },
  ];
  const [first, second] = describeJoins(segs, units);
  assert.deepEqual([first.inside, first.hint, first.removed], ["u1", "jump", 1]);
  assert.deepEqual([second.inside, second.left, second.right, second.dropped, second.hint], [null, "u2", "u5", 2, "turn"]);
});

test("a still inside a transition window shows that transition", async () => {
  const { transitionAt } = await import("../src/graphics.js");
  const joins = [{ kind: "whip", programAt: 4, seconds: 0.4 }, { kind: "iris", programAt: 9, seconds: 1 }];
  assert.equal(transitionAt(joins, 4.1), "whip");
  assert.equal(transitionAt(joins, 4.3), null);
  assert.equal(transitionAt(joins, 8.5), "iris");
});

test("a punch is a cut to a closer framing, not a transition", async () => {
  const { composeScale, cutWarnings, framingAt, punchFraming, punchWarnings, readCutPalette } = await import("../src/cut-kinds.js");
  const graphics = validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "punch" }, { at: 10, kind: "punch", scale: 1.3 }] }, { duration: 20 });
  assert.deepEqual(graphics.cuts.map(({ kind, role, seconds, scale }) => [kind, role, seconds, scale]), [["punch", "jump", 0, undefined], ["punch", "jump", 0, 1.3]]);
  assert.throws(() => validateGraphics({ format: "cutroom-graphics-v1", cuts: [{ at: 5, kind: "punch", scale: 3 }] }, { duration: 20 }), /scale/);

  const four = [...segments, { programStart: 10, programEnd: 12, sourceStart: 18, sourceEnd: 20 }];
  const faces = [{ t: 4.5, box: [0.3, 0.2, 0.2, 0.2] }, { t: 5.5, box: [0.32, 0.2, 0.2, 0.2] }];
  const { joins } = placeCuts([{ ...graphics.cuts[0], at: 5 }, { ...graphics.cuts[1], at: 12 }, { at: 16, kind: "dissolve", seconds: 0.4 }], four);
  const framing = punchFraming(joins, four, faces);
  // Wide, close (punch), wide again (second punch), wide (any other join).
  assert.deepEqual(framing, [{ piece: 1, start: 4, end: 6, scale: 1.2, x: 0.42, y: 0.3 }]);
  assert.deepEqual(framingAt(framing, 5), { scale: 1.2, x: 0.42, y: 0.3 });
  assert.deepEqual(framingAt(framing, 6), { scale: 1, x: 0.5, y: 0.5 });
  // A run of punches alternates and is no repetition.
  assert.deepEqual(cutWarnings(joins.slice(0, 2), null), []);
  assert.ok(readCutPalette({ jump: ["punch", "flash"] }, []).jump.includes("punch"));

  // A punch needs no pieces and no transition window.
  const manifest = { pieces: four.map((s, i) => ({ file: `p${i}.mp4`, programStart: s.programStart, programEnd: s.programEnd, handleBefore: 0.5, handleAfter: 0.5 })) };
  const { video } = piecesVideo(manifest, {}, joins, 30);
  assert.deepEqual(video.transitions.map((t) => t.kind), ["dissolve"]);

  // A shader transition next to a close piece would draw it wide.
  assert.equal(punchWarnings([{ ...joins[0] }, { a: 1, at: 9.9, kind: "burn" }], framing).length, 1);

  // A zoom over a punched-in shot: one scale that maps points the same way.
  const outer = { scale: 1.1, x: 0.6, y: 0.4 }, inner = { scale: 1.2, x: 0.42, y: 0.3 };
  const both = composeScale(outer, inner);
  const apply = (z, p) => z.x + (p - z.x) * z.scale;
  for (const p of [0, 0.25, 1]) assert.ok(Math.abs(apply(both, p) - apply(outer, apply(inner, p))) < 1e-9);
});
