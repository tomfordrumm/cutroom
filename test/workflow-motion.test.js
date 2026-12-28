import test from "node:test"
import assert from "node:assert/strict"
import { rowPriority, revealOffset, sharedItems, sceneFocus, travel, keepUnits, workflowTrails, joinState, disclosure, sameSelection } from "../gfx/src/components/workflowMotion.ts"

const steps = ["brief","connect","filter","save","document","open","reply","send"]
const fixture = () => steps.map((step,i)=>({
  id:step, type:"workflow", from:i*60, to:(i+1)*60, props:{step, title:"Example",
    ...({
      connect:{items:["A","B"]},
      filter:{items:["Not now","Request, with details"],sources:["A","B"]},
      save:{items:["Request","Another"],sources:["B","A"]},
      document:{text:"page.html"},
      open:{body:"Post",sources:["B","A"]},
      reply:{body:"Post",text:"Answer"},
      send:{body:"Post",text:"Answer"},
    }[step] ?? {})}
}))

test("workflow continuity is determined by adjacent actions, not layer order or caption overlays",()=>{
  const layers=fixture().reverse()
  layers.push({id:"sub",type:"custom",from:120,to:220,props:{}})
  const trails=workflowTrails(layers)
  assert.equal(trails.get("connect").instruction,true)
  for(const id of ["filter","save","document"]) assert.deepEqual(trails.get(id).tools,["A","B"])
  assert.equal(trails.get("open").file,"page.html")
  for(const id of ["reply","send"]){
    assert.equal(trails.get(id).file,"page.html")
    assert.equal(trails.get(id).source,"B")
  }
  assert.equal(layers[0].id,"send")
})

test("a gap, a fresh brief or an unrelated message drops inherited workflow state",()=>{
  const layers=fixture()
  layers[1].to--
  layers[6].props.body="Other post"
  layers.push({...layers[0],id:"restart",from:480,to:540})
  const trails=workflowTrails(layers)
  assert.equal(trails.get("filter"),undefined)
  assert.equal(trails.get("save").tools,undefined)
  assert.equal(trails.get("reply").source,undefined)
  assert.equal(trails.get("send").file,undefined)
  assert.equal(trails.get("restart"),undefined)
})

test("workflow never composites outgoing and incoming copy or a list over a post",()=>{
  const [,,filter,save]=fixture()
  for (const fps of [24,30,60]) for (const length of [4,23,125,287]) {
    for(let i=0;i<length;i++){
      const state=joinState(save.props,filter.props,i/fps,(length-1)/fps)
      assert.ok(state.enter===0 || state.exit===1)
      const open=disclosure(i/(length-1))
      assert.equal(open.rows*open.body,0)
    }
  }
  assert.deepEqual(disclosure(1),{rows:0,body:1})
})

test("lift the selected result only if subject and source match, keep a continuous reply",()=>{
  const [,,filter,save,,open,reply,send]=fixture().map(o=>o.props)
  assert.ok(sameSelection(filter,save))
  assert.ok(!sameSelection(filter,{...save,sources:["A","B"]}))
  assert.ok(!sameSelection(filter,{...save,items:["New","Other"]}))
  assert.equal(joinState(reply,open,0,2).enter,1)
  assert.equal(joinState(send,reply,0,2).enter,1)
  assert.equal(joinState({...send,text:"Other"},reply,0,2).enter,0)
})

test("same person retains the selection and only a matching adjacent reply reserves space",()=>{
  const layers=fixture()
  for(const layer of layers) layer.props.workflowStyle="editorial"
  const [,,filter,save,,open,reply]=layers
  filter.props.names=["Jo","Pat"]
  save.props.names=open.props.names=["Pat","Lee"]
  assert.ok(sameSelection(filter.props,save.props))
  assert.ok(!sameSelection(filter.props,{...save.props,names:["Mel","Lee"]}))
  const trails=workflowTrails(layers)
  assert.equal(trails.get("reply").name,"Pat")
  assert.equal(trails.get("send").name,"Pat")
  assert.equal(trails.get("open").reply.text,"Answer")
  assert.equal(workflowTrails([open,reply]).get("open").reply.text,"Answer")
  for(const change of [{body:"Other"},{workflowStyle:"tech"},{step:"send"}])
    assert.equal(workflowTrails([open,{...reply,props:{...reply.props,...change}}]).get("open")?.reply,undefined)
  reply.from++
  assert.equal(workflowTrails(layers).get("open").reply,undefined)
  assert.equal(workflowTrails(layers).get("send").name,undefined)
})

test("identity follows the same object across layouts but not delayed reveals, gaps or changed art",()=>{
  const item={id:"object",picture:"bag",text:"100"}
  const text={id:"quote",text:"same"}
  const a={step:"compose",workflowStyle:"tech",rows:[[item,text]]}
  const b={...a,rows:[[text],[{...item,text:"200"}]]}
  assert.deepEqual([...sharedItems(a,b)],[["quote","cell"],["object","picture"]])
  for (const change of [{at:1},{id:"different"},{picture:"box"},{id:undefined}])
    assert.equal(sharedItems(a,{...b,rows:[[{...item,...change}]]}).size,0)
  assert.equal(sharedItems(a,{...b,workflowStyle:"editorial"}).size,0)
  const layers=[a,b].map((props,i)=>({id:i,type:"workflow",from:i*11,to:i*11+10,props}))
  assert.equal(sharedItems(workflowTrails(layers).get(1)?.previous,b).size,0)
})

test("focus is frame deterministic, reversible and cannot carry into the next cue or cut",()=>{
  const items=[{text:"later",focusAt:1.75},{text:"first",focusAt:1}]
  assert.equal(sceneFocus(items,1.4,3).amount,1)
  assert.equal(sceneFocus(items,1.4,3).item,items[1])
  assert.equal(sceneFocus(items,1.75,3).amount,0)
  assert.equal(sceneFocus(items,3,3),null)
  assert.equal(sceneFocus(items,0,3),null)
  assert.equal(sceneFocus(items,2.2,3).item,items[0])
})

test("travel maps bounding boxes through preview scale and reaches the resting pose",()=>{
  const from={left:0,top:0,width:120,height:120}
  const to={left:120,top:90,width:60,height:60}
  assert.deepEqual(travel(from,to,0,120,120),{x:-180,y:-120,scale:2})
  assert.deepEqual(travel(from,to,.5,120,120),{x:-90,y:-60,scale:1.5})
  assert.equal(travel(from,to,1,120,120).scale,1)
  assert.equal(travel(from,to,0,0,120),null)
})

test("unit spacing preserves every digit of weights, prices and percentages",()=>{
  const text="500 г · 100 ₽, 1 кг · 220 ₽, 10 %"
  const spaced=keepUnits(text)
  assert.equal(spaced.replaceAll("\u00a0"," "),text)
  assert.equal(spaced.split("\u00a0").length,6)
})

test("row emphasis is one based, keeps peers equal and preserves legacy layouts",()=>{
  const priorities = lead => [0,1,2].map(index=>rowPriority(lead,index))
  assert.deepEqual(priorities(undefined),["default","default","default"])
  assert.deepEqual(priorities(0),["peer","peer","peer"])
  assert.deepEqual(priorities(2),["support","primary","support"])
})

test("ordered reveals center only visible items and settle on the shared grid",()=>{
  const row = [{text:"A"},{text:"B",at:1},{text:"C",at:2}]
  assert.equal(revealOffset(row,0),1)
  assert.equal(revealOffset(row,1.3),0.5)
  assert.equal(revealOffset(row,Infinity),0)
  assert.ok(revealOffset(row,0.9)>0.5 && revealOffset(row,0.9)<1)
  assert.equal(revealOffset(row,0),1)
  assert.equal(revealOffset(row.toReversed(),0),0)
  assert.equal(revealOffset([{kind:"bar"},row[1]],0),0)
  assert.equal(revealOffset([row[0],row[0]],0),0)
})

test("plain text can shrink from a hero into a list without matching unrelated cards",()=>{
  const row=kind=>({step:"compose",workflowStyle:"editorial",rows:[[{text:"Пример",kind,id:"term"}]]})
  assert.equal(sharedItems(row("hero"),row(undefined)).get("term"),"cell")
  assert.equal(sharedItems(row("text"),row("hero")).get("term"),"cell")
  assert.equal(sharedItems(row("hero"),row("answer")).size,0)
  assert.equal(sharedItems(row("note"),row("text")).size,0)
})
