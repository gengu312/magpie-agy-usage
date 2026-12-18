import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getDefaultDataDir, resolveDataDir } from "../service/ratelimit.mjs";
import { startService } from "../service/server.mjs";

test("startService takes over port automatically after Magpie rolling restart", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-server-"));
  const cacheFile = path.join(tmpDir, "cache.json");

  const first = await startService({
    port: 0,
    host: "127.0.0.1",
    quiet: true,
    cacheFile,
    discoverInstances: () => [{ id: "default", name: "Default", kind: "default", homeDir: tmpDir }],
  });

  assert.equal(first.listening, true);
  assert.equal(typeof first.port, "number");
  const sharedPort = first.port;

  // Simulate Magpie starting the new plugin-host while the old one still holds the port.
  const second = await startService({
    port: sharedPort,
    host: "127.0.0.1",
    quiet: true,
    retryOnBusy: true,
    retryDelayMs: 25,
    cacheFile,
    discoverInstances: () => [
      { id: "default", name: "Default", kind: "default", homeDir: tmpDir },
      { id: "t3:a", name: "T3 A", kind: "t3", homeDir: tmpDir },
    ],
  });

  // Must return immediately without blocking startup.
  assert.equal(second.listening, false);
  assert.equal(second.reused, true);

  // Now simulate the old plugin-host exiting and releasing the port.
  await first.close();

  const takenPort = await second.ready;
  assert.equal(takenPort, sharedPort);
  assert.equal(second.listening, true);

  const res = await fetch(`http://127.0.0.1:${sharedPort}/api/health`, {
    headers: { "X-Agy-Token": second.uiToken },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.instancesCount, 2);

  await second.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("HTTP service blocks cross-origin, DNS rebinding, non-JSON POSTs, and never exposes managementKey", async () => {
  const http = await import("node:http");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-sec-"));
  const cacheFile = path.join(tmpDir, "cache.json");
  const t3SettingsPath = path.join(tmpDir, "settings.json");
  fs.writeFileSync(t3SettingsPath, JSON.stringify({ usageLimitSources: {} }), "utf8");

  let agyRuns = 0;
  const svc = await startService({
    port: 0,
    host: "127.0.0.1",
    quiet: true,
    cacheFile,
    t3SettingsPath,
    discoverInstances: () => [
      { id: "default", name: "Default", source: "default", configDir: path.join(tmpDir, ".gemini") },
    ],
    runner: async () => {
      agyRuns += 1;
      return { groups: [] };
    },
  });

  const rawRequest = ({ method = "GET", reqPath = "/", headers = {}, body = null }) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port: svc.port, method, path: reqPath, headers },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              headers: res.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
      req.on("error", reject);
      if (body !== null) req.write(body);
      req.end();
    });

  const ownOrigin = `http://127.0.0.1:${svc.port}`;
  const ownHost = `127.0.0.1:${svc.port}`;

  try {
    // 1. GET /api/t3/status from evil origin -> 403 and no ACAO header
    const r1 = await rawRequest({
      reqPath: "/api/t3/status",
      headers: { Host: ownHost, Origin: "https://evil.example" },
    });
    assert.equal(r1.status, 403);
    assert.equal(r1.headers["access-control-allow-origin"], undefined);

    // 2. Origin: null WITHOUT token -> 403 and no ACAO header
    const rNullNoTok = await rawRequest({
      reqPath: "/api/usage",
      headers: { Host: ownHost, Origin: "null" },
    });
    assert.equal(rNullNoTok.status, 403);
    assert.equal(rNullNoTok.headers["access-control-allow-origin"], undefined);

    // 2b. Origin: null WITH valid token (Magpie sandboxed iframe) -> 200 WITH ACAO header
    const rNullWithTok = await rawRequest({
      reqPath: "/api/usage",
      headers: { Host: ownHost, Origin: "null", "X-Agy-Token": svc.uiToken },
    });
    assert.equal(rNullWithTok.status, 200);
    assert.equal(rNullWithTok.headers["access-control-allow-origin"], "*");
    assert.equal(rNullWithTok.text.includes(svc.store.t3.managementKey), false);

    // 2c. OPTIONS preflight on /api/usage -> 204 with CORS headers allowing X-Agy-Token
    const rOpt = await rawRequest({
      method: "OPTIONS",
      reqPath: "/api/usage",
      headers: { Host: ownHost, Origin: "null" },
    });
    assert.equal(rOpt.status, 204);
    assert.equal(rOpt.headers["access-control-allow-origin"], "*");
    assert.match(String(rOpt.headers["access-control-allow-headers"] || ""), /X-Agy-Token/i);

    // 2d. GET /ui/ injects <meta name="agy-token"> with no-store and NO ACAO header
    const rUi = await rawRequest({
      reqPath: "/ui/",
      headers: { Host: ownHost },
    });
    assert.equal(rUi.status, 200);
    assert.equal(rUi.headers["cache-control"], "no-store");
    assert.equal(rUi.headers["access-control-allow-origin"], undefined);
    assert.ok(rUi.text.includes(`<meta name="agy-token" content="${svc.uiToken}">`));

    // 3. POST /api/refresh with text/plain (even with token) -> 403, no agy run
    const r3a = await rawRequest({
      method: "POST",
      reqPath: "/api/refresh",
      headers: { Host: ownHost, Origin: "https://evil.example", "Content-Type": "text/plain" },
      body: "{}",
    });
    assert.equal(r3a.status, 403);
    const r3b = await rawRequest({
      method: "POST",
      reqPath: "/api/refresh",
      headers: { Host: ownHost, "Content-Type": "text/plain", "X-Agy-Token": svc.uiToken },
      body: "{}",
    });
    assert.equal(r3b.status, 403);
    assert.equal(agyRuns, 0);

    // 4. POST /api/t3/wire from evil origin -> 403, settings untouched
    const r4 = await rawRequest({
      method: "POST",
      reqPath: "/api/t3/wire",
      headers: { Host: ownHost, Origin: "https://evil.example", "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(r4.status, 403);
    assert.deepEqual(JSON.parse(fs.readFileSync(t3SettingsPath, "utf8")).usageLimitSources, {});

    // 5. POST /api/settings from evil origin -> 403
    const r5 = await rawRequest({
      method: "POST",
      reqPath: "/api/settings",
      headers: { Host: ownHost, Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ aliases: { default: "pwned" } }),
    });
    assert.equal(r5.status, 403);
    assert.equal(svc.store.aliases.default, undefined);

    // 6. GET /api/usage and /ui/ with DNS-rebound Host -> 403
    const r6 = await rawRequest({
      reqPath: "/api/usage",
      headers: { Host: `evil.example:${svc.port}`, "X-Agy-Token": svc.uiToken },
    });
    assert.equal(r6.status, 403);
    const r6ui = await rawRequest({
      reqPath: "/ui/",
      headers: { Host: `evil.example:${svc.port}` },
    });
    assert.equal(r6ui.status, 403);

    // 7. Legitimate requests with token succeed, carry ACAO *, and never leak managementKey
    const okStatus = await rawRequest({
      reqPath: "/api/t3/status",
      headers: { Host: ownHost, Origin: ownOrigin, "X-Agy-Token": svc.uiToken },
    });
    assert.equal(okStatus.status, 200);
    assert.equal(okStatus.headers["access-control-allow-origin"], "*");
    const statusJson = JSON.parse(okStatus.text);
    assert.equal("managementKey" in statusJson, false);

    const okUsage = await rawRequest({
      reqPath: "/api/usage",
      headers: { Host: ownHost, Origin: ownOrigin, "X-Agy-Token": svc.uiToken },
    });
    assert.equal(okUsage.status, 200);
    assert.equal(okUsage.text.includes(svc.store.t3.managementKey), false);

    const okWire = await rawRequest({
      method: "POST",
      reqPath: "/api/t3/wire",
      headers: {
        Host: ownHost,
        Origin: "null",
        "Content-Type": "application/json",
        "X-Agy-Token": svc.uiToken,
      },
      body: "{}",
    });
    assert.equal(okWire.status, 200);
    assert.equal(okWire.headers["access-control-allow-origin"], "*");
    const wiredSettings = JSON.parse(fs.readFileSync(t3SettingsPath, "utf8"));
    assert.ok(wiredSettings.usageLimitSources["magpie-agy-usage"]);

    const refresh = rawRequest({
      method: "POST",
      reqPath: "/api/t3/refresh",
      headers: { Host: ownHost, Origin: "null", "Content-Type": "application/json", "X-Agy-Token": svc.uiToken },
      body: "{}",
    });
    let source;
    for (let i = 0; i < 100; i++) {
      const settings = JSON.parse(fs.readFileSync(t3SettingsPath, "utf8"));
      source = new URL(settings.usageLimitSources["magpie-agy-usage"].url);
      if (source.searchParams.has("refresh")) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(source.searchParams.has("refresh"));
    const read = await rawRequest({
      reqPath: source.pathname + source.search,
      headers: { Host: ownHost, Authorization: `Bearer ${svc.store.t3.managementKey}` },
    });
    assert.equal(read.status, 200);
    assert.deepEqual(JSON.parse((await refresh).text), { ok: true, received: true });
    assert.equal(agyRuns, 0);
  } finally {
    await svc.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveDataDir prefers Magpie directory in auto mode and supports default fallback", () => {
  const customMagpieDir = path.join(os.tmpdir(), "custom-magpie-profile");
  const expectedCustom = path.join(path.resolve(customMagpieDir), "plugin-data", "magpie-agy-usage");
  assert.equal(resolveDataDir({ magpieDir: customMagpieDir, dataDirMode: "auto" }), expectedCustom);
  assert.equal(resolveDataDir({ magpieDir: "", dataDirMode: "auto" }), getDefaultDataDir());
  assert.equal(resolveDataDir({ magpieDir: customMagpieDir, dataDirMode: "default" }), getDefaultDataDir());
});

test("UI sets frame-ancestors CSP, /ui/icon.svg is token-free, and token 403 includes INVALID_UI_TOKEN", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-opts-"));
  const customMagpieDir = path.join(tmpDir, "magpie-profile");
  const svc = await startService({
    port: 0,
    host: "127.0.0.1",
    quiet: true,
    magpieDir: customMagpieDir,
    dataDirMode: "auto",
    discoverInstances: () => [],
  });
  try {
    const uiRes = await fetch(`http://127.0.0.1:${svc.port}/ui/`);
    assert.equal(uiRes.status, 200);
    const csp = uiRes.headers.get("content-security-policy") || "";
    assert.ok(csp.includes("frame-ancestors"));
    assert.ok(csp.includes("http://127.0.0.1:*"));
    assert.ok(csp.includes("wails:"));
    assert.ok(csp.includes("http://wails.localhost"));

    const iconRes = await fetch(`http://127.0.0.1:${svc.port}/ui/icon.svg`);
    assert.equal(iconRes.status, 200);

    const badTokenRes = await fetch(`http://127.0.0.1:${svc.port}/api/usage`, {
      headers: { "X-Agy-Token": "wrong-token" },
    });
    assert.equal(badTokenRes.status, 403);
    const badJson = await badTokenRes.json();
    assert.equal(badJson.code, "INVALID_UI_TOKEN");

    const okUsage = await fetch(`http://127.0.0.1:${svc.port}/api/usage`, {
      headers: { "X-Agy-Token": svc.uiToken },
    });
    assert.equal(okUsage.status, 200);
    const usageJson = await okUsage.json();
    assert.equal(usageJson.dataDir, path.join(customMagpieDir, "plugin-data", "magpie-agy-usage"));
    assert.equal(usageJson.dataDirMode, "auto");

    const planRes = await fetch(`http://127.0.0.1:${svc.port}/api/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Agy-Token": svc.uiToken },
      body: JSON.stringify({ plans: { "t3:antigravity": "Ultra" } }),
    });
    assert.equal(planRes.status, 200);
    const planJson = await planRes.json();
    assert.equal(planJson.plans["t3:antigravity"], "Ultra");
  } finally {
    await svc.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extra-only refresh, failed loads and account actions through authenticated UI', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-account-'));
  const calls = [];
  const id = 'magpie:codex:home';
  const account = { id, source: 'magpie', rawProvider: 'codex', provider: 'codex', windows: [] };
  Object.defineProperty(account, 'user', { value: 'hidden@example.test' });
  let offline = false;
  const svc = await startService({
    port: 0, quiet: true, cacheFile: path.join(dir, 'cache.json'),
    t3SettingsPath: path.join(dir, 'settings.json'), discoverInstances: () => [],
    magpieUrl: 'http://127.0.0.1:3425',
    loadExtraProviders: async ({ forceLive }) => {
      calls.push(forceLive ? 'live' : 'cache');
      if (offline) throw Error('Offline');
      await new Promise(resolve => setTimeout(resolve, 30));
      return [account];
    },
    accountAction: async (entry, body) => {
      assert.equal(entry.user, account.user);
      calls.push(body.action);
      return {};
    },
  });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const api = (route, body, token = svc.uiToken) => fetch(`http://127.0.0.1:${svc.port}/api/${route}`, {
    headers: { 'X-Agy-Token': token, 'Content-Type': 'application/json', Origin: 'null' },
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
  });
  const inspect = { id, action: 'inspect' };
  assert.equal((await api('account', inspect)).status, 409);
  svc.store.updateSettings({ extraProviders: { enabled: true } });
  const results = await Promise.all(Array.from({ length: 6 }, async () => (await api('usage')).json()));
  assert.deepEqual(calls, ['cache']);
  assert.equal(results.every(r => r.extraAccounts[0].canManage && !r.extraAccounts[0].user), true);
  assert.equal((await api('account', { ...inspect, binding: 'previous-login' })).status, 409);
  inspect.binding = results[0].extraAccounts[0].binding;
  assert.equal((await api('account', inspect, 'invalid')).status, 403);
  svc.store.updateSettings({ hidden: [id] });
  assert.equal((await api('account', inspect)).status, 409);
  svc.store.updateSettings({ hidden: [] });
  assert.equal((await api('account', inspect)).status, 200);
  const refresh = { ...inspect, action: 'refresh' };
  assert.equal((await api('account', refresh)).status, 200);
  assert.equal((await api('account', refresh)).status, 429);
  offline = true;
  const response = await api('refresh', { instanceId: 'extra' });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.extraStatus.readError, true);
  assert.equal(data.extraAccounts[0].id, id);
  assert.equal(data.extraAccounts[0].canManage, false);
  assert.equal((await api('account', inspect)).status, 409);
  assert.deepEqual(calls, ['cache', 'inspect', 'refresh', 'cache', 'live']);
});

test('sidebar preview follows the real T3 response, including persisted account choices', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-preview-'));
  const t3SettingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(t3SettingsPath, JSON.stringify({ providerInstances: {
    work: { driver: 'codex' }, pi: { driver: 'pi' }, old: { driver: 'codex', enabled: false },
  } }));
  const id = 'magpie:codex:test';
  const svc = await startService({
    port: 0, quiet: true, cacheFile: path.join(dir, 'cache.json'), t3SettingsPath,
    discoverInstances: () => [],
    loadExtraProviders: async () => [{ id, provider: 'codex', windows: [{ window: '5h', usedPercent: 42 }] }],
  });
  t.after(async () => {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${svc.port}`;
  const headers = { 'X-Agy-Token': svc.uiToken, 'Content-Type': 'application/json' };
  const preview = `${base}/api/t3/preview`;
  assert.equal((await fetch(preview)).status, 403);
  for (const accountTargets of [{}, { [id]: ['pi'] }, { [id]: [] }]) {
    const saved = await fetch(`${base}/api/settings`, {
      method: 'POST', headers, body: JSON.stringify({ extraProviders: { enabled: true, accountTargets } }),
    });
    assert.equal(saved.status, 200);
    const { targets } = await (await fetch(preview, { headers })).json();
    const { accounts } = await (await fetch(`${base}/v1/t3/quotas`, {
      headers: { Authorization: `Bearer ${svc.store.t3.managementKey}` },
    })).json();
    assert.deepEqual(targets.map(t => t.id), ['work', 'pi']);
    assert.deepEqual(targets.filter(t => t.windows.length).map(t => t.id), accountTargets[id] || ['work']);
    for (const target of targets) {
      assert.deepEqual(target.windows, accounts.find(a => a.providerInstanceId === target.id)?.windows || []);
    }
  }
});
