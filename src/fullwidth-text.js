import { readFile } from "node:fs/promises";
import path from "node:path";

// Fullwidth counterparts of printable ASCII only. Never normalize a script,
// resource reference or input property. Font coverage depends on the renderer.
const wide = /[！-～]/u;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const label = /^(?:texts?|titles?|kicker|body|labels?|subtitle|value|captions?|items|subject|action|object|result|lines?|subs|pages|before|after|beforeLabel|afterLabel|button|query|names)$/;
const resource = /^(?:files?|src|href|urls?|paths?|style|id|key|font|code|expression|formula)$/i;

function collectProps(value, at, visible, out) {
  if (typeof value === "string") {
    if (visible) out.push({ text: value, at });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => collectProps(v, at + "[" + i + "]", visible, out));
  } else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (!resource.test(key)) collectProps(v, at + "." + key, visible || label.test(key), out);
    }
  }
}

async function jsxLabels(code, file, hasWideProps) {
  if (!wide.test(code) && !(hasWideProps && cjk.test(code)) && !/\\u(?:ff|\{ff)|&#(?:x[fF][fF]|65)/i.test(code)) return [];
  const { parse } = await import("@babel/parser");
  const ast = parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] });
  const out = [];
  function visit(node) {
    if (!node?.type) return;
    if (node.type === "JSXAttribute" && !label.test(node.name.name)) return;
    if (node.type === "JSXElement" && ["style", "script"].includes(node.openingElement.name.name)) return;
    const value = node.type === "JSXExpressionContainer" ? node.expression
      : node.type === "JSXAttribute" ? node.value : node;
    if (node.type === "JSXText") {
      node.value.split("\n").forEach((text, i) => out.push({ text, at: file + ":" + (node.loc.start.line + i) }));
    } else if (node !== value && value?.type === "StringLiteral") {
      out.push({ text: value.value, at: file + ":" + value.loc.start.line });
    } else if (node !== value && value?.type === "TemplateLiteral" && !value.expressions.length) {
      out.push({ text: value.quasis[0].value.cooked, at: file + ":" + value.loc.start.line });
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child?.type) visit(child);
    }
  }
  visit(ast.program);
  return out;
}

function report(labels, warnings) {
  // A separate sign can be part of a CJK caption split across spans.
  if (labels.some(({ text }) => cjk.test(text))) return;
  for (const { text, at } of labels) {
    if (!wide.test(text) || /(?:[a-z]+:\/\/|www\.|[\\/])/i.test(text)) continue;
    for (const sign of new Set(text.match(/[！-～]/gu))) {
      const code = sign.charCodeAt(0);
      const ascii = String.fromCharCode(code - 0xfee0);
      warnings.add(at + ": полноширинный «" + sign + "» (U+" + code.toString(16).toUpperCase() +
        ") может отображаться квадратом. Замени в подписи на ASCII «" + ascii + "».");
    }
  }
}

export async function fullwidthWarnings(dir, overlays, custom) {
  const warnings = new Set(), components = new Map();
  for (const { id, props, type, component } of overlays) {
    const labels = [];
    collectProps(props, "graphics.json · " + id + ".props", false, labels);
    if (type === "custom" && custom.includes(component)) {
      if (!components.has(component)) components.set(component, []);
      for (const item of labels) components.get(component).push(item);
    } else report(labels, warnings);
  }
  for (const [name, labels] of components) {
    const file = "custom/" + name + ".tsx";
    // Advisory only. Leave source and syntax errors to the bundler.
    const jsx = await readFile(path.join(dir, file), "utf8")
      .then(code => jsxLabels(code, file, labels.some(({ text }) => wide.test(text)))).catch(() => []);
    report(labels.concat(jsx), warnings);
  }
  return [...warnings];
}
