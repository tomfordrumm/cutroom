// Measurements describe a few program frames, never the trajectory between them.
const round = value => +value.toFixed(3);
const active = s => s.frame === "graphic" && s.purpose === "demonstration" &&
  !s.reading && Boolean(s.action?.trim?.() && s.result?.trim?.());
const explanation = s => s.frame==="graphic" && s.purpose==="explanation" && !s.reading &&
  Array.isArray(s.text) ? s.text.join(" ").trim().toLowerCase().replace(/\s+/g," ") : "";
const still = (delta, peak) => delta < .003 && (peak == null || peak < .06);
const area = b => (b[2]-b[0])*(b[3]-b[1]);
const center = b => [(b[0]+b[2])/2,(b[1]+b[3])/2];

function layout(overlays, range, size, add) {
  const measured = overlays.map(o => ({id:o.id, samples:(o.samples ?? []).filter(s =>
    s.seconds >= range.start && s.seconds < range.end)}));
  for (const {id,samples} of measured) {
    for (const s of samples) {
      if (s.status !== "fail") continue;
      const issue = s.problems?.join(", ") || "конфликт раскладки";
      add("layout",issue,"Разведи элементы в указанном кадре, сохрани поля и видимость лица.",4,[s.seconds],[id]);
    }
  }
  if (!size?.width || !size?.height) return;
  const frameArea = size.width*size.height;
  const layers = measured.map(o => ({id:o.id, samples:o.samples.filter(s =>
    s.box && area(s.box) >= .01*frameArea && area(s.box) <= .55*frameArea)}));
  for (const [i,a] of layers.entries()) {
    if (a.samples.length < 2) continue;
    if (a.samples.length === 3) {
      const [x,y,z] = a.samples.map(s=>center(s.box));
      const distance = (p,q) => Math.hypot((p[0]-q[0])/size.width,(p[1]-q[1])/size.height);
      if (distance(x,y) > .28 && distance(x,z) < .045 && distance(y,z) > .28)
        add("rebound","слой далеко сместился и вернулся","Проверь траекторию. Убери лишний возврат, если он сбивает фокус.",2,a.samples.map(s=>s.seconds),[a.id]);
    }
    // Only compare synchronous isolated boxes. Nested backgrounds, gaps
    // between glyphs and deliberate superposition are not proof of occlusion.
    for (const b of layers.slice(i+1)) {
      const times = [];
      for (const {seconds,box:p} of a.samples) {
        const q = b.samples.find(s=>s.seconds===seconds)?.box;
        if (!q) continue;
        const overlap = Math.max(0,Math.min(p[2],q[2])-Math.max(p[0],q[0])) *
          Math.max(0,Math.min(p[3],q[3])-Math.max(p[1],q[1]));
        if (overlap > .45*Math.max(area(p),area(q))) times.push(seconds);
      }
      if (times.length >= 2)
        add("collision","рамки двух слоёв перекрываются","Проверь видимость надписей. Разведи слои по месту или времени.",3,times,[a.id,b.id]);
    }
  }
}

export function inspectSamples(range, scene, overlays, metric, previous, size, fps) {
  const {samples,changes,peaks,net,netPeak} = metric;
  const duration = range.end-range.start;
  const times = fps > 0 ? (range.samples?.frames ?? []).map(f=>round(f/fps)) : [];
  const layers = overlays.map(o=>o.id);
  const findings = [];
  const add = (code,reason,fix,rank,at=times,ids=layers) =>
    findings.push({code,reason,fix,rank,at,layers:ids});
  const empty = samples.filter(s=>s.spread<5 && s.edges<.002 && !s.faintLines).length;
  const action = range.samples?.origin;
  if (action) {
    if (still(net,netPeak) && changes.some(c => c >= .006))
      add("reset","после нажатия экран почти вернулся в исходное состояние","Оставь видимый итог после отпускания кнопки.",3);
    else if (action !== "click") add("action","проверь цель нажатия и видимый результат","Сверь кнопку и итог с задачей сцены.",2);
  }
  if (range.samples?.missed) add("missed","момент действия вырезан или на границе сцены","Уточни actionAt по исходнику.",3);
  if (empty>=2) add("blank","почти пустой кадр","Покажи основной объект раньше и удержи его до конца.",5);
  if (samples.slice(1).some(s=>s.edgeLines>=2) || samples.filter(s=>s.edgeLines>0).length>=2)
    add("clipped","строки текста у края, проверь обрезку","Верни строки внутрь кадра, проверь конечный масштаб.",4,times.filter((_,i)=>samples[i]?.edgeLines));
  if (samples.some(s=>s.edges<.1 && s.fineLines>=2))
    add("fine","возможно мелкий текст","Укрупни главную строку, оставь вторичные детали в фоне.",2,times.filter((_,i)=>samples[i]?.fineLines>=2));
  if (samples.filter(s=>s.faintLines>=2).length>=2)
    add("faint","несколько строк со слабым контрастом","Усиль контраст текста с фоном или добавь подложку.",3,times.filter((_,i)=>samples[i]?.faintLines>=2));
  const copy = Array.isArray(scene.text) ? [...new Set(scene.text)].join(" ") : "";
  if (copy.length>20*duration) add("dense","плотный текст","Покажи ключевую строку раньше и дай время на чтение.",2);

  if (active(scene) && duration>=2 && empty<2 && changes.length===2 && !range.samples?.missed) {
    const quiet = changes.map((d,i)=>still(d,peaks?.[i]));
    if (quiet.every(Boolean) && still(net,netPeak) && (!times.length || times[2]-times[0]>=1))
      add("frozen","три состояния демонстрации почти одинаковы","Покажи действие на самом объекте и удержи отличимый итог.",4);
    else if (!action && !quiet[0] && quiet[1] && times[2]-times[1]>=2)
      add("hold","после входа картинка долго не меняется","Проверь, состоялось ли действие. Сохрани паузу, если зритель читает результат.",2,times.slice(1));
  }
  // A reused layout alone is weak evidence. Explanations must also
  // repeat a substantial label. Reactions, CTAs and reading get a pass.
  const label = explanation(scene);
  if (previous && duration>=2 && empty<2 && !range.samples?.missed && !previous.range.samples?.missed &&
      range.start >= previous.range.end-.05 && range.start-previous.range.end<=.35 &&
      ((active(scene) && active(previous.scene)) ||
        (label.split(" ").length>=3 && label===explanation(previous.scene))) &&
      metric.previous?.length===3 && metric.previous.every((d,i)=>still(d,metric.previousPeaks?.[i]))) {
    add("repeat","три состояния совпали с предыдущей сценой","Сохрани общий объект и покажи следующий шаг без повтора входа.",4);
    findings.at(-1).previous = previous.range.id;
  }
  layout(overlays,range,size,add);
  return {findings,times,layers};
}
