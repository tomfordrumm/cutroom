// Word-level rules on top of the core's pause and take detection.
//
//   - A gag pause stays longer: a pause after a question, a trailing "…" or a
//     colon, or one before a short punchline, is not shrunk to `keepPause`.
//     Cutting every pause kills the joke.
//   - A filler word ("ну", "типа", "короче") is cut when it stands alone
//     between two measured pauses. One inside fluent speech never is: the cut
//     would land in the middle of a phrase.
//   - Places where Whisper may have hidden a repeat (one word stretched over a
//     second, a second of sound with no words) and slips ("извините", "стоп",
//     swearing) are only reported: a new take or talk to the camera is often
//     next to them, and only the agent can tell.
//
// The first two become overrides placed before the agent's own, so its keep
// or remove wins (the core applies later overrides over earlier ones).
import { savedWordTiming } from "@openroughcut/core/word-timing.js";

/** Rules a version is built with, frozen in its context.json. Versions made before have none. */
export const WORD_CUTS_VERSION = 1;

/** A gap longer than this is a scene of its own, not a pause in a joke. */
const GAG_MAX_GAP = 3;
/** How long a gag pause may stay: a beat, not a stop. */
const GAG_KEEP = 0.8;
/** A punchline is at most this many words and is followed by a pause. */
const PUNCH_WORDS = 5;
const PUNCH_PAUSE_AFTER = 0.5;
/** A gag pause is worth keeping only when it gains this much over the plain cut. */
const GAG_MIN_GAIN = 0.15;

/** How far Whisper's word edge may sit from the measured pause around it. */
const EDGE_SLACK = 0.15;
/** The sound between the two pauses around a filler: longer is more than one word. */
const FILLER_MAX_SOUND = 1.0;
/** Pause left on each side of a removed filler. */
const FILLER_HANDLE = 0.12;

/** A word this long, or a gap with sound this long, may hide a repeat. */
const SUSPECT_SECONDS = 1.0;

const SENT_END = /[.?!…]["»)]*$/u;
// Commands to the camera are never a punchline: they are cut with the take before them.
const RETAKE_MARKS = ["давай еще раз", "давайте еще раз", "еще раз", "еще дубль", "заново", "переснимаем", "стоп", "погнали", "one more time", "let me redo", "take two"];
const GAG_LEAD = /(\?|…|\.\.\.|:|—|–)["»)]*$/u;

// Hard fillers carry no meaning when they stand alone between pauses. Soft
// ones may point at what follows ("вот этот", "so this one"): cut only when
// the next word does not.
const FILLERS = {
  ru: { hard: ["ну", "типа", "короче", "эм", "эмм", "ээ", "эээ", "мм", "ммм", "как бы", "это самое"], soft: ["вот", "значит", "слушай", "прям", "в общем"] },
  en: { hard: ["um", "uh", "erm", "hmm", "you know", "i mean", "sort of", "kind of"], soft: ["so", "like", "basically", "actually", "literally", "right", "okay"] },
};
const POINTED = new Set("эти этот эта это эту вам тебе нам так такой такая такие здесь тут он она они его ее их там сюда туда как что где когда кто this that these those here there what how".split(" "));

const SLIP_WORDS = new Set(["извините", "извиняюсь", "извини", "сорри", "простите", "стоп", "блин", "черт", "боже", "sorry", "oops"]);
const SWEAR = /^(бля|еб|ёб|хуй|хуе|пизд|сук[аи]|нахуй|нахер|fuck|shit)/iu;
const NOT_SPEECH = /^(?:[мэы]+|э+м+|[ау]{2,}|h+m+|m+|u+h+|u+m+)$/iu;

const round = (value) => Number(value.toFixed(3));

/** Lower case, ё → е, only letters, digits and inner hyphens. */
export function norm(text) {
  return String(text).toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}-]/gu, "").replace(/^-+|-+$/g, "");
}

/**
 * Every timed word of the transcript in order: its text, the punctuation and
 * spaces after it inside its segment (`after`), and its times. Segments
 * without word timing have no words here: no rule touches them.
 */
export function timedWords(transcript) {
  const words = [];
  for (const segment of transcript?.segments ?? []) {
    const timed = savedWordTiming(segment);
    timed.forEach((word, i) => {
      const next = timed[i + 1];
      words.push({
        text: segment.text.slice(word.startChar, word.endChar),
        after: segment.text.slice(word.endChar, next ? next.startChar : undefined),
        start: word.start,
        end: word.end,
      });
    });
  }
  return words.sort((a, b) => a.start - b.start);
}

const mid = (range) => (range.start + range.end) / 2;
const inside = (t, ranges) => ranges.some((r) => r.start <= t && t < r.end);
const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const lastText = (word) => `${word.text}${word.after}`.trimEnd();

/**
 * Pauses kept longer for a joke, given the kept pieces of the plain cut.
 *
 * @param words     timedWords(...)
 * @param keeps     kept pieces of the plan built without these rules, source seconds, in order
 * @param options.avoid  what a gag pause never brings back: sounds without words the core cut,
 *                       speech without word timing (it may be a cut take)
 * @returns [{ start, end, at, gap, kept, why, before, after }]: keep [start, end] to make the pause `kept` long
 */
export function gagPauses(words, keeps, { avoid = [], minimumSilence = 0.7 } = {}) {
  const pieceOf = (word) => keeps.findIndex((k) => k.start <= mid(word) && mid(word) < k.end);
  const kept = words.map((word, index) => ({ word, index, piece: pieceOf(word) })).filter((k) => k.piece >= 0);
  // A phrase ends where the speaker paused or the plain cut cut.
  const breaks = kept.map((k, i) => {
    const next = kept[i + 1];
    return !next || next.piece !== k.piece || next.word.start - k.word.end >= minimumSilence;
  });
  const phraseBefore = (i) => {
    let from = i;
    while (from > 0 && !breaks[from - 1]) from--;
    return kept.slice(from, i + 1).map((k) => k.word);
  };
  const phraseAfter = (i) => {
    let to = i;
    while (to < kept.length - 1 && !breaks[to]) to++;
    return { words: kept.slice(i, to + 1).map((k) => k.word), next: kept[to + 1]?.word ?? null };
  };
  const gags = [];
  for (let i = 0; i < kept.length - 1; i++) {
    const a = kept[i], b = kept[i + 1];
    // Only a plain pause between two neighbouring kept pieces: nothing else was said there.
    if (b.piece !== a.piece + 1 || b.index !== a.index + 1) continue;
    const gap = b.word.start - a.word.end;
    if (gap <= 0 || gap > GAG_MAX_GAP) continue;
    const before = phraseBefore(i);
    const after = phraseAfter(i + 1);
    const tail = after.words.at(-1);
    const pauseAfter = after.next ? after.next.start - tail.end : Infinity;
    const lead = GAG_LEAD.test(lastText(a.word));
    const afterText = after.words.map((w) => norm(w.text)).join(" ");
    // The last phrase of the video is its call to action, not a punchline.
    const punch = after.next !== null && after.words.length <= PUNCH_WORDS && SENT_END.test(lastText(tail)) && pauseAfter >= PUNCH_PAUSE_AFTER
      && !RETAKE_MARKS.some((mark) => afterText.includes(mark));
    if (!lead && !punch) continue;
    const left = keeps[a.piece], right = keeps[b.piece];
    const current = Math.max(0, left.end - a.word.end) + Math.max(0, b.word.start - right.start);
    const want = Math.min(gap, GAG_KEEP);
    let end = Math.min(left.end + (want - current), right.start);
    // Never bring back a cough the core cut, or speech it could not time.
    for (const range of avoid) if (range.end > left.end && range.start < end) end = Math.min(end, range.start);
    if (end - left.end < GAG_MIN_GAIN) continue;
    gags.push({
      start: round(left.end),
      end: round(end),
      at: round(a.word.end),
      gap: round(gap),
      kept: round(current + end - left.end),
      why: lead ? "пауза после вопроса или многоточия" : "пауза перед короткой развязкой",
      before: before.map((w) => w.text).join(" ").slice(-60),
      after: after.words.map((w) => w.text).join(" ").slice(0, 60),
    });
  }
  return gags;
}

function fillerAt(words, i, language) {
  const lists = FILLERS[language] ?? FILLERS.ru;
  for (const kind of ["hard", "soft"]) {
    for (const filler of lists[kind]) {
      const parts = filler.split(" ");
      if (i + parts.length > words.length || !parts.every((part, k) => norm(words[i + k].text) === part)) continue;
      const next = words[i + parts.length];
      if (kind === "soft" && next && POINTED.has(norm(next.text))) return null;
      return { filler, count: parts.length };
    }
  }
  return null;
}

/**
 * Filler words that stand alone between two measured pauses.
 *
 * @param words     timedWords(...)
 * @param silences  measured pauses (silences.json → ranges), the shortest ones included
 * @returns [{ start, end, word, wordStart, wordEnd }]: remove [start, end]; it reaches into both pauses
 */
export function isolatedFillers(words, silences, { language = "ru" } = {}) {
  if (!silences?.length) return [];
  const quiet = [...silences].sort((a, b) => a.start - b.start);
  const cuts = [];
  for (let i = 0; i < words.length; i++) {
    const hit = fillerAt(words, i, language.slice(0, 2));
    if (!hit) continue;
    // "Ну, как бы" is one filler: the pause comes after the whole run.
    let count = hit.count;
    const names = [hit.filler];
    for (let more; i + count < words.length && words[i + count].start - words[i + count - 1].end < EDGE_SLACK && (more = fillerAt(words, i + count, language.slice(0, 2)));) {
      names.push(more.filler);
      count += more.count;
    }
    const first = words[i], last = words[i + count - 1];
    const before = quiet.findLast((s) => s.end <= first.end && s.end >= first.start - EDGE_SLACK);
    const after = quiet.find((s) => s.start >= last.start && s.start <= last.end + EDGE_SLACK);
    if (!before || !after || after.start <= before.end || after.start - before.end > FILLER_MAX_SOUND) continue;
    // Nothing else was said between the two pauses, and Whisper puts no word inside them.
    const span = { start: before.start, end: after.end };
    const others = words.filter((w, k) => (k < i || k >= i + count) && overlap(w, span) > 0.02);
    if (others.length || inside(mid(first), quiet) || inside(mid(last), quiet)) continue;
    cuts.push({
      start: round(before.start + Math.min(FILLER_HANDLE, (before.end - before.start) / 2)),
      end: round(after.end - Math.min(FILLER_HANDLE, (after.end - after.start) / 2)),
      word: names.join(" "),
      wordStart: round(first.start),
      wordEnd: round(last.end),
    });
    i += count - 1;
  }
  return cuts;
}

/**
 * Places where Whisper may have hidden a repeated phrase or a fumbled word.
 * A word over a second long that is not silence; a second or more between
 * words that the sound says is not quiet (needs measured pauses) and is not
 * a sound without words the core already knows.
 */
export function hiddenRepeats(words, { silences = null, sounds = [] } = {}) {
  const quiet = silences ?? [];
  const found = [];
  words.forEach((word, i) => {
    const length = word.end - word.start;
    if (length > SUSPECT_SECONDS && !NOT_SPEECH.test(norm(word.text)) && !inside(mid(word), quiet)) {
      found.push({ start: round(word.start), end: round(word.end), why: `слово «${word.text}» длится ${length.toFixed(1)} с` });
    }
    const next = words[i + 1];
    if (!silences || !next) return;
    const gap = { start: word.end, end: next.start };
    const seconds = gap.end - gap.start;
    if (seconds <= SUSPECT_SECONDS) return;
    const silent = quiet.reduce((sum, s) => sum + overlap(s, gap), 0);
    const known = sounds.reduce((sum, s) => sum + overlap(s, gap), 0);
    if (seconds - silent - known > SUSPECT_SECONDS) {
      found.push({ start: round(gap.start), end: round(gap.end), why: `${(seconds - silent - known).toFixed(1)} с звука без слов между «${word.text}» и «${next.text}»` });
    }
  });
  return found;
}

/** Apologies, "стоп", swearing: a retake or talk to the camera is usually next to them. */
export function slips(words) {
  const found = [];
  words.forEach((word, i) => {
    const n = norm(word.text);
    let why = null;
    if (SLIP_WORDS.has(n)) why = `оговорка «${n}»`;
    else if (n === "ой" && i + 1 < words.length) why = "оговорка «ой»";
    else if (SWEAR.test(n)) why = "мат";
    if (!why) return;
    const around = words.slice(Math.max(0, i - 8), i + 8).map((w) => w.text).join(" ");
    found.push({ start: round(word.start), end: round(word.end), why, around: around.slice(0, 160) });
  });
  return found;
}

/** Segments Whisper did not time word by word: no rule can see inside them. */
export function untimedSegments(transcript) {
  return (transcript?.segments ?? [])
    .filter((segment) => segment.text?.trim() && !savedWordTiming(segment).length)
    .map(({ start, end }) => ({ start, end }));
}

/**
 * The overrides these rules add to a version's cut, before the agent's own.
 * `plainKeeps`: kept pieces (source seconds) of the plan built with the
 * agent's overrides only. `sounds`: sounds without words the core cut.
 */
export function wordCutOverrides({ transcript, plainKeeps, silences, sounds = [], settings, agentOverrides = [] }) {
  const words = timedWords(transcript);
  const agentKeeps = agentOverrides.filter((o) => o.action === "keep");
  const fillers = settings.removeFillers === false ? [] : isolatedFillers(words, silences, { language: settings.language })
    // A filler the plain cut already dropped, or one the agent kept, is left alone.
    .filter((f) => plainKeeps.some((k) => k.start <= f.wordStart && f.wordEnd <= k.end))
    .filter((f) => !agentKeeps.some((k) => overlap(k, { start: f.wordStart, end: f.wordEnd }) > 0));
  const gags = settings.gagPauses === false ? [] : gagPauses(words, plainKeeps, { avoid: [...sounds, ...untimedSegments(transcript)], minimumSilence: settings.minimumSilence });
  return {
    fillers,
    gags,
    overrides: [
      ...gags.map(({ start, end, why }) => ({ action: "keep", start, end, reason: `автоматически: ${why}` })),
      ...fillers.map(({ start, end, word }) => ({ action: "remove", start, end, reason: `автоматически: слово-паразит «${word}»` })),
    ],
  };
}

const sec = (t) => t.toFixed(2);

/** The transcript.md parts about these rules, before the agent decides anything. */
export function wordCutsMarkdown({ transcript, silences, sounds = [], settings }) {
  const words = timedWords(transcript);
  const cutSounds = sounds.filter((sound) => sound.applied);
  const lines = [];
  const fillers = settings.removeFillers === false ? [] : isolatedFillers(words, silences, { language: settings.language });
  lines.push("# Слова-паразиты", "");
  if (settings.removeFillers === false) lines.push("Автор выключил вырезание слов-паразитов.");
  else if (!silences) lines.push("Запись разобрана до того, как Cutroom научился их искать: слова-паразиты не вырезаются сами.");
  else {
    lines.push("Паразит, который стоит отдельно между двумя паузами, `cutroom cut` вырезает сам вместе с частью пауз вокруг. Внутри живой фразы их не трогает. Если слово здесь нужно, верни его через `overrides.json` (action keep на его время).", "");
    if (!fillers.length) lines.push("Отдельно стоящих паразитов нет.");
    for (const f of fillers) lines.push(`- ${sec(f.wordStart)}–${sec(f.wordEnd)} с: «${f.word}», вырезается ${sec(f.start)}–${sec(f.end)}`);
  }
  // Gags depend on what stays: they are recomputed on the cut; here, every pause that would qualify.
  const all = words.length ? [{ start: words[0].start - 1, end: words.at(-1).end + 1 }] : [];
  const pieces = splitAtPauses(words, all, settings.minimumSilence);
  const gags = settings.gagPauses === false ? [] : gagPauses(words, pieces, { avoid: [...cutSounds, ...untimedSegments(transcript)], minimumSilence: settings.minimumSilence });
  lines.push("", "# Паузы-гэги", "");
  if (settings.gagPauses === false) lines.push("Автор выключил паузы-гэги: все паузы укорачиваются одинаково.");
  else {
    lines.push(`Пауза после вопроса, многоточия или двоеточия и пауза перед короткой развязкой (до ${PUNCH_WORDS} слов, после неё снова пауза) остаются длиннее, до ${GAG_KEEP} с: если вырезать каждую паузу, шутка и интрига пропадают. \`cutroom cut\` пересчитывает их по тому, что осталось в монтаже. Лишнюю убери через \`overrides.json\` (action remove на её время).`, "");
    if (!gags.length) lines.push("Таких пауз нет.");
    for (const g of gags) lines.push(`- ${sec(g.at)} с, пауза ${g.gap.toFixed(1)} с → ${g.kept.toFixed(1)} с: ${g.why}; «…${g.before}» → «${g.after}…»`);
  }
  const suspects = hiddenRepeats(words, { silences, sounds });
  lines.push("", "# Подозрительные места", "");
  lines.push("Здесь Whisper мог спрятать повтор, поиск слова или оговорку: слово растянуто дольше секунды или звук идёт без слов. Ничего не вырезано. Сверь с текстом рядом; если похоже на заход заново, реши так же, как с дублями. Не уверен — оставь и напиши в `reply.md`.", "");
  if (!suspects.length) lines.push("Таких мест нет.");
  for (const s of suspects) lines.push(`- ${sec(s.start)}–${sec(s.end)} с: ${s.why}`);
  const found = slips(words);
  lines.push("", "# Оговорки", "");
  lines.push("Извинения, «стоп», «блин», мат. Сами не вырезаются: рядом обычно заход заново или реплика в сторону, их и убирай. Мат, который автор сказал для ролика, оставь.", "");
  if (!found.length) lines.push("Оговорок нет.");
  for (const s of found) lines.push(`- ${sec(s.start)} с: ${s.why}; «${s.around}»`);
  return [...lines, ""];
}

/** Pieces of `ranges` split at every gap between words of at least `minimumSilence`: the plain pause cut. */
export function splitAtPauses(words, ranges, minimumSilence = 0.7) {
  const cuts = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const gap = { start: words[i].end, end: words[i + 1].start };
    if (gap.end - gap.start >= minimumSilence) cuts.push({ start: gap.start + 0.09, end: gap.end - 0.09 });
  }
  const pieces = [];
  for (const range of ranges) {
    let cursor = range.start;
    for (const cut of cuts) {
      if (cut.end <= cursor || cut.start >= range.end) continue;
      if (cut.start > cursor) pieces.push({ start: cursor, end: cut.start });
      cursor = Math.max(cursor, cut.end);
    }
    if (range.end > cursor) pieces.push({ start: cursor, end: range.end });
  }
  return pieces;
}
