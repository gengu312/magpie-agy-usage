import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ALLOWED_CODEX_SOURCES, defaultProviderDisplayName } from "./providers.mjs";

export const T3_SOURCE_KEY = "magpie-agy-usage";
export const T3_QUOTAS_PATH = "/v1/t3/quotas";
export const ALLOWED_T3_SIDEBAR_MODES = new Set(["all-mark-active", "others-only", "per-instance"]);
export const ALLOWED_T3_SORT_MODES = new Set(["by-window", "by-model"]);

const compactCreditFormatter = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function normalizeGroupLabels(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || "").trim().toLowerCase();
    const val = typeof v === "string" ? v.trim().slice(0, 32) : "";
    if (key && val) {
      out[key] = val;
    }
  }
  return out;
}

function targetIds(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter(id => typeof id === "string").map(id => id.trim()).filter(Boolean))];
}

export function normalizeExtraProviders(raw) {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const enabled = obj.enabled === true;
  const codexSource = ALLOWED_CODEX_SOURCES.has(obj.codexSource) ? obj.codexSource : "magpie";
  const enabledProviders = Array.isArray(obj.enabledProviders)
    ? [...new Set(obj.enabledProviders.map((p) => String(p || "").trim().toLowerCase()).filter(Boolean))]
    : [];
  // Missing key follows global forwarding. An empty list means Magpie only.
  const accountTargets = {};
  for (const [id, targets] of Object.entries(obj.accountTargets || {})) {
    if (!/^(default$|(?:t3|acp|magpie|local):)/.test(id) || !Array.isArray(targets)) continue;
    accountTargets[id] = targetIds(targets);
  }
  const forwardToOtherChats = obj.forwardToOtherChats === true;
  const forwardTargets = targetIds(obj.forwardTargets);
  return {
    enabled,
    codexSource,
    enabledProviders,
    showCreditsInT3: obj.showCreditsInT3 === true,
    showResetsInT3: obj.showResetsInT3 === true,
    showAlertsInT3: obj.showAlertsInT3 === true,
    showPace: obj.showPace === true,
    highlightBest: obj.highlightBest === true,
    lowAlert: obj.lowAlert === true,
    recoveryAlert: obj.recoveryAlert === true,
    expiryAlert: obj.expiryAlert !== false,
    accountSort: ["remaining", "reset"].includes(obj.accountSort) ? obj.accountSort : "default",
    forwardToOtherChats,
    forwardTargets,
    accountTargets,
    agyTargets: targetIds(obj.agyTargets),
  };
}

export function readEnabledT3Instances(settingsPath) {
  if (!settingsPath) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const map = raw?.providerInstances;
    if (!map || typeof map !== "object") return [];
    const out = [];
    for (const [id, cfg] of Object.entries(map)) {
      if (!cfg || typeof cfg !== "object" || cfg.enabled === false) continue;
      out.push({
        id,
        provider: String(cfg.provider || cfg.driver || "").trim().toLowerCase(),
        displayName: String(cfg.displayName || id).trim() || id,
      });
    }
    return out;
  } catch {
    return [];
  }
}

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

function classifyGroup(group, groupLabels = {}) {
  const name = String(group?.name || "").toLowerCase();
  if (name.includes("gemini")) {
    return { key: "gemini", shortName: groupLabels.gemini || "Gemini" };
  }
  if (name.includes("claude") || name.includes("gpt")) {
    return { key: "claude", shortName: groupLabels.claude || "Claude" };
  }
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

function buildWindowsForInstance(
  inst,
  { filter, prefix = "", idPrefix = "", sortBy = "by-window", groupLabels = {} },
) {
  const groups = Array.isArray(inst?.data?.groups) ? inst.data.groups : [];
  const f = normalizeInstanceFilter(filter);
  const windows = [];

  for (const group of groups) {
    const info = classifyGroup(group, groupLabels);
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

function formatCredits(balance) {
  if (typeof balance !== "string") return "";
  const match = balance.trim().match(/^(-?\d+(?:\.\d+)?)\s+credits?$/i);
  if (!match) return "";
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return "";

  const display = Math.abs(amount) < 1_000
    ? String(amount)
    : compactCreditFormatter.format(amount).toLowerCase();
  return ` · ${display} cr`;
}

function buildWindowsForExtraAccount(
  acct,
  {
    groupLabels = {},
    aliases = {},
    includeAccountName = false,
    marker = "",
    idPrefix = "",
    sortBy = "by-window",
    showCreditsInT3 = false,
    showResetsInT3 = false,
  },
) {
  const rawWindows = Array.isArray(acct?.windows) ? acct.windows : [];
  const provKey = String(acct?.provider || "").toLowerCase();
  const provLabel = groupLabels[provKey] || defaultProviderDisplayName(provKey);
  const customAlias =
    aliases && typeof aliases[acct.id] === "string" ? aliases[acct.id].trim() : "";
  const baseName = customAlias
    ? customAlias
    : includeAccountName && acct.label
      ? `${provLabel} (${acct.label})`
      : provLabel;
  const count = acct.resets?.count;
  const resets = showResetsInT3 && Number.isSafeInteger(count) && count >= 0 ? ` · ↻ ${count}` : "";
  const credits = showCreditsInT3 && provKey === "codex" ? formatCredits(acct.balance) : "";
  const windows = [];

  for (let i = 0; i < rawWindows.length; i += 1) {
    const w = rawWindows[i];
    if (!w || typeof w !== "object") continue;
    const is5h = w.window === "5h";
    const is7d = w.window === "weekly";
    const winShort = is5h ? "5h" : is7d ? "7d" : String(w.name || w.window || "").trim();
    const kind = is5h ? "session" : is7d ? "weekly" : "other";
    const core = `${baseName} · ${winShort}`.trim() + credits + resets;
    const label = marker ? `${marker} ${core}` : core;
    const usedPercent =
      Number.isFinite(Number(w.usedPercent))
        ? Math.round(Math.max(0, Math.min(100, Number(w.usedPercent))) * 10) / 10
        : clampUsedPercent(w.remainingFraction, Boolean(w.disabled));
    const resetsAt = !w.disabled && isValidResetTime(w.resetTime) ? w.resetTime : null;

    windows.push({
      id: `${idPrefix}${acct.id}:${w.window || i}`.replace(/[^a-zA-Z0-9._:-]/g, "_"),
      kind,
      label,
      usedPercent,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }

  if (sortBy === "by-window" && windows.length > 1) {
    const rank = { session: 0, weekly: 1, other: 2 };
    windows.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));
  }

  return windows;
}

function matchesT3InstanceProvider(t3Inst, extraProvider) {
  const id = String(t3Inst?.id || "").toLowerCase();
  const prov = String(t3Inst?.provider || "").toLowerCase();
  const name = String(t3Inst?.displayName || "").toLowerCase();
  const p = String(extraProvider || "").toLowerCase();
  if (!p) return false;
  if (p === "codex") return id.includes("codex") || prov.includes("codex") || name.includes("codex");
  if (p === "claude") {
    return (
      id.includes("claude") ||
      prov.includes("claude") ||
      name.includes("claude") ||
      (id === "magpie" && !name.includes("codex"))
    );
  }
  return id.includes(p) || prov.includes(p) || name.includes(p);
}

/**
 * Builds T3 Code's official `HttpQuotaResponse` (version: 1) payload from cached
 * `agy usage --json` snapshots (plus optional extra AI providers & cross-chat forwarding).
 */
export function buildT3QuotaResponse(instancesSnapshot, options = {}) {
  const hiddenSet = new Set(Array.isArray(options.hidden) ? options.hidden : []);
  const aliases = options.aliases && typeof options.aliases === "object" ? options.aliases : {};
  const groupLabels = normalizeGroupLabels(options.groupLabels);
  const filters = options.instanceFilters && typeof options.instanceFilters === "object"
    ? options.instanceFilters
    : {};
  const sidebarMode = ALLOWED_T3_SIDEBAR_MODES.has(options.sidebarMode)
    ? options.sidebarMode
    : "per-instance";
  const sortBy = ALLOWED_T3_SORT_MODES.has(options.sortBy) ? options.sortBy : "by-window";
  const extraProviders = normalizeExtraProviders(options.extraProviders);
  const extraAccountsAll = Array.isArray(options.extraAccounts) ? options.extraAccounts : [];
  const t3Instances = Array.isArray(options.t3Instances) ? options.t3Instances : [];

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
  const accountByT3Id = new Map();

  const { accountTargets, agyTargets } = extraProviders;
  const assignedTo = (inst, target) => accountTargets[inst.id]?.includes(target) ?? true;
  if ((sidebarMode === "all-mark-active" || sidebarMode === "others-only") && t3Targets.length > 0) {
    for (const { t3Id, ownerInst } of t3Targets) {
      const activeName = resolveDisplayName(ownerInst, aliases);
      const ordered =
        sidebarMode === "others-only"
          ? visible.filter((i) => i.id !== ownerInst.id || accountTargets[i.id]?.includes(t3Id))
          : visible;
      const windows = [];

      for (const inst of ordered) {
        if (!assignedTo(inst, t3Id)) continue;
        const isCurrent = inst.id === ownerInst.id;
        const name = resolveDisplayName(inst, aliases);
        const prefix =
          sidebarMode === "others-only" ? name : isCurrent ? `● ${name}` : `○ ${name}`;
        const instWindows = buildWindowsForInstance(inst, {
          filter: filters[inst.id],
          prefix,
          idPrefix: `${t3Id}:${inst.id}:`,
          sortBy,
          groupLabels,
        });
        windows.push(...instWindows);
      }

      if (windows.length === 0) continue;

      const acct = {
        id: `agy:${t3Id}`,
        label: activeName,
        providerInstanceId: t3Id,
        windows,
      };
      accounts.push(acct);
      accountByT3Id.set(t3Id, acct);
    }
  } else {
    // `per-instance` mode (default clean mode: only current conversation's own quota)
    for (const inst of visible) {
      const name = resolveDisplayName(inst, aliases);
      const windows = buildWindowsForInstance(inst, {
        filter: filters[inst.id],
        prefix: "",
        idPrefix: `${inst.id}:`,
        sortBy,
        groupLabels,
      });
      if (windows.length === 0) continue;

      const boundT3Id = inst.source === "t3" && inst.instanceId ? inst.instanceId : null;
      if (!assignedTo(inst, boundT3Id)) continue;
      const acct = {
        id: `agy:${inst.id}`,
        label: name,
        ...(boundT3Id ? { providerInstanceId: boundT3Id } : {}),
        windows,
      };
      accounts.push(acct);
      if (boundT3Id) {
        accountByT3Id.set(boundT3Id, acct);
      }
    }
  }

  function appendWindows(target, windows) {
    if (!windows.length) return;
    let account = accountByT3Id.get(target.id);
    if (!account) {
      account = {
        id: `ext:${target.id}`,
        label: target.displayName || target.id,
        providerInstanceId: target.id,
        windows: [],
      };
      accounts.push(account);
      accountByT3Id.set(target.id, account);
    }
    account.windows.push(...windows);
  }

  // Optional extra providers (Codex, Claude, Grok, Kiro, etc.) & cross-chat forwarding
  if (extraProviders.enabled && extraAccountsAll.length > 0) {
    const enabledSet = new Set(extraProviders.enabledProviders);
    const activeExtras = extraAccountsAll.filter(
      (a) => a && !hiddenSet.has(a.id) && (enabledSet.size === 0 || enabledSet.has(a.provider)),
    );

    if (activeExtras.length > 0) {
      const countByProvider = new Map();
      for (const a of activeExtras) {
        countByProvider.set(a.provider, (countByProvider.get(a.provider) || 0) + 1);
      }

      const targetPool = t3Instances.length > 0
        ? t3Instances
        : t3Targets.map(({ t3Id, ownerInst }) => ({
            id: t3Id,
            provider: "antigravity",
            displayName: resolveDisplayName(ownerInst, aliases),
          }));

      const forwardTargetSet = new Set(extraProviders.forwardTargets);

      // Attach extra provider windows to matching T3 instances and (if enabled) cross-forward to other chats
      const attachedExtraIdsByT3Id = new Map();
      const attachExtraToT3 = (t3Inst, acct, isMatch) => {
        const t3Id = t3Inst.id;
        if (!attachedExtraIdsByT3Id.has(t3Id)) {
          attachedExtraIdsByT3Id.set(t3Id, new Set());
        }
        const seen = attachedExtraIdsByT3Id.get(t3Id);
        if (seen.has(acct.id)) return;
        seen.add(acct.id);

        const includeAccountName = (countByProvider.get(acct.provider) || 0) > 1;
        const marker = sidebarMode === "all-mark-active" ? (isMatch ? "●" : "○") : "";
        const extraWins = buildWindowsForExtraAccount(acct, {
          groupLabels,
          aliases,
          includeAccountName,
          marker,
          idPrefix: `${t3Id}:`,
          sortBy,
          showCreditsInT3: extraProviders.showCreditsInT3,
          showResetsInT3: extraProviders.showResetsInT3,
        });
        appendWindows(t3Inst, extraWins);
      };

      for (const t3Inst of targetPool) {
        for (const extra of activeExtras) {
          const isMatch = matchesT3InstanceProvider(t3Inst, extra.provider);
          const shouldForward =
            extraProviders.forwardToOtherChats &&
            (forwardTargetSet.size === 0 || forwardTargetSet.has(t3Inst.id));
          const selected = extraProviders.accountTargets[extra.id];
          if (selected ? selected.includes(t3Inst.id) : isMatch || shouldForward) {
            attachExtraToT3(t3Inst, extra, isMatch);
          }
        }
      }

      // If no T3 instance matched at all (e.g. standalone), still emit unbound extra accounts
      if (targetPool.length === 0) {
        for (const extra of activeExtras) {
          if (extraProviders.accountTargets[extra.id]) continue;
          const includeAccountName = (countByProvider.get(extra.provider) || 0) > 1;
          const extraWins = buildWindowsForExtraAccount(extra, {
            groupLabels,
            aliases,
            includeAccountName,
            marker: sidebarMode === "all-mark-active" ? "○" : "",
            idPrefix: "ext:",
            sortBy,
            showCreditsInT3: extraProviders.showCreditsInT3,
            showResetsInT3: extraProviders.showResetsInT3,
          });
          if (extraWins.length > 0) {
            accounts.push({
              id: `ext:${extra.id}`,
              label: extra.label || defaultProviderDisplayName(extra.provider),
              windows: extraWins,
            });
          }
        }
      }
    }
  }

  // Append forwarded AGY rows after the destination's own quotas. Native AGY
  // conversations already handled above must never receive the same rows twice.
  for (const target of t3Instances) {
    const native = seenT3Ids.has(target.id) || target.provider === "antigravity";
    for (const inst of visible) {
      const selected = accountTargets[inst.id];
      const requested = selected ? selected.includes(target.id) : !native && agyTargets.includes(target.id);
      if (!requested) continue;
      if (seenT3Ids.has(target.id) && sidebarMode !== "per-instance") continue;
      if (inst.source === "t3" && target.id === inst.instanceId) continue;
      const name = resolveDisplayName(inst, aliases);
      appendWindows(target, buildWindowsForInstance(inst, {
        filter: filters[inst.id],
        prefix: sidebarMode === "all-mark-active" ? `○ ${name}` : name,
        idPrefix: `${target.id}:${inst.id}:`,
        sortBy,
        groupLabels,
      }));
    }
  }

  if (extraProviders.showAlertsInT3) {
    for (const account of accounts) {
      for (const window of account.windows) {
        if (window.usedPercent >= 80) window.label += " · ⚠";
      }
    }
  }
  return { version: 1, accounts };
}

function matchesSourceUrl(url, expected) {
  return url === expected || (typeof url === "string" && url.startsWith(expected) &&
    /^\?refresh=[a-f0-9]{16}$/.test(url.slice(expected.length)));
}

export function refreshT3CodeSource({ settingsPath, port }) {
  const filename = resolveT3SettingsPath({ t3SettingsPath: settingsPath });
  const original = fs.readFileSync(filename, "utf8");
  const settings = JSON.parse(original);
  const entry = settings?.usageLimitSources?.[T3_SOURCE_KEY];
  const expected = `http://127.0.0.1:${port}${T3_QUOTAS_PATH}`;
  if (entry?.kind !== "http" || entry.enabled === false || !matchesSourceUrl(entry.url, expected)) {
    throw new Error("AGY Quota is not connected to this service");
  }
  const revision = crypto.randomBytes(8).toString("hex");
  entry.url = `${expected}?refresh=${revision}`;
  const temp = `${filename}.magpie-agy-${revision}.tmp`;
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, `${JSON.stringify(settings, null, 2)}\n`);
    } finally {
      fs.closeSync(fd);
    }
    if (fs.readFileSync(filename, "utf8") !== original) throw new Error("T3 settings changed. Retry.");
    fs.renameSync(temp, filename);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return revision;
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

    const urlMatches = matchesSourceUrl(entry.url, expectedUrl);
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
