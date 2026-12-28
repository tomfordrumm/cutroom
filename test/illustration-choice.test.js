import test from "node:test";
import assert from "node:assert/strict";
import { pictureOptions, reviewPictureChoices } from "../src/illustration-choice.js";

const filler = Array.from({length:15},(_,i)=>({id:"unrelated-"+i,description:"трактор"}));
const options = (scenes,items) => pictureOptions(scenes.map(s=>({edit:true,...s})), [...filler,...items]);

test("offline suggestions rank the subject above old scenery and ignore frozen neighbours",()=>{
  const text=options([
    {id:"hook",edit:false,speech:"календарь"},
    {id:"demo",speech:"Выручка выросла",show:"В кадре письмо"},
    {id:"stats",text:["прибыль"]},
  ],[
    {id:"old",description:"письмо"},
    {id:"diary",description:"календарь"},
    {id:"cashbox",description:"деньги"},
    {id:"up",description:"рост выручки"},
  ]);
  assert.match(text,/demo,stats · pack:cashbox · деньги/);
  assert.ok(text.indexOf("pack:up") < text.indexOf("pack:old"));
  assert.doesNotMatch(text,/diary|unrelated/);
  assert.equal(text.match(/pack:cashbox/g).length,1);
});

test("plant language does not suggest a nerd, a generic document or an unrelated pack",()=>{
  const text=options([{id:"food",speech:"горох и фасоль"}],[
    {id:"sprout",description:"растение"},
    {id:"geek",description:"ботаник, умник"},
    {id:"file",description:"лист бумаги"},
  ]);
  assert.match(text,/pack:sprout/);
  assert.doesNotMatch(text,/geek|pack:file/);
  assert.doesNotMatch(options([{id:"empty",speech:"нейтральность"}],[]),/pack:/);
  assert.match(text,/illustrations.md/);
  assert.equal(pictureOptions([],[]),"Нет иллюстраций");
});

test("suggestions are bounded per scene and across a long revision",()=>{
  const scenes=Array.from({length:18},(_,i)=>({id:String(i),speech:"subject"+String.fromCharCode(97+i)}));
  const images=scenes.flatMap(({speech})=>Array.from({length:7},(_,i)=>({id:speech+i,description:speech})));
  assert.equal(options(scenes,images).match(/pack:/g).length,12);
  assert.equal(options(scenes.slice(0,1),images).match(/pack:/g).length,4);
});

const action=(id,from,to,rows)=>({id,type:"workflow",from,to,props:{step:"compose",rows}});
test("preflight checks actual frame time, marks, focus and bar axes without mutating saved plans",()=>{
  const shots=[action("comparison",0,30,[
    [{kind:"bar",text:"100",value:100,label:"Скидка",mark:"strike",markAt:1,focusAt:0.9,at:0.75}],
    [{kind:"bar",text:"120",value:120,focusAt:0.901,at:0.65},{text:"Карта",at:0.6}],
  ])];
  const before=structuredClone(shots);
  const codes=new Set(reviewPictureChoices(shots,30).map(i=>i.code));
  assert.deepEqual(codes,new Set(["short-read","empty-start","late-cue","double-focus","bar-scale","strike-value"]));
  assert.deepEqual(shots,before);
});

test("a document needs a reason and only adjacent shared objects have continuity",()=>{
  const doc=action("invoice",0,30,[[{id:"one",text:"Документ",picture:"sheet"}]]);
  const next=action("food",30,60,[[{id:"one",text:"Горох",picture:"bag"}]]);
  assert.deepEqual(reviewPictureChoices([next,doc],30).map(i=>i.code),["changed-picture"]);
  next.from=31;
  assert.deepEqual(reviewPictureChoices([doc,next],30),[]);
  next.props.rows[0][0].picture="sheet";
  assert.deepEqual(reviewPictureChoices([next],30).map(i=>i.code),["paper"]);
});

test("explicit searches in small packs return matches only, while a revision may show all",()=>{
  const small=[{id:"invoice",description:"счёт"},{id:"tea",description:"чай"}];
  const query=[{id:"q",edit:true,speech:"счет"}];
  assert.match(pictureOptions(query,small),/pack:tea/);
  const hits=pictureOptions(query,small,false);
  assert.match(hits,/pack:invoice/);
  assert.doesNotMatch(hits,/pack:tea/);
  assert.match(pictureOptions([{edit:true,speech:"компас"}],small,false),/Совпадений нет/);
});

test("a change in a metric selects the corresponding chart ahead of a metaphor",()=>{
  const catalog=[
    {id:"rocket",description:"рост, запуск"},
    {id:"a",description:"график вверх, рост"},
    {id:"b",description:"график вниз, падение"},
  ];
  for (const [speech,first,excluded] of [["рост выручки","a","b"],["падение продаж","b","a"]]) {
    const text=options([{id:"metric",speech}],catalog);
    assert.ok(text.startsWith("metric · pack:"+first+" ·"));
    assert.ok(!text.includes("pack:"+excluded+" ·"));
  }
});
