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
