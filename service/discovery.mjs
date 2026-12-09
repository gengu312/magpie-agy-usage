import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TOKEN_FILENAME = "antigravity-oauth-token";
const CLI_TOKEN_REL_PATH = path.join("antigravity-cli", TOKEN_FILENAME);
const ACP_TOKEN_REL_PATH = path.join("antigravity-acp", TOKEN_FILENAME);

/**
 * Computes the SHA-256 hex digest used by T3 Code for provider instance directories.
 */
export function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function safeRealpath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function dirExists(targetPath) {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function fileExists(targetPath) {
  try {
    return fs.statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function expandHome(inputPath, homeDir) {
  if (typeof inputPath !== "string") return "";
  const trimmed = inputPath.trim();
  if (!trimmed) return "";
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/")) return path.join(homeDir, trimmed.slice(2));
  return trimmed;
}

/**
 * Resolves the official `agy` binary path without touching any credentials.
 */
export function resolveAgyBinary(customPath) {
  const candidates = [
    customPath,
    process.env.AGY_BIN,
    path.join(os.homedir(), ".local", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue checking
    }
  }
  return "agy";
}

function findInstanceTokenLocation(instanceDir) {
  if (!dirExists(instanceDir)) return null;
  const acpToken = path.join(instanceDir, ACP_TOKEN_REL_PATH);
  if (fileExists(acpToken)) {
    return { tokenPath: acpToken, subdir: "antigravity-acp" };
  }
  const cliToken = path.join(instanceDir, CLI_TOKEN_REL_PATH);
  if (fileExists(cliToken)) {
    return { tokenPath: cliToken, subdir: "antigravity-cli" };
  }
  return null;
}

function loadCustomInstances(options, homeDir) {
  const list = [];

  if (Array.isArray(options.extraInstances)) {
    for (const item of options.extraInstances) {
      if (item && typeof item.dir === "string" && item.dir.trim()) {
        list.push({
          id: typeof item.id === "string" ? item.id.trim() : "",
          label: typeof item.label === "string" ? item.label.trim() : "",
          dir: expandHome(item.dir, homeDir),
        });
      }
    }
  }

  const configPath =
    options.customInstancesPath ||
    path.join(homeDir, ".config", "magpie", "plugin-data", "magpie-agy-usage", "instances.json");
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.instances) ? parsed.instances : [];
    for (const item of entries) {
      if (item && typeof item.dir === "string" && item.dir.trim()) {
        list.push({
          id: typeof item.id === "string" ? item.id.trim() : "",
          label: typeof item.label === "string" ? item.label.trim() : "",
          dir: expandHome(item.dir, homeDir),
        });
      }
    }
  } catch {
    // optional file
  }

  const envDirs = options.extraDirsEnv ?? process.env.MAGPIE_AGY_EXTRA_DIRS ?? "";
  if (typeof envDirs === "string" && envDirs.trim()) {
    for (const part of envDirs.split(",")) {
      const dir = expandHome(part, homeDir);
      if (dir) {
        list.push({ id: "", label: path.basename(dir), dir });
      }
    }
  }

  return list;
}

/**
 * Discovers the default local `agy` CLI instance, enabled T3 Code Antigravity instances,
 * and any optional custom/ACP Antigravity profile directories.
 *
 * Verified CLI behavior: `agy usage --json` reads `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`
 * (ignoring `GEMINI_HOME` / `ANTIGRAVITY_APP_DATA_DIR`), while T3 Code / ACP clients store isolated tokens
 * at `<instanceDir>/antigravity-acp/antigravity-oauth-token` (or `antigravity-cli/antigravity-oauth-token`).
 * - We NEVER read or parse any token file content; we only check file existence/realpath.
 * - Instances with a separate token path are queried via an isolated virtual HOME with
 *   `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`.
 * - Instances without a separate token path (or resolving to an already-seen path) are deduplicated
 *   into `default.sharedWith` to prevent duplicate CLI requests.
 */
export function discoverInstances(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const t3SettingsPath =
    options.t3SettingsPath || path.join(homeDir, ".t3", "userdata", "settings.json");
  const t3ProvidersDir =
    options.t3ProvidersDir || path.join(homeDir, ".t3", "userdata", "providers", "antigravity");
  const defaultGeminiHome = options.defaultGeminiHome || path.join(homeDir, ".gemini");

  const defaultRealDir = safeRealpath(defaultGeminiHome);
  const defaultTokenPath = path.join(defaultGeminiHome, CLI_TOKEN_REL_PATH);
  const defaultTokenReal = fileExists(defaultTokenPath) ? safeRealpath(defaultTokenPath) : null;

  const defaultInstance = {
    id: "default",
    label: "Default CLI",
    source: "cli",
    isolated: false,
    tokenSourceSubdir: null,
    tokenPath: defaultTokenReal,
    hash: "default",
    configDir: defaultGeminiHome,
    exists: dirExists(defaultGeminiHome),
    sharedWith: [],
  };

  const instances = [defaultInstance];
  const seenDirs = new Set([defaultRealDir]);
  const seenTokens = new Set(defaultTokenReal ? [defaultTokenReal] : []);

  const registerExternal = ({ id, instanceId, label, source, instanceDir, hash }) => {
    const resolvedDir = safeRealpath(instanceDir);
    const tokenLoc = findInstanceTokenLocation(instanceDir);
    const resolvedToken = tokenLoc ? safeRealpath(tokenLoc.tokenPath) : null;

    if (!tokenLoc || seenDirs.has(resolvedDir) || (resolvedToken && seenTokens.has(resolvedToken))) {
      defaultInstance.sharedWith.push({ id, instanceId, label, source });
      return;
    }

    seenDirs.add(resolvedDir);
    if (resolvedToken) seenTokens.add(resolvedToken);

    instances.push({
      id,
      instanceId,
      label,
      source,
      isolated: true,
      tokenSourceSubdir: tokenLoc.subdir,
      tokenPath: tokenLoc.tokenPath,
      hash,
      configDir: instanceDir,
      exists: true,
      sharedWith: [],
    });
  };

  // 1. T3 Code Antigravity ACP instances
  let settings = null;
  try {
    const raw = fs.readFileSync(t3SettingsPath, "utf8");
    settings = JSON.parse(raw);
  } catch {
    settings = null;
  }

  const providerInstances = settings?.providerInstances;
  if (providerInstances && typeof providerInstances === "object") {
    for (const [instanceId, spec] of Object.entries(providerInstances)) {
      if (!spec || typeof spec !== "object") continue;
      if (spec.driver !== "antigravity") continue;
      if (spec.enabled === false) continue;

      const hash = sha256Hex(instanceId);
      const instanceDir = path.join(t3ProvidersDir, hash);
      const displayName =
        typeof spec.displayName === "string" && spec.displayName.trim()
          ? spec.displayName.trim()
          : instanceId;
      const label =
        displayName === instanceId ? `T3 · ${instanceId}` : `${displayName} (${instanceId})`;

      registerExternal({
        id: `t3:${instanceId}`,
        instanceId,
        t3DisplayName: displayName,
        label,
        source: "t3",
        instanceDir,
        hash,
      });
    }
  }

  // 2. Other compliant ACP / custom Antigravity profile directories
  const customList = loadCustomInstances(options, homeDir);
  for (let i = 0; i < customList.length; i += 1) {
    const item = customList[i];
    const hash = sha256Hex(item.dir);
    const id = item.id ? `acp:${item.id}` : `acp:${hash.slice(0, 12)}`;
    const label = item.label || `ACP · ${path.basename(item.dir) || i + 1}`;
    registerExternal({
      id,
      instanceId: item.id || hash.slice(0, 12),
      label,
      source: "acp",
      instanceDir: item.dir,
      hash,
    });
  }

  return instances;
}
