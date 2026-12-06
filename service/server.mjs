import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverInstances, resolveAgyBinary } from "./discovery.mjs";
import { DEFAULT_COOLDOWN_MS, QuotaStore } from "./ratelimit.mjs";

export const DEFAULT_PORT = 37412;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.resolve(__dirname, "..", "page");

const UI_ASSETS = {
  "/": { file: "ui.html", mime: "text/html; charset=utf-8" },
  "/ui": { file: "ui.html", mime: "text/html; charset=utf-8" },
  "/ui/": { file: "ui.html", mime: "text/html; charset=utf-8" },
  "/ui/index.html": { file: "ui.html", mime: "text/html; charset=utf-8" },
  "/ui/style.css": { file: "style.css", mime: "text/css; charset=utf-8" },
  "/ui/view.js": { file: "view.js", mime: "application/javascript; charset=utf-8" },
  "/ui/app.js": { file: "app.js", mime: "application/javascript; charset=utf-8" },
  "/ui/icon.svg": { file: "icon.svg", mime: "image/svg+xml" },
};

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(payload);
}

function sendAsset(res, filePath, contentType) {
  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(content);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > 64 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function createApp(options = {}) {
  const agyBin = resolveAgyBinary(options.agyBin);
  const getInstances = options.discoverInstances || (() => discoverInstances(options.discoveryOptions));
  const store =
    options.store ||
    new QuotaStore({
      agyBin,
      cacheFile: options.cacheFile,
      cooldownMs: options.cooldownMs || DEFAULT_COOLDOWN_MS,
      now: options.now,
      runner: options.runner,
    });

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname in UI_ASSETS) {
      const asset = UI_ASSETS[url.pathname];
      sendAsset(res, path.join(PAGE_DIR, asset.file), asset.mime);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      const instances = getInstances();
      sendJson(res, 200, {
        ok: true,
        agyBin,
        cooldownSeconds: Math.ceil(store.cooldownMs / 1000),
        instancesCount: instances.length,
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/usage") {
      const instances = getInstances();
      sendJson(res, 200, {
        ok: true,
        cooldownSeconds: Math.ceil(store.cooldownMs / 1000),
        autoRefreshMinutes: store.autoRefreshMinutes,
        viewMode: store.viewMode,
        order: store.order,
        hidden: store.hidden,
        instances: store.snapshot(instances),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/settings") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
        return;
      }

      try {
        const saved = store.updateSettings(body || {});
        sendJson(res, 200, { ok: true, ...saved });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/refresh") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
        return;
      }

      const instances = getInstances();
      const targetId = typeof body?.instanceId === "string" ? body.instanceId : "all";
      const { results, notFound } = await store.refreshMany(instances, targetId);
      if (notFound) {
        sendJson(res, 404, {
          ok: false,
          error: `Unknown instance: ${targetId}`,
          instances: store.snapshot(instances),
        });
        return;
      }

      sendJson(res, 200, {
        ok: true,
        cooldownSeconds: Math.ceil(store.cooldownMs / 1000),
        autoRefreshMinutes: store.autoRefreshMinutes,
        viewMode: store.viewMode,
        order: store.order,
        hidden: store.hidden,
        results,
        instances: store.snapshot(instances),
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  });

  return { server, store };
}

export function startService(options = {}) {
  const port = Number(options.port ?? (process.env.MAGPIE_PAGE_PORT || process.env.PORT || DEFAULT_PORT));
  const host = options.host || process.env.HOST || "127.0.0.1";
  const { server, store } = createApp(options);

  return new Promise((resolve, reject) => {
    const onError = (err) => {
      if (err && err.code === "EADDRINUSE" && options.quiet) {
        // Another instance (or standalone dev process) already owns this loopback port.
        resolve({ server: null, store, reused: true });
        return;
      }
      reject(err);
    };

    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      if (options.unref && typeof server.unref === "function") {
        server.unref();
      }
      if (!options.quiet) {
        console.log(`magpie-agy-usage service listening on http://${host}:${port}`);
      }
      resolve({ server, store, reused: false });
    });
  });
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  startService().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
