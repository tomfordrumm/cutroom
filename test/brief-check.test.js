import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("brief gfx check removes verbose placements, retains issues and fails bad scene ownership", async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(),"brief-gfx-"));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const json = (file,data) => writeFile(path.join(cwd,file + ".json"),JSON.stringify(data));
  const run = (...args) => promisify(execFile)(process.execPath, [cli,"gfx","check",...args],
    {cwd,env:{...process.env,CUTROOM_DATA:path.join(cwd,"data")}});
  const media = {width:540,height:960,duration:7,frameRate:{numerator:30,denominator:1}};
  await json("context",{analysisDir:cwd,media});
  await json("review",{units:[],transcript:{segments:[]}});
  await json("timeline",{duration:7,frameRate:media.frameRate,segments:[
    {programStart:0,programEnd:7,sourceStart:0,sourceEnd:7}],words:[]});
  await json("graphics",{format:"cutroom-graphics-v1",overlays:[
    {id:"test-graphic",type:"workflow",start:0,end:7,props:{step:"send",title:"Смета",body:"Когда?",text:"Завтра",button:"Отправить"}}
  ]});
  const full = await run();
  assert.match(full.stdout,/test-graphic workflow/);
  await assert.rejects(run("--brief"),error => {
    assert.equal(error.code,2);
    assert.doesNotMatch(error.stdout,/test-graphic workflow/);
    assert.match(error.stdout,/Нет scenes.json/);
    return true;
  });
  await json("scenes",{format:"cutroom-scenes-v3",scenes:[
    {id:"s1",start:0,end:7,frame:"graphic",purpose:"demonstration",question:"Когда?",idea:"Срок",show:"Переписка",
     adds:"Дата",device:"thing",role:"Менеджер",action:"Отправить",before:"Вопрос",result:"Ответ",basis:"example",
     source:"Пример",text:["Смета","Когда?","Завтра","Отправить"],overlays:["test-graphic"]}
  ]});
  const brief = await run("--brief");
  assert.doesNotMatch(brief.stdout,/test-graphic workflow/);
  assert.match(brief.stdout,/Карта сцен: 1/);
  assert.ok(brief.stdout.length < full.stdout.length);
});
