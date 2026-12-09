import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const T3_SOURCE_KEY = "magpie-agy-usage";
export const T3_QUOTAS_PATH = "/v1/t3/quotas";
export const ALLOWED_T3_SIDEBAR_MODES = new Set(["all-mark-active", "others-only", "per-instance"]);
export const ALLOWED_T3_SORT_MODES = new Set(["by-window", "by-model"]);

export function resolveT3SettingsPath(options = {}) {
  if (options.t3SettingsPath) return options.t3SettingsPath;
  const envHome = process.env.T3CODE_HOME;
  if (envHome && envHome.trim()) {
    return path.join(envHome.trim(), "userdata", "settings.json");
  }
  const homeDir = options.homeDir || os.homedir();
  return path.join(homeDir, ".t3", "userdata", "settings.json");
}

export function generateManagementKey() {
  return `agy_${crypto.randomBytes(20).toString("hex")}`;
}

export function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a ?? ""), "utf8");
  const bufB = Buffer.from(String(b ?? ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isAuthorizedBearer(req, expectedKey) {
  const header = String(req?.headers?.authorization || "");
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m || !expectedKey) return false;
  return timingSafeEqualString(m[1].trim(), expectedKey);
}

export function isAllowedLoopbackHost(hostHeader, activePort) {
  const raw = String(hostHeader || "").trim().toLowerCase();
  if (!raw) return false;
  const allowed = new Set([
    `127.0.0.1:${activePort}`,
    `localhost:${activePort}`,
    `[::1]:${activePort}`,
  ]);
  if (activePort === 80) {
    allowed.add("127.0.0.1");
    allowed.add("localhost");
    allowed.add("[::1]");
  }
  return allowed.has(raw);
}

export function normalizeInstanceFilter(raw) {
  const obj = raw && typeof raw === "object" ? raw : {};
  return {
    gemini: obj.gemini !== false,
    claude: obj.claude !== false,
    win5h: obj.win5h !== false,
    win7d: obj.win7d !== false,
  };
}

function classifyGroup(group) {
  const name = String(group?.name || "").toLowerCase();
  if (name.includes("gemini")) return { key: "gemini", shortName: "Gemini" };
  if (name.includes("claude") || name.includes("gpt")) return { key: "claude", shortName: "Claude" };
  return { key: "other", shortName: String(group?.name || "Model").trim() || "Model" };
}

function isValidResetTime(iso) {
  if (!iso) return false;
  const ts = Date.parse(iso);
  return !Number.isNaN(ts) && ts > 86_400_000;
}

function clampUsedPercent(remainingFraction, disabled) {
  if (disabled) return 100;
  const frac = Number(remainingFraction);
  if (Number.isNaN(frac)) return 0;
  const used = (1 - Math.max(0, Math.min(1, frac))) * 100;
  return Math.round(used * 10) / 10;
}

function resolveDisplayName(inst, aliases = {}) {
  const custom = aliases && typeof aliases[inst.id] === "string" ? aliases[inst.id].trim() : "";
  if (custom) return custom;
  if (inst.id === "default") return "Default CLI";
  if (inst.t3DisplayName) return inst.t3DisplayName;
  if (inst.instanceId) return inst.instanceId;
  return inst.label || inst.id;
}

function buildWindowsForInstance(inst, { filter, prefix = "", idPrefix = "", sortBy = "by-window" }) {
  const groups = Array.isArray(inst?.data?.groups) ? inst.data.groups : [];
  const f = normalizeInstanceFilter(filter);
  const windows = [];

  for (const group of groups) {
    const info = classifyGroup(group);
    if (info.key === "gemini" && !f.gemini) continue;
    if (info.key === "claude" && !f.claude) continue;

    const buckets = Array.isArray(group?.buckets) ? [...group.buckets] : [];
    buckets.sort((a, b) => {
      const order = { "5h": 0, weekly: 1 };
      const oa = a?.window in order ? order[a.window] : 9;
      const ob = b?.window in order ? order[b.window] : 9;
      return oa - ob;
    });

    for (const bucket of buckets) {
      const is5h = bucket?.window === "5h";
      const is7d = bucket?.window === "weekly";
      if (is5h && !f.win5h) continue;
      if (is7d && !f.win7d) continue;

      const winShort = is5h ? "5h" : is7d ? "7d" : String(bucket?.window || bucket?.name || "").trim();
      const kind = is5h ? "session" : is7d ? "weekly" : "other";
      const labelCore = `${info.shortName} ${winShort}`.trim();
      const label = prefix ? `${prefix} · ${labelCore}` : labelCore;
      const usedPercent = clampUsedPercent(bucket?.remainingFraction, Boolean(bucket?.disabled));
      const resetsAt = !bucket?.disabled && isValidResetTime(bucket?.resetTime) ? bucket.resetTime : null;

      windows.push({
        id: `${idPrefix}${info.key}-${winShort || bucket?.id || windows.length}`.replace(/[^a-zA-Z0-9._:-]/g, "_"),
        kind,
        label,
        usedPercent,
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }

  if (sortBy === "by-window" && windows.length > 1) {
    const rank = { session: 0, weekly: 1, other: 2 };
    windows.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));
  }

  return windows;
}

/**
 * Builds T3 Code's official `HttpQuotaResponse` (version: 1) payload from cached
 * `agy usage --json` snapshots.
 *
 * Modes:
 * - `all-mark-active`: For each discovered T3 Antigravity `providerInstanceId`,
 *   emits one bound account whose windows include ALL visible instances in the
 *   user's chosen order (no reordering), marking the currently active instance
 *   in-place with `●` and others with `○`.
 * - `per-instance`: Emits one account per visible instance, bound to its own
 *   `providerInstanceId` (if it is a T3 instance).
 */
export function buildT3QuotaResponse(instancesSnapshot, options = {}) {
  const hiddenSet = new Set(Array.isArray(options.hidden) ? options.hidden : []);
  const aliases = options.aliases && typeof options.aliases === "object" ? options.aliases : {};
  const filters = options.instanceFilters && typeof options.instanceFilters === "object"
    ? options.instanceFilters
    : {};
  const sidebarMode = ALLOWED_T3_SIDEBAR_MODES.has(options.sidebarMode)
    ? options.sidebarMode
    : "all-mark-active";
  const sortBy = ALLOWED_T3_SORT_MODES.has(options.sortBy) ? options.sortBy : "by-window";

  const visible = (Array.isArray(instancesSnapshot) ? instancesSnapshot : []).filter(
    (inst) => inst && !hiddenSet.has(inst.id),
  );

  // Collect all T3 Antigravity providerInstanceIds (including ones sharing default sign-in).
  const t3Targets = [];
  const seenT3Ids = new Set();
  for (const inst of visible) {
    if (inst.source === "t3" && inst.instanceId && !seenT3Ids.has(inst.instanceId)) {
      seenT3Ids.add(inst.instanceId);
      t3Targets.push({ t3Id: inst.instanceId, ownerInst: inst });
    }
    if (Array.isArray(inst.sharedWith)) {
      for (const s of inst.sharedWith) {
        if (s?.source === "t3" && s?.instanceId && !seenT3Ids.has(s.instanceId)) {
          seenT3Ids.add(s.instanceId);
          t3Targets.push({ t3Id: s.instanceId, ownerInst: inst });
        }
      }
    }
  }

  const accounts = [];

  if ((sidebarMode === "all-mark-active" || sidebarMode === "others-only") && t3Targets.length > 0) {
    for (const { t3Id, ownerInst } of t3Targets) {
      const activeName = resolveDisplayName(ownerInst, aliases);
      const ordered =
        sidebarMode === "others-only"
          ? visible.filter((i) => i.id !== ownerInst.id)
          : visible;
      const windows = [];

      for (const inst of ordered) {
        const isCurrent = inst.id === ownerInst.id;
        const name = resolveDisplayName(inst, aliases);
        const prefix =
          sidebarMode === "others-only" ? name : isCurrent ? `● ${name}` : `○ ${name}`;
        const instWindows = buildWindowsForInstance(inst, {
          filter: filters[inst.id],
          prefix,
          idPrefix: `${t3Id}:${inst.id}:`,
          sortBy,
        });
        windows.push(...instWindows);
      }

      if (windows.length === 0) continue;

      accounts.push({
        id: `agy:${t3Id}`,
        label: activeName,
        providerInstanceId: t3Id,
        windows,
      });
    }

    return { version: 1, accounts };
  }

  // `per-instance` mode (or fallback when no T3 instances are configured)
  for (const inst of visible) {
    const name = resolveDisplayName(inst, aliases);
    const windows = buildWindowsForInstance(inst, {
      filter: filters[inst.id],
      prefix: "",
      idPrefix: `${inst.id}:`,
      sortBy,
    });
    if (windows.length === 0) continue;

    const boundT3Id = inst.source === "t3" && inst.instanceId ? inst.instanceId : null;
    accounts.push({
      id: `agy:${inst.id}`,
      label: name,
      ...(boundT3Id ? { providerInstanceId: boundT3Id } : {}),
      windows,
    });
  }

  return { version: 1, accounts };
}

export function readT3WireStatus({ settingsPath, port, managementKey } = {}) {
  const resolvedPath = resolveT3SettingsPath({ t3SettingsPath: settingsPath });
  const expectedUrl = `http://127.0.0.1:${port}${T3_QUOTAS_PATH}`;

  if (!fs.existsSync(resolvedPath)) {
    return {
      settingsFound: false,
      settingsPath: resolvedPath,
      wired: false,
      enabled: false,
      url: expectedUrl,
      inSync: false,
    };
  }

  try {
    const raw = fs.readFileSync(resolvedPath, "utf8");
    const parsed = JSON.parse(raw);
    const entry = parsed?.usageLimitSources?.[T3_SOURCE_KEY];
    if (!entry || typeof entry !== "object") {
      return {
        settingsFound: true,
        settingsPath: resolvedPath,
        wired: false,
        enabled: false,
        url: expectedUrl,
        inSync: false,
      };
    }

    const urlMatches = entry.url === expectedUrl;
    const keyMatches =
      !managementKey ||
      entry.managementKey === managementKey ||
      // T3 Code may encrypt/mask keys in settings; keep wired status truthful.
      (typeof entry.managementKey === "string" && entry.managementKey.length > 0 && entry.managementKey.startsWith("enc:"));

    return {
      settingsFound: true,
      settingsPath: resolvedPath,
      wired: true,
      enabled: entry.enabled !== false,
      url: expectedUrl,
      configuredUrl: entry.url || "",
      inSync: entry.enabled !== false && urlMatches && keyMatches,
    };
  } catch (err) {
    return {
      settingsFound: true,
      settingsPath: resolvedPath,
      wired: false,
      enabled: false,
      url: expectedUrl,
      inSync: false,
      error: err?.message || "Failed to read T3 settings",
    };
  }
}

export function wireT3CodeSource({ settingsPath, port, managementKey, label = "AGY Quota" } = {}) {
  const resolvedPath = resolveT3SettingsPath({ t3SettingsPath: settingsPath });
  if (!fs.existsSync(resolvedPath)) {
    return { ok: false, status: "t3-not-found", settingsPath: resolvedPath };
  }

  const raw = fs.readFileSync(resolvedPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: "invalid-settings", settingsPath: resolvedPath };
  }

  const url = `http://127.0.0.1:${port}${T3_QUOTAS_PATH}`;
  const next = {
    ...parsed,
    usageLimitSources: {
      ...(parsed.usageLimitSources && typeof parsed.usageLimitSources === "object" ? parsed.usageLimitSources : {}),
      [T3_SOURCE_KEY]: {
        kind: "http",
        label,
        url,
        managementKey,
        enabled: true,
      },
    },
  };

  const tmp = `${resolvedPath}.magpie-agy-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, resolvedPath);

  return { ok: true, status: "wired", settingsPath: resolvedPath, url };
}

export function unwireT3CodeSource({ settingsPath } = {}) {
  const resolvedPath = resolveT3SettingsPath({ t3SettingsPath: settingsPath });
  if (!fs.existsSync(resolvedPath)) {
    return { ok: true, status: "t3-not-found", settingsPath: resolvedPath };
  }

  const raw = fs.readFileSync(resolvedPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed?.usageLimitSources || !(T3_SOURCE_KEY in parsed.usageLimitSources)) {
    return { ok: true, status: "not-wired", settingsPath: resolvedPath };
  }

  const nextSources = { ...parsed.usageLimitSources };
  delete nextSources[T3_SOURCE_KEY];
  const next = { ...parsed, usageLimitSources: nextSources };

  const tmp = `${resolvedPath}.magpie-agy-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, resolvedPath);

  return { ok: true, status: "unwired", settingsPath: resolvedPath };
}
