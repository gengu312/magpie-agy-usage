import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { createApp } from "../service/server.mjs";
import { autoResetMode } from "../service/history.mjs";

test("auto-reset matches only a known policy for the exact account", () => {
  const output = "● alice@example.test uses a reset by itself before one expires\n" +
    "● bob@example.test uses a reset by itself when its week runs out";
  assert.equal(autoResetMode(output, "alice@example.test"), "expiring");
  assert.equal(autoResetMode(output, "bob@example.test"), "week");
  assert.equal(autoResetMode(output, "alice"), undefined);
  assert.equal(autoResetMode("● alice unknown policy", "alice"), undefined);
});

async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("history uses the authenticated and enabled Magpie account's exact identity", async (t) => {
  const user = "example+tag@example.test";
  const at = "2026-12-10T18:00:00+08:00";
  const point = { at, left: 38.5, privateField: "discard" };
  const otherLines = [{ name: "Other account", points: [point] }];
  const history = {
    data: [
      { provider: "codex", user, lines: otherLines },
      { provider: "remote/codex", user: `other-${user}`, lines: otherLines },
      { provider: "remote/codex", user: "work & test", lines: otherLines },
      {
        provider: "remote/codex",
        user,
        lines: [
          { name: "Weekly", points: [point, { at, left: 0 }, { at, left: 100 }] },
          { name: "Invalid points", points: [{ at, left: null }, { at, left: 101 }, { at: "invalid", left: 12 }] },
        ],
      },
    ],
  };
  let historyResponse = history;
  let historyStatus = 200;
  const requests = [];
  const gateway = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/magpie/quotas?kept=1") {
      const windows = [{ name: "Weekly", used: 20 }];
      res.end(JSON.stringify({
        data: [
          { provider: "remote/codex", user: user.toUpperCase(), alias: "work & test", windows },
          { provider: "remote/codex", alias: "missing-user", windows },
        ],
      }));
      return;
    }
    res.statusCode = historyStatus;
    res.end(JSON.stringify(historyResponse));
  });
  const magpieUrl = await listen(t, gateway);
  const store = {
    extraProviders: { enabled: true, enabledProviders: ["codex"] },
    hidden: [],
    t3: {},
    ensureAccounts: async () => {},
    getPublicSettings: () => ({}),
    snapshot: () => [],
  };
  const app = createApp({ store, magpieUrl, discoverInstances: () => [] });
  const base = await listen(t, app.server);
  const id = "magpie:codex:remote:work & test";
  const query = `id=${encodeURIComponent(id)}`;
  const request = (queryString, token = app.uiToken) => fetch(`${base}/api/history?${queryString}`, {
    headers: { Origin: "null", ...(token && { "X-Agy-Token": token }) },
  });

  assert.equal((await request(query, "")).status, 403);
  assert.equal((await request("")).status, 400);
  assert.equal((await request(`${query}&id=other`)).status, 400);
  assert.equal((await request("id=local%3Acodex")).status, 404);
  store.extraProviders.enabled = false;
  assert.equal((await request(query)).status, 404);
  assert.deepEqual(requests, []);

  store.extraProviders.enabled = true;
  store.extraProviders.enabledProviders = ["claude"];
  assert.equal((await request(query)).status, 404);
  store.extraProviders.enabledProviders = [];
  store.hidden = [id];
  assert.equal((await request(query)).status, 404);
  store.hidden = [];
  assert.equal((await request("id=magpie%3Acodex%3Aremote%3Awork")).status, 404);
  const anonymous = await request("id=magpie%3Acodex%3Aremote%3Amissing-user");
  assert.equal(anonymous.status, 200);
  assert.deepEqual(await anonymous.json(), { ok: true, lines: [] });
  assert.deepEqual(requests, [{ method: "GET", url: "/v1/magpie/quotas?kept=1" }]);

  const response = await request(query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ok: true,
    lines: [{
      name: "Weekly",
      points: [38.5, 0, 100].map((left) => ({ at: "2026-12-10T10:00:00.000Z", left })),
    }],
  });
  assert.deepEqual(requests.at(-1), {
    method: "GET",
    url: "/v1/magpie/quotas/history?days=7&provider=remote%2Fcodex&user=example%2Btag%40example.test",
  });

  const usage = await fetch(`${base}/api/usage`, { headers: { "X-Agy-Token": app.uiToken } });
  const account = (await usage.json()).extraAccounts.find((entry) => entry.id === id);
  assert.ok(account);
  assert.equal("user" in account, false);

  historyResponse = { data: history.data.slice(0, -1) };
  assert.deepEqual(await (await request(query)).json(), { ok: true, lines: [] });

  historyResponse = { detail: "private upstream error" };
  historyStatus = 503;
  const failed = await request(query);
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { ok: false, error: "Could not load Magpie quota history" });
});
