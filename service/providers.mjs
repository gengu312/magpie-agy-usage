import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const ALLOWED_CODEX_SOURCES = new Set(["magpie", "local", "both"]);

const MAGPIE_QUOTA_TIMEOUT_MS = 8_000;
const LOCAL_CODEX_MAX_FILES = 12;

/**
 * Resolve Magpie's local gateway base URL.
 * Prefers explicit option -> process.env.MAGPIE_ADDR -> http://127.0.0.1:3425.
 */
export function resolveMagpieBaseUrl(magpieUrlOption, env = process.env) {
  let raw = String(magpieUrlOption || "").trim();
  if (!raw) {
    raw = String(env?.MAGPIE_ADDR || "").trim() || "127.0.0.1:3425";
  }
  if (!/^https?:\/\//i.test(raw)) {
    raw = `http://${raw}`;
  }
  try {
    const u = new URL(raw);
    if (u.hostname === "0.0.0.0" || u.hostname === "::" || u.hostname === "[::]" || !u.hostname) {
      u.hostname = "127.0.0.1";
    }
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "http://127.0.0.1:3425";
  }
}

/**
 * Normalize a provider identifier from Magpie (handles optional `<remote>/<provider>` prefix).
 */
export function canonicalProviderKey(rawProvider) {
  const raw = String(rawProvider || "").trim().toLowerCase();
  if (!raw) return "";
  const base = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1).trim() : raw;
  if (base === "chatgpt" || base === "codex" || base === "openai") return "codex";
  if (base === "claude" || base === "anthropic") return "claude";
  if (base === "grok" || base === "xai") return "grok";
  if (base === "agy" || base === "agy-cli" || base === "antigravity" || base === "antigravity-bridge") {
    return "antigravity";
  }
  return base;
}

export function defaultProviderDisplayName(providerKey) {
  switch (String(providerKey || "").toLowerCase()) {
    case "codex":
      return "Codex";
    case "claude":
      return "Claude";
    case "grok":
      return "Grok";
    case "kiro":
      return "Kiro";
    case "zcode":
      return "ZCode";
    default: {
      const s = String(providerKey || "AI").trim();
      return s ? s[0].toUpperCase() + s.slice(1) : "AI";
    }
  }
}

function classifyWindowType(name) {
  const n = String(name || "").toLowerCase();
  if (/\b5\s*(?:h|hr|hrs|hour|hours)\b|five.?hour|session/.test(n)) return "5h";
  if (/\b7\s*(?:d|day|days)\b|weekly|\bweek\b/.test(n)) return "weekly";
  if (/\b(?:1\s*d|24\s*h|daily|day)\b/.test(n)) return "daily";
  if (/\b30\s*(?:d|day|days)\b|monthly|\bmonth\b/.test(n)) return "monthly";
  return "other";
}

function nonEmptyString(value) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function quotaNumber(value) {
  return typeof value === "number" ? value : Number(nonEmptyString(value));
}

function finiteFields(source, keys) {
  const fields = {};
  for (const key of keys) {
    const value = source?.[key];
    if (Number.isFinite(value)) fields[key] = value;
  }
  return fields;
}

function normalizeMagpieHolds(rawHolds) {
  const holds = finiteFields(rawHolds, ["tokens", "cost"]);
  const routed = finiteFields(rawHolds?.routed, ["calls", "tokens", "cacheRead", "cost"]);
  if (Object.keys(routed).length) holds.routed = routed;
  return Object.keys(holds).length ? holds : undefined;
}

function normalizeMagpieResets(rawResets) {
  const resets = finiteFields(rawResets, ["count"]);
  const until = nonEmptyString(rawResets?.until);
  if (until) resets.until = until;
  if (Array.isArray(rawResets?.each)) {
    const each = rawResets.each.flatMap((reset) => {
      const until = nonEmptyString(reset?.until);
      return until ? [{ until }] : [];
    });
    if (each.length) resets.each = each;
  }
  return Object.keys(resets).length ? resets : undefined;
}

function normalizeMagpieAccountMetadata(quota) {
  const metadata = finiteFields(quota, ["resetsUsed"]);
  for (const key of ["balance", "until", "lastServedAt", "readAt"]) {
    const value = nonEmptyString(quota[key]);
    if (value) metadata[key] = value;
  }
  if (typeof quota.last === "boolean") metadata.last = quota.last;
  if (typeof quota.readError === "boolean") {
    metadata.readError = quota.readError;
  } else if (nonEmptyString(quota.readError)) {
    metadata.readError = true;
  }
  const resets = normalizeMagpieResets(quota.resets);
  if (resets) metadata.resets = resets;
  return metadata;
}

function normalizeMagpieWindow(w) {
  if (!w || typeof w !== "object") return null;
  if (w.text || w.unlimited) return null;
  const usedNum = quotaNumber(w.used);
  if (!Number.isFinite(usedNum)) return null;
  const clampedUsed = Math.max(0, Math.min(100, usedNum));
  const remainingFraction = Math.max(0, Math.min(1, (100 - clampedUsed) / 100));
  const holds = normalizeMagpieHolds(w.holds);
  return {
    window: classifyWindowType(w.name),
    name: String(w.name || "Quota").trim() || "Quota",
    remainingFraction,
    usedPercent: Math.round(clampedUsed * 10) / 10,
    resetTime: nonEmptyString(w.resetsAt) ?? null,
    disabled: false,
    ...(typeof w.credits === "boolean" && { credits: w.credits }),
    ...(holds && { holds }),
  };
}

/**
 * Normalize raw items from Magpie `GET /v1/magpie/quotas`.
 * Skips Antigravity/agy-cli entries (handled natively by `agy usage --json`)
 * and skips accounts with errors or with neither usable quota windows nor a balance.
 */
export function normalizeMagpieQuotas(rawList) {
  const list = Array.isArray(rawList)
    ? rawList
    : Array.isArray(rawList?.quotas)
      ? rawList.quotas
      : Array.isArray(rawList?.data)
        ? rawList.data
        : [];
  const accounts = [];
  const seenIds = new Set();

  for (let i = 0; i < list.length; i += 1) {
    const q = list[i];
    if (!q || typeof q !== "object") continue;
    const rawProv = String(q.provider || q.name || "").trim();
    const provider = canonicalProviderKey(rawProv);
    if (!provider || provider === "antigravity") continue;
    if (q.error) continue;

    const windows = (Array.isArray(q.windows) ? q.windows : [])
      .map(normalizeMagpieWindow)
      .filter(Boolean);
    const metadata = normalizeMagpieAccountMetadata(q);
    if (windows.length === 0 && !metadata.balance) continue;

    const remotePrefix = rawProv.includes("/") ? rawProv.slice(0, rawProv.lastIndexOf("/")).trim() : "";
    const identity = String(q.alias || q.user || q.seat || q.plan || `acct-${i + 1}`).trim();
    const baseId = `magpie:${provider}:${remotePrefix ? `${remotePrefix}:` : ""}${identity}`;
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}#${suffix}`;
      suffix += 1;
    }
    seenIds.add(id);

    const planTag = typeof q.plan === "string" && q.plan.trim() ? q.plan.trim() : "";
    const labelParts = [];
    if (remotePrefix) labelParts.push(remotePrefix);
    labelParts.push(identity);
    if (planTag && !identity.toLowerCase().includes(planTag.toLowerCase())) {
      labelParts.push(planTag);
    }

    const account = {
      id,
      provider,
      rawProvider: rawProv,
      source: "magpie",
      remotePrefix,
      label: labelParts.join(" · "),
      plan: planTag,
      asOf: typeof q.asOf === "string" ? q.asOf : null,
      windows,
      ...metadata,
    };
    if (typeof q.user === "string" && q.user.trim()) {
      // The original user is needed to find history and stays on the server.
      Object.defineProperty(account, "user", { value: q.user });
    }
    accounts.push(account);
  }

  return accounts;
}

/**
 * Fetch extra provider quotas from Magpie's local `/v1/magpie/quotas` endpoint.
 */
export async function fetchMagpieProviderQuotas(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const baseUrl = resolveMagpieBaseUrl(options.magpieUrl, options.env || process.env);
  const kept = options.forceLive ? "" : "?kept=1";
  const url = `${baseUrl}/v1/magpie/quotas${kept}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || MAGPIE_QUOTA_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) throw new Error("Magpie quota request failed");
    const data = await res.json();
    if (!Array.isArray(data) && !Array.isArray(data?.data) && !Array.isArray(data?.quotas)) {
      throw new Error("Invalid Magpie quota response");
    }
    return normalizeMagpieQuotas(data);
  } catch {
    // A failed gateway read must not hide usable local Codex data.
    options.onMagpieError?.();
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function collectJsonlFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      collectJsonlFiles(full, out);
    } else if (e.isFile() && e.name.endsWith(".jsonl")) {
      try {
        const st = fs.statSync(full);
        out.push({ path: full, mtimeMs: st.mtimeMs });
      } catch {
        // ignore vanished file
      }
    }
  }
  return out;
}

function normalizeLocalCodexWindow(slot, fallbackType, fallbackName) {
  if (!slot || typeof slot !== "object") return null;
  const used = quotaNumber(slot.used_percent);
  if (!Number.isFinite(used)) return null;
  const clampedUsed = Math.max(0, Math.min(100, used));
  const mins = Number(slot.window_minutes);
  let windowType = fallbackType;
  let name = fallbackName;
  if (Number.isFinite(mins) && mins > 0) {
    if (mins <= 360) {
      windowType = "5h";
      name = `${Math.round(mins / 60)} hours`;
    } else if (mins >= 6 * 24 * 60) {
      windowType = "weekly";
      name = `${Math.round(mins / (24 * 60))} days`;
    }
  }
  let resetTime = null;
  const resetSec = Number(slot.resets_at);
  if (Number.isFinite(resetSec) && resetSec > 0) {
    const ms = resetSec > 1e12 ? resetSec : resetSec * 1000;
    resetTime = new Date(ms).toISOString();
  } else if (typeof slot.resets_at === "string" && slot.resets_at.trim()) {
    resetTime = slot.resets_at.trim();
  }
  return {
    window: windowType,
    name,
    remainingFraction: Math.max(0, Math.min(1, (100 - clampedUsed) / 100)),
    usedPercent: Math.round(clampedUsed * 10) / 10,
    resetTime,
    disabled: false,
  };
}

function normalizeLocalCodexBalance(credits) {
  if (credits?.unlimited === true) return "Unlimited credits";
  const balance = credits?.balance;
  if (Number.isFinite(quotaNumber(balance))) {
    return `${String(balance).trim()} credits`;
  }
  return undefined;
}

/**
 * Read the most recent local Codex CLI rate_limits snapshot from `~/.codex/sessions/`.
 * Strictly read-only on session logs; never reads `~/.codex/auth.json` or OAuth tokens.
 */
export function readLocalCodexQuota(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const sessionsDir = options.codexSessionsDir || path.join(homeDir, ".codex", "sessions");
  if (!fs.existsSync(sessionsDir)) return null;

  const files = collectJsonlFiles(sessionsDir)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, options.maxFiles || LOCAL_CODEX_MAX_FILES);

  for (const f of files) {
    let raw;
    try {
      raw = fs.readFileSync(f.path, "utf8");
    } catch {
      continue;
    }
    const lines = raw.trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (!line || !line.includes("rate_limits")) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const rl = parsed?.payload?.rate_limits || parsed?.rate_limits;
      if (!rl || typeof rl !== "object") continue;
      const windows = [
        normalizeLocalCodexWindow(rl.primary, "5h", "5 hours"),
        normalizeLocalCodexWindow(rl.secondary, "weekly", "7 days"),
      ].filter(Boolean);
      const balance = normalizeLocalCodexBalance(rl.credits);
      if (windows.length === 0 && !balance) continue;

      const plan = typeof rl.plan_type === "string" && rl.plan_type.trim() ? rl.plan_type.trim() : "";
      const asOf =
        typeof parsed.timestamp === "string" && parsed.timestamp.trim()
          ? parsed.timestamp.trim()
          : new Date(f.mtimeMs).toISOString();

      return {
        id: "local:codex",
        provider: "codex",
        rawProvider: "codex",
        source: "local",
        remotePrefix: "",
        label: plan ? `Local Codex · ${plan}` : "Local Codex",
        plan,
        asOf,
        windows,
        ...(balance && { balance }),
      };
    }
  }

  return null;
}

/**
 * Load all available extra provider accounts according to `codexSource` ("magpie" | "local" | "both").
 */
export async function loadExtraProviderAccounts(options = {}) {
  const codexSource = ALLOWED_CODEX_SOURCES.has(options.codexSource) ? options.codexSource : "magpie";
  const magpieAccounts = await fetchMagpieProviderQuotas(options);
  const localCodex = codexSource === "local" || codexSource === "both" ? readLocalCodexQuota(options) : null;

  const out = [];
  for (const acct of magpieAccounts) {
    if (acct.provider === "codex" && codexSource === "local") continue;
    out.push(acct);
  }
  if (localCodex) {
    out.push(localCodex);
  }
  return out;
}
