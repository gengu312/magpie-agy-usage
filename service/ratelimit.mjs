import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseLoginStatusOutput, parseUsageOutput } from "./parser.mjs";
import {
  ALLOWED_T3_SIDEBAR_MODES,
  ALLOWED_T3_SORT_MODES,
  generateManagementKey,
  normalizeExtraProviders,
  normalizeGroupLabels,
  normalizeInstanceFilter,
} from "./t3bridge.mjs";

const execFileAsync = promisify(execFile);

export const DEFAULT_COOLDOWN_MS = 60_000;
export const ALLOWED_AUTO_REFRESH_MINUTES = new Set([0, 5, 15, 30, 60]);
export const ALLOWED_VIEW_MODES = new Set(["cards", "list"]);
export const CLI_TIMEOUT_MS = 20_000;

export function getDefaultDataDir() {
  return path.join(os.homedir(), ".config", "magpie", "plugin-data", "magpie-agy-usage");
}

export function resolveDataDir(options = {}) {
  if (typeof options.dataDir === "string" && options.dataDir.trim()) {
    return path.resolve(options.dataDir.trim());
  }
  if (process.env.MAGPIE_AGY_DATA_DIR) {
    return process.env.MAGPIE_AGY_DATA_DIR;
  }
  const mode = options.dataDirMode === "default" ? "default" : "auto";
  const magpieDir = typeof options.magpieDir === "string" ? options.magpieDir.trim() : "";
  if (mode === "auto" && magpieDir) {
    return path.join(path.resolve(magpieDir), "plugin-data", "magpie-agy-usage");
  }
  return getDefaultDataDir();
}

export function getDataDir(options = {}) {
  return resolveDataDir(options);
}

export function getDefaultCachePath(options = {}) {
  if (process.env.MAGPIE_AGY_CACHE_FILE) {
    return process.env.MAGPIE_AGY_CACHE_FILE;
  }
  return path.join(resolveDataDir(options), "cache.json");
}

function ensureSymlink(target, linkPath) {
  const current = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  if (current?.isSymbolicLink() && fs.readlinkSync(linkPath) === target) return;
  if (!current) {
    fs.symlinkSync(target, linkPath);
    return;
  }
  // Replace only the directory entry, never recursively remove a directory.
  const pending = `${linkPath}.${process.pid}.tmp`;
  fs.symlinkSync(target, pending);
  try {
    fs.renameSync(pending, linkPath);
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

function prepareAcpLogin(source, virtualHome, cliDir) {
  const login = path.join(cliDir, "antigravity-oauth-token");
  const marker = path.join(virtualHome, ".acp-source");
  const stat = fs.statSync(source, { bigint: true });
  const version = JSON.stringify([source, String(stat.dev), String(stat.ino), String(stat.ctimeNs)]);
  // agy can atomically replace its initial link with a refreshed local file.
  // Reuse that file only while the originating ACP login is still the same.
  const sameSource = fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile() &&
    fs.readFileSync(marker, "utf8") === version;
  if (sameSource && fs.lstatSync(login, { throwIfNoEntry: false })?.isFile()) return;
  ensureSymlink(source, login);
  if (!sameSource) {
    const pending = `${marker}.${process.pid}.tmp`;
    fs.writeFileSync(pending, version, { mode: 0o600, flag: "wx" });
    fs.renameSync(pending, marker);
  }
}

/**
 * Prepares an isolated virtual HOME directory so `agy usage --json` queries that specific
 * instance without touching default `~/.gemini` or reading/copying any token contents:
 * - For `antigravity-acp` tokens (T3 Code layout): symlinks the token path into
 *   `<virtualHome>/.gemini/antigravity-cli/antigravity-oauth-token`.
 * - For `antigravity-cli` tokens: symlinks `<virtualHome>/.gemini -> instance.configDir`.
 */
export function ensureVirtualHome(instance, homesRoot = path.join(getDataDir(), "homes")) {
  const safeId = String(instance.hash || instance.id).replace(/[^a-zA-Z0-9_-]/g, "_");
  const virtualHome = path.join(homesRoot, safeId);
  const geminiPath = path.join(virtualHome, ".gemini");

  fs.mkdirSync(virtualHome, { recursive: true });

  if (instance.tokenSourceSubdir === "antigravity-acp" && instance.tokenPath) {
    // If `.gemini` was previously a symlink, replace with a real directory
    try {
      if (fs.lstatSync(geminiPath).isSymbolicLink()) {
        fs.unlinkSync(geminiPath);
      }
    } catch {
      // does not exist yet
    }
    const cliDir = path.join(geminiPath, "antigravity-cli");
    fs.mkdirSync(cliDir, { recursive: true });
    prepareAcpLogin(instance.tokenPath, virtualHome, cliDir);
  } else {
    ensureSymlink(instance.configDir, geminiPath);
  }

  return virtualHome;
}

export function buildCliEnv(instance, baseEnv = process.env, homesRoot) {
  const env = { ...baseEnv };
  // Strip T3-injected Antigravity session env vars so `agy usage --json` runs cleanly.
  delete env.GEMINI_HOME;
  delete env.ANTIGRAVITY_APP_DATA_DIR;
  delete env.ANTIGRAVITY_LS_ADDRESS;
  delete env.ANTIGRAVITY_CSRF_TOKEN;
  delete env.ANTIGRAVITY_AGENTAPI_EXE;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.ANTIGRAVITY_TRAJECTORY_ID;

  if (instance.isolated && instance.configDir) {
    env.HOME = ensureVirtualHome(instance, homesRoot);
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
    env.AGY_ACP_FORCE_FILE_STORAGE = "1";
  }
  return env;
}

export async function runOfficialAgyUsage(instance, agyBin, homesRoot) {
  const env = buildCliEnv(instance, process.env, homesRoot);
  const { stdout } = await execFileAsync(agyBin, ["usage", "--json"], {
    env,
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: 2 * 1024 * 1024,
  });
  return parseUsageOutput(stdout);
}

export async function runOfficialAgyAccount(instance, agyBin, homesRoot) {
  const env = buildCliEnv(instance, process.env, homesRoot);
  try {
    const { stdout } = await execFileAsync(agyBin, ["login", "--status"], {
      env,
      timeout: 5_000,
      maxBuffer: 256 * 1024,
    });
    return parseLoginStatusOutput(stdout);
  } catch {
    return null;
  }
}

export class QuotaStore {
  constructor(options = {}) {
    this.dataDirMode = options.dataDirMode === "default" ? "default" : "auto";
    this.dataDir = resolveDataDir({
      dataDir: options.dataDir,
      magpieDir: options.magpieDir,
      dataDirMode: this.dataDirMode,
    });
    this.cacheFile = options.cacheFile || getDefaultCachePath({ dataDir: this.dataDir });
    this.homesRoot = options.homesRoot || path.join(this.dataDir, "homes");
    this.cooldownMs = Math.max(DEFAULT_COOLDOWN_MS, Number(options.cooldownMs) || DEFAULT_COOLDOWN_MS);
    this.now = options.now || (() => Date.now());
    this.runner = options.runner || runOfficialAgyUsage;
    this.accountRunner =
      options.accountRunner !== undefined
        ? options.accountRunner
        : options.runner
          ? null
          : runOfficialAgyAccount;
    this.agyBin = options.agyBin || "agy";
    this.inFlight = new Map();
    this.accountInFlight = new Map();
    const loaded = this.#loadCache();
    this.records = loaded.records;
    this.autoRefreshMinutes = loaded.autoRefreshMinutes;
    this.viewMode = loaded.viewMode;
    this.maskAccounts = loaded.maskAccounts;
    this.order = loaded.order;
    this.hidden = loaded.hidden;
    this.aliases = loaded.aliases;
    this.plans = loaded.plans;
    this.groupLabels = loaded.groupLabels;
    this.extraProviders = loaded.extraProviders;
    this.t3 = loaded.t3;
    if (loaded.needsSave) {
      this.#saveCache();
    }
  }

  #loadCache() {
    try {
      const raw = fs.readFileSync(this.cacheFile, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const records = parsed.records && typeof parsed.records === "object" ? parsed.records : {};
        const mins = Number(parsed.autoRefreshMinutes);
        const autoRefreshMinutes = ALLOWED_AUTO_REFRESH_MINUTES.has(mins) ? mins : 0;
        const viewMode = ALLOWED_VIEW_MODES.has(parsed.viewMode) ? parsed.viewMode : "cards";
        const maskAccounts = Boolean(parsed.maskAccounts);
        const order = Array.isArray(parsed.order)
          ? parsed.order.filter((id) => typeof id === "string" && id.trim())
          : [];
        const hidden = Array.isArray(parsed.hidden)
          ? parsed.hidden.filter((id) => typeof id === "string" && id.trim())
          : [];
        const aliases = {};
        if (parsed.aliases && typeof parsed.aliases === "object" && !Array.isArray(parsed.aliases)) {
          for (const [k, v] of Object.entries(parsed.aliases)) {
            if (typeof k === "string" && typeof v === "string" && v.trim()) {
              aliases[k] = v.trim().slice(0, 48);
            }
          }
        }
        const plans = {};
        if (parsed.plans && typeof parsed.plans === "object" && !Array.isArray(parsed.plans)) {
          for (const [k, v] of Object.entries(parsed.plans)) {
            if (typeof k === "string" && typeof v === "string" && v.trim()) {
              plans[k] = v.trim().slice(0, 24);
            }
          }
        }
        const groupLabels = normalizeGroupLabels(parsed.groupLabels);
        const extraProviders = normalizeExtraProviders(parsed.extraProviders);
        const rawT3 = parsed.t3 && typeof parsed.t3 === "object" ? parsed.t3 : {};
        const hasKey = typeof rawT3.managementKey === "string" && rawT3.managementKey.trim().length >= 16;
        const managementKey = hasKey ? rawT3.managementKey.trim() : generateManagementKey();
        const sidebarMode = ALLOWED_T3_SIDEBAR_MODES.has(rawT3.sidebarMode)
          ? rawT3.sidebarMode
          : "per-instance";
        const sortBy = ALLOWED_T3_SORT_MODES.has(rawT3.sortBy) ? rawT3.sortBy : "by-window";
        const instanceFilters = {};
        if (rawT3.instanceFilters && typeof rawT3.instanceFilters === "object") {
          for (const [k, v] of Object.entries(rawT3.instanceFilters)) {
            if (typeof k === "string" && k.trim()) {
              instanceFilters[k] = normalizeInstanceFilter(v);
            }
          }
        }
        return {
          records,
          autoRefreshMinutes,
          viewMode,
          maskAccounts,
          order,
          hidden,
          aliases,
          plans,
          groupLabels,
          extraProviders,
          t3: { managementKey, sidebarMode, sortBy, instanceFilters },
          needsSave: !hasKey,
        };
      }
    } catch {
      // Cache does not exist or is unreadable; start clean.
    }
    return {
      records: {},
      autoRefreshMinutes: 0,
      viewMode: "cards",
      maskAccounts: false,
      order: [],
      hidden: [],
      aliases: {},
      plans: {},
      groupLabels: {},
      extraProviders: normalizeExtraProviders(null),
      t3: {
        managementKey: generateManagementKey(),
        sidebarMode: "per-instance",
        sortBy: "by-window",
        instanceFilters: {},
      },
      needsSave: true,
    };
  }

  #saveCache() {
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const tmp = `${this.cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          {
            version: 1,
            updatedAt: new Date(this.now()).toISOString(),
            autoRefreshMinutes: this.autoRefreshMinutes,
            viewMode: this.viewMode,
            maskAccounts: this.maskAccounts,
            order: this.order,
            hidden: this.hidden,
            aliases: this.aliases,
            plans: this.plans,
            groupLabels: this.groupLabels,
            extraProviders: this.extraProviders,
            t3: this.t3,
            records: this.records,
          },
          null,
          2,
        ),
        { encoding: "utf8", mode: 0o600 },
      );
      fs.renameSync(tmp, this.cacheFile);
    } catch {
      // Best-effort persistence; do not fail API response if disk write fails.
    }
  }

  updateSettings(patch = {}) {
    if (patch.autoRefreshMinutes !== undefined) {
      const mins = Number(patch.autoRefreshMinutes);
      if (!ALLOWED_AUTO_REFRESH_MINUTES.has(mins)) {
        throw new Error("autoRefreshMinutes must be 0, 5, 15, 30, or 60");
      }
      this.autoRefreshMinutes = mins;
    }
    if (patch.viewMode !== undefined) {
      if (!ALLOWED_VIEW_MODES.has(patch.viewMode)) {
        throw new Error("viewMode must be 'cards' or 'list'");
      }
      this.viewMode = patch.viewMode;
    }
    if (patch.maskAccounts !== undefined) {
      if (typeof patch.maskAccounts !== "boolean") {
        throw new Error("maskAccounts must be a boolean");
      }
      this.maskAccounts = patch.maskAccounts;
    }
    if (patch.order !== undefined) {
      if (!Array.isArray(patch.order) || !patch.order.every((id) => typeof id === "string")) {
        throw new Error("order must be an array of instance IDs");
      }
      this.order = [...new Set(patch.order.filter((id) => id.trim()))];
    }
    if (patch.hidden !== undefined) {
      if (!Array.isArray(patch.hidden) || !patch.hidden.every((id) => typeof id === "string")) {
        throw new Error("hidden must be an array of instance IDs");
      }
      this.hidden = [...new Set(patch.hidden.filter((id) => id.trim()))];
    }
    if (patch.aliases !== undefined) {
      if (!patch.aliases || typeof patch.aliases !== "object" || Array.isArray(patch.aliases)) {
        throw new Error("aliases must be an object");
      }
      const nextAliases = { ...this.aliases };
      for (const [k, v] of Object.entries(patch.aliases)) {
        if (typeof k !== "string" || !k.trim()) continue;
        const clean = typeof v === "string" ? v.trim().slice(0, 48) : "";
        if (clean) {
          nextAliases[k] = clean;
        } else {
          delete nextAliases[k];
        }
      }
      this.aliases = nextAliases;
    }
    if (patch.plans !== undefined) {
      if (!patch.plans || typeof patch.plans !== "object" || Array.isArray(patch.plans)) {
        throw new Error("plans must be an object");
      }
      const nextPlans = { ...this.plans };
      for (const [k, v] of Object.entries(patch.plans)) {
        if (typeof k !== "string" || !k.trim()) continue;
        const clean = typeof v === "string" ? v.trim().slice(0, 24) : "";
        if (clean) {
          nextPlans[k] = clean;
        } else {
          delete nextPlans[k];
        }
      }
      this.plans = nextPlans;
    }
    if (patch.t3 !== undefined) {
      if (!patch.t3 || typeof patch.t3 !== "object" || Array.isArray(patch.t3)) {
        throw new Error("t3 must be an object");
      }
      if (patch.t3.sidebarMode !== undefined) {
        if (!ALLOWED_T3_SIDEBAR_MODES.has(patch.t3.sidebarMode)) {
          throw new Error("t3.sidebarMode must be 'all-mark-active', 'others-only', or 'per-instance'");
        }
        this.t3.sidebarMode = patch.t3.sidebarMode;
      }
      if (patch.t3.sortBy !== undefined) {
        if (!ALLOWED_T3_SORT_MODES.has(patch.t3.sortBy)) {
          throw new Error("t3.sortBy must be 'by-window' or 'by-model'");
        }
        this.t3.sortBy = patch.t3.sortBy;
      }
      if (patch.t3.instanceFilters !== undefined) {
        if (
          !patch.t3.instanceFilters ||
          typeof patch.t3.instanceFilters !== "object" ||
          Array.isArray(patch.t3.instanceFilters)
        ) {
          throw new Error("t3.instanceFilters must be an object");
        }
        const nextFilters = { ...this.t3.instanceFilters };
        for (const [k, v] of Object.entries(patch.t3.instanceFilters)) {
          if (typeof k === "string" && k.trim()) {
            nextFilters[k] = normalizeInstanceFilter(v);
          }
        }
        this.t3.instanceFilters = nextFilters;
      }
    }
    if (patch.groupLabels !== undefined) {
      if (!patch.groupLabels || typeof patch.groupLabels !== "object" || Array.isArray(patch.groupLabels)) {
        throw new Error("groupLabels must be an object");
      }
      const nextLabels = { ...this.groupLabels };
      for (const [k, v] of Object.entries(patch.groupLabels)) {
        const key = String(k || "").trim().toLowerCase();
        if (!key) continue;
        const val = typeof v === "string" ? v.trim().slice(0, 32) : "";
        if (val) {
          nextLabels[key] = val;
        } else {
          delete nextLabels[key];
        }
      }
      this.groupLabels = nextLabels;
    }
    if (patch.extraProviders !== undefined) {
      if (!patch.extraProviders || typeof patch.extraProviders !== "object" || Array.isArray(patch.extraProviders)) {
        throw new Error("extraProviders must be an object");
      }
      this.extraProviders = normalizeExtraProviders({
        ...this.extraProviders,
        ...patch.extraProviders,
      });
    }
    this.#saveCache();
    return this.getPublicSettings();
  }

  getPublicSettings() {
    return {
      autoRefreshMinutes: this.autoRefreshMinutes,
      viewMode: this.viewMode,
      maskAccounts: this.maskAccounts,
      order: this.order,
      hidden: this.hidden,
      aliases: this.aliases,
      plans: this.plans,
      groupLabels: this.groupLabels,
      extraProviders: this.extraProviders,
      t3: {
        sidebarMode: this.t3.sidebarMode,
        sortBy: this.t3.sortBy,
        instanceFilters: this.t3.instanceFilters,
      },
    };
  }

  setAutoRefreshMinutes(minutes) {
    return this.updateSettings({ autoRefreshMinutes: minutes }).autoRefreshMinutes;
  }

  sortByOrder(instances) {
    if (!this.order.length) return instances;
    const rank = new Map(this.order.map((id, idx) => [id, idx]));
    return [...instances].sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }

  getCooldownRemainingMs(instanceId) {
    const rec = this.records[instanceId];
    if (!rec || !rec.lastAttemptAt) return 0;
    const elapsed = this.now() - rec.lastAttemptAt;
    return elapsed < this.cooldownMs ? this.cooldownMs - elapsed : 0;
  }

  snapshot(instances) {
    const nowMs = this.now();
    return this.sortByOrder(instances).map((inst) => {
      const rec = this.records[inst.id] || null;
      const cooldownRemainingMs = this.getCooldownRemainingMs(inst.id);
      const refreshing = this.inFlight.has(inst.id);
      return {
        id: inst.id,
        instanceId: inst.instanceId || null,
        t3DisplayName: inst.t3DisplayName || null,
        label: inst.label,
        alias: this.aliases[inst.id] || "",
        plan: this.plans[inst.id] || "",
        account: rec?.account || null,
        source: inst.source,
        isolated: Boolean(inst.isolated),
        sharedWith: Array.isArray(inst.sharedWith) ? inst.sharedWith : [],
        configDir: inst.configDir,
        exists: inst.exists,
        refreshing,
        lastFetchedAt: rec?.lastFetchedAt ? new Date(rec.lastFetchedAt).toISOString() : null,
        lastAttemptAt: rec?.lastAttemptAt ? new Date(rec.lastAttemptAt).toISOString() : null,
        nextAllowedAt: rec?.lastAttemptAt
          ? new Date(rec.lastAttemptAt + this.cooldownMs).toISOString()
          : null,
        cooldownRemainingMs,
        cooldownSeconds: Math.ceil(cooldownRemainingMs / 1000),
        status: !inst.exists
          ? "missing"
          : refreshing
            ? "refreshing"
            : rec?.error
              ? "error"
              : rec?.data
                ? "ok"
                : "idle",
        error: rec?.error || null,
        data: rec?.data || null,
        serverTime: new Date(nowMs).toISOString(),
      };
    });
  }

  async probeAccount(instance) {
    if (!this.accountRunner || !instance?.exists) return null;
    if (this.accountInFlight.has(instance.id)) {
      return this.accountInFlight.get(instance.id);
    }
    const task = (async () => {
      try {
        const account = await this.accountRunner(instance, this.agyBin, this.homesRoot);
        if (typeof account === "string" && account.trim()) {
          const clean = account.trim();
          const prev = this.records[instance.id] || {};
          if (prev.account !== clean) {
            this.records[instance.id] = { ...prev, account: clean };
            this.#saveCache();
          }
          return clean;
        }
        return null;
      } catch {
        return null;
      } finally {
        this.accountInFlight.delete(instance.id);
      }
    })();
    this.accountInFlight.set(instance.id, task);
    return task;
  }

  async ensureAccounts(instances) {
    if (!this.accountRunner || !Array.isArray(instances)) return;
    const missing = instances.filter((inst) => inst?.exists && !this.inFlight.has(inst.id) && !this.records[inst.id]?.account);
    if (missing.length === 0) return;
    await Promise.all(missing.map((inst) => this.probeAccount(inst)));
  }

  async refreshInstance(instance) {
    if (!instance.exists) {
      return {
        id: instance.id,
        outcome: "skipped",
        reason: "missing_dir",
        cooldownRemainingMs: 0,
      };
    }

    // Concurrent deduplication: return the in-flight promise if already refreshing.
    if (this.inFlight.has(instance.id)) {
      return this.inFlight.get(instance.id);
    }

    const cooldownRemainingMs = this.getCooldownRemainingMs(instance.id);
    if (cooldownRemainingMs > 0) {
      return {
        id: instance.id,
        outcome: "cooldown",
        cooldownRemainingMs,
        cooldownSeconds: Math.ceil(cooldownRemainingMs / 1000),
      };
    }

    const task = (async () => {
      const attemptAt = this.now();
      const prev = this.records[instance.id] || {};
      this.records[instance.id] = {
        ...prev,
        lastAttemptAt: attemptAt,
      };
      this.#saveCache();

      try {
        // Both commands may update the same CLI session. Never overlap them.
        const pendingAccount = this.accountInFlight.get(instance.id);
        const existingAccount = pendingAccount ? await pendingAccount : null;
        const data = await this.runner(instance, this.agyBin, this.homesRoot);
        const account = existingAccount || await this.probeAccount(instance);
        const prevAccount = this.records[instance.id]?.account || prev.account || null;
        this.records[instance.id] = {
          lastAttemptAt: attemptAt,
          lastFetchedAt: this.now(),
          error: null,
          account: account || prevAccount,
          data,
        };
        this.#saveCache();
        return { id: instance.id, outcome: "refreshed" };
      } catch (err) {
        this.records[instance.id] = {
          ...this.records[instance.id],
          lastAttemptAt: attemptAt,
          error: err?.message ? String(err.message) : "Failed to run agy usage --json",
        };
        this.#saveCache();
        return {
          id: instance.id,
          outcome: "error",
          error: this.records[instance.id].error,
        };
      } finally {
        this.inFlight.delete(instance.id);
      }
    })();

    this.inFlight.set(instance.id, task);
    return task;
  }

  async refreshMany(instances, targetId) {
    const hiddenSet = new Set(this.hidden);
    const targets =
      targetId && targetId !== "all"
        ? instances.filter((i) => i.id === targetId)
        : instances.filter((i) => !hiddenSet.has(i.id));

    if (targets.length === 0) {
      return { results: [], notFound: Boolean(targetId && targetId !== "all") };
    }

    const results = await Promise.all(targets.map((inst) => this.refreshInstance(inst)));
    return { results, notFound: false };
  }
}
