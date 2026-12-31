// Attribute cache traffic once per Claude message, not once per streaming
// block. CLI totals remain authoritative, especially for output and costs.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { usageCollector } from "./agent-usage.js";

function stage(blocks, previous) {
  const commands = blocks.filter(b => b.type === "tool_use").map(b =>
    b.input?.command ?? (b.name + " " + (b.input?.file_path ?? ""))).join("\n");
  if (/cutroom\s+(review|gfx\s+(review|still))\b|frames\/(?:review|scenes-sheet)/.test(commands)) return "review";
  if (/(?:Write|Edit|>)\s+.*(?:reply|critique)\.md/.test(commands)) return "report";
  if (previous === "inspect" && /Write |Edit |apply_patch|sed -i|>\s*(graphics|scenes|visual)\.json/.test(commands)) return "edit";
  return previous;
}

export async function stageUsage(file) {
  const runs = [];
  let run, collector, phase, seen;
  function flush() {
    for (const { phase: key, usage } of seen?.values() ?? []) {
      const bucket = run.phases[key] ??= { calls: 0, cacheRead: 0, cacheWrite: 0, input: 0 };
      bucket.calls++;
      bucket.cacheRead += usage?.cache_read_input_tokens ?? 0;
      bucket.cacheWrite += usage?.cache_creation_input_tokens ?? 0;
      bucket.input += usage?.input_tokens ?? 0;
    }
  }
  const lines = createInterface({ input: createReadStream(file, { highWaterMark: 512 * 1024 }), crlfDelay: Infinity });
  for await (const line of lines) {
    const header = /^=== \S+ (claude|codex)\b/.exec(line);
    if (header) {
      flush();
      run = { agent: header[1], phases: {}, total: null };
      runs.push(run);
      seen = new Map();
      phase = line.includes("visual-review") ? "review" : "inspect";
      collector = usageCollector(run.agent);
      continue;
    }
    if (!run || !line.startsWith("{")) continue;
    // Tool output can contain entire transcripts, rendered frames or repeated
    // file bodies. Only decode events needed for counts and phase attribution.
    // Unknown key order / escaped types still go through the JSON parser.
    const type = /^\{\s*"type"\s*:\s*"([a-z_.]+)"/.exec(line)?.[1];
    if (type && (run.agent === "codex" ? type !== "turn.completed" : type !== "assistant" && type !== "result")) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    collector.add(e);
    if (e.type === "result" || e.type === "turn.completed") run.total = collector.result();
    if (run.agent === "codex" && e.type === "turn.completed" && e.usage) {
      // Codex exposes a total per turn, not per tool. Do not invent a split.
      const unit = run.phases.turn ??= { calls: 0, cacheRead: 0, cacheWrite: 0, input: 0 };
      unit.calls++;
      unit.cacheRead += e.usage.cached_input_tokens ?? 0;
      unit.input += Math.max(0, e.usage.input_tokens - (e.usage.cached_input_tokens ?? 0));
    }
    const m = e.message;
    if (run.agent !== "claude" || e.type !== "assistant" || !m?.id) continue;
    phase = stage(m.content ?? [], phase);
    const prev = seen.get(m.id);
    seen.set(m.id, { phase, usage: m.usage ?? prev?.usage });
  }
  flush();
  return runs;
}
