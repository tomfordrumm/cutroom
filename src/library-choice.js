import { orbitPlan } from "../gfx/src/library/OrbitCards-model.js";
import { focusSlotPlan } from "../gfx/src/library/FocusSlot-model.js";

// Built into the composition, never copied from another video. A real user
// file with the same name always retains precedence over a library default.
export const libraryNames = ["OrbitCards","FocusSlot","DualGauge","ClickCue","WordShift"];

export function checkLibrary(name, props, seconds) {
  const missing = value => typeof value === "string" &&
    /^\{(?:line|before|after|title|query|highlight|group[1-3]|item[1-5]|result|selected|file|matte|x|y)\}$/.test(value.trim());
  if (Object.values(props).some(value => Array.isArray(value) ? value.some(missing) : missing(value)))
    throw Error(name + ": заполни поля шаблона из recipes.json материалом текущего ролика.");
  const valid = value => typeof value === "string" && value.trim();
  const fraction = x => Number.isFinite(x) && x >= 0 && x <= 1;
  if (name === "OrbitCards") return void orbitPlan(props, seconds);
  if (name === "FocusSlot") return void focusSlotPlan(props, seconds);
  if (name === "DualGauge") {
    if (!valid(props.title) || !valid(props.beforeLabel ?? "Было") || !valid(props.afterLabel ?? "Стало") ||
        ![props.before, props.after].every(n => Number.isSafeInteger(n) && n >= 0))
      throw Error("DualGauge: нужны title, подписи и два неотрицательных целых числа before и after.");
  }
  if (name === "ClickCue" && (!fraction(props.x) || !fraction(props.y)))
    throw Error("ClickCue: задай x и y цели в долях кадра.");
  if (name === "WordShift" && (!valid(props.before) || !valid(props.after) || props.before.trim() === props.after.trim()))
    throw Error("WordShift: задай две разные строки before и after.");
  if (["WordShift","ClickCue"].includes(name) && props.at !== undefined &&
      (!Number.isFinite(props.at) || props.at < 0 || props.at >= seconds))
    throw Error(name + ": at — секунды от начала элемента после склейки, меньше " + seconds.toFixed(2) + ".");
  if (props.bottomLimit !== undefined && (!fraction(props.bottomLimit) || props.bottomLimit < 0.3))
    throw Error(name + ": bottomLimit от 0.3 до 1.");
}

// Give a tiny, task-specific interface at the moment the storyboard exists.
// The choice stays with the editor. An author-only plan costs no extra output.
export function libraryChoices(plan) {
  const hints = new Set();
  let orbit = false;
  for (const scene of plan?.scenes ?? []) {
    if (scene.frame !== "graphic") continue;
    const words = [scene.show,scene.action,scene.result,scene.idea].filter(s => typeof s === "string").join(" ").slice(0,2000);
    const seconds = scene.end - scene.start;
    if ((!Number.isFinite(seconds) || seconds >= 3.3) &&
        (/орбит|обл[её]т|вокруг (?:автора|ведущ)|orbit\b|карточк.*(?:из-за|за спин|за голов|на передний план)/i.test(words) ||
         /(?:нескольк|тр[иёе]|[3-5])[^.]{0,20}(?:вариант|источник|карточ|канал)/i.test(words) && /выб|од(?:на|ин)|раскры|подходящ/i.test(words)))
      orbit = true;
    if (/поиск|найти|ищ[еу]|выб(?:рать|ор)|search|find/i.test(words))
      hints.add("FocusSlot {title,groups,selected,query,highlight} — выбор → поиск → найденный текст");
    if (/сравн|вместо|было.*стало|на сколько|compare|before.*after/i.test(words) && /цифр|числ|шкал|сч[её]тчик|\d|статист|процент/i.test(words))
      hints.add("DualGauge {title,before,after} — только сопоставимые целые числа из источника");
    if (/отправ|send\b/i.test(words) && scene.purpose === "demonstration")
      hints.add("workflow send с lift:true в tech или realistic — набор, клик, отправка и очистка поля. Только для отправки, черновик оставь reply");
    else if (Number.isFinite(scene.actionAt))
      hints.add("ClickCue {x,y,at} — x и y в долях кадра, at от начала элемента на склейке");
    if (/за головой|за ведущ|смен[аи] фон|вырезать ведущ|над голов|над ведущ|ведущ.*рамк/i.test(words))
      hints.add("cutroom matte START END — один сохранённый отрезок, guide/matting.md");
    if (/смен[аи].*слов|замен.*слов|меняется слово|ключевое слово/i.test(words))
      hints.add("WordShift {line,before,after,at} — смена слова в одной позиции");
  }
  const choices = [...hints];
  if (orbit) choices.unshift("OrbitCards {file,matte,items,selected,result,at} — 3–5 вариантов вокруг ведущего → один раскрывается. Для вертикального плана сначала cutroom matte START END, см. guide/matting.md");
  return choices.slice(0,3);
}
