import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { candidates, parseVerdicts, screenDefects, screenReview } from "../src/full-review.js";
import { inspectScene } from "../src/scene-review.js";
import { fixTiming } from "../src/visual-repair.js";

const ids = ["first","again","stuck","counter","pale"];
const scenes = ids.map(id=>({id,frame:"graphic",purpose:"demonstration",action:"Переместить",
  result:"Задача в последней колонке",overlays:[id+"-card"]}));
scenes[4].reading = "document";
const report = {size:{width:360,height:640},
  scenes:ids.map((id,i)=>({id,start:i*3,end:i*3+3,samples:{frames:[10,45,81].map(f=>i*90+f)}})),
  overlays:ids.map(id=>({id:id+"-card",status:"pass",samples:[]}))};
const quiet = {samples:Array(3).fill({spread:40,edges:.01}),changes:[0,0],net:0};
const one = {...report,fps:30,scenes:report.scenes.slice(0,1)};
const demo = scenes[0];

test("only an active demonstration can be frozen, a hold after a change stays advisory",()=>{
  for (const patch of [{frame:"author"},{purpose:"cta"},{reading:"message"},{action:""},{result:""}])
    assert.deepEqual(candidates(one,[{...demo,...patch}],[quiet]),[]);
  const flagged = candidates(one,scenes,[quiet]);
  assert.equal(flagged[0].findings[0].code,"frozen");
  assert.deepEqual(screenDefects({flagged}),[]);
  const hold = candidates({...one,scenes:[{...one.scenes[0],end:6,samples:{frames:[20,90,162]}}]},
    scenes,[{...quiet,changes:[.2,0],net:.2}]);
  assert.equal(hold[0].findings[0].code,"hold");
  assert.equal(parseVerdicts('["frozen"]',hold)[0].code,"unsure");
  assert.equal(parseVerdicts('["repeat"]',[{...hold[0],previous:"other"}])[0].code,"unsure");
});

test("persistent synchronous intersections and large returns identify the measured layers and times",()=>{
  const boxes = [[30,150,155,250],[185,150,310,250],[30,150,155,250]];
  const layer = (id,shift=0)=>({id,status:"pass",samples:boxes.map((box,i)=>({
    box,seconds:[.45,1.5,2.55][i]+shift,status:"pass",
  }))});
  const check = offset=>candidates({...one,overlays:[layer("label"),layer("price",offset)]},
    [{...demo,overlays:["price","label"]}],[{...quiet,changes:[.14,.14]}]);
  const flagged = check(0);
  assert.deepEqual(flagged[0].findings.map(f=>f.code),["rebound","collision","rebound"]);
  assert.ok(!check(.1)[0].findings.some(f=>f.code==="collision"));
  const decisions = parseVerdicts('["overlap"]',flagged);
  assert.match(screenDefects({decisions,flagged})[0],/0\.45, 1\.5, 2\.55 с.*label, price.*Разведи/);
});

test("reusing a template alone cannot trigger a duplicate explanation",()=>{
  const pair = {...report,scenes:report.scenes.slice(0,2)};
  const copy = "Все три шага";
  const check = (text,peak=0)=>candidates(pair,
    scenes.slice(0,2).map((s,i)=>({...s,purpose:"explanation",text:[i?text:copy]})),
    [quiet,{...quiet,previous:[0,0,.001],previousPeaks:[0,0,peak]}]);
  assert.deepEqual(check("Только первый шаг"),[]);
  assert.deepEqual(check(copy,.12),[]);
  assert.equal(check(copy)[0].previous,"first");
});

test("compose leaves readable time after entry and drawing, with no reordered or repeated edits",()=>{
  const run = items=>{
    const changes = [];
    fixTiming({id:"result",from:120,to:210,props:{step:"compose",rows:[items]}},30,changes);
    return changes;
  };
  const items = [{text:"A"},{text:"B",at:2.33,mark:"ring",markAt:2.85}];
  const changes = run(items);
  assert.deepEqual(changes.map(c=>c.key),["at","markAt"]);
  assert.equal(changes[0].programBefore,6.33);
  assert.ok(changes[0].programAfter<=6.16 && changes[1].programAfter<=6.6);
  assert.deepEqual(run(items),[]);
  assert.deepEqual(run([{text:"A",focusAt:2.25},{text:"B",at:2.33}]),[]);
  assert.deepEqual(run([{text:"A",mark:"ring",markAt:2.85},{text:"B",focusAt:2.7}]),[]);
  const pulse = [{text:"A",at:.39,focusAt:1.15},{text:"B",at:2.68,focusAt:2.98}];
  assert.deepEqual(run(pulse).map(c=>c.key),["at","focusAt"]);
  assert.deepEqual(run(pulse),[]);
  assert.deepEqual(run([{text:"A",focusAt:2.75},{text:"B",at:2.68,focusAt:2.8}]),[]);
});

const python = process.env.CUTROOM_PYTHON ?? "/opt/cutroom/py/bin/python3";
test("real PNGs distinguish repeated movement, stasis, a tiny counter and faint lines in local and full reviews",
  {skip:!process.env.CUTROOM_PYTHON && !existsSync(python)},async t=>{
  const dir = await mkdtemp(path.join(tmpdir(),"screen-signals-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const work = path.join(dir,"frames","review");
  await mkdir(work,{recursive:true});
  await writeFile(path.join(dir,"graphics.placed.json"),JSON.stringify({fps:30}));
  await writeFile(path.join(dir,"scenes.json"),JSON.stringify({scenes}));
  execFileSync(python,["-c",`
import os, sys, cv2, numpy as np
for i in range(15):
    kind, beat = divmod(i,3)
    image = np.full((640,360),245,np.uint8)
    if kind == 4:
        for y in (160,210,260,310):
            cv2.putText(image,"NOTES AND ITEMS",(54,y),cv2.FONT_HERSHEY_SIMPLEX,.8,222,2,cv2.LINE_AA)
    else:
        cv2.rectangle(image,(50,145),(310,325),55,3)
        x = [100,180,260][beat] if kind in (0,1) else 100
        cv2.circle(image,(x,235),27,50,-1)
        if kind==3 and beat>0: cv2.rectangle(image,(184,205),(197,218),28,-1)
    cv2.imwrite(os.path.join(sys.argv[1],f"scene-{i+1:03d}.png"),image)
`,work]);
  const audit = await screenReview(dir,report,scenes);
  assert.deepEqual(audit.flagged.map(f=>[f.id,f.findings[0].code]),
    [["again","repeat"],["stuck","frozen"],["pale","faint"]]);
  assert.deepEqual(screenDefects(audit),[]);
  assert.ok(audit.metrics[3].changes[0]<.003 && audit.metrics[3].peaks[0]>.06);
  const partial = {...report,scenes:report.scenes.slice(0,3)};
  let calls = 0;
  const reviewed = await screenReview(dir,partial,scenes,(prompt,image)=>{
    calls++;
    assert.ok(prompt.length<=4200 && image[0]===255 && image[1]===216);
    assert.equal(JSON.parse(prompt.split("\n").at(-1))[0].context,true);
    return '["blank","repeat","frozen"]';
  });
  assert.equal(calls,1);
  assert.deepEqual(reviewed.batch,["first","again","stuck"]);
  const fixes = screenDefects(reviewed);
  assert.equal(fixes.length,2);
  assert.match(fixes[0],/ряд 2.*3\.00–6\.00 с.*again-card.*first/);
  assert.match(fixes[1],/ряд 3.*6\.333, 7\.5, 8\.7 с.*stuck-card.*итог/);
  const local = await inspectScene(dir,"again",report.size,async base=>{
    await cp(work,path.join(dir,base,"review"),{recursive:true});
    return partial;
  },()=>({images:[],issues:[],failed:false}));
  assert.equal(local.failed,false);
  assert.deepEqual(local.suggestions.map(s=>s.code),["repeat","frozen"]);
});
