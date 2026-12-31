// The board has videos, not client/project IDs. Only an explicit project in
// the author's brief joins personal feedback across videos. No fuzzy matches.
const fields = { проект: "project", project: "project", клиент: "client", client: "client", формат: "format", format: "format" };
const tagLine = /^[ \t]*(проект|клиент|формат|project|client|format)[ \t]*:([^\r\n]*)/gim;
const lifetime = 90 * 86400000;

export function tasteScope(brief = "") {
  if (typeof brief !== "string") return null;
  const tags = {};
  for (const match of brief.matchAll(tagLine)) {
    const field = fields[match[1].toLowerCase()];
    const value = match[2].trim().normalize("NFC");
    if (!value || value.length > 120 || tags[field]) return null;
    tags[field] = value;
  }
  return { project: tags.project, key: JSON.stringify([tags.client, tags.project, tags.format]) };
}

export function tastePolicy({ video, comments = [], reference, revision }) {
  const brief = video.brief ?? "";
  const scope = tasteScope(brief);
  const content = brief.replace(tagLine, "");
  const current = [content, ...comments.map(c => c.body)].join("\n");
  if (!scope || reference || memoryOff(current)) return null;
  const defaultSince = Date.now() - lifetime;
  let since = defaultSince;
  for (const match of current.matchAll(/^[ \t]*\/taste since[ \t]+([^\r\n]*)/gim)) {
    const date = match[1].trim();
    const time = Date.parse(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) return null;
    since = Math.max(since, time);
  }
  return { ...scope, content, current, since, revision, cutoff: since > defaultSince };
}

export function memoryOff(text) {
  return /^[ \t]*\/taste off[ \t]*$/im.test(text);
}

// Store no message text and never reinsert it into an agent prompt. Narrow
// pairs of opposite requests let us abstain on conflicting or unclear votes.
const topics = [
  {
    subject: /курсор|указател|cursor/i,
    choices: [
      [/укорот|покороч|короче|сократ|быстрее|ускор|слишком (?:долг|длин)|не (?:делай|нужны?).{0,16}(?:долг|длин)/, "Движения курсора делать короткими."],
      [/удлин|длиннее|подольше|медленнее|замедл|слишком быстр/, "Дать зрителю больше времени проследить за курсором."],
    ],
  },
  {
    subject: /карточ|плашк|плашек/i,
    choices: [
      [/дешев|слишком много|меньше|пореже|без (?:этих )?(?:карточек|плашек)/, "Меньше декоративных карточек и плашек."],
      [/больше (?:карточек|плашек)|почаще|добавь (?:еще )?(?:карточ|плаш)/, "Чаще разделять материал на карточки."],
    ],
  },
  {
    subject: /анимаци|моуш[еэ]н/i,
    choices: [
      [/спокойн|сдержанн|меньше|слишком резк|плавнее/, "Анимация спокойнее, без резких движений."],
      [/энергичн|динамичн|активнее|больше анимаци/, "Добавить динамики в анимацию."],
    ],
  },
  {
    subject: /субтитр|captions/i,
    choices: [
      [/мельче|уменьш.{0,12}(?:шрифт|размер|субтитр)|слишком крупн/, "Субтитры делать мельче, сохраняя читаемость."],
      [/крупнее|увелич|слишком мелк/, "Субтитры делать крупнее."],
    ],
  },
];

function votes(body) {
  const result = [];
  for (const part of body.toLowerCase().replaceAll("ё", "е").split(/[.!;\n]|,\s*(?:а |но |и )/)) {
    if (part.length > 180 || /[?«»"]|только (?:здесь|тут|в этом)|в этот раз|разово/.test(part)) continue;
    // The only negation we interpret is an explicit request to avoid long
    // cursor travel. Otherwise "не делай крупнее" could teach the opposite.
    if (/(?:^|\s)не\s+(?!(?:делай|нужны?) (?:такие )?(?:длин|долг))/.test(part)) continue;
    const matches = topics.filter(t => t.subject.test(part));
    if (matches.length !== 1) continue;
    const topic = matches[0];
    const durable = /впредь|всегда|в дальнейшем|больше не |в следующих (?:выпусках|роликах)|по умолчанию/.test(part);
    for (const [pattern, text] of topic.choices) {
      if (pattern.test(part)) result.push({ topic, text, durable });
    }
  }
  return result;
}

// A pin about a visual may veto the old recipe, even if a different
// version was eventually accepted. Never attribute a multi-layer pin.
export function rateExample(previous, current, pin) {
  const matching = previous.filter(s => s.overlay && s.start <= pin.source_seconds &&
    pin.source_seconds < s.end && (pin.source_end_seconds ?? pin.source_seconds) <= s.end);
  if (matching.length !== 1 || pin.region) return;
  const before = matching[0];
  const body = pin.body.toLowerCase().replaceAll("ё", "е");
  if (!/карточ|анимаци|плашк|прием|оформлени|подач|график/.test(body) || /[?]|,\s*(?:а |но )/.test(body)) return;
  if (/(?:^|\s)(?:не нравится|выгляд[ия]т дешево|больше не (?:делай|используй)|не повторяй)/.test(body))
    return { label: before.label, like: false };
  if (/нравится|оставь так|отличн/.test(body) && !/(?:^|\s)(?:не |но |кроме)/.test(body) &&
      before.key && current.some(s => s.overlay && s.key === before.key && s.label === before.label &&
        s.start < before.end && before.start < s.end))
    return { label: before.label, like: true };
}

export function feedbackHints(sources, { current, revision }, profile) {
  const groups = new Map(), ratings = new Map();
  // A plain request to show a cursor is a use case for its timing, not
  // a replacement timing instruction. Defer on anything less clear.
  const instructions = current.split(/[.!?;\n]/).filter(line =>
    !/^\s*(?:покажи|добавь|используй) (?:курсор|указатель|карточки|плашки|анимацию|субтитры)\s*$/i.test(line));
  const priority = [...instructions, profile, ...sources.flatMap(s => s.rejected)].join("\n");
  for (const { id, feedback, examples } of sources) {
    for (const { body, source_seconds } of feedback) {
      for (const vote of votes(body)) {
        if (vote.topic.subject.test(priority) || (source_seconds != null && !vote.durable)) continue;
        const group = groups.get(vote.topic) ?? new Map();
        const support = group.get(vote.text) ?? { ids: new Set(), durable: false };
        support.ids.add(id);
        support.durable ||= vote.durable;
        group.set(vote.text, support);
        groups.set(vote.topic, group);
      }
    }
    for (const { label, like } of examples) {
      if (like === false || !ratings.has(label)) ratings.set(label, like);
    }
  }
  const lines = [];
  for (const group of groups.values()) {
    if (group.size !== 1) continue;
    const [text, { ids, durable }] = group.entries().next().value;
    if (revision || durable || ids.size >= 2) {
      const evidence = revision ? "В этом ролике" : ids.size === 1 ? "Просьба на будущее" : "Роликов с правкой — " + ids.size;
      lines.push("- " + text + " (" + evidence + ")\n");
    }
    if (lines.length === 3) break;
  }
  return { ratings, text: lines.length ? "\n\n## Предпочтения по правкам\nЕсли уместно. Текущее задание и профиль важнее.\n" + lines.join("") : "" };
}
