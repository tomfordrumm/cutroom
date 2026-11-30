import assert from "node:assert/strict";
import test from "node:test";
import { limitFromEvent, limitMessage, mergeLimit } from "../src/agent-limit.js";

// From a Claude Code run refused at start (video 27, v002).
const rateInfo = { status: "rejected", resetsAt: 1795964400, rateLimitType: "five_hour", overageStatus: "rejected", isUsingOverage: false };
const claudeAssistant = {
  type: "assistant", error: "rate_limit", is_api_error_message: true, api_error_status: 429, api_error: "usage_limit_reached",
  api_error_params: { rate_limit_info: rateInfo }, api_error_type: "rate_limit_error",
  message: { model: "<synthetic>", content: [{ type: "text", text: "You've hit your 5-hour limit · resets 3pm (UTC)" }] },
};
const claudeResult = {
  type: "result", subtype: "success", is_error: true, api_error_status: 429, api_error_type: "rate_limit_error", api_error: "usage_limit_reached",
  result: "You've hit your 5-hour limit · resets 3pm (UTC)", total_cost_usd: 0,
};

test("a Claude Code run refused for the five-hour limit is caught with its reset time", () => {
  const limit = limitFromEvent("claude", claudeAssistant);
  assert.deepEqual(limit, { window: "five_hour", resetsAt: 1795964400_000, text: "You've hit your 5-hour limit · resets 3pm (UTC)" });
  assert.equal(limitFromEvent("claude", claudeResult).text, "You've hit your 5-hour limit · resets 3pm (UTC)");
});

test("a rate-limit notice that still allows the run, and ordinary events, are not a limit", () => {
  assert.equal(limitFromEvent("claude", { type: "rate_limit_event", rate_limit_info: { ...rateInfo, status: "allowed_warning" } }), null);
  assert.equal(limitFromEvent("claude", { type: "result", is_error: false, result: "Готово" }), null);
  assert.equal(limitFromEvent("claude", { type: "result", is_error: true, result: "Prompt is too long" }), null);
  assert.equal(limitFromEvent("claude", null), null);
});

test("Codex reports the limit as an error message", () => {
  const text = "You've hit your usage limit. Try again at 4:35 PM.";
  assert.deepEqual(limitFromEvent("codex", { type: "error", message: text }), { window: null, resetsAt: null, text });
  assert.equal(limitFromEvent("codex", { type: "turn.failed", error: { message: text } }).text, text);
  assert.equal(limitFromEvent("codex", { type: "error", message: "stream disconnected" }), null);
});

test("the job's error names the limit, the reset and whether work was lost", () => {
  const limit = limitFromEvent("claude", claudeAssistant);
  assert.equal(limitMessage("Claude Code", limit),
    "Claude Code упёрся в пятичасовой лимит, сброс 29.11 в 15:00 UTC. Монтаж на паузе. Агент ещё не начал; монтаж продолжится сам после сброса или по кнопке «Продолжить».");
  assert.match(limitMessage("Claude Code", limit, { worked: true }), /Работа агента сохранена/);
  assert.equal(limitMessage("Codex CLI", { window: null, resetsAt: null, text: "try again at 4:35 PM" }),
    "Codex CLI упёрся в лимит подписки (try again at 4:35 PM). Монтаж на паузе. Агент ещё не начал; нажмите «Продолжить», когда лимит обновится.");
});

test("the reset time from the first notice survives the result event that lacks it", () => {
  const limit = [claudeAssistant, claudeResult].reduce((known, event) => mergeLimit(known, limitFromEvent("claude", event)), null);
  assert.equal(limit.resetsAt, 1795964400_000);
  assert.equal(limit.window, "five_hour");
  assert.equal(mergeLimit(limit, null), limit);
});
