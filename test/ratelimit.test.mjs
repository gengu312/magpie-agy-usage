import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { QuotaStore } from "../service/ratelimit.mjs";
import { createApp } from "../service/server.mjs";

const MOCK_USAGE = {
  description: "",
  groups: [
    {
      name: "Gemini Models",
      description: "",
      buckets: [
        { id: "gemini-5h", name: "5h", window: "5h", remainingFraction: 0.9, resetTime: null, disabled: false, description: "" },
      ],
    },
  ],
};

test("QuotaStore enforces 60s cooldown, concurrent dedup, and persistent cache", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-rate-"));
  const cacheFile = path.join(tmp, "cache.json");
  let clock = 1_700_000_000_000;
  let calls = 0;

  const instances = [
    { id: "default", label: "Default CLI", source: "cli", geminiHome: null, configDir: tmp, exists: true },
  ];

  try {
    const store = new QuotaStore({
      cacheFile,
      cooldownMs: 60_000,
      now: () => clock,
      runner: async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return MOCK_USAGE;
      },
    });

    // Concurrent calls for the same instance spawn only once
    const [r1, r2] = await Promise.all([
      store.refreshInstance(instances[0]),
      store.refreshInstance(instances[0]),
    ]);
    assert.equal(calls, 1);
    assert.equal(r1.outcome, "refreshed");
    assert.equal(r2.outcome, "refreshed");

    // Immediate second attempt is blocked by cooldown
    clock += 10_000;
    const r3 = await store.refreshInstance(instances[0]);
    assert.equal(r3.outcome, "cooldown");
    assert.equal(r3.cooldownSeconds, 50);
    assert.equal(calls, 1);

    // Reload from disk cache preserves cached data and cooldown
    const reloaded = new QuotaStore({
      cacheFile,
      cooldownMs: 60_000,
      now: () => clock,
      runner: async () => {
        calls += 1;
        return MOCK_USAGE;
      },
    });
    const snap = reloaded.snapshot(instances);
    assert.equal(snap[0].status, "ok");
    assert.equal(snap[0].cooldownSeconds, 50);
    assert.equal(snap[0].data.groups[0].buckets[0].remainingFraction, 0.9);

    // After 60s passes, refresh is allowed again
    clock += 51_000;
    const r4 = await reloaded.refreshInstance(instances[0]);
    assert.equal(r4.outcome, "refreshed");
    assert.equal(calls, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("HTTP server GET /api/usage never triggers CLI and POST /api/refresh respects cooldown", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-http-"));
  const cacheFile = path.join(tmp, "cache.json");
  let clock = 1_700_000_000_000;
  let calls = 0;

  const instances = [
    { id: "default", label: "Default CLI", source: "cli", geminiHome: null, configDir: tmp, exists: true },
  ];

  const { server, uiToken } = createApp({
    cacheFile,
    now: () => clock,
    discoverInstances: () => instances,
    runner: async () => {
      calls += 1;
      return MOCK_USAGE;
    },
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const authHeaders = { "X-Agy-Token": uiToken };
  const jsonHeaders = { "Content-Type": "application/json", "X-Agy-Token": uiToken };

  try {
    const usageRes = await fetch(`${base}/api/usage`, { headers: authHeaders });
    const usageJson = await usageRes.json();
    assert.equal(usageRes.status, 200);
    assert.equal(calls, 0);
    assert.equal(usageJson.instances[0].status, "idle");

    const ref1 = await fetch(`${base}/api/refresh`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ instanceId: "default" }),
    });
    const ref1Json = await ref1.json();
    assert.equal(ref1Json.results[0].outcome, "refreshed");
    assert.equal(calls, 1);

    const ref2 = await fetch(`${base}/api/refresh`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ instanceId: "default" }),
    });
    const ref2Json = await ref2.json();
    assert.equal(ref2Json.results[0].outcome, "cooldown");
    assert.equal(calls, 1);

    // Settings API persists viewMode, maskAccounts, custom instance order, and hidden instances
    const setRes = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ viewMode: "list", maskAccounts: true, order: ["t3:b", "default"], hidden: ["default"] }),
    });
    const setJson = await setRes.json();
    assert.equal(setRes.status, 200);
    assert.equal(setJson.viewMode, "list");
    assert.equal(setJson.maskAccounts, true);
    assert.deepEqual(setJson.order, ["t3:b", "default"]);
    assert.deepEqual(setJson.hidden, ["default"]);

    const usage2 = await (await fetch(`${base}/api/usage`, { headers: authHeaders })).json();
    assert.equal(usage2.viewMode, "list");
    assert.equal(usage2.maskAccounts, true);
    assert.deepEqual(usage2.order, ["t3:b", "default"]);
    assert.deepEqual(usage2.hidden, ["default"]);

    // Refresh all skips hidden instances
    clock += 61_000;
    const refHidden = await fetch(`${base}/api/refresh`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ instanceId: "all" }),
    });
    const refHiddenJson = await refHidden.json();
    assert.equal(refHidden.status, 200);
    assert.deepEqual(refHiddenJson.results, []);
    assert.equal(calls, 1);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('account discovery and usage never overlap for the same instance', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-serial-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inst = { id: 'test', exists: true };
  for (const accountFirst of [true, false]) {
    const events = [];
    const store = new QuotaStore({
      cacheFile: path.join(dir, `${accountFirst}.json`),
      runner: async () => {
        events.push('usage');
        await Promise.resolve();
        events.push('done');
        return MOCK_USAGE;
      },
      accountRunner: async () => {
        events.push('account');
        await Promise.resolve();
        events.push('ready');
        return 'test';
      },
    });
    const first = accountFirst ? store.ensureAccounts([inst]) : store.refreshInstance(inst);
    const second = accountFirst ? store.refreshInstance(inst) : store.ensureAccounts([inst]);
    await Promise.all([first, second]);
    assert.deepEqual(events, accountFirst ? ['account', 'ready', 'usage', 'done'] : ['usage', 'done', 'account', 'ready']);
  }
});
