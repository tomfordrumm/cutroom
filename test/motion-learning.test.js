import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { motionRecipe, stagedRecipe } from "../src/component-recipes.js";
import { checkLibrary } from "../src/library-choice.js";

const tmp = await mkdtemp(path.join(os.tmpdir(), "motion-learning-"));
process.env.CUTROOM_DATA = tmp;
const { motionCalls } = await import("../src/kit-learning.js");
const { videoDir, versionName } = await import("../src/config.js");
const { db, setSetting, updateVideo } = await import("../src/db.js");
const { motionCatalog, withLearnedMotions } = await import("../src/motion-learning.js");
const { validateGraphics } = await import("../src/graphics.js");
const { learnedLibrary } = await import("../src/taste-learning.js");
after(async () => { db.close(); await rm(tmp, { recursive:true, force:true }); });
beforeEach(() => db.exec("DELETE FROM videos; DELETE FROM settings"));

const media = { width:1080, height:1920, duration:40 };
const pack = { id:"base", version:"1.5.0", components:["ClickCue","WordShift"] };
const video = { id:999, brief:"Проект: A\nПокажи клик", title:"Пример" };
const context = { video, media, pack };
const base = { text:"", templates:[] };
const secret = "PRIVATE_PAYLOAD";
const click = { id:"click", type:"custom", component:"ClickCue", start:1, end:7,
  props:{ x:0.1234, y:0.4567, at:1.55, extra:secret } };
const clean = { status:"clean", flagged:[] };
const revision = (id, n) => path.join(videoDir(id), "versions", versionName(n));

async function fixture({ id, n = 1, brief = video.brief, overlays = [click], source, files = {}, mutate } = {}) {
  id ??= db.prepare(`INSERT INTO videos (title,brief,stage,latest_version,accepted_version,created_at,updated_at)
      VALUES (?,?,'accepted',?,?,'now','now')`).run(secret,brief,n,n).lastInsertRowid;
  const dir = revision(id,n);
  await mkdir(path.join(dir,"custom"), { recursive:true });
  const scene = { id:"scene", frame:"graphic", start:0,end:8, purpose:"demonstration", device:"thing",
    overlays:overlays.map(o => o.id), idea:secret };
  const data = {
    request:{ video:{id}, brief },
    edit:{ format:"cutroom-edit-v1", version:n, createdAt:new Date().toISOString(), pack,
      source:{ ...media, durationSeconds:40, sampleSha256:(source ?? id).toString(16).padStart(64,"0"),
        frameRate:{numerator:30,denominator:1} },
      cut:{keeps:[{startFrame:0,endFrame:90},{startFrame:150,endFrame:1200}]},
      scenes:{problems:[],count:1}, graphics:{warnings:[],overlays:overlays.length,custom:Object.keys(files)} },
    build:{ preview:{graphics:true}, layoutReview:{status:"pass"},
      fullChecks:[{error:"old"}, { layout:"pass", defects:[], problems:[], screen:clean }] },
    graphics:{ format:"cutroom-graphics-v1", overlays },
    "graphics.placed":{ overlays:overlays.map(({id,type,component,start,end}) =>
      ({id,type,component,sourceStart:start,sourceEnd:end,start:1,end:5})) },
    scenes:{ format:"cutroom-scenes-v3",scenes:[scene] },
  };
  mutate?.(data);
  for (const [name,value] of Object.entries(data)) await writeFile(path.join(dir,name + ".json"), JSON.stringify(value));
  for (const [name,value] of Object.entries(files)) await writeFile(path.join(dir,"custom",name+".tsx"),value);
  return id;
}

test("candidate, promotion and withdrawal follow accepted sources, never copies, revisions or overlay counts", async () => {
  const id = await fixture({ overlays:[click,{...click,id:"duplicate"}] });
  await fixture({source:id});
  const candidate = await motionCatalog(context);
  assert.equal(candidate.length,1);
  assert.equal(candidate[0].status,"candidate");
  assert.equal(candidate[0].count,1);
  assert.equal(await withLearnedMotions(base,context),base);
  const second = await fixture({overlays:[{...click,type:"pack",props:{x:0.8,y:0.4,at:1.6}}]});
  const [entry] = await motionCatalog(context);
  assert.equal(entry.count,2);
  assert.equal(entry.status,"ready");
  assert.equal(entry.seconds,4);
  assert.doesNotMatch(JSON.stringify(entry),/PRIVATE|0\.1234|0\.4567|sampleSha|\.tsx/);
  const alternate = { ...context, packet:{input:{sampleSha256:id.toString(16).padStart(64,"0")}} };
  assert.equal((await motionCatalog(alternate))[0].status,"candidate");
  await fixture({id:second,n:2,overlays:[]});
  updateVideo(second,{latest_version:2,accepted_version:2});
  assert.equal(await withLearnedMotions(base,context),base);
  updateVideo(second,{accepted_version:1});
  assert.equal((await motionCatalog(context))[0].status,"ready");
  updateVideo(second,{stage:"review",accepted_version:null});
  assert.equal((await motionCatalog(context))[0].status,"candidate");
  updateVideo(second,{stage:"accepted",accepted_version:1});
  db.prepare("DELETE FROM videos WHERE id=?").run(second);
  assert.equal((await motionCatalog(context))[0].status,"candidate");
});

test("quality, placement, scope and opt-out are hard gates, no stale or unreadable project can vote", async () => {
  for (const mutate of [
    d=>d.build.preview.graphics=false, d=>d.build.layoutReview.status="warn", d=>d.build.fullChecks=[],
    d=>d.build.fullChecks.at(-1).defects=[secret], d=>d.build.fullChecks.at(-1).screen={status:"unresolved"},
    d=>d.build.fullChecks.at(-1).screen={status:"reviewed",flagged:[{id:"s"}],decisions:[{id:"s",code:"unsure"}]},
    d=>d.edit.graphics.warnings=[secret], d=>d.edit.scenes.problems=[secret], d=>d.scenes.scenes[0].frame="author",
    d=>d.edit.pack={...pack,version:"2"}, d=>d.edit.source.width=1920, d=>d["graphics.placed"].overlays=[],
    d=>d.request.reference={}, d=>d.request.brief="Проект: B", d=>d.edit.createdAt="2000-01-01",
    d=>d.request.comments=[{body:"/taste off"}], d=>d.edit.source.sampleSha256=null,
    d=>d["graphics.placed"].overlays[0].end=4.5,
  ]) await fixture({mutate});
  const other = await fixture();
  updateVideo(other,{brief:"Проект: B"});
  const bad = await fixture();
  await writeFile(path.join(revision(bad,1),"graphics.json"),"{");
  const huge = await fixture();
  await writeFile(path.join(revision(huge,1),"build.json")," ".repeat(512*1024+1));
  const linked = await fixture();
  await link(path.join(revision(linked,1),"graphics.json"),path.join(tmp,"linked.json"));
  const alias = await fixture();
  const file = path.join(revision(alias,1),"build.json");
  await rm(file);
  await symlink(path.join(revision(bad,1),"build.json"),file);
  assert.deepEqual(await motionCatalog(context),[]);
  await fixture({mutate:d=>d.build.fullChecks.at(-1).screen={status:"reviewed",flagged:[{id:"s"}],decisions:[{id:"s",code:"pass"}]}});
  assert.equal((await motionCatalog(context))[0].count,1);
  for (const patch of [{reference:{}},{revision:true},{comments:[{body:"/taste off"}]}])
    assert.deepEqual(await motionCatalog({...context,...patch}),[]);
  setSetting("tasteLearning",false);
  assert.deepEqual(await motionCatalog(context),[]);
});

test("only matched recipes reach a first edit, leave accepted files and pack alone, validate slots before rendering", async () => {
  const id = await fixture();
  await fixture();
  const source = path.join(revision(id,1),"graphics.json");
  const snapshot = await readFile(source,"utf8");
  const current = {...context,pack:Object.freeze({...pack,dir:path.join(tmp,"pack")})};
  await mkdir(current.pack.dir);
  const manifest = path.join(current.pack.dir,"pack.json");
  await writeFile(manifest, JSON.stringify(pack));
  const library = await learnedLibrary(current);
  const out = await withLearnedMotions(library,current);
  assert.match(out.text,/ClickCue/);
  assert.ok(out.text.length <= 900);
  assert.equal(out.templates.length,1);
  assert.equal(await readFile(source,"utf8"),snapshot);
  assert.equal(await readFile(manifest,"utf8"),JSON.stringify(pack));
  const overlay = {...out.templates[0].overlay,id:"new",start:0,end:4};
  const validate = () => validateGraphics({format:"cutroom-graphics-v1",overlays:[overlay]},{duration:4,custom:[]});
  assert.throws(validate,/recipes.json/);
  Object.assign(overlay.props,{x:0.2,y:0.7});
  assert.doesNotThrow(validate);
  assert.equal(await withLearnedMotions(out,current),out);
  for (const brief of ["Фото природы","Без кликов","Только ведущий. Сделай клик"])
    assert.equal(await withLearnedMotions(base,{...context,video:{...video,brief:"Проект: A\n"+brief}}),base);
  assert.equal(await withLearnedMotions(base,{...context,profile:"Не добавляй курсор"}),base);
});

test("statically identify imported calls only and reduce overriding TSX to an anonymous combination", async () => {
  const body = 'import {moves as fx,press as tap} from "cutroom"; throw Error("not executed"); export default function Private(){ tap(1,2); return <div>{fx.cursorPath(2,[])}</div> }';
  assert.deepEqual(await motionCalls(body),["cursorPath","press"]);
  assert.deepEqual(await motionCalls('import * as C from "cutroom"; export default () => C.moves.typeOn("PRIVATE",0,0,1)'),["typeOn"]);
  assert.deepEqual(await motionCalls('import {moves} from "cutroom"; function dead(){moves.gather()} export default function X({moves}){return moves.cursorPath()}'),[]);
  assert.deepEqual(await motionCalls('import {moves} from "cutroom"; import {press} from "./other"; export default () => [press(),moves["typeOn"](),"moves.rise()",moves.notReal()]'),[]);
  await fixture({files:{ClickCue:body}});
  await fixture({files:{ClickCue:body.replaceAll("fx","Alias")}});
  const out = await withLearnedMotions(base,context);
  assert.match(out.text,/moves.cursorPath \+ moves.press/);
  assert.doesNotMatch(out.text,/ClickCue|Private|fx|Alias|not executed/);
  assert.deepEqual(out.templates,[]);
  assert.equal(await withLearnedMotions(out,context),out);
});

test("the first-edit handoff ranks the brief over speech, caps output, preserves staged geometry and skips unresolved slots", async () => {
  const compose = {id:"q",start:1,end:7,type:"workflow",props:{step:"compose",workflowStyle:"tech",
    rows:[[{text:secret,kind:"ask"}],[{text:secret,kind:"answer",at:1.75}]]}};
  const search = {...click,id:"search",component:"FocusSlot",props:{title:secret,query:secret,groups:[secret]}};
  await fixture({overlays:[click,compose,search]});
  await fixture({overlays:[search,compose,click]});
  const request = {...context,video:{...video,brief:"Проект: A\nДиалог"},packet:{units:[{text:"клик, поиск"}]}};
  const previous = {text:"Правила автора",templates:[]};
  const result = await withLearnedMotions(previous,request);
  assert.equal(result.templates.length,2);
  assert.equal(previous.templates.length,0);
  assert.ok(result.text.startsWith(previous.text));
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|FocusSlot/);
  const overlay = {...result.templates[0].overlay,start:0,end:4};
  assert.equal(overlay.props.rows[1][0].at,1.75);
  const validate = () => validateGraphics({format:"cutroom-graphics-v1",overlays:[overlay]},{duration:4,custom:[]});
  assert.throws(validate,/recipes.json/);
  overlay.props.rows[0][0].text = "Готово?";
  overlay.props.rows[1][0].text = "Да";
  assert.doesNotThrow(validate);
  const long = {text:"x".repeat(880),templates:[]};
  assert.equal(await withLearnedMotions(long,request),long);
});

test("safe staged rows and stock actions preserve timing but never text, data, IDs, target coordinates or media", () => {
  const compose = {step:"compose",workflowStyle:"tech",title:secret,rows:[[{text:secret,id:secret,kind:"ask"}],
    [{text:secret,kind:"answer",label:secret,at:1.5,mark:"ring",markAt:2}]]};
  const recipe = stagedRecipe(compose,4);
  assert.equal(recipe.props.rows[1][0].markAt,2);
  assert.doesNotMatch(JSON.stringify(recipe),/PRIVATE/);
  assert.equal(stagedRecipe(compose,1.9),null);
  for (const [name,props] of [
    ["WordShift",{line:secret,before:secret,after:"another",at:1.3}],
    ["FocusSlot",{title:secret,groups:[secret],query:secret,highlight:secret}],
    ["DualGauge",{title:secret,before:123,after:789}],
    ["OrbitCards",{file:"clips/matte-PRIVATE.webm",matte:{start:0,end:4,frames:120,fps:30},items:["a","b","c"],selected:1,result:secret}],
  ]) {
    const result = motionRecipe(name,props,4);
    assert.ok(result,name);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|another|123|789|\.webm/);
    assert.throws(()=>checkLibrary(name,result.props,4),/recipes.json/);
  }
  assert.equal(motionRecipe("ClickCue",{x:1,y:0,at:3.98},4),null);
  assert.equal(motionRecipe("Unknown",{file:secret},4),null);
});
