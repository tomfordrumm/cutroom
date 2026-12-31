// Only compact the messages already selected and measured by weakTransitions.
// Retain the original percentages (including a rounded 40% below the cut-off)
// and the producer's advice. Unknown formats pass through unchanged.
const slide = /^([^→/\r\n]+) → ([^→/\r\n]+): стык как смена слайда — от прежнего кадра остаётся (\d+%) \(нужно от (\d+%)\)\. Кадры: (frames\/review\/carry-\1)-a\.png и -b\.png\. (Пусть предмет .+)$/;

export function transitionFeedback(messages) {
  const result = [];
  let heading;
  for (const message of messages) {
    const match = slide.exec(message);
    if (!match) {
      result.push(message);
      continue;
    }
    const [, from, to, measured, minimum, path, advice] = match;
    const rule = `Стыки как смена слайда. Нужно сохранить от ${minimum} прежнего кадра. ${advice}\nСцены · осталось · кадры до и после`;
    if (rule !== heading) result.push(rule);
    heading = rule;
    result.push(`${from} → ${to} · ${measured} · ${path}-a.png ${path}-b.png`);
  }
  return result;
}
