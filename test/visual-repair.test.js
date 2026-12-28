import test from "node:test";
import assert from "node:assert/strict";
import { compileVisual } from "../src/visual-plan.js";
import { repairVisual } from "../src/visual-repair.js";
import { commandFor } from "../src/agent.js";

const scope = {
  targets:new Set(["demo"]),
  timeline:{ frameRate:{numerator:30,denominator:1},
    segments:[{sourceStart:4,sourceEnd:7,programStart:0,programEnd:3}] },
  brief:{scenes:[{id:"demo",words:"Target",text:["ИИ-помощник"]},{id:"outside",words:"SECRET"}]},
  map:{scenes:[{id:"demo",start:4,end:7,overlays:["layer"]},{id:"outside",start:7,end:10,overlays:["fixed"]}]},
  graphics:{audio:["original"],overlays:[
    {id:"layer",type:"custom",component:"Demo",start:4,end:7},
    {id:"fixed",type:"title",start:7,end:10},
  ]},
};
function plan(items) {
  return {workflowStyle:"editorial",scenes:{demo:{show:"See",replace:"layer",actions:[{step:"compose",rows:items.map(i=>[i])}]}}};
}
async function run(input,review) {
  const snapshot=structuredClone(input);
  const compiled=compileVisual(scope,input);
  const result=await repairVisual(scope,input,compiled.graphics,review);
  assert.deepEqual(input,snapshot);
  const checked=compileVisual(scope,result.plan);
  assert.deepEqual(checked.graphics.overlays.at(-1),scope.graphics.overlays[1]);
  assert.deepEqual(checked.graphics.audio,scope.graphics.audio);
  return {...result,action:result.plan.scenes.demo.actions[0]};
}
const strike={id:"price",label:"Preferred",text:"100 EUR",mark:"strike",markAt:1};

test("a late reveal and its entry focus move as a unit without any model",async()=>{
  const result=await run(plan([{text:"A"},{text:"B",at:2.8,focusAt:2.9}]),()=>assert.fail());
  const item=result.action.rows[1][0];
  assert.ok(item.at<=2.16);
  assert.ok(Math.abs(item.focusAt-item.at-0.1)<1e-5);
  assert.equal(result.audit.before[0].code,"short-read");
  assert.deepEqual(result.audit.after,[]);
  assert.deepEqual((await run(result.plan,()=>assert.fail())).plan,result.plan);
});

test("do not move a reveal across an earlier beat, or change an unrelated mark",async()=>{
  const result=await run(plan([{text:"A",at:2.25},{text:"B",at:2.8}]));
  assert.deepEqual(result.audit.timing,[]);
  assert.ok(result.audit.after.some(i=>i.code==="short-read"));
  const late=await run(plan([{text:"Value",mark:"ring",markAt:2.99}]));
  assert.ok(late.action.rows[0][0].markAt<=2.6);
  assert.deepEqual(late.audit.after,[]);
});

test("bounded review can move a strike to a label and never replace the number",async()=>{
  const result=await run(plan([strike]),async prompt=>{
    assert.doesNotMatch(prompt,/SECRET|original/);
    assert.ok(prompt.length<=4200);
    return '["strike-label"]';
  });
  assert.deepEqual(result.action.rows[0][0],{...strike,markTarget:"label"});
  assert.deepEqual(result.audit.after,[]);
  assert.deepEqual((await run(result.plan,()=>assert.fail())).plan,result.plan);
  for (const bad of [{...strike,markTarget:"arbitrary"},{...strike,label:undefined,markTarget:"label"}])
    assert.throws(()=>compileVisual(scope,plan([bad])),/markTarget/);
});

test("invalid answers, absent reviewers and oversize batches never rewrite a plan",async()=>{
  const input=plan([strike]);
  for (const reply of [null,"",'{ "edit":true }','["omit-picture"]','["keep","strike-label"]',"x".repeat(513)]) {
    const result=await run(input,async()=>reply);
    assert.equal(result.audit.status,"unresolved");
    assert.deepEqual(result.plan,input);
  }
  assert.equal((await run(input)).audit.status,"deferred");
  const many=plan(Array.from({length:5},(_,i)=>({...strike,id:"n"+i})));
  let calls=0;
  const result=await run(many,async()=>{calls++;return JSON.stringify(Array(4).fill("keep"))});
  assert.equal(calls,1);
  assert.equal(result.audit.deferred,1);
});

test("only previously present speaker labels can be restored",async()=>{
  const input=plan([{kind:"ask",text:"Question"},{kind:"answer",text:"Reply"}]);
  const result=await run(input,()=> '["restore-title"]');
  assert.equal(result.action.title,"ИИ-помощник");
  assert.deepEqual((await run(result.plan,()=>assert.fail())).plan,result.plan);
  const already=plan([{kind:"ask",text:"Вопрос к ИИ"},{kind:"answer",text:"Reply"}]);
  await run(already,()=>assert.fail());
});

test("review commands do not inherit write permissions or editor history",()=>{
  for (const agent of ["claude","codex"]) {
    const [,args]=commandFor(agent,"test","/tmp",{reviewOnly:true,resume:"old"});
    assert.ok(!args.some(s=>s.includes("dangerously")||s==="old"));
    if (agent==="claude") {
      assert.equal(args[args.indexOf("--tools")+1],"");
      assert.equal(args[args.indexOf("--max-budget-usd")+1],"0.15");
    } else assert.ok(args.includes("read-only") && args.includes("--ephemeral"));
  }
});

test("repeated emphasis beats of one dialogue share a single attribution decision",async()=>{
  const input=plan([{kind:"ask",text:"Question"},{kind:"answer",text:"Reply"}]);
  const actions=input.scenes.demo.actions;
  actions.push({...structuredClone(actions[0]),at:1.5});
  const result=await run(input,()=> '["restore-title"]');
  assert.equal(result.audit.questions,1);
  assert.deepEqual(result.plan.scenes.demo.actions.map(i=>i.title),["ИИ-помощник","ИИ-помощник"]);
});

test("non-comparable bar scales, duplicate focus and an unrelated sheet have restricted remedies",async()=>{
  const input=plan([{text:"A",kind:"bar",value:2,focusAt:1},{text:"B",kind:"bar",value:3,focusAt:1}]);
  input.scenes.demo.actions[0].rows[1].push({text:"A seed",picture:"sheet",scale:0.8});
  const result=await run(input,prompt=>JSON.stringify(JSON.parse(prompt.split("\n").at(-1)).map(x=>x.choice)));
  assert.deepEqual(result.action.rows,[[{text:"A",kind:"text",focusAt:1}],[{text:"B",kind:"text"},{text:"A seed"}]]);
  assert.deepEqual(result.audit.after,[]);
});
