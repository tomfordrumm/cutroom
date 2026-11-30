// The subscription's usage limit, read from the agent's own event stream. A run
// that hits it exits at once or stops midway; either way its answer is not one.
// The edit is paused, not failed: the agent's session and files stay, and it
// continues once the limit resets.

const WINDOWS = { five_hour: "пятичасовой лимит", seven_day: "недельный лимит", seven_day_opus: "недельный лимит Opus", seven_day_sonnet: "недельный лимит Sonnet" };
const CODEX_LIMIT = /usage limit|rate limit|too many requests/i;

/** { window, resetsAt (ms or null), text } when the event says the run was refused for the limit, else null. */
export function limitFromEvent(agent, event) {
  if (!event || typeof event !== "object") return null;
  if (agent === "claude") {
    const refused = event.api_error_type === "rate_limit_error" || event.api_error === "usage_limit_reached" || event.error === "rate_limit";
    if (!refused) return null;
    const info = event.api_error_params?.rate_limit_info ?? {};
    const text = event.result ?? event.message?.content?.find?.((part) => part.type === "text")?.text ?? "";
    return { window: info.rateLimitType ?? null, resetsAt: Number.isFinite(info.resetsAt) ? info.resetsAt * 1000 : null, text: String(text).trim() };
  }
  if (agent === "codex") {
    const message = event.type === "error" ? event.message : event.type === "turn.failed" ? event.error?.message : null;
    if (typeof message !== "string" || !CODEX_LIMIT.test(message)) return null;
    return { window: null, resetsAt: null, text: message.trim() };
  }
  return null;
}

/** Claude Code tells of the limit twice: the reset time comes first, the result event without it. */
export function mergeLimit(known, next) {
  if (!next) return known;
  if (!known) return next;
  return { window: next.window ?? known.window, resetsAt: next.resetsAt ?? known.resetsAt, text: next.text || known.text };
}

function resetTime(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getUTCDate())}.${pad(date.getUTCMonth() + 1)} в ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

/** The paused job's line for a run stopped by the limit; `worked` says whether the agent got anything done first. */
export function limitMessage(label, limit, { worked = false } = {}) {
  const which = WINDOWS[limit.window] ?? "лимит подписки";
  const reset = limit.resetsAt ? `, сброс ${resetTime(limit.resetsAt)}` : limit.text ? ` (${limit.text})` : "";
  const what = worked ? "Работа агента сохранена" : "Агент ещё не начал";
  const next = limit.resetsAt ? "монтаж продолжится сам после сброса или по кнопке «Продолжить»" : "нажмите «Продолжить», когда лимит обновится";
  return `${label} упёрся в ${which}${reset}. Монтаж на паузе. ${what}; ${next}.`;
}
