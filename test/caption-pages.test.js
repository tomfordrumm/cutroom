import test from "node:test";
import assert from "node:assert/strict";
import { captionWords } from "../src/caption-words.js";
import { paginate, visibleWords } from "../gfx/src/captionWindow.ts";
import { applyDictionary } from "../src/dictionary-text.js";
import { placeWords } from "../src/timeline.js";

const cuts = [{sourceStart:10,sourceEnd:30,programStart:0,programEnd:20}];
function transcript(text) {
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m,i)=>({
    startChar:m.index,endChar:m.index+m[0].length,start:10+i*.3,end:10.28+i*.3,
  }));
  return {segments:[{start:10,end:30,text,words}]};
}
const placed = t => ({words:placeWords(t,cuts)});
const strings = (words,n=3)=>paginate(words,n).map(p=>p.words.map(w=>w.text).join(" "));

test("sentence punctuation survives ASR offsets and closes the page even with no pause",()=>{
  const t = transcript("Всё готово. можно? «Да!» Пора начать… продолжим");
  const timeline = placed(t), baseline = structuredClone(timeline);
  const words = captionWords(t,timeline);
  assert.deepEqual(strings(words,8),["Всё готово","можно","Да","Пора начать","продолжим"]);
  assert.deepEqual(timeline,baseline);
  assert.deepEqual(words.map(({start,end,text})=>({start,end,text})),
    timeline.words.map(({start,end,text})=>({start,end,text})));
});

test("hyphenated words count once and retain the whole span, but never cross a hidden window or a cut",()=>{
  const t = transcript("И чему-то кто‑нибудь научится - потом");
  const timeline=placed(t), words=captionWords(t,timeline);
  assert.deepEqual(strings(words,2),["И чему-то","кто‑нибудь научится","потом"]);
  assert.deepEqual(paginate(words,2)[0].words[1],{start:.3,end:.88,text:"чему-то"});
  assert.equal(strings(visibleWords(words,18,Infinity,30),1)[0],"то");
  const partial={words:timeline.words.filter(w=>w.text!=="чему")};
  assert.equal(strings(captionWords(t,partial),2)[0],"И то");
  const spaced=transcript("К чему то ведёт");
  assert.deepEqual(strings(captionWords(spaced,placed(spaced)),4),["К чему то ведёт"]);
});

test("dictionary-corrected token spans, hyphens and case are authoritative, absent rules never invent text",()=>{
  const raw=transcript("Узнать там можно. Далее код");
  assert.deepEqual(strings(captionWords(raw,placed(raw))),["Узнать там можно","Далее код"]);
  const {transcript:t}=applyDictionary(raw,[{id:1,from:"узнать там",to:"узнать-то"},{id:2,from:"код",to:"Demo Kit"}]);
  const words=captionWords(t,placed(t));
  assert.deepEqual(strings(words),["Узнать-то можно","Далее Demo Kit"]);
  assert.equal(words[0].end,.58);
  assert.deepEqual(strings(captionWords(raw,placed(t)),2),["Узнать-то можно","Далее Demo","Kit"]);
});

test("legacy unpunctuated words use a pause with sentence case, and explicit source spacing protects names",()=>{
  const t=transcript("рядом Мария и OpenAI");
  const timeline=placed(t);
  timeline.words[0].end=.05;
  assert.deepEqual(strings(captionWords(null,timeline),4),["рядом","Мария и OpenAI"]);
  assert.deepEqual(strings(captionWords(t,timeline),4),["рядом Мария и OpenAI"]);
  assert.deepEqual(strings([{text:"Было.»",start:0,end:1},{text:"дальше",start:1,end:2}]),["Было.»","дальше"]);
});
