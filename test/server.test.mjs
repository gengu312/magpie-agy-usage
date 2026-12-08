import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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

  const res = await fetch(`http://127.0.0.1:${sharedPort}/api/health`);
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

    // 2. Origin: null -> 403
    const rNull = await rawRequest({
      reqPath: "/api/usage",
      headers: { Host: ownHost, Origin: "null" },
    });
    assert.equal(rNull.status, 403);

    // 3. POST /api/refresh with text/plain (even without Origin) -> 403, no agy run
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
      headers: { Host: ownHost, "Content-Type": "text/plain" },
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

    // 6. GET /api/usage with DNS-rebound Host -> 403
    const r6 = await rawRequest({
      reqPath: "/api/usage",
      headers: { Host: `evil.example:${svc.port}` },
    });
    assert.equal(r6.status, 403);

    // 7. Same-origin legitimate requests succeed, have no ACAO, and never leak managementKey
    const okStatus = await rawRequest({
      reqPath: "/api/t3/status",
      headers: { Host: ownHost, Origin: ownOrigin },
    });
    assert.equal(okStatus.status, 200);
    assert.equal(okStatus.headers["access-control-allow-origin"], undefined);
    const statusJson = JSON.parse(okStatus.text);
    assert.equal("managementKey" in statusJson, false);

    const okUsage = await rawRequest({
      reqPath: "/api/usage",
      headers: { Host: ownHost, Origin: ownOrigin },
    });
    assert.equal(okUsage.status, 200);
    assert.equal(okUsage.text.includes(svc.store.t3.managementKey), false);

    const okWire = await rawRequest({
      method: "POST",
      reqPath: "/api/t3/wire",
      headers: { Host: ownHost, Origin: ownOrigin, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(okWire.status, 200);
    const wiredSettings = JSON.parse(fs.readFileSync(t3SettingsPath, "utf8"));
    assert.ok(wiredSettings.usageLimitSources["magpie-agy-usage"]);
  } finally {
    await svc.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
