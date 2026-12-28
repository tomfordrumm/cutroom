import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pictureOptions } from "./illustration-choice.js";

// Leave unfamiliar sections and user-specific guidance intact. Only omit
// sections for tracks that the scoped editor cannot change.
const frozen = /^(?:речь и темп|склейка|крупность, камера и склейки|субтитры|музыка и эффекты|звук)$/i;
function visualSections(markdown) {
  return markdown.split(/(?=^## )/m).filter(part => {
    const title = part.split("\n",1)[0].replace(/^## (?:\d+\.\s*)?/, "").trim();
    return !frozen.test(title);
  }).join("").trim();
}

// Return a pointer, never an incomplete JSON fragment or a truncated rule.
function section(text, max, source) {
  return text.length <= max ? text : "При необходимости открой " + source + " (большой раздел).";
}

export function visualPacket(request, timeline, {taste, pack, pictures, contract}) {
  const { scenes, ...previous } = request.previousVersion;
  const words = timeline.words ?? [];
  const shots = scenes.map(({program,words:phrase,...s}) => {
    if (!s.edit) return {id:s.id,edit:false,show:s.show};
    const cues = program && words.filter(w=> w.start >= program.start && w.start < program.end)
      .map(w=>Number((w.start-program.start).toFixed(2))+" "+w.text).join(" ");
    return {...s,program, speech:cues || phrase};
  });
  const task = {video:request.video,comments:request.comments,pack:request.pack?.name,
    ...previous,scenes:shots,assets:request.assets};
  const source = JSON.stringify(task);
  const options = pictureOptions(shots,pictures);
  return [
    contract.trim(),
    "## Задание и слои\nstart/end — исходник. program — готовый монтаж. speech — секунды от начала сцены.\n"+
      (source.length<=18000 ? source : "Большая правка. Прочитай request.json, время слов при необходимости в timeline.json."),
    "## Кандидаты по сценам\n"+section(options,2000,"illustrations.md"),
    "## Визуальные правила пакета\n"+section(visualSections(pack),5500,"pack/instructions/README.md"),
    "## Вкус автора\n"+section(visualSections(taste),5500,"taste.md"),
  ].join("\n\n")+"\n";
}

export async function writeVisualContext(dir, timeline) {
  const read = name => readFile(path.join(dir,name),"utf8");
  const optional = file => read(file).catch(e=>{if(e.code!=="ENOENT") throw e; return "";});
  const [request,taste,pack,images,contract] = await Promise.all([
    read("request.json"),optional("taste.md"),optional("pack/instructions/README.md"),
    optional("pack/illustrations.json"),read("guide/visual-contract.md"),
  ]);
  const pictures = images ? JSON.parse(images).items ?? [] : [];
  await writeFile(path.join(dir,"visual-context.md"),visualPacket(JSON.parse(request),timeline,{taste,pack,pictures,contract}));
}
