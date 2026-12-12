import assert from "node:assert/strict";
import test from "node:test";
import { fetchMagpieQuotaHistory } from "../service/history.mjs";
import "../page/insights.js";

const { estimate } = globalThis.AgyInsights;
const hour = 3600000;
const start = Date.UTC(2026, 11, 11);
const time = (hours) => new Date(start + hours * hour).toISOString();
const point = (hours, left) => ({ at: time(hours), left, start: time(0), resetsAt: time(72) });
const current = { resetTime: time(72), remainingFraction: 0.6 };
const now = start + 24 * hour;
const samples = [point(20, 80), point(23, 65), point(24, 60)];

test("pace uses the current cycle only and caps the budget at the remaining balance", () => {
  const earlier = { ...point(-10, 96), start: time(-72), resetsAt: time(0) };
  const result = estimate([earlier, ...samples], current, now);
  assert.equal(result.hourly, 5);
  assert.equal(result.budget, 30);
  assert.equal(result.used, 40);
  assert.equal(Math.round(result.elapsed), 33);
  assert.equal(result.exhaustion, start + 36 * hour);
  const slow = [point(49, 61), point(50, 60), point(51, 60)];
  const nearReset = estimate(slow, current, start + 51 * hour);
  assert.equal(nearReset.budget, 60);
  assert.equal(nearReset.exhaustion, null);
});

test("forecast waits for fresh, matching readings with enough time since the last refill", () => {
  assert.equal(estimate(samples, current, now + 2 * hour), null);
  assert.equal(estimate(samples, current, now - hour), null);
  assert.equal(estimate(samples, { ...current, resetTime: time(24) }, now), null);
  assert.equal(estimate(samples, { ...current, remainingFraction: 0.5 }, now), null);
  assert.equal(estimate([{ at: time(24), left: 60 }], current, now), null);
  assert.equal(estimate(samples.slice(1), current, now).hourly, undefined);
  assert.equal(estimate([point(21, 20), ...samples.slice(1)], current, now).hourly, undefined);
  assert.equal(estimate([point(23.8, 70), point(23.9, 65), point(24, 60)], current, now).hourly, undefined);
});

test("history allows 7 or 30 days, orders readings and retains only valid cycle metadata", async (t) => {
  const days = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    days.push(new URL(url).searchParams.get("days"));
    const points = [
      { ...point(24, 60), private: "discard" },
      { ...point(20, 80), start: time(25) },
    ];
    return Response.json({ data: [{ provider: "codex", user: "example", lines: [{ name: "Weekly", points }] }] });
  });
  const account = { rawProvider: "codex", user: "Example" };
  for (const range of [30, "30", 45, undefined]) {
    const lines = await fetchMagpieQuotaHistory(account, { days: range });
    assert.deepEqual(lines[0].points, [{ at: time(20), left: 80 }, point(24, 60)]);
  }
  assert.deepEqual(days, ["30", "30", "7", "7"]);
});

test("CSV includes only the data series and their timestamps and percentages", () => {
  const csv = globalThis.AgyInsights.toCsv([[{ ...point(24, 60), name: "secret" }], [{ at: time(25), left: 0 }]]);
  assert.deepEqual(csv.split("\r\n"), [
    "series,at_utc,remaining_percent,start_utc,reset_utc",
    `1,${time(24)},60,${time(0)},${time(72)}`,
    `2,${time(25)},0,,`,
  ]);
});
