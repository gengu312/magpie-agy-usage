import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createExtraCache } from "../service/extra-cache.mjs";
import { loadExtraProviderAccounts } from "../service/providers.mjs";

test("six simultaneous reads share one load and live requests respect the gateway cooldown", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
  const calls = [];
  const cache = createExtraCache(async ({ forceLive }) => {
    calls.push(forceLive);
    return [{ id: String(calls.length) }];
  });
  const reads = Array.from({ length: 6 }, () => cache.get());
  assert.equal(cache.status().refreshing, true);
  assert.deepEqual(await Promise.all(reads), Array(6).fill([{ id: "1" }]));
  await cache.get();
  assert.deepEqual(calls, [false]);
  const refresh = () => cache.get({ forceLive: true });
  await Promise.all([refresh(), refresh(), cache.get()]);
  assert.equal(Date.parse(cache.status().nextAllowedAt), 130_000);
  await refresh();
  assert.deepEqual(calls, [false, true]);
  t.mock.timers.tick(3_000);
  await refresh();
  await cache.get({ codexSource: "both", forceLive: true });
  assert.deepEqual(calls, [false, true, false, false]);
  t.mock.timers.tick(27_000);
  assert.equal(cache.status().nextAllowedAt, null);
  await refresh();
  assert.deepEqual(calls, [false, true, false, false, true]);
});

test("a late cached read cannot overwrite a live refresh or a post-action read", async () => {
  for (const live of [true, false]) {
    let finish;
    const cache = createExtraCache(() => {
      if (finish) return [{ id: "new" }];
      return new Promise((resolve) => { finish = resolve; });
    });
    const old = cache.get();
    await Promise.resolve();
    if (!live) cache.invalidate();
    const fresh = await cache.get({ forceLive: live });
    finish([{ id: "old" }]);
    assert.deepEqual(await old, fresh);
    assert.deepEqual(await cache.get(), [{ id: "new" }]);
    assert.equal(cache.status().refreshing, false);
  }
});

test("gateway failures retain private identities and fresh local snapshots, empty success clears old accounts", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-extra-cache-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function saveBalance(balance) {
    fs.writeFileSync(path.join(dir, "test.jsonl"), JSON.stringify({ rate_limits: { credits: { balance } } }));
  }
  saveBalance(10);
  const data = [{ provider: "codex", alias: "Test", user: "private@example.com", balance: "1 credit" }];
  let response = { ok: true, json: async () => ({ data }) };
  const cache = createExtraCache((options) => loadExtraProviderAccounts({
    ...options,
    codexSessionsDir: dir,
    fetchImpl: async () => response,
  }));
  const read = () => cache.get({ codexSource: "both" });
  const initial = await read();
  assert.equal(initial.length, 2);
  saveBalance(9);
  for (response of [{ ok: false }, { ok: true, json: async () => ({ error: "invalid" }) }]) {
    cache.invalidate();
    const [saved, local] = await read();
    assert.equal(cache.status().readError, true);
    assert.equal(saved.readError, true);
    assert.equal(saved.user, "private@example.com");
    assert.equal(JSON.stringify(saved).includes("private@example.com"), false);
    assert.equal(initial[0].readError, undefined);
    assert.equal(local.balance, "9 credits");
    assert.equal(local.readError, undefined);
  }
  response = { ok: true, json: async () => ({ data: [] }) };
  cache.invalidate();
  assert.deepEqual((await read()).map((a) => a.id), ["local:codex"]);
  assert.equal(cache.status().readError, false);
});

test("failed loads never fall back across gateway or Codex source boundaries", async () => {
  let offline = false;
  const cache = createExtraCache(() => {
    if (offline) throw new Error("offline");
    return [{ id: "a" }];
  });
  await cache.get();
  offline = true;
  cache.invalidate();
  assert.deepEqual(await cache.get({ codexSource: "local" }), []);
  assert.deepEqual(await cache.get({ magpieUrl: "http://127.0.0.1:4321" }), []);
  assert.equal(cache.status().readError, true);
  assert.deepEqual(await cache.get(), [{ id: "a", readError: true }]);
});
