// Offline retrieval from arbitrary packs. The vocabulary links concepts, not
// asset IDs. A related picture is a suggestion, never a claim about a subject.
const concepts = [
  "растени росток сажен семен трав овощ плод зерно круп боб фасол горох соя сои соей пшениц рис кукуруз plant seedling bean soybean grain",
  "генет наследств ген гены днк хромосом dna gene genetics",
  "питан рацион еда продукт блюд пищ food meal diet",
  "спорт тренировк физкультур велосипед бег прогулк упражнен fitness sport exercise bicycle",
  "выруч доход оплат деньг денег денежн заработ бюджет прибыл касс финанс revenue money income payment cash",
  "потер расход трат убыток убытк cost expense loss",
  "увелич рост вырос растет подъем increasing growth increase",
  "паден сниж уменьш сократ спад decrease decreasing decline",
  "график диаграмм статистик динамик показател chart graph analytics",
  "вычисл расчет посчит счита калькулятор арифметик счеты abacus calculator calculate",
  "отгруз достав посылк упаков короб пакет заказ parcel delivery package",
  "документ договор бланк бумаг страниц лист справк отчет file page document paper",
  "письм почт конверт email mail envelope",
  "диалог сообщен переписк чат реплик ответ message chat reply",
  "встреч созвон календар расписан дат calendar meeting",
  "дедлайн срок таймер врем час секундомер timer clock deadline",
  "поиск искат найти нашел лупа search magnifying",
  "безопас защит замок парол доступ shield security lock",
  "автоматиз нейросет искусствен интеллект ии робот bot ai robot",
  "клиент сделк продаж договорил рукопожат customer deal handshake",
  "настро механизм инструмент шестерен подключ tool settings gear plug",
  "проект задач список план чеклист checklist clipboard task",
  "обучен ученик студент знани книг читать учить study book student school",
].map(line => line.split(" "));
const ignore = new Set("это этот если здесь просто можно нужно должен должна всех какой какая когда который только потом после перед будет чтобы очень ничего один одна весь все этого такие другие речь кадр крупно около рядом через сверху снизу человек делает показывает with from then same".split(" "));

function terms(text) {
  const tokens = String(text).toLowerCase().replaceAll("ё","е").match(/\p{L}+/gu) ?? [];
  const words = new Set(tokens.filter(w => (w.length > 2 || w === "ии" || w === "ai") && !ignore.has(w)));
  const topics = new Set();
  const list = [...words];
  for (const roots of concepts) {
    if (list.some(w=>roots.some(r=>r.length < 4 || r === "рост" ? w === r : w.startsWith(r)))) topics.add(roots[0]);
  }
  return {words,topics};
}

function score(query, candidate) {
  // A named metric with a direction favours the matching chart over
  // a generic metaphor. Do not suggest the opposite directional chart.
  const up = query.topics.has("увелич"), down = query.topics.has("паден");
  const chart = candidate.topics.has("график");
  if (chart && up !== down && candidate.topics.has(up ? "паден" : "увелич")) return -Infinity;
  const metric = query.topics.has("выруч") || query.topics.has("график") ||
    [...query.words].some(w=>/^(продаж|конверси|оборот|метрик|процент|подписчик|sales|conversion)/.test(w));
  let points = chart && metric && (up || down) ? 5 : 0;
  for (const word of candidate.words) if (query.words.has(word)) points += 6;
  for (const topic of candidate.topics) if (query.topics.has(topic)) points += 2;
  return points;
}

export function pictureOptions(scenes, pictures, includeSmallPack = true) {
  if (!pictures.length) return "Нет иллюстраций";
  const catalog = pictures.map(({id,description=""})=>({
    id, description, index:terms(id+" "+description),
  }));
  const selected = new Map();
  for (const scene of scenes.filter(s=>s.edit)) {
    const subject = terms([scene.speech,...(Array.isArray(scene.text) ? scene.text : [scene.text])].join(" "));
    const context = terms(scene.show ?? "");
    const ranked = catalog.map(item=>({item, rank:score(subject,item.index)*4 + score(context,item.index)}))
      .filter(x=>x.rank > 0).sort((a,b)=>b.rank-a.rank).slice(0,4);
    for (const {item} of ranked) {
      if (!selected.has(item.id)) selected.set(item.id,{...item,scenes:[]});
      selected.get(item.id).scenes.push(scene.id);
    }
  }
  // Very small packs still fit in full, including legacy metadata without descriptions.
  if (includeSmallPack && pictures.length <= 6) for (const item of catalog) {
    if (!selected.has(item.id)) selected.set(item.id,{...item,scenes:[]});
  }
  const lines = [...selected.values()].slice(0,12).map(({id,description,scenes}) =>
    [scenes.join(","), "pack:"+id,description].filter(Boolean).join(" · "));
  if (!lines.length) return "Совпадений нет. Можно использовать текст. Полный каталог в illustrations.md.";
  return [...lines, "Подсказки, не обязательный набор. Полный каталог при необходимости в illustrations.md."].join("\n");
}

// Report program-frame issues without editing the timeline. Only scoped
// visual revisions can ask a separate reviewer about specific choices.
export function reviewPictureChoices(overlays, fps) {
  const issues = [];
  const steps = overlays.filter(o=>o.type === "workflow").sort((a,b)=>a.from-b.from);
  for (const [index, layer] of steps.entries()) {
    const {props,from,to,id} = layer;
    if (props.step !== "compose") continue;
    let position;
    const warn = (code, message) => issues.push({id,code,message,...position});
    const rows = props.rows, items = rows.flat();
    const previous = steps[index-1];
    const prior = previous?.to === from && previous.props.step === "compose" &&
      previous.props.workflowStyle === props.workflowStyle ? previous.props.rows.flat() : [];
    const focusFrames = new Set(), widths = new Set();
    if (!props.title && items.every(i=>(i.at ?? 0) > 0.5))
      warn("empty-start","Сцена начинается с пустого экрана дольше полусекунды.");
    for (const [r,row] of rows.entries()) {
      for (const [c,item] of row.entries()) {
        position = { row:r, column:c };
        const name = item.id ?? item.text;
        if (item.kind === "bar") widths.add(row.length);
        if (item.mark === "strike" && item.markTarget !== "label" && item.label && /\d/.test(item.text))
          warn("strike-value",name+" — зачёркивается само значение, подпись остаётся. Проверь смысл.");
        if (item.focusAt !== undefined) {
          const frame = Math.round(item.focusAt*fps);
          if (focusFrames.has(frame)) warn("double-focus",name+" — два акцента одновременно.");
          focusFrames.add(frame);
        }
        const rest = (to-from)/fps - (item.at ?? 0);
        if (rest < 0.6) warn("short-read",name+" — на чтение остаётся меньше 0,6 с.");
        if ([item.markAt,item.focusAt].some(t=>t !== undefined && t*fps >= to-from-1))
          warn("late-cue",name+" — акцент не будет виден после склейки.");
        const was = item.id && prior.find(p=>p.id === item.id);
        if (was && was.picture !== item.picture && !item.at)
          warn("changed-picture",name+" — у общего объекта изменилась картинка, переход прервётся.");
        if (item.picture === "sheet" && !score(terms([item.label,item.text,props.title].join(" ")),terms("документ")))
          warn("paper",name+" — проверь, действительно ли это документ. Можно оставить только текст.");
      }
    }
    position = undefined;
    if (widths.size > 1) warn("bar-scale","Полосы в разных сетках нельзя сравнивать по длине.");
  }
  return issues;
}
