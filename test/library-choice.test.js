import test from "node:test";
import assert from "node:assert/strict";
import {validateGraphics} from "../src/graphics.js";
import {checkLibrary, libraryChoices} from "../src/library-choice.js";

const layer = (component,props,custom=[]) => validateGraphics({
  format:"cutroom-graphics-v1",overlays:[{id:"a",type:"custom",start:0,end:5,component,props}]
},{duration:5,custom}).overlays[0];

test("four standard components require no generated TSX, user overrides win",()=>{
  assert.equal(layer("ClickCue",{x:0.2,y:0.3}).props.fullFrame,undefined);
  assert.equal(layer("WordShift",{before:"a",after:"b"}).props.fullFrame,true);
  assert.equal(layer("DualGauge",{title:"Итоги",before:0,after:1}).props.fullFrame,true);
  assert.equal(layer("FocusSlot",{title:"Выбор",query:"Пример",groups:["A"]}).props.fullFrame,true);
  assert.deepEqual(layer("FocusSlot",{local:true},["FocusSlot"]).props,{local:true});
  assert.throws(()=>layer("NotRegistered",{}),/нет custom/);
});

test("bad positions, time, data and mismatched highlights fail before the first render",()=>{
  assert.throws(()=>layer("ClickCue",{x:2,y:0.2}),/ClickCue/);
  assert.throws(()=>checkLibrary("ClickCue",{x:0.4,y:0.6,at:1.9},1.7),/секунды/);
  assert.throws(()=>layer("WordShift",{before:"a",after:"a"}),/WordShift/);
  assert.throws(()=>layer("FocusSlot",{title:"Тема",groups:["A"],query:"Ищу",highlight:"привет"}),/highlight/);
  assert.throws(()=>layer("DualGauge",{before:1,after:-1,title:"Что?"}),/DualGauge/);
});

test("recommend only relevant tools for graphic shots and cap repeated advice",()=>{
  const plan={scenes:[{frame:"author",show:"Поиск по группе"}]};
  assert.deepEqual(libraryChoices(plan),[]);
  plan.scenes.push(...Array(4).fill({frame:"graphic",show:"Поиск по группе над головой"}));
  assert.equal(libraryChoices(plan).length,2);
  plan.scenes.push({frame:"graphic",purpose:"demonstration",action:"Отправить смету"});
  assert.match(libraryChoices(plan).join(" "),/lift:true/);
  plan.scenes.push({frame:"graphic",show:"Сравнить числа"});
  assert.equal(libraryChoices(plan).length,3);
});
