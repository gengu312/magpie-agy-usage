import { createExtraCache } from "./extra-cache.mjs";
import { createAccountActions } from "./actions.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverInstances, resolveAgyBinary } from "./discovery.mjs";
import { fetchMagpieQuotaHistory, readAutoReset } from "./history.mjs";
import { loadExtraProviderAccounts, resolveMagpieBaseUrl } from "./providers.mjs";
import { DEFAULT_COOLDOWN_MS, QuotaStore } from "./ratelimit.mjs";
import {
  buildT3QuotaResponse,
  isAllowedLoopbackHost,
  isAuthorizedBearer,
  readEnabledT3Instances,
  readT3WireStatus,
  refreshT3CodeSource,
  resolveT3SettingsPath,
  T3_QUOTAS_PATH,
  timingSafeEqualString,
  unwireT3CodeSource,
  wireT3CodeSource,
} from "./t3bridge.mjs";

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
  "/ui/accounts.js": { file: "accounts.js", mime: "application/javascript; charset=utf-8" },
  "/ui/insights.js": { file: "insights.js", mime: "application/javascript; charset=utf-8" },
  "/ui/insights.css": { file: "insights.css", mime: "text/css; charset=utf-8" },
  "/ui/app.js": { file: "app.js", mime: "application/javascript; charset=utf-8" },
  "/ui/icon.svg": { file: "icon.svg", mime: "image/svg+xml" },
};

function sendJson(res, statusCode, body, extraHeaders = null) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(extraHeaders || {}),
  });
  res.end(payload);
}

function sendAsset(res, filePath, contentType) {
  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    });
    res.end(content);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function sendUiHtml(res, filePath, uiToken) {
  try {
    const html = fs.readFileSync(filePath, "utf8");
    const metaTag = `<meta name="agy-token" content="${uiToken}">`;
    const injected = html.includes("</head>")
      ? html.replace("</head>", `${metaTag}\n</head>`)
      : `${metaTag}\n${html}`;
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* wails: http://wails.localhost http://wails.localhost:* https://wails.localhost https://wails.localhost:* file: app: tauri: magpie:",
    });
    res.end(injected);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function isAllowedUiOrigin(originHeader, activePort) {
  const raw = String(originHeader ?? "").trim().toLowerCase();
  if (!raw) return false;
  // Magpie renders plugin pages inside `<iframe sandbox="allow-scripts">`,
  // which gives the framed UI document an opaque origin (`Origin: null`).
  if (raw === "null") return true;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  return isAllowedLoopbackHost(parsed.host, activePort);
}

function hasValidUiToken(req, expectedToken) {
  const raw = req?.headers?.["x-agy-token"];
  if (typeof raw !== "string" || !raw.trim() || !expectedToken) return false;
  return timingSafeEqualString(raw.trim(), expectedToken);
}

function hasJsonContentType(req) {
  const raw = String(req?.headers?.["content-type"] || "").trim().toLowerCase();
  if (!raw) return false;
  const mediaType = raw.split(";")[0].trim();
  return mediaType === "application/json";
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
      dataDir: options.dataDir,
      magpieDir: options.magpieDir,
      dataDirMode: options.dataDirMode,
      cacheFile: options.cacheFile,
      homesRoot: options.homesRoot,
      cooldownMs: options.cooldownMs || DEFAULT_COOLDOWN_MS,
      now: options.now,
      runner: options.runner,
    });

  let server = null;
  const getPort =
    options.getPort ||
    (() => {
      const addr = server && typeof server.address === "function" ? server.address() : null;
      if (addr && typeof addr === "object" && addr.port) return Number(addr.port);
      return Number(options.port || DEFAULT_PORT);
    });
  const t3SettingsPath = options.t3SettingsPath;
  const resolvedT3Path = resolveT3SettingsPath({ t3SettingsPath });
  let pendingRefresh = null;
  const loadExtra = options.loadExtraProviders || loadExtraProviderAccounts;
  const extraCache = createExtraCache(loadExtra);
  const refreshAfter = new Map();
  const localGateway = resolveMagpieBaseUrl(options.magpieUrl) === "http://127.0.0.1:3425";
  const accountAction = options.accountAction || createAccountActions({ magpieUrl: options.magpieUrl });

  async function getExtraAccounts({ forceLive = false, allowWhenDisabled = false } = {}) {
    if (!store.extraProviders.enabled && !allowWhenDisabled) return [];
    return extraCache.get({ codexSource: store.extraProviders.codexSource, forceLive, magpieUrl: options.magpieUrl });
  }

  // Display IDs can be reused when a Magpie alias moves to another login.
  const bindingKey = crypto.randomBytes(32);
  function accountBinding(account) {
    return crypto.createHmac("sha256", bindingKey)
      .update(JSON.stringify([account.id, account.rawProvider, account.user]))
      .digest("hex");
  }

  function publicExtras(accounts) {
    return accounts.map(account => {
      const local = localGateway && account.source === "magpie" && !account.remotePrefix && Boolean(account.user);
      return {
        ...account,
        canRefresh: local,
        canManage: local && account.rawProvider === "codex" && !account.readError,
        binding: local ? accountBinding(account) : undefined,
        refreshAfter: refreshAfter.get(account.id) || 0,
      };
    });
  }

  async function visibleAccount(id) {
    const { enabled, enabledProviders } = store.extraProviders;
    if (!enabled || typeof id !== "string" || !id.startsWith("magpie:") || store.hidden.includes(id)) return;
    const accounts = await getExtraAccounts();
    return accounts.find((entry) => entry.id === id && entry.source === "magpie" &&
      (!enabledProviders.length || enabledProviders.includes(entry.provider)));
  }

  const uiToken =
    typeof options.uiToken === "string" && options.uiToken
      ? options.uiToken
      : crypto.randomBytes(32).toString("hex");

  const API_CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };

  async function t3Snapshot() {
    const instances = getInstances();
    const snapshot = store.snapshot(instances);
    const extraAccounts = await getExtraAccounts();
    const t3Instances = readEnabledT3Instances(resolvedT3Path);
    const payload = buildT3QuotaResponse(snapshot, {
      hidden: store.hidden,
      aliases: store.aliases,
      groupLabels: store.groupLabels,
      sidebarMode: store.t3.sidebarMode,
      sortBy: store.t3.sortBy,
      instanceFilters: store.t3.instanceFilters,
      extraProviders: store.extraProviders,
      extraAccounts,
      t3Instances,
    });
    return { payload, t3Instances };
  }

  const requestHandler = async (req, res) => {
    const activePort = getPort();
    if (activePort && !isAllowedLoopbackHost(req.headers.host, activePort)) {
      sendJson(res, 403, { ok: false, error: "Forbidden host" });
      return;
    }

    if (req.headers.origin !== undefined) {
      if (!activePort || !isAllowedUiOrigin(req.headers.origin, activePort)) {
        sendJson(res, 403, { ok: false, error: "Forbidden origin" });
        return;
      }
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (req.method === "OPTIONS") {
      if (url.pathname.startsWith("/api/")) {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST",
          "Access-Control-Allow-Headers": "Content-Type, X-Agy-Token",
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }
      res.writeHead(405, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (req.method === "POST" && !hasJsonContentType(req)) {
      sendJson(res, 403, { ok: false, error: "Content-Type must be application/json" });
      return;
    }

    if (req.method === "GET" && (url.pathname === T3_QUOTAS_PATH || url.pathname === `${T3_QUOTAS_PATH}/`)) {
      if (!isAuthorizedBearer(req, store.t3.managementKey)) {
        sendJson(res, 401, { error: "Unauthorized: invalid management key" });
        return;
      }
      const { payload } = await t3Snapshot();
      const revision = url.searchParams.get("refresh");
      if (pendingRefresh && revision === pendingRefresh.revision) {
        res.once("finish", () => {
          if (pendingRefresh?.revision === revision) pendingRefresh.resolve(true);
        });
      }
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === "GET" && url.pathname in UI_ASSETS) {
      const asset = UI_ASSETS[url.pathname];
      const filePath = path.join(PAGE_DIR, asset.file);
      if (asset.file === "ui.html") {
        sendUiHtml(res, filePath, uiToken);
      } else {
        sendAsset(res, filePath, asset.mime);
      }
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      if (!hasValidUiToken(req, uiToken)) {
        sendJson(res, 403, { ok: false, code: "INVALID_UI_TOKEN", error: "Forbidden: invalid UI token" });
        return;
      }
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      const instances = getInstances();
      sendJson(
        res,
        200,
        {
          ok: true,
          agyBin,
          cooldownSeconds: Math.ceil(store.cooldownMs / 1000),
          instancesCount: instances.length,
        },
        API_CORS_HEADERS,
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/usage") {
      const instances = getInstances();
      await store.ensureAccounts(instances);
      const pub = store.getPublicSettings();
      const discoverExtra = url.searchParams.get("discoverExtra") === "1";
      const extraAccounts = await getExtraAccounts({ allowWhenDisabled: discoverExtra });
      const t3Instances = readEnabledT3Instances(resolvedT3Path);
      const t3Status = readT3WireStatus({
        settingsPath: t3SettingsPath,
        port: getPort(),
        managementKey: store.t3.managementKey,
      });
      sendJson(
        res,
        200,
        {
          ok: true,
          cooldownSeconds: Math.ceil(store.cooldownMs / 1000),
          dataDir: store.dataDir,
          dataDirMode: store.dataDirMode,
          ...pub,
          t3Status,
          t3Instances,
          extraAccounts: publicExtras(extraAccounts),
          extraStatus: extraCache.status(),
          instances: store.snapshot(instances),
        },
        API_CORS_HEADERS,
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/account") {
      try {
        const body = await readJsonBody(req);
        const account = await visibleAccount(body?.id);
        if (!localGateway || !account?.user || account.remotePrefix || body.binding !== accountBinding(account) ||
            (account.readError && body.action !== "refresh")) {
          sendJson(res, 409, { ok: false, error: "Refresh this account first" }, API_CORS_HEADERS);
          return;
        }
        if (body.action === "refresh") {
          const next = refreshAfter.get(account.id);
          if (next > Date.now()) {
            sendJson(res, 429, { ok: false, error: "Account refresh cooldown" }, API_CORS_HEADERS);
            return;
          }
          refreshAfter.set(account.id, Date.now() + 30_000);
        }
        const result = await accountAction(account, body);
        if (body.action !== "inspect") extraCache.invalidate();
        sendJson(res, 200, { ok: true, ...result }, API_CORS_HEADERS);
      } catch {
        sendJson(res, 409, { ok: false, error: "Check current account status before retrying" }, API_CORS_HEADERS);
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/history") {
      const ids = url.searchParams.getAll("id");
      if (ids.length !== 1 || !ids[0].trim()) {
        sendJson(res, 400, { ok: false, error: "Expected one account id" }, API_CORS_HEADERS);
        return;
      }

      try {
        const account = await visibleAccount(ids[0]);
        if (!account) {
          sendJson(res, 404, { ok: false, error: "Unknown Magpie account" }, API_CORS_HEADERS);
          return;
        }
        const [lines, autoReset] = await Promise.all([
          fetchMagpieQuotaHistory(account, { magpieUrl: options.magpieUrl, days: url.searchParams.get("days") === "30" ? 30 : 7 }),
          readAutoReset(account, options.magpieUrl),
        ]);
        sendJson(res, 200, { ok: true, lines, autoReset }, API_CORS_HEADERS);
      } catch {
        sendJson(res, 502, { ok: false, error: "Could not load Magpie quota history" }, API_CORS_HEADERS);
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/t3/preview") {
      const { payload, t3Instances } = await t3Snapshot();
      const targets = t3Instances.map(({ id, displayName, provider }) => ({
        id, displayName, provider,
        windows: payload.accounts.filter(a => a.providerInstanceId === id).flatMap(a => a.windows),
      }));
      sendJson(res, 200, { targets }, API_CORS_HEADERS);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/t3/status") {
      const status = readT3WireStatus({
        settingsPath: t3SettingsPath,
        port: getPort(),
        managementKey: store.t3.managementKey,
      });
      sendJson(
        res,
        200,
        {
          ok: true,
          ...status,
          sidebarMode: store.t3.sidebarMode,
          sortBy: store.t3.sortBy,
        },
        API_CORS_HEADERS,
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/t3/refresh") {
      try {
        if (!pendingRefresh) {
          const revision = refreshT3CodeSource({ settingsPath: t3SettingsPath, port: activePort });
          extraCache.invalidate();
          let resolve;
          const result = new Promise((done) => { resolve = done; });
          const timer = setTimeout(() => resolve(false), 5000);
          pendingRefresh = { revision, resolve, result };
          result.then(() => {
            clearTimeout(timer);
            pendingRefresh = null;
          });
        }
        const received = await pendingRefresh.result;
        sendJson(res, 200, { ok: true, received }, API_CORS_HEADERS);
      } catch {
        sendJson(res, 409, { ok: false, error: "Could not refresh the connected T3 source" }, API_CORS_HEADERS);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/t3/wire") {
      try {
        const result = wireT3CodeSource({
          settingsPath: t3SettingsPath,
          port: getPort(),
          managementKey: store.t3.managementKey,
        });
        const status = readT3WireStatus({
          settingsPath: t3SettingsPath,
          port: getPort(),
          managementKey: store.t3.managementKey,
        });
        sendJson(res, result.ok ? 200 : 404, { ok: result.ok, result, t3Status: status }, API_CORS_HEADERS);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || "Failed to wire T3 Code" }, API_CORS_HEADERS);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/t3/unwire") {
      try {
        const result = unwireT3CodeSource({ settingsPath: t3SettingsPath });
        const status = readT3WireStatus({
          settingsPath: t3SettingsPath,
          port: getPort(),
          managementKey: store.t3.managementKey,
        });
        sendJson(res, 200, { ok: true, result, t3Status: status }, API_CORS_HEADERS);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || "Failed to unwire T3 Code" }, API_CORS_HEADERS);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/settings") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, API_CORS_HEADERS);
        return;
      }

      try {
        const saved = store.updateSettings(body || {});
        sendJson(res, 200, { ok: true, ...saved }, API_CORS_HEADERS);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, API_CORS_HEADERS);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/refresh") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, API_CORS_HEADERS);
        return;
      }

      const instances = getInstances();
      const targetId = typeof body?.instanceId === "string" ? body.instanceId : "all";
      const extraOnly = targetId === "extra" && store.extraProviders.enabled;
      const { results, notFound } = extraOnly
        ? { results: [], notFound: false }
        : await store.refreshMany(instances, targetId);
      if (notFound) {
        sendJson(
          res,
          404,
          {
            ok: false,
            error: `Unknown instance: ${targetId}`,
            instances: store.snapshot(instances),
          },
          API_CORS_HEADERS,
        );
        return;
      }

      const pub = store.getPublicSettings();
      const extraAccounts = store.extraProviders.enabled
        ? await getExtraAccounts({ forceLive: targetId === "all" || targetId === "extra" })
        : [];
      sendJson(
        res,
        200,
        {
          ok: true,
          cooldownSeconds: Math.ceil(store.cooldownMs / 1000),
          ...pub,
          results,
          extraAccounts: publicExtras(extraAccounts),
          extraStatus: extraCache.status(),
          instances: store.snapshot(instances),
        },
        API_CORS_HEADERS,
      );
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  };

  server = http.createServer(requestHandler);
  return { server, store, uiToken, getInstances, createServer: () => http.createServer(requestHandler) };
}

function tryListen(server, port, host, unref) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      reject(err);
    };
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      if (unref && typeof server.unref === "function") {
        server.unref();
      }
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      resolve(boundPort);
    });
  });
}

const DEFAULT_RETRY_DELAY_MS = 250;
const DEFAULT_SLOW_RETRY_DELAY_MS = 2000;
const DEFAULT_FAST_BIND_ATTEMPTS = 40;

export async function startService(options = {}) {
  const port = Number(options.port ?? (process.env.MAGPIE_PAGE_PORT || process.env.PORT || DEFAULT_PORT));
  const host = options.host || process.env.HOST || "127.0.0.1";
  const retryOnBusy = options.retryOnBusy ?? Boolean(options.quiet);
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const slowRetryDelayMs = options.slowRetryDelayMs ?? DEFAULT_SLOW_RETRY_DELAY_MS;
  const fastBindAttempts = options.fastBindAttempts ?? DEFAULT_FAST_BIND_ATTEMPTS;
  const maxBindAttempts = options.maxBindAttempts ?? Number.POSITIVE_INFINITY;

  let boundPort = null;
  const { server: initialServer, store, uiToken, getInstances, createServer } = createApp({
    ...options,
    getPort: () => boundPort || port,
  });
  let activeServer = initialServer;
  let autoRefreshTimer = null;

  const startAutoRefreshLoop = () => {
    if (autoRefreshTimer) return;
    const tickMs = Number(options.autoRefreshTickMs) || 30_000;
    autoRefreshTimer = setInterval(() => {
      if (!activeServer || !activeServer.listening) return;
      const mins = store.autoRefreshMinutes;
      if (!mins || mins < 5) return;
      const intervalMs = mins * 60_000;
      const nowMs = store.now();
      const hiddenSet = new Set(store.hidden);
      const instances = getInstances();
      const due = instances.filter((inst) => {
        if (!inst.exists || hiddenSet.has(inst.id)) return false;
        const rec = store.records[inst.id];
        if (!rec?.lastAttemptAt) return true;
        return nowMs - rec.lastAttemptAt >= intervalMs;
      });
      if (due.length > 0) {
        Promise.all(due.map((inst) => store.refreshInstance(inst))).catch(() => {});
      }
    }, tickMs);
    if (typeof autoRefreshTimer.unref === "function") {
      autoRefreshTimer.unref();
    }
  };

  const closeActive = () =>
    new Promise((resolve) => {
      if (autoRefreshTimer) {
        clearInterval(autoRefreshTimer);
        autoRefreshTimer = null;
      }
      if (!activeServer || !activeServer.listening) {
        resolve();
        return;
      }
      activeServer.close(() => resolve());
    });

  try {
    boundPort = await tryListen(activeServer, port, host, options.unref);
    startAutoRefreshLoop();
    if (!options.quiet) {
      console.log(`magpie-agy-usage service listening on http://${host}:${boundPort}`);
    } else {
      console.error(`[magpie-agy-usage] listening on http://${host}:${boundPort}`);
    }
    return {
      server: activeServer,
      store,
      uiToken,
      port: boundPort,
      reused: false,
      listening: true,
      ready: Promise.resolve(boundPort),
      close: closeActive,
    };
  } catch (err) {
    if (!err || err.code !== "EADDRINUSE" || !retryOnBusy || port === 0) {
      throw err;
    }

    // Magpie plugin-host performs rolling restarts: the new host starts before
    // the previous host exits and releases the loopback port. Return immediately
    // so the new host finishes startup, then take over the port as soon as the
    // previous host closes.
    activeServer = null;
    let cancelled = false;
    let pendingTimer = null;
    let wakeSleep = null;

    const sleepRetry = (ms) =>
      new Promise((resolve) => {
        wakeSleep = resolve;
        pendingTimer = setTimeout(() => {
          pendingTimer = null;
          wakeSleep = null;
          resolve();
        }, ms);
        if (options.unref && typeof pendingTimer.unref === "function") {
          pendingTimer.unref();
        }
      });

    const ready = (async () => {
      let warned = false;
      for (let attempt = 1; attempt <= maxBindAttempts && !cancelled; attempt += 1) {
        const delay = attempt > fastBindAttempts ? slowRetryDelayMs : retryDelayMs;
        if (attempt === fastBindAttempts + 1 && !warned) {
          warned = true;
          console.error(
            `[magpie-agy-usage] port ${host}:${port} still busy (rolling restart?), waiting to take over...`,
          );
        }
        await sleepRetry(delay);
        if (cancelled) return null;
        try {
          const candidate = createServer();
          boundPort = await tryListen(candidate, port, host, options.unref);
          activeServer = candidate;
          startAutoRefreshLoop();
          console.error(`[magpie-agy-usage] took over http://${host}:${boundPort}`);
          return boundPort;
        } catch (retryErr) {
          if (!retryErr || retryErr.code !== "EADDRINUSE") {
            throw retryErr;
          }
        }
      }
      return null;
    })();

    return {
      get server() {
        return activeServer;
      },
      store,
      uiToken,
      get port() {
        return boundPort;
      },
      reused: true,
      get listening() {
        return Boolean(activeServer && activeServer.listening);
      },
      ready,
      close: async () => {
        cancelled = true;
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        if (wakeSleep) {
          const wake = wakeSleep;
          wakeSleep = null;
          wake();
        }
        await closeActive();
      },
    };
  }
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  startService().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
