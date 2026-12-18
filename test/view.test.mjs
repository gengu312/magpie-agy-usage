import test from "node:test";
import assert from "node:assert/strict";
import "../page/view.js";

const V = globalThis.AgyQuotaView;

test("formatPercent and toneForFraction handle edge cases", () => {
  assert.equal(V.formatPercent(0), "0%");
  assert.equal(V.formatPercent(1), "100%");
  assert.equal(V.formatPercent(0.9392), "93.9%");
  assert.equal(V.formatPercent(null), "—");

  assert.equal(V.toneForFraction(0.8, false), "good");
  assert.equal(V.toneForFraction(0.35, false), "warn");
  assert.equal(V.toneForFraction(0.1, false), "low");
  assert.equal(V.toneForFraction(1, true), "disabled");
});

test("formatCountdown formats days, hours, and minutes and ignores epoch 0 placeholder", () => {
  const base = Date.parse("2026-12-06T12:00:00Z");
  assert.equal(V.formatCountdown("2026-12-13T01:20:00Z", base), "6d 13h");
  assert.equal(V.formatCountdown("2026-12-06T16:07:00Z", base), "4h 7m");
  assert.equal(V.formatCountdown("2026-12-06T11:50:00Z", base), "0m");
  assert.equal(V.isValidResetTime("1970-01-01T00:00:00Z"), false);
  assert.equal(V.formatCountdown("1970-01-01T00:00:00Z", base), "");
});

test("sortBuckets places 5h before weekly and instanceTitle localizes default CLI", () => {
  const sorted = V.sortBuckets([{ window: "weekly" }, { window: "5h" }]);
  assert.deepEqual(sorted.map((b) => b.window), ["5h", "weekly"]);
  assert.equal(V.instanceTitle({ id: "default", label: "Default CLI" }, "zh-CN"), "本机默认 CLI");
  assert.equal(V.instanceTitle({ id: "t3:work", label: "Work" }, "zh-CN"), "Work");
  assert.equal(
    V.instanceTitle({ id: "t3:antigravity", source: "t3", instanceId: "antigravity", t3DisplayName: "Antigrivity 1" }, "zh-CN"),
    "Antigrivity 1",
  );
  assert.equal(
    V.instanceTitle({ id: "t3:antigravity", source: "t3", instanceId: "antigravity", t3DisplayName: "Antigrivity 1", alias: "Ultra" }, "zh-CN"),
    "Ultra",
  );
  assert.equal(
    V.t3OriginText({ id: "t3:antigravity", source: "t3", instanceId: "antigravity", t3DisplayName: "Antigrivity 1" }, "zh-CN"),
    "T3: Antigrivity 1 (antigravity)",
  );
  assert.equal(
    V.t3OriginText({ id: "t3:antigravity", source: "t3", instanceId: "antigravity", t3DisplayName: "Antigrivity 1 (antigravity)" }, "zh-CN"),
    "T3: Antigrivity 1 (antigravity)",
  );
  assert.equal(V.t3OriginText({ id: "default", source: "cli" }, "zh-CN"), "");
  assert.equal(
    V.disabledLabel(
      { window: "5h", disabled: true, description: "You have hit your weekly limit" },
      { buckets: [{ window: "weekly", remainingFraction: 0 }] },
      "zh-CN",
    ),
    "周额度已用尽",
  );
  assert.equal(V.disabledLabel({ window: "5h", disabled: true, description: "" }, { buckets: [] }, "zh-CN"), "暂不适用");
});

test("maskAccount and maskAccountLabel mask emails and labels when enabled", () => {
  assert.equal(V.maskAccount("gzhnbufe@gmail.com", false), "gzhnbufe@gmail.com");
  assert.equal(V.maskAccount("gzhnbufe@gmail.com", true), "gz***@gmail.com");
  assert.equal(V.maskAccount("ab@example.com", true), "a***@example.com");
  assert.equal(V.maskAccount("myaccount", true), "my***t");
  assert.equal(V.maskAccountLabel("alice@example.com · Pro", true), "al***@example.com · Pro");
  assert.equal(V.maskAccountLabel("Local Codex · plus", true), "Local Codex · plus");
  assert.equal(V.bucketLabel({ window: "daily" }, "zh-CN"), "每日窗口");
  assert.equal(V.windowTag({ window: "monthly" }, "en"), "30d");
});

test('sign-in errors distinguish stale quota from a missing snapshot', () => {
  const inst = { error: 'Command failed: /private/agy usage --json Error: Please sign in to view account usage.' };
  assert.doesNotMatch(V.usageError(inst, 'zh'), /private|缓存/);
  inst.data = { groups: [] };
  inst.lastFetchedAt = '2026-12-12T14:03:22Z';
  assert.match(V.usageError(inst, 'zh'), /缓存.*:03:22/);
  assert.match(V.usageError(inst, 'en'), /cached data/);
});

test('network failures show a short retry message and retain the cache timestamp', () => {
  const inst = {
    error: 'Command failed: /private/agy usage --json Error: Eligibility check failed: Post "https://example.test": EOF',
    data: { groups: [] }, lastFetchedAt: '2026-12-12T14:18:26Z',
  };
  assert.match(V.usageError(inst, 'zh'), /网络.*缓存.*:18:26/);
  assert.doesNotMatch(V.usageError(inst, 'zh'), /private|https|登录/);
  assert.match(V.usageError(inst, 'en'), /network.*cached data/);
});

test('formatPlanLabel and planTone normalize subscription tiers', () => {
  assert.equal(V.formatPlanLabel('google ai ultra'), 'Ultra');
  assert.equal(V.formatPlanLabel('google ai pro'), 'Pro');
  assert.equal(V.formatPlanLabel('plus'), 'Plus');
  assert.equal(V.formatPlanLabel('free'), 'Free');
  assert.equal(V.formatPlanLabel(''), '');
  assert.equal(V.planTone('Ultra'), 'ultra');
  assert.equal(V.planTone('Google AI Pro'), 'pro');
  assert.equal(V.planTone('plus'), 'plus');
  assert.equal(V.planTone('Free'), 'free');
});
