// Runs the user's own editing agent (Claude Code or Codex CLI) headless in a
// version folder. Cutroom never reads the agents' credentials; it only checks
// whether the CLI has signed in, by the presence of its own auth file.
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createWriteStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { limitFromEvent, mergeLimit } from "./agent-limit.js";
import { usageCollector } from "./agent-usage.js";
import { editorPrompt } from "./editor-context.js";
import { config } from "./config.js";
import { engineEnv } from "./engines.js";

export const AGENT_LABELS = { claude: "Claude Code", codex: "Codex CLI", none: "Без агента" };

export function agentStatus() {
  const home = config.paths.home;
  return {
    claude: existsSync(path.join(home, ".claude", ".credentials.json")) || Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN),
    codex: existsSync(path.join(home, ".codex", "auth.json")),
  };
}

// Model and reasoning effort per agent. Empty means the CLI's own default for
// the signed-in account. Claude takes an alias (opus, sonnet, haiku, fable) or
// a full model name; Codex takes a model name from its own list.
export const EFFORTS = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
};

const CLAUDE_MODELS = [
  { id: "opus", label: "Opus", description: "лучшее качество" },
  { id: "sonnet", label: "Sonnet", description: "быстрее и дешевле" },
  { id: "haiku", label: "Haiku", description: "самый быстрый" },
  { id: "fable", label: "Fable", description: "" },
].map((m) => ({ ...m, efforts: EFFORTS.claude, defaultEffort: null }));

// Codex publishes its model catalog for the signed-in account; it changes with
// the account and with Codex itself, so it is read from the CLI, not hard-coded.
let codexCatalog = null;
export function parseCodexModels(json) {
  const models = Array.isArray(json?.models) ? json.models : [];
  return models
    .filter((m) => m && typeof m.slug === "string" && m.visibility !== "hide")
    .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
    .map((m) => ({
      id: m.slug,
      label: m.display_name || m.slug,
      description: m.description ?? "",
      efforts: (m.supported_reasoning_levels ?? []).map((l) => l.effort).filter((e) => EFFORTS.codex.includes(e)),
      defaultEffort: m.default_reasoning_level ?? null,
    }));
}

/** Models the agent can run on: a fixed list for Claude, the account's catalog for Codex. */
export async function agentModels(agent) {
  if (agent === "claude") return { models: CLAUDE_MODELS, error: null };
  if (agent !== "codex") return { models: [], error: null };
  if (!agentStatus().codex) return { models: [], error: "Codex CLI не подключён" };
  const auth = path.join(config.paths.home, ".codex", "auth.json");
  const stamp = statSync(auth).mtimeMs;
  if (codexCatalog && codexCatalog.stamp === stamp && Date.now() - codexCatalog.at < 10 * 60_000) return codexCatalog.value;
  try {
    const { stdout } = await promisify(execFile)("codex", ["debug", "models"], { env: { ...process.env, HOME: config.paths.home }, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    const value = { models: parseCodexModels(JSON.parse(stdout)), error: null };
    codexCatalog = { stamp, at: Date.now(), value };
    return value;
  } catch (error) {
    return { models: [], error: `Не удалось получить список моделей Codex: ${String(error.stderr || error.message).trim().split("\n")[0]}` };
  }
}
export const CODEX_INSTRUCTIONS_BYTES = 262144;
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:\/\[\]-]{0,79}$/;

export function normalizeAgentModels(value = {}) {
  const result = {};
  for (const agent of Object.keys(EFFORTS)) {
    const entry = value[agent] ?? {};
    const model = String(entry.model ?? "").trim();
    const effort = String(entry.effort ?? "").trim();
    if (model && !MODEL_PATTERN.test(model)) throw new Error(`Недопустимое имя модели: ${model}`);
    if (effort && !EFFORTS[agent].includes(effort)) throw new Error(`Недопустимый уровень рассуждений: ${effort}`);
    result[agent] = { model, effort };
  }
  return result;
}

/**
 * The CLI and its arguments. With `resume` (a session id from an earlier run)
 * the agent continues that conversation, its context intact, instead of
 * starting over: after a usage limit it picks up where it stopped.
 */
export function commandFor(agent, prompt, cwd, { model = "", effort = "", resume = null, reviewOnly = false, imageFile = null, semantic = false } = {}) {
  if (reviewOnly) {
    // One small decision packet in an empty directory, no editor session.
    const chosen = model ? ["--model",model] : [];
    if (agent === "claude") return ["claude", ["-p", ...(imageFile ? ["--input-format","stream-json"] : [prompt]), "--output-format","stream-json","--verbose",
      "--restricted","--strict-mcp-config","--tools","","--no-session-persistence","--effort","low",
      "--max-budget-usd","0.15", ...chosen]];
    if (agent === "codex") return ["codex", ["exec","--json","--ephemeral","--skip-git-repo-check",
      ...(semantic ? ["--ignore-user-config","--no-read-memories","--no-subagents","--web-search","disabled","-c","features.shell_tool=false"] : []),
      "--sandbox","read-only","-C",cwd,"-c","model_reasoning_effort=\"low\"","-c","project_doc_max_bytes=0",
      "-c","mcp_servers={}",...chosen,...(imageFile ? ["--image",imageFile,"--"] : []),prompt]];
  }
  if (agent === "claude") {
    const args = ["-p", ...(imageFile ? ["--input-format", "stream-json"] : [prompt]), "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions"];
    if (resume) args.push("--resume", resume);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    return ["claude", args];
  }
  if (agent === "codex") {
    // Codex loads AGENTS.md itself but stops at 32 KB by default; ours is longer and must arrive whole.
    // `exec resume` has no -C: the process runs in the version folder anyway.
    const args = resume
      ? ["exec", "resume", "--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "-c", `project_doc_max_bytes=${CODEX_INSTRUCTIONS_BYTES}`]
      : ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "-C", cwd, "-c", `project_doc_max_bytes=${CODEX_INSTRUCTIONS_BYTES}`];
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
    // --image is variadic on fresh exec. Delimit positionals explicitly.
    if (imageFile) args.push("--image", imageFile, "--");
    return ["codex", [...args, ...(resume ? [resume] : []), prompt]];
  }
  throw new Error(`Unknown agent ${agent}`);
}

function trim(text, length = 140) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

/** One short line describing an agent event, for the job's live status. */
function describe(agent, event) {
  if (agent === "claude") {
    if (event.type === "assistant") {
      for (const part of event.message?.content ?? []) {
        if (part.type === "tool_use") {
          const input = part.input ?? {};
          return `${part.name}: ${trim(input.command ?? input.file_path ?? input.description ?? input.pattern ?? "")}`;
        }
        if (part.type === "text" && part.text.trim()) return trim(part.text);
      }
    }
    if (event.type === "result") return event.is_error ? `Ошибка агента: ${trim(event.result)}` : "Агент закончил";
    return null;
  }
  const item = event.item ?? event.msg ?? {};
  if (item.type === "command_execution" && item.command) return `Bash: ${trim(item.command)}`;
  if (item.type === "agent_message" && item.text) return trim(item.text);
  if (item.type === "file_change") return "Пишет файлы";
  if (event.type === "turn.failed" || event.type === "error") return `Ошибка агента: ${trim(event.error?.message ?? event.message)}`;
  return null;
}

/**
 * Run the agent until it exits. Resolves with { exitCode, model, usage, limit, sessionId },
 * where limit is set when the subscription's usage limit stopped the run and
 * sessionId is the conversation to pass as `resume` to continue it,
 * rejects on spawn failure or abort (a cancelled run reports no usage). Every output line is appended to logPath.
 */
export async function runAgent(agent, { prompt, cwd, logPath, signal, model = "", effort = "", resume = null, onActivity = () => {}, reviewOnly = false, image = null, imageFile = null, managedReview = false, semantic = false }) {
  signal?.throwIfAborted();
  if (managedReview && !reviewOnly && !resume) {
    prompt = await editorPrompt(cwd, prompt);
    signal?.throwIfAborted();
  }
  if (agent === "claude" && imageFile && !image) {
    image = await readFile(path.resolve(cwd, imageFile));
    signal?.throwIfAborted();
  }
  const [command, args] = commandFor(agent, prompt, cwd, { model, effort, resume, reviewOnly, imageFile, semantic });
  const log = createWriteStream(logPath, { flags: "a" });
  log.write(`\n=== ${new Date().toISOString()} ${command} model=${model || "default"} effort=${effort || "default"}${reviewOnly ? " visual-review" : ""}${resume ? ` resume=${resume}` : ""} ===\n`);
  return new Promise((resolve, reject) => {
    // The clip engines' browser, Python and no-telemetry settings, for the engines' own commands.
    const child = spawn(command, args, { cwd, env: { ...process.env, ...engineEnv(), CI: "1",
      CUTROOM_MANAGED_REVIEW: managedReview ? "1" : "0" }, stdio: [image && agent==="claude" ? "pipe" : "ignore", "pipe", "pipe"] });
    if (image && agent==="claude") {
      // Stream the JPEG directly, never put base64 or user filenames in argv.
      child.stdin.on("error", () => {}); // early CLI exit is reported by close
      child.stdin.end(JSON.stringify({type:"user",message:{role:"user",content:[
        {type:"image",source:{type:"base64",media_type:"image/jpeg",data:image.toString("base64")}},
        {type:"text",text:prompt}
      ]}})+"\n");
    }
    let decision = "";
    const fragments = [];
    let lastError = "";
    let usedModel = null;
    let limit = null;
    let sessionId = resume;
    const usage = usageCollector(agent);
    const onLine = (line) => {
      log.write(`${line}\n`);
      try {
        const event = JSON.parse(line);
        if (event.type === "system" && event.subtype === "init" && event.model) usedModel = event.model;
        if (!usedModel && typeof event.model === "string") usedModel = event.model;
        usage.add(event);
        if (reviewOnly) {
          if (agent === "claude" && event.type === "result" && !event.is_error) decision = event.result;
          if (agent === "codex" && event.type === "item.completed" && event.item?.type === "agent_message")
            decision = event.item.text;
        }
        limit = mergeLimit(limit, limitFromEvent(agent, event));
        // Claude Code names its session in every event, Codex once at the start.
        if (typeof event.session_id === "string") sessionId = event.session_id;
        if (event.type === "thread.started" && typeof event.thread_id === "string") sessionId = event.thread_id;
        const activity = describe(agent, event);
        if (activity) onActivity(activity);
        if (activity?.startsWith("Ошибка агента")) lastError = activity;
      } catch { /* not JSON */ }
    };
    // Tool results can span many chunks. Scan each chunk once, joining
    // only complete events. The stream decoder preserves split UTF-8 words.
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      let start = 0, end;
      while ((end = chunk.indexOf("\n", start)) >= 0) {
        const tail = chunk.slice(start, end);
        if (fragments.length) {
          fragments.push(tail);
          onLine(fragments.join(""));
          fragments.length = 0;
        } else onLine(tail);
        start = end + 1;
      }
      if (start < chunk.length) fragments.push(chunk.slice(start));
    });
    child.stderr.setEncoding("utf8").on("data", (text) => {
      log.write(text);
      if (text.trim()) lastError = trim(text, 300);
    });
    const abort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => { log.end(); reject(error); });
    child.on("close", (code) => {
      if (fragments.length) onLine(fragments.join(""));
      signal?.removeEventListener("abort", abort);
      log.end();
      if (signal?.aborted) reject(new Error("Отменено"));
      else resolve({ ...(reviewOnly ? {decision} : {}), exitCode: code, lastError, model: usedModel ?? (model || null), usage: usage.result(), limit, sessionId });
    });
  });
}

// No full-version instructions, session history or write access for this pass.
export async function runDecision(agent, { prompt, logPath, model, signal, image = null, semantic = false }) {
  if (prompt.length > (semantic ? 8000 : 4200)) throw new Error("Слишком большой запрос проверки");
  signal?.throwIfAborted();
  const cwd = await mkdtemp(path.join(tmpdir(), "cutroom-decision-"));
  try {
    const timeout = AbortSignal.timeout(45000);
    const imageFile = image ? path.join(cwd,"frames.jpg") : null;
    if (image && agent==="codex") await writeFile(imageFile,image);
    return await runAgent(agent, {prompt,cwd,logPath,model,effort:"low",reviewOnly:true,image,imageFile,semantic,
      signal: signal ? AbortSignal.any([signal,timeout]) : timeout});
  } finally {
    await rm(cwd,{recursive:true,force:true});
  }
}
