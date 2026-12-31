// Some custom captions store absolute ASR cue times, then compare them
// with begin + localFrame/fps. That clock loses every gap removed inside
// the Sequence. Recognize a narrow, verifiable data flow without executing TSX.
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { sourceToProgram, sourceRangeToProgram } from "./timeline.js";

const name = node => node?.type==="Identifier" ? node.name : null;
const number = node => node?.type==="NumericLiteral" ? node.value : null;
const field = (node,key) => node?.type==="ObjectPattern" &&
  name(node.properties.find(p=>!p.computed && name(p.key)===key)?.value);
const call = (node,method) => node?.type==="CallExpression" &&
  node.callee.type==="MemberExpression" && !node.callee.computed && name(node.callee.property)===method;
const indexZero = n => n?.type==="MemberExpression" && n.computed && number(n.property)===0;
const minusOne = n => n?.type==="UnaryExpression" && n.operator==="-" && number(n.argument)===1;

function lastPage(expr,clock) {
  // pages.filter(row => row[0][0] <= clock + smallLead).slice(-1)[0] or .at(-1)
  const tail = indexZero(expr) ? expr.object : expr;
  if (!call(tail,indexZero(expr)?"slice":"at") || tail.arguments.length!==1 || !minusOne(tail.arguments[0])) return false;
  const filter = tail.callee.object;
  if (!call(filter,"filter") || !name(filter.callee.object)) return false;
  const predicate = filter.arguments[0], test = predicate?.body;
  if (predicate?.type!=="ArrowFunctionExpression" || !name(predicate.params[0]) || test?.operator!=="<=" ||
      !indexZero(test.left) || !indexZero(test.left.object) ||
      name(test.left.object.object)!==name(predicate.params[0])) return false;
  const rhs = test.right;
  if (name(rhs)===clock || (rhs.operator==="+" && name(rhs.left)===clock &&
      number(rhs.right)!=null && number(rhs.right)<=.1)) return filter.callee.object;
}

// Reject extra consumers (including in-place retiming), shadowed page
// bindings and a second clock. Only the direct filter may consume pages.
function directSelection(statements,props,data,source,page) {
  const pages = name(source);
  const nodes = [...statements];
  const allowed = new Set([data.init, ...data.id.properties.flatMap(p=>[p.key,p.value])]);
  allowed.add(source);
  let visible = false;
  while (nodes.length) {
    const n = nodes.pop();
    if ((name(n)===pages || name(n)===props) && !allowed.has(n)) return false;
    if ((n.type==="ArrowFunctionExpression" || n.type==="FunctionExpression") &&
        n.params.some(p=>name(p)===page)) return false;
    if (n?.type==="JSXExpressionContainer" && call(n.expression,"map") &&
        name(n.expression.callee.object)===page) visible = true;
    for (const v of Object.values(n ?? {})) {
      if (Array.isArray(v)) nodes.push(...v.filter(x=>x?.type));
      else if (v?.type) nodes.push(v);
    }
  }
  return visible;
}

async function localClock(dir,component) {
  if (!/^[A-Za-z][\w-]{0,63}$/.test(component)) return false;
  const file = path.join(dir,"custom",component+".tsx");
  if (!(await lstat(path.dirname(file))).isDirectory()) return false;
  const info = await lstat(file);
  if (!info.isFile() || info.size>96*1024 || info.nlink!==1) return false;
  const {parse} = await import("@babel/parser");
  const {body} = parse(await readFile(file,"utf8"),{
    sourceType:"module",plugins:["typescript","jsx"],attachComment:false,
  }).program;
  const hooks = new Set(body.filter(n=>n.type==="ImportDeclaration" && n.source.value==="remotion")
    .flatMap(n=>n.specifiers.filter(s=>name(s.imported)===name(s.local)).map(s=>name(s.local))));
  if (!hooks.has("useCurrentFrame") || !hooks.has("useVideoConfig")) return false;
  const fn = body.find(n=>n.type==="ExportDefaultDeclaration")?.declaration;
  if (fn?.type!=="FunctionDeclaration") return false;
  const props = field(fn.params[0],"props");
  if (!props) return false;
  const statements = fn.body.body;
  const vars = statements.filter(n=>n.type==="VariableDeclaration" && n.kind==="const").flatMap(n=>n.declarations);
  const hook = key => vars.find(v=>v.init?.type==="CallExpression" && name(v.init.callee)===key)?.id;
  const frame = name(hook("useCurrentFrame")), fps = field(hook("useVideoConfig"),"fps");
  if (!frame || !fps) return false;
  const seconds = t => t?.operator==="/" && name(t.left)===frame && name(t.right)===fps;
  for (const {id,init} of vars) {
    const local = seconds(init);
    if (!name(id) || (!local && !(init?.operator==="+" && name(init.left) && seconds(init.right)))) continue;
    const selection = vars.find(v=>lastPage(v.init,name(id)));
    const page = name(selection?.id);
    if (!page) continue;
    const source = lastPage(selection.init,name(id));
    const data = vars.find(v=>name(v.init)===props && v.id.type==="ObjectPattern");
    if (!data || !directSelection(statements,props,data,source,page)) return false;
    const key = variable => name(data.id.properties.find(p=>!p.computed && name(p.value)===variable)?.key);
    const pages = key(name(source)), begin = local ? null : key(name(init.left));
    if (pages && (local || begin)) return {pages,begin};
  }
  return false;
}

const normalize = s => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const round = s => Math.round(s*100000)/100000;

function plan(layer,timeline,fps,range,clock) {
  const pages = layer.props[clock.pages];
  const begin = clock.begin ? layer.props[clock.begin] : 0;
  if (!Number.isFinite(begin) || (clock.begin && Math.abs(begin-layer.start)>.02) ||
      !Array.isArray(pages) || pages.length<2 || pages.length>200) return;
  const from = Math.round(range.start*fps)/fps, to = Math.round(range.end*fps)/fps;
  const words = timeline.words.filter(w=>w.start>=from-.02 && w.start<to && Number.isFinite(w.source));
  const edits = [];
  let previous = -Infinity, hits = 0, count = 0, before = false, after = false;
  for (const [page,row] of pages.entries()) {
    if (!Array.isArray(row) || !row.length || row.length>32) return;
    for (const [index,entry] of row.entries()) {
      if (!Array.isArray(entry) || !Number.isFinite(entry[0]) || typeof entry[1]!=="string") return;
      const [at,text] = entry;
      const source = clock.begin ? at : layer.start+at;
      const program = sourceToProgram(timeline.segments,source);
      if (program==null || program<=previous || program<from-.02 || program>=to) return;
      previous = program;
      // Every cue must be anchored in retained speech. Allow spelling
      // corrections, but require matching words on both sides of the gap.
      const word = words.find(w=>Math.abs(w.source-source)<=.012 && Math.abs(w.start-program)<=.025);
      if (!word) return;
      const match = normalize(text) && normalize(text)===normalize(word.text);
      count++;
      if (match) hits++;
      const old = from+at-begin;
      if (old-program<.03) {
        if (match) before = true;
        continue;
      }
      if (!index && match && old-program>=.35) after = true;
      edits.push({page,index,before:at,after:round(begin+program-from),
        programBefore:round(old),programAfter:program});
    }
  }
  if (before && after && hits>=count*.75) return edits;
}

// Mutate only the worker's cloned candidate. The original source timestamps
// remain in the phase backup and in the per-word audit for this exact cut.
export async function repairCaptionClocks(dir,graphics,timeline,fps) {
  const changes = [], known = new Map();
  if (!timeline.words?.length || !(timeline.segments?.length>=2) || !Number.isFinite(fps) || fps<1) return changes;
  for (const layer of graphics.overlays ?? []) {
    if (layer.type!=="custom" || !Object.values(layer.props ?? {}).some(a=>Array.isArray(a) && Array.isArray(a[0]?.[0]))) continue;
    const range = sourceRangeToProgram(timeline.segments,layer.start,layer.end);
    if (!range || layer.end-layer.start-(range.end-range.start)<.35) continue;
    if (!known.has(layer.component)) {
      if (known.size>=12) continue;
      known.set(layer.component,await localClock(dir,layer.component).catch(()=>false));
    }
    const clock = known.get(layer.component);
    if (!clock) continue;
    const edits = plan(layer,timeline,fps,range,clock);
    if (!edits) continue;
    for (const {page,index,after} of edits) layer.props[clock.pages][page][index][0] = after;
    changes.push({id:layer.id,key:"caption-clock",field:clock.pages,edits});
  }
  return changes;
}
