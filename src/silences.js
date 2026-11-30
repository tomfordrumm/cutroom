// Pauses of one recording, measured once next to its analysis and reused by
// every `cutroom cut`.
//
// The core finds pauses with `silencedetect` at a fixed level (-35 dB). In a
// recording made outdoors, in a car or over a fan the noise itself is louder
// than that: nothing counts as a pause and nothing is cut. So:
//
//   1. The noise floor is the lowest level at which the recording is quiet
//      for half a second in at least three separate places, at least 10 dB under
//      speech (digital silence does not count). One quiet stretch may be a
//      soft phrase; background noise comes back in every pause. That level
//      must also be within 4 dB of the quietest half second inside the
//      recording, or it is quiet speech above a single real pause. Without
//      such a floor, or when it is clearly below the fixed threshold, the
//      fixed threshold stays and nothing else changes.
//   2. Otherwise a second pass uses a threshold a few dB above the noise and
//      well under speech. Its pauses are only candidates: Whisper still hears
//      exactly what it heard at the fixed threshold, so nothing is lost before
//      it transcribes, and its words are taken out of the candidates.
//   3. Whisper's words are taken out of those pauses. When the sound still
//      leaves most word gaps uncut, the gaps are added too, but only where the
//      audio is actually quiet: in heavy noise Whisper's word timings drift by
//      seconds.
//
//   <analysis>/silences.json   { method, thresholdDb, floorDb, speechDb, ranges }
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { detectSilences } from "@openroughcut/core/media.js";
import { NON_VERBAL_SILENCE_SECONDS } from "@openroughcut/core/nonverbal.js";
import { MAX_TRANSCRIPTION_PAUSE_SECONDS } from "@openroughcut/core/segments.js";
import { savedWordTiming } from "@openroughcut/core/word-timing.js";

export const SILENCES_FORMAT = "cutroom-silences-v1";

const WINDOW_SECONDS = 0.1;
/** A quiet stretch is at least this many windows. */
const FLOOR_STRETCH_WINDOWS = 5;
/** Separate quiet stretches needed before a level counts as the background. */
const FLOOR_STRETCHES = 3;
/** The background must sit at least this far under speech. */
const MIN_CONTRAST_DB = 10;
const FLOOR_STEP_DB = 0.5;
/** The background may sit at most this far over the quietest stretch inside the recording. */
const FLOOR_SPREAD_DB = 4;
/** Below this the audio is digital silence (padding, a muted start), not the room. */
const DIGITAL_SILENCE_DB = -90;
/** Quiet that sits this far under the fixed threshold is a real pause: keep the fixed one. */
const FIXED_MARGIN_DB = 6;
/** Word timings are approximate: never cut closer than this to a word. */
const WORD_MARGIN_SECONDS = 0.08;
/** Pieces of one pause split by single loud samples. */
const MERGE_GAP_SECONDS = 0.1;

const round = (value, digits = 2) => Number(value.toFixed(digits));

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[index];
}

/**
 * Peak level in dB of every 100 ms of the audio (what `silencedetect` compares
 * with), and each window's start on the source clock: audio can start later
 * than the video or jump.
 * @returns { levels: number[], times: number[] }
 */
export async function measureLevels(sourcePath, media, { signal, ffmpegCommand = "ffmpeg" } = {}) {
  const samples = Math.max(1, Math.round((media?.audioRate || 48000) * WINDOW_SECONDS));
  const { stdout } = await promisify(execFile)(ffmpegCommand, [
    "-hide_banner", "-nostats", "-i", sourcePath, "-map", "0:a:0",
    "-af", `asetnsamples=n=${samples}:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level,ametadata=mode=print:key=lavfi.astats.Overall.Peak_level:file=-`,
    "-f", "null", "-",
  ], { signal, maxBuffer: 256 * 1024 * 1024 });
  const levels = [];
  const times = [];
  for (const match of stdout.matchAll(/pts_time:(-?[0-9.]+)\s+lavfi\.astats\.Overall\.Peak_level=(-?[0-9.]+|-inf|inf)/g)) {
    const value = Number(match[2]);
    times.push(Number(match[1]));
    levels.push(Number.isFinite(value) ? value : -120);
  }
  return { levels, times };
}

/** Separate runs of at least FLOOR_STRETCH_WINDOWS windows no louder than `ceiling`; `inner`: not touching the ends. */
function quietStretches(levels, ceiling, { inner = false } = {}) {
  let count = 0, run = 0;
  levels.forEach((level, i) => {
    if (level >= DIGITAL_SILENCE_DB && level <= ceiling) { run++; if (i < levels.length - 1) return; i++; }
    const started = i - run;
    if (run >= FLOOR_STRETCH_WINDOWS && !(inner && (started === 0 || i === levels.length))) count++;
    run = 0;
  });
  return count;
}

/**
 * The lowest ceiling under which the recording is quiet for half a second
 * somewhere with louder audio on both sides: a muted lead-in or tail does not
 * count. Digital silence excluded.
 */
export function quietestStretch(levels) {
  const audible = levels.filter((l) => l >= DIGITAL_SILENCE_DB);
  if (!audible.length) return null;
  const top = Math.max(...audible);
  for (let ceiling = Math.min(...audible); ceiling <= top; ceiling += FLOOR_STEP_DB) {
    if (quietStretches(levels, ceiling, { inner: true }) > 0) return round(ceiling, 1);
  }
  return null;
}

/**
 * The background level: the lowest ceiling under which the recording is quiet
 * for half a second in at least three separate places, no higher than `highest`.
 * Null when there is none: a recording without pauses, or one quiet phrase.
 */
export function noiseFloor(levels, highest = Infinity) {
  const audible = levels.filter((l) => l >= DIGITAL_SILENCE_DB);
  if (!audible.length) return null;
  const top = Math.min(highest, Math.max(...audible));
  for (let ceiling = Math.min(...audible); ceiling <= top; ceiling += FLOOR_STEP_DB) {
    if (quietStretches(levels, ceiling) >= FLOOR_STRETCHES) return round(ceiling, 1);
  }
  return null;
}

/**
 * The threshold for the second `silencedetect` pass.
 * @returns { method: "fixed"|"adaptive", thresholdDb, floorDb, speechDb }
 */
export function chooseThreshold(levels, fixedDb = -35) {
  const sorted = levels.filter((l) => l >= DIGITAL_SILENCE_DB).sort((a, b) => a - b);
  const speech = percentile(sorted, 0.9);
  const floor = speech === null ? null : noiseFloor(levels, speech - MIN_CONTRAST_DB);
  const quietest = quietestStretch(levels);
  const base = { floorDb: floor, speechDb: speech === null ? null : round(speech, 1) };
  const uncertain = floor === null || (quietest !== null && floor - quietest > FLOOR_SPREAD_DB);
  if (uncertain || floor <= fixedDb - FIXED_MARGIN_DB) return { method: "fixed", thresholdDb: fixedDb, ...base };
  // Above the noise's own peaks, well under speech; with little room between
  // them, the middle of it (never under the noise, or nothing is quiet).
  const contrast = speech - floor;
  const above = Math.min(10, Math.max(4, contrast * 0.3));
  const target = floor + above <= speech - 8 ? floor + above : Math.max(speech - 8, floor + contrast / 2);
  return { method: "adaptive", thresholdDb: Math.max(Math.round(Math.min(target, -3)), fixedDb), ...base };
}

/** The shortest pause any analysis step asks for: one `silencedetect` pass serves them all. */
export function shortestSilence(settings) {
  return Math.min(Number(settings.minimumSilence), MAX_TRANSCRIPTION_PAUSE_SECONDS, NON_VERBAL_SILENCE_SECONDS);
}

/** A `detectSilences` for the core that answers from stored ranges instead of reading the audio again. */
export function storedSilences(ranges) {
  return async (_input, { minimumSilence }) => ranges
    .filter((range) => range.end - range.start >= Number(minimumSilence) - 1e-6)
    .map(({ start, end }) => ({ start, end }));
}

/** Every timed word of the transcript, in order. A segment without word timing counts as speech whole. */
export function transcriptWords(transcript) {
  return (transcript?.segments ?? [])
    .flatMap((segment) => {
      const words = savedWordTiming(segment).map(({ start, end }) => ({ start, end }));
      return words.length || !segment.text?.trim() ? words : [{ start: segment.start, end: segment.end }];
    })
    .sort((a, b) => a.start - b.start);
}

/** Gaps between words (and before the first, after the last) at least `minimum` long, kept clear of the words. */
export function wordGaps(words, duration, minimum) {
  const gaps = [];
  const add = (start, end) => {
    const from = start === 0 ? 0 : start + WORD_MARGIN_SECONDS;
    const to = end === duration ? duration : end - WORD_MARGIN_SECONDS;
    if (to - from >= minimum) gaps.push({ start: round(from, 3), end: round(to, 3) });
  };
  let cursor = 0;
  for (const word of words) {
    if (word.start > cursor) add(cursor, word.start);
    cursor = Math.max(cursor, word.end);
  }
  if (words.length && duration > cursor) add(cursor, duration);
  return gaps;
}

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** Sorted, overlapping or nearly touching ranges joined. */
export function mergeRanges(ranges, gap = 0) {
  const merged = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && range.start <= last.end + gap) last.end = Math.max(last.end, range.end);
    else merged.push({ start: range.start, end: range.end });
  }
  return merged;
}

/**
 * Runs of 100 ms windows no louder than `limit` dB, on the source clock
 * (`times`: each window's start). A jump in the timestamps ends a run.
 */
export function quietRuns(levels, limit, times = null) {
  const runs = [];
  levels.forEach((level, i) => {
    if (level > limit) return;
    const at = times ? times[i] : i * WINDOW_SECONDS;
    const start = round(at, 3), end = round(at + WINDOW_SECONDS, 3);
    const last = runs.at(-1);
    if (last && Math.abs(last.end - start) < 0.002) last.end = end;
    else runs.push({ start, end });
  });
  return runs;
}

function intersect(ranges, others) {
  const out = [];
  for (const a of ranges) for (const b of others) {
    const start = Math.max(a.start, b.start), end = Math.min(a.end, b.end);
    if (end > start) out.push({ start: round(start, 3), end: round(end, 3) });
  }
  return out;
}

/** `ranges` with every word (and a margin around it) taken out. */
function withoutWords(ranges, words, minimum) {
  let pieces = ranges.map(({ start, end }) => ({ start, end }));
  for (const word of words) {
    const from = word.start - WORD_MARGIN_SECONDS, to = word.end + WORD_MARGIN_SECONDS;
    pieces = pieces.flatMap((r) => (to <= r.start || from >= r.end ? [r] : [
      ...(from > r.start ? [{ start: r.start, end: round(from, 3) }] : []),
      ...(to < r.end ? [{ start: round(to, 3), end: r.end }] : []),
    ]));
  }
  return pieces.filter((r) => r.end - r.start >= minimum);
}

/**
 * The pauses the cut uses. Fixed: what `silencedetect` found at the fixed
 * threshold, untouched. Adaptive: the second pass without Whisper's words,
 * plus quiet word gaps when the sound missed most of them.
 * @returns the silences.json document
 */
export function settleSilences(choice, { fixed, adaptive }, { transcript, duration, minimumSilence, shortest, levels = null, times = null }) {
  const document = (method, ranges, extra = {}) => ({
    format: SILENCES_FORMAT,
    method,
    thresholdDb: choice.thresholdDb,
    floorDb: choice.floorDb,
    speechDb: choice.speechDb,
    shortestSeconds: shortest,
    ranges,
    ...extra,
  });
  if (choice.method === "fixed") return document("fixed", fixed);
  const words = transcriptWords(transcript);
  const sound = withoutWords(mergeRanges(adaptive, MERGE_GAP_SECONDS), words, shortest);
  if (words.length < 3) return document("adaptive", sound);
  const gaps = wordGaps(words, duration, minimumSilence);
  const gapSeconds = gaps.reduce((sum, g) => sum + g.end - g.start, 0);
  const long = sound.filter((r) => r.end - r.start >= minimumSilence);
  const covered = gaps.reduce((sum, g) => sum + long.reduce((s, r) => s + overlap(g, r), 0), 0);
  const stats = { wordGapSeconds: round(gapSeconds), coveredSeconds: round(covered) };
  if (gapSeconds < 1 || covered >= gapSeconds * 0.5 || !levels?.length) return document("adaptive", sound, stats);
  // Quiet means at most a little over the threshold, never halfway to speech.
  const quiet = quietRuns(levels, Math.min((choice.floorDb + choice.speechDb) / 2, choice.thresholdDb + 3), times);
  const added = intersect(wordGaps(words, duration, shortest), quiet).filter((r) => r.end - r.start >= shortest);
  return document("words", mergeRanges([...sound, ...added]), stats);
}

/**
 * Levels, the threshold, and the pauses at the fixed threshold (what Whisper's
 * regions are split by, as before) and at the adaptive one (the cut's
 * candidates). A quiet recording needs one `silencedetect` pass for both.
 */
export async function measureSilences(sourcePath, media, settings, { signal } = {}) {
  const { levels, times } = await measureLevels(sourcePath, media, { signal });
  const choice = chooseThreshold(levels, settings.thresholdDb);
  const shortest = shortestSilence(settings);
  const found = new Map();
  const detect = async (thresholdDb) => {
    if (!found.has(thresholdDb)) found.set(thresholdDb, await detectSilences(sourcePath, { thresholdDb, minimumSilence: shortest }, { signal }));
    return found.get(thresholdDb);
  };
  const fixed = await detect(settings.thresholdDb);
  return { choice, fixed, adaptive: await detect(choice.thresholdDb), shortest, levels, times };
}

/** The "Паузы" part of transcript.md: the agent must know pauses are already handled. */
export function silencesMarkdown(silences, settings) {
  const dontSearch = "Не ищи паузы и не распознавай речь заново: лишнюю паузу убери, а нужную верни через `overrides.json`.";
  // An analysis made before silences.json: the fixed threshold, read from the audio on every cut.
  if (!silences) return ["# Паузы", "", `Паузы найдены по звуку, порог ${settings.thresholdDb} dB. \`cutroom cut\` вырезает их сам.`, dontSearch, ""];
  const long = silences.ranges.filter((r) => r.end - r.start >= settings.minimumSilence);
  const total = long.reduce((sum, r) => sum + r.end - r.start, 0);
  const how = {
    fixed: `найдены по звуку, порог ${silences.thresholdDb} dB`,
    adaptive: `найдены по звуку с порогом под шум записи: ${silences.thresholdDb} dB (шум ${silences.floorDb} dB, речь ${silences.speechDb} dB), слова расшифровки из них исключены`,
    words: `найдены по звуку с порогом под шум записи (${silences.thresholdDb} dB, шум ${silences.floorDb} dB, речь ${silences.speechDb} dB) и дополнены тихими промежутками между словами расшифровки`,
  }[silences.method];
  return [
    "# Паузы",
    "",
    `Паузы ${how}. Длиннее ${settings.minimumSilence} с: ${long.length}, всего ${total.toFixed(1)} с. \`cutroom cut\` вырезает их сам и оставляет по ${(settings.keepPause / 2).toFixed(2)} с у слов.`,
    dontSearch,
    "",
  ];
}
