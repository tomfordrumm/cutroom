import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { compileVisual, materializeVisual, restoreFields, correction } from "../src/visual-plan.js";
import { assertVisual } from "../src/visual-revision.js";
import { workflowProblems } from "../src/workflow.js";

const scope = {
  targets:new Set(["demo"]),
  map:{thread:"old", scenes:[
    {id:"hook", start:0,end:1,overlays:["intro"]},
    {id:"demo", purpose:"demonstration",start:2,end:6,overlays:["cam","tools","sub"]},
  ]},
  graphics:{audio:["original"],overlays:[
    {id:"intro",type:"title",start:0,end:1},
    {id:"cam",type:"video",start:2,end:6},
    {id:"tools",type:"custom",component:"Demo",start:2,end:6},
    {id:"sub",type:"custom",component:"CaptionPage",start:4,end:6},
  ]},
};
const patch = { replace:"tools", show:"test",remove:["cam"],actions:[
  {step:"connect",title:"Sources",items:["X","Y"]},
  {step:"filter",at:2,title:"Pick",items:["Reject","Keep"],sources:["X","Y"]},
]};
const compile = change => compileVisual(scope,{thread:"new",scenes:{demo:{...patch,...change}}});

test("data plan compiles a timed sequence and preserves neighbouring layers and captions", () => {
  const {map, graphics} = compile();
  assert.equal(map.thread,"new");
  assert.deepEqual(map.scenes[1].overlays,["tools","tools-1","sub"]);
  assert.deepEqual(map.scenes[1].text,["Sources","X","Y","Pick","Reject","Keep"]);
  assert.deepEqual(graphics.overlays.map(o => [o.start,o.end]),[[0,1],[2,4],[4,6],[4,6]]);
  assert.equal(graphics.overlays[2].type,"workflow");
  assert.equal(scope.graphics.overlays[1].id,"cam");
});

test("refuse protected layers, invalid ordering, out-of-range time and mismatched sources", () => {
  assert.ok(compile({remove:["sub","intro"]}).graphics.overlays.some(o=>o.id==="sub"));
  for (const change of [{remove:["missing"]},{replace:"intro"},
    {actions:[patch.actions[1]]},{actions:[patch.actions[0],{...patch.actions[1],at:4}]},
    {actions:[{...patch.actions[1],at:0,sources:["A"]}]}]) assert.throws(()=>compile(change));
  assert.throws(()=>compileVisual(scope,{scenes:{hook:patch}}),/hook/);
  assert.ok(workflowProblems({step:"reply",body:"no",text:"yes",button:"ok",title:"msg",highlights:["missing"]}).length);
});

test("portrait requires the matching video and retains presenter checks", () => {
  const portrait = {remove:[],presenter:"cam",actions:[{step:"brief",title:"Intro",items:["Start","End"]}]};
  const {graphics} = compile(portrait);
  assert.equal(graphics.overlays[1].props.presenter,true);
  assert.equal(graphics.overlays[1].end,5);
  assert.equal(graphics.overlays[2].props.portrait,true);
  assert.throws(()=>compile({...portrait,presenter:"tools"}),/presenter/);
});

test("repair the frozen contract without reverting an allowed layer edit", () => {
  const draft = structuredClone(scope.map), g = structuredClone(scope.graphics);
  draft.thread = "changed";
  draft.scenes[1].end = 99;
  draft.scenes.reverse();
  draft.scenes[1].show = "wrong";
  g.audio = [];
  g.overlays.pop();
  g.overlays[2].component = "New";
  const result = restoreFields(scope,draft,g);
  assert.deepEqual(result.map,scope.map);
  assert.deepEqual(result.graphics.audio,scope.graphics.audio);
  assert.equal(result.graphics.overlays[2].component,"New");
  assert.equal(result.graphics.overlays[3].id,"sub");
});

test("materialisation restores changed decisions and dictionary with no model, repeats from parent",async t=>{
  const dir = await mkdtemp(path.join(tmpdir(),"plan-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const from = path.join(dir,"parent");
  await mkdir(from);
  await writeFile(path.join(from,"decisions.json"),'{"keep":[1]}');
  await writeFile(path.join(dir,"decisions.json"),'{}');
  await writeFile(path.join(dir,"dictionary.json"),'{}');
  await writeFile(path.join(dir,"visual.json"),JSON.stringify({reply:"  Updated  ",scenes:{demo:patch}}));
  const check = () => materializeVisual({...scope,from},dir);
  assert.deepEqual((await check()).restored,["decisions.json","dictionary.json"]);
  assert.deepEqual((await check()).restored,[]);
  assert.equal(await readFile(path.join(dir,"reply.md"),"utf8"),"Updated\n");
  await assertVisual({...scope,from},dir);
  assert.equal(JSON.parse(await readFile(path.join(dir,"graphics.json"))).overlays.length,4);
});

test("worker reports only a bounded deduplicated list to the next session",()=>{
  assert.equal(correction([]),"");
  const text = correction(["issue","issue",...Array.from({length:25},(_,i)=>i+"x".repeat(900))]);
  assert.equal(text.match(/issue/g).length,1);
  assert.ok(text.length<3100);
});

test("a visual revision keeps the global direction and styles only the targeted actions", () => {
  const input = structuredClone(scope);
  input.graphics.workflowStyle = "editorial";
  const run = (workflowStyle) => compileVisual(input,{workflowStyle,scenes:{demo:{...patch,actions:[
    patch.actions[0],{...patch.actions[1],names:["Alex","Mira"],workflowStyle:"realistic"},
  ]}}});
  const styles = result => result.graphics.overlays.filter(o=>o.type==="workflow").map(o=>o.props.workflowStyle);
  assert.deepEqual(styles(run()),["editorial","realistic"]);
  Object.assign(input.graphics.overlays[2],{type:"workflow",props:{...patch.actions[0],workflowStyle:"tech"}});
  assert.deepEqual(styles(run()),["tech","realistic"]);
  const result = run("editorial");
  assert.deepEqual(styles(result),["editorial","realistic"]);
  assert.ok(result.map.scenes[1].text.includes("Mira"));
  assert.equal(run("realistic").graphics.workflowStyle,"editorial");
  assert.deepEqual(result.graphics.overlays[0],scope.graphics.overlays[0]);
  assert.throws(()=>run("unknown"),/workflowStyle/);
});

test("compose uses action-local time, inherits the direction and maps copy but no rendering metadata",()=>{
  const item={id:"object",focusAt:1,kind:"hero",text:"10",label:"Days",picture:"box",mark:"underline",markAt:1};
  const action={step:"compose",title:"Offer",rows:[[item]]};
  const edit=(a)=>compileVisual(scope,{workflowStyle:"editorial",scenes:{demo:{...patch,actions:[a,patch.actions[1]]}}});
  const result=edit(action);
  assert.equal(result.graphics.overlays[1].props.workflowStyle,"editorial");
  assert.deepEqual(result.map.scenes[1].text,["Offer","Days","10","Pick","Reject","Keep","X","Y"]);
  assert.throws(()=>edit({...action,rows:[[{...item,markAt:2}]]}), /markAt/);
  assert.throws(()=>edit({...action,rows:[[item],[item]]}),/уникальная/);
  for (const focusAt of [0.25,2,"1"]) {
    assert.throws(()=>edit({...action,rows:[[{...item,at:0.5,focusAt}]]}), /focusAt/);
  }
  assert.deepEqual(result.graphics.overlays[1].props.rows,[[item]]);
  assert.deepEqual(action.rows,[[item]]);
});

test("a replacement action cannot accidentally inherit the previous click",()=>{
  const old=structuredClone(scope);
  old.map.scenes[1].actionAt=3;
  const replace=extra=>compileVisual(old,{scenes:{demo:{...patch,...extra}}}).map.scenes[1];
  assert.equal(replace({}).actionAt,undefined);
  assert.equal(replace({actionAt:5}).actionAt,5);
  assert.equal(old.map.scenes[1].actionAt,3);
});
