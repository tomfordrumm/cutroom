import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { monthRates, planFromAccount, subscriptionSql } from "../src/subscription.js";

test("the plan comes from the account's rate-limit tier", () => {
  assert.deepEqual(planFromAccount({ organizationRateLimitTier: "default_claude_max_20x" }), { name: "Max 20x", usd: 200 });
  assert.deepEqual(planFromAccount({ userRateLimitTier: "default_claude_max_5x" }), { name: "Max 5x", usd: 100 });
  assert.deepEqual(planFromAccount({ organizationRateLimitTier: "default_claude_ai", organizationType: "claude_pro" }), { name: "Pro", usd: 20 });
  assert.equal(planFromAccount({ organizationType: "claude_team" }), null);
  assert.equal(planFromAccount(null), null);
});

test("a month's plan is split over its work, never dearer than the API", () => {
  const rates = monthRates({ planUsd: 200, months: { "2026-10": 4000, "2026-11": 100 }, recentUsd: 1000, current: "2026-12" });
  assert.equal(rates["2026-10"], 0.05);
  assert.equal(rates["2026-11"], 1);
  // The month that is not over uses the last 30 days.
  assert.equal(rates["2026-12"], 0.2);
  assert.deepEqual(monthRates({ planUsd: null, months: { "2026-10": 4000 }, recentUsd: 0, current: "2026-12" }), {});
  assert.equal(subscriptionSql({}), null);
  assert.equal(subscriptionSql({ "x'; DROP": 1 }), null);
});

test("runs are priced by their month's share of the plan", async () => {
  const data = mkdtempSync(path.join(tmpdir(), "cutroom-sub-"));
  const home = path.join(data, "home");
  process.env.CUTROOM_DATA = data;
  process.env.HOME = home;
  const { mkdirSync } = await import("node:fs");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { organizationRateLimitTier: "default_claude_max_20x" } }));
  const { db, setSetting } = await import("../src/db.js");
  const { recordRun, usageSummary, videoUsage } = await import("../src/usage.js");
  const id = Number(db.prepare("INSERT INTO videos (title, brief, stage, created_at, updated_at) VALUES ('a', '', 'draft', ?, ?)").run(new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
  const day = (iso) => ({ startedAt: iso, finishedAt: iso });
  recordRun({ videoId: id, version: 1, agent: "claude", usage: { costUsd: 2000 }, ...day("2026-10-03T10:00:00.000Z") });
  recordRun({ videoId: id, version: 2, agent: "claude", usage: { costUsd: 2000 }, ...day("2026-10-20T10:00:00.000Z") });
  recordRun({ videoId: id, version: 3, agent: "codex", usage: null, ...day("2026-10-21T10:00:00.000Z") });

  let usage = videoUsage(id);
  assert.equal(usage.total.costUsd, 4000);
  assert.equal(usage.total.subscriptionUsd, 200);
  assert.equal(usage.versions[1].subscriptionUsd, 100);
  const summary = usageSummary();
  assert.equal(summary.subscription.plan.name, "Max 20x");
  assert.equal(summary.byMonth[0].subscriptionUsd, 200);

  // The author's own figure wins over the account's plan.
  setSetting("claudePlanUsd", 40);
  usage = videoUsage(id);
  assert.equal(usage.total.subscriptionUsd, 40);
  assert.equal(usageSummary().subscription.plan.auto, false);
});
