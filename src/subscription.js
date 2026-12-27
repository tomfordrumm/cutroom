// What an agent run cost out of the Claude subscription, not at API prices.
//
// Claude Code prices every run at API list prices. On a subscription that is
// many times what the author pays: the plan costs the same however much work
// it does. So a month's plan price is split over the work done in it:
//
//   rate  = plan $ a month / the month's work at API prices   (at most 1)
//   price = a run's API price × the rate of its month
//
// A past month uses its own work. The current one is not over yet, so it uses
// the last 30 days: early in a month the few runs so far would otherwise carry
// the whole plan. The rate is never above 1: a subscription is never dearer
// than the API. Codex reports no price, so it has none here either.
import { readFileSync } from "node:fs";
import path from "node:path";

/** Claude plans by the rate-limit tier Claude Code stores for the signed-in account. */
const PLANS = [
  { match: "max_20x", name: "Max 20x", usd: 200 },
  { match: "max_5x", name: "Max 5x", usd: 100 },
];

/**
 * The plan of the account Claude Code signed in with, from its own
 * `.claude.json` (`oauthAccount`): { name, usd } or null when it is not known
 * (a team plan, a token from `claude setup-token`, nothing signed in).
 * Only the tier is read; no credentials are.
 */
export function planFromAccount(account) {
  if (!account || typeof account !== "object") return null;
  const tier = `${account.organizationRateLimitTier ?? ""} ${account.userRateLimitTier ?? ""}`;
  const plan = PLANS.find((p) => tier.includes(p.match));
  if (plan) return { name: plan.name, usd: plan.usd };
  if (account.organizationType === "claude_pro") return { name: "Pro", usd: 20 };
  return null;
}

export function detectPlan(home) {
  try {
    return planFromAccount(JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8")).oauthAccount);
  } catch {
    return null;
  }
}

/**
 * Rate per month "YYYY-MM": `months` is { month: work at API prices },
 * `recentUsd` the work of the last 30 days, `current` this month.
 * Empty without a plan price.
 */
export function monthRates({ planUsd, months, recentUsd, current }) {
  if (!(planUsd > 0)) return {};
  const rate = (work) => (work > 0 ? Math.min(1, planUsd / work) : 1);
  const rates = {};
  for (const [month, work] of Object.entries(months)) if (/^\d{4}-\d{2}$/.test(month)) rates[month] = rate(work);
  if (/^\d{4}-\d{2}$/.test(current)) rates[current] = rate(recentUsd);
  return rates;
}

/** SQL for a run's subscription price: cost_usd × the rate of its month, 1 for a month without one. */
export function subscriptionSql(rates, { cost = "cost_usd", month = "substr(COALESCE(started_at, finished_at), 1, 7)" } = {}) {
  const cases = Object.entries(rates)
    .filter(([key, rate]) => /^\d{4}-\d{2}$/.test(key) && Number.isFinite(rate))
    .map(([key, rate]) => `WHEN '${key}' THEN ${rate.toFixed(8)}`);
  return cases.length ? `${cost} * CASE ${month} ${cases.join(" ")} ELSE 1 END` : null;
}
