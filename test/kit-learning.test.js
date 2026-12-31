import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm, symlink, link, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { kitTags, usedKit, kitHint } from "../src/kit-learning.js";

test("recognize only JSX opening tags bound to cutroom, including aliases and namespace imports", async () => {
  const tags = await kitTags(`
    import { Icon as SymbolView, Button, Toggle, Cursor as Unused } from "cutroom";
    import * as Kit from "cutroom";
    import { Icon } from "./not-the-kit";
    const text = "<Unused />"; // <Unused />
    throw Error("this code must never run");
    const demo = <><SymbolView name="private"/><Kit.Cursor x={1} y={2}/><Button
      label="private"/><Icon/><Toggle/><div>secret</div></>;
  `);
  assert.deepEqual(tags.sort(), ["Button","Cursor","Icon"]);
  assert.deepEqual(await kitTags(`
    import type { Cursor } from "cutroom";
    import { type Icon, Button } from "cutroom";
    const x = "<Button/>"; /* <Button/> */
    const demo = <><Icon/><Cursor/></>;
  `), []);
});

test("do not count shadowed bindings, local lookalikes, strings or unrelated member access", async () => {
  assert.deepEqual(await kitTags(`
    import { Icon, Cursor, Button } from "cutroom";
    function Demo({ Icon }) { return <Icon/> }
    const show = Cursor => <Cursor />;
    const alternate = () => { const Button = () => null; return <Button/>; }
    const b = <Something.Icon/>;
  `), []);
  assert.deepEqual(await kitTags(`
    import { Icon as I, Button, Cursor as cursor } from "cutroom";
    const Cursor = () => null;
    const c = <><Cursor/><cursor/><My.Icon/><Button.Icon/></>;
  `), []);
});

test("only kept custom components under a real custom directory and within file/read limits", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kit-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const custom = path.join(dir, "custom");
  await mkdir(custom);
  const tsx = 'import {Icon} from "cutroom"; const value = <Icon/>;';
  const put = (name, value) => writeFile(path.join(custom, name+".tsx"), value);
  await put("Good", tsx);
  await put("Bad", tsx + "}}");
  await put("Huge", tsx + " ".repeat(65536));
  await put("../Escape", tsx);
  await symlink(path.join(dir, "Escape.tsx"), path.join(custom, "Alias.tsx"));
  await link(path.join(dir, "Escape.tsx"), path.join(custom, "Hard.tsx"));
  const segments = [{sourceStart:2,sourceEnd:4,programStart:0,programEnd:2}];
  const overlay = component => ({ type:"custom", component, start:2, end:4 });
  const read = (items, left = 48) => usedKit(dir,items,segments,{left});
  assert.deepEqual(await read(["Alias","Hard","Bad","Huge","../Escape","/tmp/Bad"].map(overlay)), []);
  assert.deepEqual(await read([{...overlay("Good"),start:0,end:1},{...overlay("Good"),type:"pack"}]), []);
  assert.deepEqual(await read(["Bad","Good"].map(overlay),1), []);
  assert.deepEqual(await read([...Array.from({length:8},(_,i)=>overlay("Missing"+i)),overlay("Good")]), []);
  assert.deepEqual(await read(["Bad","Good","Good"].map(overlay)), ["Icon"]);
  await rename(custom,path.join(dir,"other"));
  await symlink(path.join(dir,"other"),custom);
  assert.deepEqual(await read([overlay("Good")]), []);
});

test("count distinct films only and never interpolate unknown names", () => {
  const first = {id:1,kit:["Cursor","Unknown","Icon","Icon"]};
  assert.equal(kitHint([first,first]),"");
  const hint = kitHint([first, first, {id:2,kit:["Unknown","Icon"]}]);
  assert.match(hint,/Icon\(name, size\?\) ×2/);
  assert.doesNotMatch(hint,/Cursor|Unknown/);
});
