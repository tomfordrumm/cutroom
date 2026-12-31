// The model supplies editable intent. Timing, IDs, retained footage and the
// canonical scene/layer files are materialised by the worker on every attempt.
import { readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { checkScope, protectedLayers } from "./visual-revision.js";
import { repairVisual } from "./visual-repair.js";
import { compositionText } from "./composition.js";
import { workflowProblems, workflowStyleError } from "./workflow.js";

const read = async (dir, name) => readFile(path.join(dir,name), "utf8").catch(e => {
  if (e.code !== "ENOENT") throw e;
  return null;
});
const save = (dir,name,data) => writeFile(path.join(dir,name), JSON.stringify(data,null,2) + "\n");
const fail = msg => { throw new Error("visual.json: " + msg); };
const filled = value => typeof value === "string" && value.trim();

export function compileVisual(scope, plan) {
  const map = structuredClone(scope.map), graphics = structuredClone(scope.graphics);
  if (!plan?.scenes || !Object.keys(plan.scenes).length) fail("нет изменений scenes");
  if (plan.thread != null) {
    if (!filled(plan.thread)) fail("thread должен быть строкой");
    map.thread = plan.thread;
  }
  const styleError = workflowStyleError(plan.workflowStyle);
  if (styleError) fail(styleError);
  const { fixed } = protectedLayers(scope);
  for (const [id, patch] of Object.entries(plan.scenes)) {
    if (!scope.targets.has(id)) fail("недоступная сцена " + id);
    const scene = map.scenes.find(s => s.id === id);
    const { replace, actions, remove: requested = [], presenter } = patch;
    if (!Array.isArray(requested)) fail(id + ": remove должен быть массивом");
    const remove = requested.filter(key => !fixed.has(key));
    const owner = key => scene.overlays.includes(key) && graphics.overlays.find(o => o.id === key);
    const original = owner(replace);
    if (!original || !Array.isArray(actions) || !actions.length) fail(id + ": нужны replace и actions");
    if (remove.includes(replace) || remove.some(key => !owner(key))) fail(id + ": неверный remove");
    if (presenter) {
      const cam = owner(presenter);
      if (cam?.type !== "video" || remove.includes(presenter) || actions[0].step !== "brief" ||
          cam.start !== original.start || cam.end > original.end ||
          graphics.overlays.indexOf(cam) >= graphics.overlays.indexOf(original)) fail(id + ": неверный слой presenter");
      cam.props = { ...cam.props, presenter: true };
    }
    const parts = actions.map(({at = 0, ...props}, i) => {
      if (!Number.isFinite(at) || (!i && at !== 0)) fail(id + ": at — секунды от начала слоя, первый at=0");
      if (presenter && !i) props.portrait = true;
      else if (props.portrait) fail(id + ": укажи presenter");
      // A revision is scoped. Never change the global default on an existing cut.
      const inherited = plan.workflowStyle ?? (original.type === "workflow" ? original.props?.workflowStyle : undefined) ?? graphics.workflowStyle;
      if (props.workflowStyle === undefined && inherited !== undefined) props.workflowStyle = inherited;
      return { id: i ? replace + "-" + i : replace, type: "workflow", start: +(original.start + at).toFixed(6), props };
    });
    parts.forEach((part,i) => {
      part.end = parts[i+1]?.start ?? original.end;
      if (part.end <= part.start) fail(id + ": at вне слоя или нарушен порядок");
      const errors = workflowProblems(part.props, {duration: part.end - part.start});
      if (errors.length) fail(id + ": " + errors.join(", "));
    });
    if (presenter) {
      // The workflow fades the portrait by 74%. Stop the backing clip
      // one percent later so the reviewer samples the visible interval.
      const cam = owner(presenter);
      const stop = +(original.start + (parts[0].end-original.start)*0.75).toFixed(6);
      if (cam.end < stop) fail(id + ": presenter заканчивается раньше маски");
      cam.end = stop;
    }
    const swap = key => key === replace ? parts.map(o => o.id) : remove.includes(key) ? [] : [key];
    scene.overlays = scene.overlays.flatMap(swap);
    graphics.overlays = graphics.overlays.flatMap(o => o === original ? parts : remove.includes(o.id) ? [] : [o]);
    scene.text = [...new Set(parts.flatMap(({props:p}) =>
      [p.title, ...(p.items ?? []), p.body, p.text, p.button, ...(p.sources ?? []), ...(p.names ?? []), ...compositionText(p)]).filter(Boolean))];
    // The replacement can put the old click in a different step.
    delete scene.actionAt;
    for (const k of ["show","adds","carry","reading","before","action","actionAt","result","device"]) {
      if (patch[k] !== undefined) scene[k] = patch[k];
    }
    if (!filled(patch.show)) fail(id + ": опиши show");
  }
  checkScope(scope,map,graphics);
  return { map, graphics };
}

// Compatibility for non-standard direct edits. Reconstruct the frozen part
// from the parent, never from request.json. Reject ambiguous edits to free layers.
export function restoreFields(scope, draft, edited) {
  const byId = new Map(draft.scenes.map(s => [s.id,s]));
  const map = structuredClone(scope.map);
  map.scenes = map.scenes.map(s => {
    const next = byId.get(s.id);
    return !next || !scope.targets.has(s.id) ? s : { ...next, id:s.id, start:s.start, end:s.end,
      ...(s.purpose === undefined ? {} : {purpose:s.purpose}) };
  });
  const {fixed} = protectedLayers(scope);
  const overlays = edited.overlays.filter(o => !fixed.has(o.id));
  // Restore anchors in parent order, including ones removed from the draft.
  const parent = scope.graphics.overlays;
  for (let i=0; i<parent.length; i++) {
    const original = parent[i];
    if (!fixed.has(original.id)) continue;
    const after = parent.slice(i+1).find(o => !fixed.has(o.id) && overlays.some(u => u.id === o.id));
    const at = after ? overlays.findIndex(o => o.id === after.id) : overlays.length;
    overlays.splice(at,0,original);
  }
  // Preserve z-order of legitimate replacements when the anchors survived.
  const locked = edited.overlays.filter(o => fixed.has(o.id));
  const originals = parent.filter(o => fixed.has(o.id));
  const intact = same(locked.map(o => o.id), originals.map(o => o.id));
  const graphics = { ...scope.graphics, overlays: intact
    ? edited.overlays.map(o => fixed.has(o.id) ? originals.find(x => x.id === o.id) : o) : overlays };
  checkScope(scope,map,graphics);
  return { map, graphics };
}

export async function materializeVisual(scope,dir,{ review } = {}) {
  const raw = await read(dir,"visual.json");
  let plan = raw === null ? null : JSON.parse(raw);
  if (raw !== null && !plan) fail("ожидается объект");
  const restored = [];
  let result, audit;
  if (plan) {
    result = compileVisual(scope,plan);
    const repaired = await repairVisual(scope,plan,result.graphics,review);
    audit = repaired.audit;
    if (!same(plan,repaired.plan)) {
      result = compileVisual(scope,repaired.plan);
      await save(dir,"visual.before-repair.json",plan);
      plan = repaired.plan;
      await save(dir,"visual.json",plan);
    }
    if (audit) await save(dir,"visual.repair.json",audit);
    if (plan.reply !== undefined) {
      if (!filled(plan.reply)) fail("reply должен быть текстом");
      await writeFile(path.join(dir,"reply.md"),plan.reply.trim()+"\n");
    }
    const old = await read(scope.from,"critique.md") ?? "";
    const lines = old.split("\n").filter(line => {
      const id = line.match(/^\s*(?:[-*•]|\d+[.)])\s+\[([^\]]+)\]/)?.[1];
      return !id || !Object.hasOwn(plan.scenes,id);
    });
    for (const [id,patch] of Object.entries(plan.scenes)) lines.push("- ["+id+"] Задумано: " + patch.show);
    await writeFile(path.join(dir,"critique.md"),lines.join("\n")+"\n");
  } else {
    const map = JSON.parse(await read(dir,"scenes.json"));
    const graphics = JSON.parse(await read(dir,"graphics.json"));
    result = restoreFields(scope,map,graphics);
    if (same(result.map,scope.map) && same(result.graphics,scope.graphics))
      fail("нет изменений в разрешённых сценах, запиши план действий");
    if (!same(map,result.map)) restored.push("scenes.json");
    if (!same(graphics,result.graphics)) restored.push("graphics.json");
  }
  await save(dir,"scenes.json",result.map);
  await save(dir,"graphics.json",result.graphics);
  for (const name of ["context.json","decisions.json","overrides.json","timeline.json","dictionary.json"]) {
    const original = name === "dictionary.json" ? null : await read(scope.from,name);
    if (original === await read(dir,name)) continue;
    if (original === null) await rm(path.join(dir,name),{force:true});
    else await writeFile(path.join(dir,name), original);
    restored.push(name);
  }
  return { restored, audit, workflow: result.graphics.overlays.filter(o => o.type === "workflow").map(o => o.props.step) };
}

// Never put raw renderer logs, contact sheets or the entire map in a retry.
export function correction(issues) {
  const unique = [...new Set(issues.filter(Boolean).flatMap(s => String(s).split("\n")).filter(Boolean))];
  if (!unique.length) return "";
  return "Исправь только перечисленные ошибки предыдущей визуальной правки. Сохрани остальные решения. Проверку повторит движок.\n" +
    unique.slice(0,10).map(s => s.slice(0,280)).join("\n") +
    (unique.length > 10 ? "\nЕщё ошибок: " + (unique.length-10) : "");
}
