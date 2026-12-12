import { resolveMagpieBaseUrl } from "./providers.mjs";

const CACHE_MS = 3_000;
const LIVE_COOLDOWN_MS = 30_000;

function staleAccount(account) {
  const copy = { ...account, readError: true };
  // History and account actions need the original identity, never expose it in JSON.
  const user = Object.getOwnPropertyDescriptor(account, "user");
  if (user) Object.defineProperty(copy, "user", user);
  return copy;
}

export function createExtraCache(loadExtra) {
  const entries = new Map();
  const nextLive = new Map();
  let current;

  function status(options = current) {
    const base = resolveMagpieBaseUrl(options?.magpieUrl);
    const source = options?.codexSource || "magpie";
    const entry = entries.get(`${base}|${source}`);
    const next = nextLive.get(base);
    return {
      readError: entry?.readError ?? false,
      refreshing: Boolean(entry?.pending),
      nextAllowedAt: next > Date.now() ? new Date(next).toISOString() : null,
    };
  }

  function invalidate() {
    // Detach pending reads so an older response cannot repopulate the cache.
    for (const entry of entries.values()) {
      entry.pending = null;
      entry.expires = 0;
    }
  }

  async function get({ codexSource = "magpie", forceLive = false, magpieUrl } = {}) {
    current = { codexSource, magpieUrl };
    const base = resolveMagpieBaseUrl(magpieUrl);
    const key = `${base}|${codexSource}`;
    if (!entries.has(key)) entries.set(key, { accounts: [], expires: 0 });
    const entry = entries.get(key);
    const now = Date.now();
    // All Codex source modes share the same Magpie gateway.
    const live = forceLive && now >= (nextLive.get(base) || 0);
    if (!live) {
      if (entry.pending) return entry.pending;
      if (entry.expires > now) return entry.accounts;
    } else {
      nextLive.set(base, now + LIVE_COOLDOWN_MS);
    }

    const pending = Promise.resolve().then(async () => {
      let readError = false;
      let accounts;
      try {
        accounts = await loadExtra({
          codexSource,
          magpieUrl,
          forceLive: live,
          onMagpieError() { readError = true; },
        });
        if (!Array.isArray(accounts)) throw new TypeError("Invalid quota response");
        if (readError) {
          const saved = entry.accounts.filter((account) => account.source !== "local");
          accounts = [...saved.map(staleAccount), ...accounts];
        }
      } catch {
        readError = true;
        accounts = entry.accounts.map(staleAccount);
      }
      if (entry.pending !== pending) return entry.pending || entry.accounts;
      entry.accounts = accounts;
      entry.readError = readError;
      entry.expires = Date.now() + CACHE_MS;
      entry.pending = null;
      return accounts;
    });
    entry.pending = pending;
    return pending;
  }

  return { get, invalidate, status };
}
