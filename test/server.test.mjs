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
