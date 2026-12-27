import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isFullFrame, validateGraphics, GRAPHICS_FORMAT } from "../src/graphics.js";
import { overlayText } from "../src/scenes.js";
import { steps } from "../src/workflow.js";

test("unused inherited text does not force a removed demo back into the map", async () => {
  const { activeSources } = await import("../src/scenes.js");
  const files = [{file:"custom/Old.tsx",code:"Old"}, {file:"custom/New.tsx",code:"New"}];
  const graphics = {overlays:[{type:"custom",component:"New"}]};
  assert.deepEqual(activeSources(files,graphics),[files[1]]);
  files[1].code = "import Old from './Old'";
  assert.deepEqual(activeSources(files,graphics),files);
});

const examples = JSON.parse((await readFile(new URL("../instructions/guide/actions.md", import.meta.url), "utf8")).split("```json")[2].split("```")[0]);
const validate = (props) => validateGraphics({ format:GRAPHICS_FORMAT, overlays:[
  { id:"proof", type:"workflow", start:1, end:4, props }
]}, { duration:5 }).overlays[0];

test("all documented workflow actions validate, occupy the frame and count visible text", () => {
  assert.deepEqual(examples.map(e => e.step), steps);
  for (const props of examples) {
    const layer = validate(props);
    assert.ok(isFullFrame(layer));
    const { step, ...labels } = props;
    assert.deepEqual(overlayText(layer).sort(), Object.values(labels).flat().sort());
  }
});
test("reject empty modules, unsupported actions and a send without its button", () => {
  for (const props of [null, {step:"delete"}, {...examples[0],items:[]}, {...examples.at(-1),button:""}])
    assert.throws(() => validate(props), /step|items|button/);
});

test("each direction accepts all eight actions and only affects workflow overlays", () => {
  const raw = {format:GRAPHICS_FORMAT,overlays:[
    ...examples.map((props,i)=>({id:props.step,type:"workflow",start:i,end:i+1,props})),
    {id:"hook",type:"title",start:8,end:9,props:{text:"Hello"}},
  ]};
  const parse = options => validateGraphics({...raw,...options},{duration:10}).overlays;
  const before = structuredClone(raw);
  assert.ok(parse({}).every(o=>o.props.workflowStyle === undefined));
  for (const workflowStyle of ["realistic","editorial","tech"]) {
    const layers = parse({workflowStyle});
    assert.ok(layers.slice(0,-1).every(o=>o.props.workflowStyle === workflowStyle));
    assert.equal(layers.at(-1).props.workflowStyle,undefined);
  }
  assert.deepEqual(raw,before);
  raw.overlays[0].props = {...examples[0],workflowStyle:"tech"};
  assert.equal(parse({workflowStyle:"editorial"})[0].props.workflowStyle,"tech");
  for (const workflowStyle of [null,"",false,"phone",["tech"]]) {
    assert.throws(()=>parse({workflowStyle}),/workflowStyle/);
    assert.throws(()=>validate({...examples[0],workflowStyle}),/workflowStyle/);
  }
});

test("named records and exclusions are visible, intentional and aligned with rows", () => {
  const filter = {...examples.find(p=>p.step==="filter"), workflowStyle:"tech", names:["Анна","Марк"]};
  const brief = {...examples.find(p=>p.step==="brief"), workflowStyle:"realistic", exclude:0};
  assert.ok(overlayText(validate(filter)).includes("Марк"));
  assert.equal(validate(brief).props.exclude,0);
  for (const names of [[],["Анна"],["","A"],"A"]) assert.throws(()=>validate({...filter,names}),/name/);
  for (const exclude of [-1,0.5,"1",brief.items.length]) assert.throws(()=>validate({...brief,exclude}),/exclude/);
  assert.throws(()=>validate({...filter,exclude:0}),/exclude/);
  assert.throws(()=>validate({...filter,workflowStyle:undefined}),/names/);
  assert.throws(()=>validate({...brief,workflowStyle:undefined}),/exclude/);
});
