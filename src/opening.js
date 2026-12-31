// Three paper edits of the same retained speech. No media or model calls.
// A board describes staging, never new copy to put on screen.
import { programRangeToSource, sourceRangeToProgram, sourceToProgram } from "./timeline.js";

const concepts = [
  { id: "author", title: "Живой план", frame: "author" },
  { id: "detail", title: "Одна деталь", frame: "graphic", devices: ["thing", "example", "number", "metaphor", "text"] },
  { id: "contrast", title: "Смена состояния", frame: "graphic", devices: ["contrast", "process"] },
];
const round = seconds => Math.round(seconds * 1000) / 1000;
const clean = value => String(value ?? "").replace(/\s+/gu, " ").trim();
const short = value => {
  const text = clean(value);
  return text.length > 86 ? text.slice(0, 85) + "…" : text;
};
const normalized = value => clean(value).toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const ids = { автор:"author", деталь:"detail", контраст:"contrast", авто:null, auto:null };

// Only author input can express a preference. A quoted word in the transcript,
// a reference or a late time-coded comment is never a command.
function intent(request, end) {
  const sources = [request.brief, ...(request.comments ?? [])
    .filter(c => !c.at || c.at.programSeconds < end).map(c => c.body)];
  let preferred = null, liveOnly = false, noHost = false;
  for (const raw of sources) {
    const text = String(raw ?? "").toLowerCase().replaceAll("ё", "е");
    for (const [, id] of text.matchAll(/(?:^|\n)\s*(?:вступление|opening)\s*[:=]\s*(автор|деталь|контраст|авто|author|detail|contrast|auto)(?=$|[\s.,!])/gu)) {
      preferred = Object.hasOwn(ids, id) ? ids[id] : id;
    }
    for (const sentence of text.split(/[.!?;\n]/u)) {
      if (/финал|в конце|после вступления|в середине|outro/u.test(sentence)) continue;
      if (/без графики|только (?:живой кадр|автор в кадре|говорящая голова)|no graphics|talking head only/u.test(sentence)) liveOnly = true;
      if (/без (?:лица|автора|ведущего) в кадре|не показыва(?:й|ть) (?:меня|автора|ведущего|лицо)|no (?:face|presenter) on screen/u.test(sentence)) noHost = true;
    }
  }
  return { preferred, liveOnly, noHost };
}

function referenceScores(style, motion, end) {
  const scores = { author:0, detail:0, contrast:0 };
  const cues = [];
  if (style) {
    const composition = normalized([style.composition, ...(Array.isArray(style.moves)
      ? style.moves.filter(m => m?.from < end).map(m => m.motion) : [])].join(" "));
    if (/ведущ|лицо|говорящая голова|портрет|talking head|presenter/u.test(composition)) {
      scores.author += 5;
      cues.push("ведущий");
    }
    if (/детал|предмет|макро|документ|интерфейс|врезк|крупно экран|close up|detail/u.test(composition)) {
      scores.detail += 5;
      cues.push("деталь");
    }
    if (/сравн|две половин|рядом|до и после|было стало|сплит|split screen|before after/u.test(composition)) {
      scores.contrast += 5;
      cues.push("сравнение");
    }
  }
  // Candidate cuts are noisy. Give cadence less weight than composition.
  if (Array.isArray(motion?.cuts)) {
    const cuts = motion.cuts.filter(t => t > 0 && t < end).length;
    cues.push("возможных стыков " + cuts);
    if (!cuts) scores.author++;
    else if (cuts === 1) scores.detail++;
    else scores.contrast++;
  }
  if (Array.isArray(motion?.actions) && motion.actions.some(a =>
    a?.from >= 0 && a.from < a.to && a.to <= end && a.hold > 0 && !a.wide)) {
    scores.detail++;
    cues.push("локальное движение с остановкой");
  }
  return { scores, cues };
}

function shots(beats) {
  return beats.map(({ scene:s, start, end, hidden, speech }, i) => {
    const allowed = value => clean(value) && !hidden.some(h => normalized(value).includes(h));
    const safe = (...values) => {
      const value = values.find(allowed);
      return value ? "«" + short(value) + "»" : "без подсказки к ответу";
    };
    const topic = safe(s.question, s.idea);
    const object = safe(s.before, s.cause, s.quote, s.frame === "graphic" ? s.show : null, s.idea, s.question);
    const change = safe(s.action, s.cause, speech, s.question);
    const outcome = safe(s.result, s.effect, s.quote, s.answer, s.idea);
    const example = s.basis === "example" ? "Пример. " : "";
    // Let an existing second scene take over instead of prescribing six
    // seconds of uninterrupted talking head over a demonstration or reveal.
    const cutaway = s.id !== beats[0].scene.id && s.frame === "graphic";
    const stage = {
      author: [
        "Лицо в кадре, вопрос зрителя " + topic,
        cutaway ? example + "От автора к действию " + change : "Сохранить взгляд и жест на " + safe(speech, s.action, s.idea),
        cutaway ? example + "Задержаться на результате " + outcome : "Оставить реакцию на " + safe(s.emotion, s.result, s.effect, s.idea),
      ],
      detail: [
        "Одна деталь во весь кадр " + object,
        "Вести взгляд внутри объекта, фокус на " + safe(s.action, s.quote, s.cause, s.idea),
        "Дать рассмотреть " + outcome + " в контексте всего объекта",
      ],
      contrast: [
        "Зафиксировать исходное состояние слева " + object,
        "Удержать исходную точку, рядом показать изменение " + change,
        "Сопоставить в одном масштабе, выделить отличие " + outcome,
      ],
    };
    return { start, end, scene:s.id, speech:allowed(speech) ? short(speech) : "", ...Object.fromEntries(concepts.map(({id}) =>
      [id, (id === "author" ? "" : example) + stage[id][i]])) };
  });
}

// Score only material available at the opening. The rest of the film cannot
// contribute a punchline, proof or a comparison to a short first beat.
export function chooseOpening(plan, timeline, request = {}, style = null, motion = null) {
  const segments = timeline.segments;
  const duration = Math.min(6, segments.at(-1)?.programEnd);
  if (!(duration > 0)) return null;
  const scenes = plan.scenes.flatMap(scene => {
    const range = sourceRangeToProgram(segments, scene.start, scene.end);
    if (!range || range.start >= duration) return [];
    const action = Number.isFinite(scene.actionAt) ? sourceToProgram(segments, scene.actionAt) : null;
    // A long scene's end state can belong to a later line.
    const visible = range.end <= duration || (action != null && action < duration);
    return [{ ...range, scene:visible ? scene : { ...scene, action:null, result:null, effect:null } }];
  }).sort((a,b) => a.start - b.start);
  if (!scenes.length) return null;
  const first = scenes[0].scene;
  const { preferred, liveOnly, noHost } = intent(request, duration);
  const reference = referenceScores(request.reference && style, request.reference && motion, duration);
  const source = programRangeToSource(segments, 0, duration);
  const words = (timeline.words ?? []).filter(w => w.start < duration && w.end > 0);
  const secrets = plan.scenes.filter(s => s.secret).map(s =>
    ({ at:sourceToProgram(segments, s.revealAt), phrases:s.secret.map(normalized).filter(Boolean) }));
  const beats = [0,1,2].map(i => {
    const start = round(duration*i/3), end = round(duration*(i+1)/3);
    const scene = scenes.find(s => s.start <= start && start < s.end)?.scene ??
      scenes.find(s => s.start < end && s.end > start)?.scene ?? first;
    const hidden = secrets.filter(s => s.at > start).flatMap(s => s.phrases);
    const speech = words.filter(w => Math.max(w.start, 0) >= start && w.start < end).map(w => w.text).join(" ");
    return { start, end, scene, hidden, speech };
  });
  const panels = shots(beats);
  const speech = words.map(w => w.text).join(" ");
  const pair = (first.before && first.result) || (first.cause && first.effect);
  const comparison = /было.+стало|раньше.+теперь|вместо|против|до и после|before.+after|versus/iu.test(speech + " " + first.idea);
  const content = {
    author: ["intrigue", "reaction"].includes(first.purpose) ? 8 : first.frame === "author" ? 6 : 2,
    detail: first.purpose === "evidence" ? 9 : first.purpose === "demonstration" ? 7 : first.frame === "graphic" ? 6 : 2,
    contrast: comparison ? 9 : pair ? 6 : 1,
  };
  const blocked = { author:[], detail:[], contrast:[] };
  if (liveOnly) for (const id of ["detail", "contrast"]) blocked[id].push("по брифу без графики");
  if (noHost) blocked.author.push("ведущий вне кадра");
  if (Math.min(scenes[0].end, duration) - scenes[0].start < 3) blocked.contrast.push("меньше 3 с на два состояния");
  if (first.reading) blocked.contrast.push("нужно прочитать материал целиком");
  if (!pair && !(comparison && first.purpose === "evidence")) blocked.contrast.push("нет двух состояний в начале");
  if (first.secret || first.purpose === "intrigue") blocked.contrast.push("ответ ещё скрыт");
  if (first.purpose === "reaction") {
    blocked.detail.push("важна живая реакция");
    blocked.contrast.push("важна живая реакция");
  }
  const candidates = concepts.map(concept => {
    const { id } = concept;
    const scores = { content:content[id], reference:reference.scores[id], preference:preferred === id ? 20 : 0 };
    return { ...concept, scores, score:scores.content + scores.reference + scores.preference,
      blocked:blocked[id], shots:panels.map(panel => panel[id]) };
  }).sort((a,b) => Number(!!a.blocked.length) - Number(!!b.blocked.length) || b.score - a.score);
  const selected = candidates.find(c => !c.blocked.length)?.id ?? null;
  return { format:"cutroom-opening-v1", duration, source, preferred, selected,
    purpose:first.purpose, reference:reference.cues, candidates,
    beats:panels.map(({start,end,scene,speech}) => ({start,end,scene,speech})) };
}

export function openingMarkdown(board) {
  // Plain text in cells, including when a scene contains Markdown or HTML.
  const escape = value => clean(value).replace(/[&<>|\\`*_[\]!~]/gu, c => "&#" + c.codePointAt(0) + ";");
  const rows = [
    "# Вступление · " + board.duration + " с склейки",
    "",
    "Задача — " + escape(board.purpose) + ". Выбор — " + (board.selected ?? "нет допустимого варианта") +
      ". Предпочтение — " + (board.preferred ?? "авто") + ".",
    "Референс — " + (board.reference.join(", ") || "нет сигнала") + ".",
    "",
    "| Композиция | " + board.beats.map(b => b.start + "–" + b.end + " с · " + escape(b.scene)).join(" | ") + " |",
    "|---|---|---|---|",
    "| Речь | " + board.beats.map(b => escape(b.speech) || "—").join(" | ") + " |",
    ...board.candidates.map(c => "| **" + c.title + "** (" + c.id + ") | " + c.shots.map(escape).join(" | ") + " |"),
    "", "Баллы за содержание, референс и предпочтение. Ограничения важнее суммы.", "",
    ...board.candidates.map(c => "- " + c.id + " · " + Object.values(c.scores).join(" + ") + " = " + c.score +
      (c.blocked.length ? " · исключён — " + c.blocked.join(", ") : "")),
  ];
  return rows.join("\n") + "\n";
}

// The existing scenes check prints this before components are written. Later
// ensureDirection checks the same choice at the graphics and worker gates.
export function openingNote(board, plan) {
  const best = board.candidates.find(c => c.id === board.selected);
  if (!best) return { mismatch:true, message:"Для вступления нет допустимой композиции. Сверь ограничения брифа и карту с opening.md." };
  const scene = plan.scenes.find(s => s.id === board.beats[0].scene);
  const mismatch = scene.frame !== best.frame || (best.devices && scene.device != null && !best.devices.includes(scene.device));
  const preferred = board.candidates.find(c => c.id === board.preferred);
  const skipped = preferred?.blocked.length ? "Исключён " + preferred.id + " — " + preferred.blocked.join(", ") + ". " : "";
  const rule = "frame=" + best.frame + (best.devices ? ", device из " + best.devices.join("/") : ", без плашек");
  const message = skipped + "Вступление 0–" + board.duration + " с · " + best.id + " · " + best.title +
    ". Реализуй только его. Для " + short(scene.id) + " задай " + rule + ". " + best.shots.join(" → ") +
    ". Варианты в opening.md. См. guide/direction.md.";
  return { message, mismatch:!!mismatch };
}
