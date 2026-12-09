import assert from "node:assert/strict";
import test from "node:test";
import { gagPauses, hiddenRepeats, isolatedFillers, slips, splitAtPauses, timedWords, untimedSegments, wordCutOverrides, wordCutsMarkdown } from "../src/word-cuts.js";

// A transcript from phrases: [text, [[start, end] for every word of it]]. One phrase is one Whisper segment.
function transcript(...phrases) {
  return {
    segments: phrases.map(([text, times]) => {
      const matches = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
      assert.equal(matches.length, times.length, `«${text}»: ${matches.length} слов, ${times.length} времён`);
      const words = matches.map((m, i) => ({ startChar: m.index, endChar: m.index + m[0].length, start: times[i][0], end: times[i][1] }));
      return { start: times[0][0], end: times.at(-1)[1], text, words };
    }),
  };
}

// Even word times from `start`, `step` seconds a word.
const spread = (count, start, step = 0.3) => Array.from({ length: count }, (_, i) => [start + i * step, start + i * step + step - 0.05]);

test("words carry their text, the punctuation after them and their times", () => {
  const words = timedWords(transcript(["Ну, а вдруг?", [[0, 0.2], [0.3, 0.4], [0.5, 0.9]]]));
  assert.deepEqual(words.map(({ text, after }) => [text, after]), [["Ну", ", "], ["а", " "], ["вдруг", "?"]]);
  assert.deepEqual([words[2].start, words[2].end], [0.5, 0.9]);
});

test("a pause after a question stays a beat long", () => {
  const t = transcript(
    ["А зачем учиться, если можно спросить нейросеть?", spread(7, 0)],
    ["Спросить можно, но придёт ли идея задать вопрос.", spread(8, 4.1)],
  );
  const words = timedWords(t);
  const keeps = splitAtPauses(words, [{ start: 0, end: 7 }]);
  assert.equal(keeps.length, 2);
  const [gag] = gagPauses(words, keeps);
  assert.equal(gag.why, "пауза после вопроса или многоточия");
  assert.ok(Math.abs(gag.start - keeps[0].end) < 0.001);
  assert.equal(gag.kept, 0.8);
  assert.ok(Math.abs(gag.end - (keeps[0].end + 0.8 - 0.18)) < 0.01);
});

test("a plain pause between two statements is cut as before", () => {
  const t = transcript(["Я разложил нейросети на три полки.", spread(6, 0)], ["Начнём с верхней полки и пойдём вниз.", spread(7, 3)]);
  const words = timedWords(t);
  assert.deepEqual(gagPauses(words, splitAtPauses(words, [{ start: 0, end: 6 }])), []);
});

test("a short punchline keeps the pause before it, unless it ends the video or is a command to the camera", () => {
  const setup = ["Я неделю учил нейросеть писать как я.", spread(7, 0)];
  const punch = ["Теперь она ленится.", spread(3, 3.5)];
  const rest = ["А дальше было ещё интереснее.", spread(5, 6)];
  const words = timedWords(transcript(setup, punch, rest));
  const [gag] = gagPauses(words, splitAtPauses(words, [{ start: 0, end: 8 }]));
  assert.equal(gag.why, "пауза перед короткой развязкой");
  assert.equal(gag.after, "Теперь она ленится");

  const last = timedWords(transcript(setup, punch));
  assert.deepEqual(gagPauses(last, splitAtPauses(last, [{ start: 0, end: 6 }])), []);

  const command = timedWords(transcript(setup, ["Давай ещё раз.", spread(3, 3.5)], rest));
  assert.deepEqual(gagPauses(command, splitAtPauses(command, [{ start: 0, end: 8 }])), []);
});

test("a gag pause never brings back a cough the core cut, or speech it could not time", () => {
  const t = transcript(["Угадаешь, что было дальше?", spread(4, 0)], ["Ничего не было, совсем ничего.", spread(5, 3.2)]);
  const words = timedWords(t);
  const keeps = splitAtPauses(words, [{ start: 0, end: 6 }]);
  const cough = { start: keeps[0].end + 0.2, end: keeps[0].end + 0.5 };
  const [gag] = gagPauses(words, keeps, { avoid: [cough] });
  assert.equal(gag.end, Number(cough.start.toFixed(3)));
  assert.deepEqual(gagPauses(words, keeps, { avoid: [{ start: keeps[0].end + 0.05, end: keeps[0].end + 0.4 }] }), []);
  const untimed = { segments: [...t.segments, { start: keeps[0].end + 0.1, end: keeps[0].end + 0.6, text: "э-э ну" }] };
  assert.deepEqual(untimedSegments(untimed), [{ start: keeps[0].end + 0.1, end: keeps[0].end + 0.6 }]);
});

test("a gag needs a plain pause: a cut take between the two phrases is not one", () => {
  const t = transcript(
    ["Знаешь, почему так?", spread(3, 0)],
    ["Потому что потому", spread(3, 1.6)],
    ["Потому что модель угадывает.", spread(4, 3.2)],
  );
  const words = timedWords(t);
  // The plain cut dropped the middle take.
  const keeps = [{ start: 0, end: 0.95 }, { start: 3.1, end: 5 }];
  assert.deepEqual(gagPauses(words, keeps), []);
});

test("a filler alone between two pauses is cut together with part of them", () => {
  const t = transcript(["Это работает.", [[0, 0.4], [0.45, 1.0]]], ["Ну.", [[1.5, 1.7]]], ["Давайте дальше.", [[2.2, 2.6], [2.65, 3.1]]]);
  const silences = [{ start: 1.05, end: 1.48 }, { start: 1.75, end: 2.18 }];
  const [filler] = isolatedFillers(timedWords(t), silences);
  assert.equal(filler.word, "ну");
  assert.deepEqual([filler.start, filler.end], [1.17, 2.06]);
});

test("a filler inside fluent speech, or one pointing at what follows, stays", () => {
  const glued = transcript(["Ну и вот тут ChatGPT попался.", [[1.5, 1.6], [1.6, 1.7], [1.7, 1.9], [1.9, 2.1], [2.1, 2.6], [2.6, 3.0]]]);
  assert.deepEqual(isolatedFillers(timedWords(glued), [{ start: 1.0, end: 1.48 }]), []);
  const pointing = transcript(["Вот", [[1.5, 1.7]]], ["этот файл открой.", [[2.2, 2.4], [2.45, 2.8], [2.85, 3.2]]]);
  assert.deepEqual(isolatedFillers(timedWords(pointing), [{ start: 1.0, end: 1.48 }, { start: 1.75, end: 2.18 }]), []);
  const soft = transcript(["Вот.", [[1.5, 1.7]]], ["Открываем настройки.", [[2.2, 2.7], [2.75, 3.3]]]);
  assert.equal(isolatedFillers(timedWords(soft), [{ start: 1.0, end: 1.48 }, { start: 1.75, end: 2.18 }]).length, 1);
});

test("a run of fillers is one: «ну, как бы» is cut whole", () => {
  const t = transcript(["Ну, как бы", [[1.5, 1.6], [1.65, 1.8], [1.8, 1.9]]], ["Давайте дальше.", [[2.4, 2.8], [2.85, 3.3]]]);
  const [filler] = isolatedFillers(timedWords(t), [{ start: 1.0, end: 1.48 }, { start: 1.95, end: 2.38 }]);
  assert.equal(filler.word, "ну как бы");
  assert.deepEqual([filler.wordStart, filler.wordEnd], [1.5, 1.9]);
});

test("without measured pauses no filler is cut", () => {
  const t = transcript(["Ну.", [[1.5, 1.7]]]);
  assert.deepEqual(isolatedFillers(timedWords(t), null), []);
});

test("a word stretched over a second, or a second of sound without words, is a suspect", () => {
  const t = transcript(["Проверили пятнадцать нейросетей и все", [[0, 0.5], [0.55, 2.1], [2.15, 2.7], [2.75, 2.9], [5.0, 5.3]]]);
  const words = timedWords(t);
  const found = hiddenRepeats(words, { silences: [{ start: 2.95, end: 3.45 }], sounds: [] });
  assert.deepEqual(found.map((s) => s.why), ["слово «пятнадцать» длится 1.6 с", "1.6 с звука без слов между «и» и «все»"]);
  // A quiet gap, or a sound the core already knows, is not.
  assert.equal(hiddenRepeats(words, { silences: [{ start: 2.9, end: 5.0 }] }).length, 1);
  assert.equal(hiddenRepeats(words, { silences: [], sounds: [{ start: 2.9, end: 5.0 }] }).length, 1);
  // Without measured pauses only long words are found.
  assert.equal(hiddenRepeats(words).length, 1);
});

test("slips: apologies, «стоп» and swearing, with the words around them", () => {
  const t = transcript(["Добавьте в инструкции бля и вот в попытке", spread(8, 0)], ["Ой, извините, начну заново.", spread(4, 3)]);
  const found = slips(timedWords(t));
  assert.deepEqual(found.map((s) => s.why), ["мат", "оговорка «ой»", "оговорка «извините»"]);
  assert.match(found[0].around, /инструкции бля и вот/);
});

test("the agent's keep wins over a filler, and either rule can be switched off", () => {
  const t = transcript(["Это работает.", [[0, 0.4], [0.45, 1.0]]], ["Ну.", [[1.5, 1.7]]], ["Давайте дальше?", [[2.2, 2.6], [2.65, 3.1]]], ["Нет.", [[5.0, 5.3]]], ["Хорошо, идём.", [[6.0, 6.4], [6.45, 6.9]]]);
  const silences = [{ start: 1.05, end: 1.48 }, { start: 1.75, end: 2.18 }, { start: 3.15, end: 4.95 }, { start: 5.35, end: 5.95 }];
  const plainKeeps = [{ start: 0, end: 3.2 }, { start: 4.9, end: 7 }];
  const settings = { language: "ru", minimumSilence: 0.7 };
  const all = wordCutOverrides({ transcript: t, plainKeeps, silences, settings });
  assert.deepEqual(all.overrides.map((o) => o.action), ["keep", "remove"]);
  // Gag keeps come first and fillers after; the agent's overrides are placed after both by the caller.
  const kept = wordCutOverrides({ transcript: t, plainKeeps, silences, settings, agentOverrides: [{ action: "keep", start: 1.4, end: 1.8 }] });
  assert.deepEqual(kept.fillers, []);
  const off = wordCutOverrides({ transcript: t, plainKeeps, silences, settings: { ...settings, removeFillers: false, gagPauses: false } });
  assert.deepEqual(off.overrides, []);
  // A filler the plain cut already dropped is left alone.
  assert.deepEqual(wordCutOverrides({ transcript: t, plainKeeps: [{ start: 0, end: 1.2 }, { start: 2.1, end: 7 }], silences, settings }).fillers, []);
});

test("transcript.md names what the rules will do and what the agent should look at", () => {
  const t = transcript(["Это работает.", [[0, 0.4], [0.45, 1.0]]], ["Ну.", [[1.5, 1.7]]], ["Давайте дальше?", [[2.2, 2.6], [2.65, 3.1]]], ["Нет, стоп.", [[5.0, 5.3], [5.35, 5.6]]], ["Хорошо, идём.", [[6.0, 6.4], [6.45, 6.9]]]);
  const silences = [{ start: 1.05, end: 1.48 }, { start: 1.75, end: 2.18 }, { start: 3.15, end: 4.95 }, { start: 5.65, end: 5.95 }];
  const text = wordCutsMarkdown({ transcript: t, silences, sounds: [], settings: { language: "ru", minimumSilence: 0.7 } }).join("\n");
  assert.match(text, /# Слова-паразиты[\s\S]*- 1\.50–1\.70 с: «ну», вырезается 1\.17–2\.06/);
  assert.match(text, /# Паузы-гэги[\s\S]*- 3\.10 с, пауза 1\.9 с → 0\.8 с: пауза после вопроса/);
  assert.match(text, /# Оговорки[\s\S]*оговорка «стоп»/);
  const old = wordCutsMarkdown({ transcript: t, silences: null, settings: { language: "ru", minimumSilence: 0.7, gagPauses: false } }).join("\n");
  assert.match(old, /до того, как Cutroom научился их искать/);
  assert.match(old, /Автор выключил паузы-гэги/);
});

test("through the core's plan: a filler is cut, and the agent's keep placed after it brings it back", async () => {
  const { buildPlan } = await import("@openroughcut/core");
  const t = transcript(["Это работает.", [[0, 0.4], [0.45, 1.0]]], ["Ну.", [[1.5, 1.7]]], ["Давайте дальше.", [[2.2, 2.6], [2.65, 3.1]]]);
  const analysis = { media: { frameRate: { numerator: 30, denominator: 1 }, duration: 4 }, settings: { keepPause: 0.18 }, automaticRemovals: [], transcript: t, textCandidates: [] };
  const silences = [{ start: 1.05, end: 1.48 }, { start: 1.75, end: 2.18 }];
  const settings = { language: "ru", minimumSilence: 0.7 };
  const plainKeeps = [{ start: 0, end: 4 }];
  const { overrides } = wordCutOverrides({ transcript: t, plainKeeps, silences, settings });
  const removed = (plan) => plan.removals.map(({ startFrame, endFrame }) => [startFrame / 30, endFrame / 30].map((x) => Number(x.toFixed(2))));
  assert.deepEqual(removed(buildPlan(analysis, overrides)), [[1.17, 2.07]]);
  assert.deepEqual(removed(buildPlan(analysis, [...overrides, { action: "keep", start: 1.4, end: 1.8 }])).length, 2);
});
