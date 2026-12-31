// Static inspection only. Never resolve a TSX import, load a user module or
// serialize JSX. These public signatures correspond to gfx/src/kit.tsx.
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { sourceRangeToProgram } from "./timeline.js";

const kit = new Map([
  ["Cursor", "x, y, press?"],
  ["Icon", "name, size?"],
  ["Button", "label, press?"],
]);
const maxBytes = 64 * 1024;

async function statements(source) {
  if (typeof source !== "string" || Buffer.byteLength(source) > maxBytes) return [];
  const { parse } = await import("@babel/parser");
  const { program } = parse(source, {
    sourceType: "module", plugins: ["typescript", "jsx"], attachComment: false,
  });
  return program.body;
}

function children(node) {
  const children = [];
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) if (item?.type) children.push(item);
    } else if (child?.type) children.push(child);
  }
  return children;
}

export async function kitTags(source) {
  const imports = new Map(), pending = [];
  for (const node of await statements(source)) {
    if (node.type !== "ImportDeclaration") { pending.push(node); continue; }
    if (node.source.value !== "cutroom" || node.importKind === "type") continue;
    for (const spec of node.specifiers) {
      if (spec.type === "ImportNamespaceSpecifier") imports.set(spec.local.name, "*");
      if (spec.type === "ImportSpecifier" && spec.importKind !== "type" && kit.has(spec.imported.name))
        imports.set(spec.local.name, spec.imported.name);
    }
  }
  if (!imports.size) return [];
  const uses = new Map();
  // Conservatively discard a binding if it also appears as a JS identifier,
  // including parameter shadowing or destructuring. Only JSX tag use counts.
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "Identifier") imports.delete(node.name);
    if (node.type === "JSXOpeningElement") {
      const tag = node.name;
      const member = tag.type === "JSXMemberExpression" && tag.object.type === "JSXIdentifier";
      const local = member ? tag.object.name : tag.name;
      const original = member || !/^[a-z]/.test(local) ? imports.get(local) : null;
      const name = member && original === "*" ? tag.property.name : !member && original;
      if (kit.has(name)) uses.set(name, local);
    }
    pending.push(...children(node));
  }
  return [...uses].filter(([, local]) => imports.has(local)).map(([name]) => name);
}

// Only names of shipped primitives escape this parser. Ignore computed access,
// indirect calls, other modules and code outside the default component.
const moves = new Set(["rise","popIn","maskRise","wordRise","slideIn","exit","typeOn",
  "caretOn","countUp","sweep","press","shake","squash","along","cursorPath","morph",
  "zoomThrough","iris","gather","camera","drift","stagger"]);

export async function motionCalls(source) {
  const body = await statements(source);
  const root = body.find(n => n.type === "ExportDefaultDeclaration")?.declaration;
  if (!["FunctionDeclaration","FunctionExpression","ArrowFunctionExpression"].includes(root?.type)) return [];
  const imports = new Map();
  for (const node of body) {
    if (node.type !== "ImportDeclaration" || node.source.value !== "cutroom" || node.importKind === "type") continue;
    for (const spec of node.specifiers) {
      if (spec.type === "ImportNamespaceSpecifier") imports.set(spec.local.name, "*");
      if (spec.type === "ImportSpecifier" && spec.importKind !== "type")
        imports.set(spec.local.name, spec.imported.name);
    }
  }
  const pending = [root], used = [], references = new Set();
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "CallExpression") {
      let ref = node.callee;
      const parts = [];
      while (ref.type === "MemberExpression" && !ref.computed && parts.length < 2) {
        parts.unshift(ref.property.name);
        references.add(ref.property);
        ref = ref.object;
      }
      if (ref.type === "Identifier" && imports.has(ref.name)) {
        references.add(ref);
        const binding = imports.get(ref.name);
        if (binding !== "*") parts.unshift(binding);
        if (parts.length === 2 && parts[0] === "moves") parts.shift();
        if (parts.length === 1 && moves.has(parts[0])) used.push([ref.name, parts[0]]);
      }
    }
    // Binding reused as a parameter, destructured variable or indirect alias?
    // Drop every observation through it, regardless of traversal order.
    if (node.type === "Identifier" && !references.has(node)) imports.delete(node.name);
    pending.push(...children(node));
  }
  return [...new Set(used.filter(([local]) => imports.has(local)).map(([,name]) => name))].sort();
}

export async function readCompactFile(filename, limit) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error("Invalid learning input");
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length) throw Error("Incomplete learning input");
    return bytes.toString("utf8");
  } finally { await file.close(); }
}

export async function inspectCustom(dir, name, inspect = motionCalls) {
  if (typeof name !== "string" || !/^[A-Za-z][\w-]{0,63}$/.test(name)) return [];
  const custom = path.join(dir, "custom");
  if (!(await lstat(custom)).isDirectory() || await realpath(custom) !== path.join(await realpath(dir), "custom")) return [];
  return inspect(await readCompactFile(path.join(custom, name + ".tsx"), maxBytes));
}

export async function usedKit(dir, overlays, segments, budget) {
  const names = new Set();
  for (const o of overlays) {
    if (o?.type !== "custom" || typeof o.component !== "string" || !/^[A-Za-z][\w-]{0,63}$/.test(o.component)) continue;
    if (!Number.isFinite(o.start) || !Number.isFinite(o.end) || o.start < 0 || o.start >= o.end ||
        !sourceRangeToProgram(segments, o.start, o.end)) continue;
    names.add(o.component);
    if (names.size >= 8) break;
  }
  if (!names.size || !budget.left) return [];
  const tags = new Set();
  for (const name of names) {
    if (!budget.left) break;
    budget.left--;
    for (const tag of await inspectCustom(dir, name, kitTags).catch(() => [])) tags.add(tag);
    if (tags.size === kit.size) break;
  }
  return [...tags];
}

export function kitHint(samples) {
  const hints = [];
  for (const [name, props] of kit) {
    const count = new Set(samples.filter(s => s.kit?.includes(name)).map(s => s.id)).size;
    if (count >= 2) hints.push(name + "(" + props + ") ×" + count);
  }
  return hints.length ? "Из cutroom для интерфейса (число роликов) — " + hints.join(", ") + ".\n" : "";
}
