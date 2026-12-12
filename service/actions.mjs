import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { canonicalProviderKey, resolveMagpieBaseUrl } from "./providers.mjs";
import { autoResetMode } from "./history.mjs";

const exec = promisify(execFile);
const confirmationMs = 120_000;
const creditModes = new Map([
  ["spends its credits before moving to another account", "first"],
  ["spends its credits only after every other account, key and fallback", "last"],
  ["doesn't spend its credits: held once magpie reads a window used up", "off"],
  ["spends its credits once its allowance is used up", "on"],
]);

async function runMagpie(args) {
  const options = { timeout: 20_000, maxBuffer: 2_000_000, windowsHide: true };
  try {
    return (await exec("magpie", args, options)).stdout;
  } catch (error) {
    // Only a failed launch is safe to retry. A timeout may have spent a card.
    if (error.code !== "ENOENT") throw error;
    return (await exec(path.join(os.homedir(), ".local", "bin", "magpie"), args, options)).stdout;
  }
}

function policyFor(output, user, defaultMessage, parse, fallback) {
  const text = output.trim();
  if (text.startsWith(defaultMessage)) return fallback;
  const lines = text.split(/\r?\n/);
  let result = fallback;
  let matched = false;
  for (const line of lines) {
    const row = /^● (\S+) +(.+)$/.exec(line);
    if (!row) return null;
    const mode = parse(row[2], row[1]);
    if (!mode) return null;
    if (row[1].toLowerCase() === user.toLowerCase()) {
      if (matched) return null;
      result = mode;
      matched = true;
    }
  }
  return result;
}

async function readPolicies(run, user) {
  const [auto, spending] = await Promise.all([
    run(["quota", "auto-reset"]).catch(() => ""),
    run(["quota", "credits"]).catch(() => ""),
  ]);
  const mode = policyFor(auto, user, "no ChatGPT account uses a reset by itself ·",
    (text, name) => autoResetMode(`● ${name} ${text}`, name), "off");
  return {
    week: mode === null ? null : mode === "week" || mode === "both",
    expiring: mode === null ? null : mode === "expiring" || mode === "both",
    credits: policyFor(spending, user, "every ChatGPT account spends its credits once its allowance is used up ·",
      (text) => creditModes.get(text), "on"),
  };
}

// Magpie accepts a one-based expiry rank, not a card ID. Keep the exact
// identities on the server and require the same unambiguous ranks at commit.
function rankedCards(resets) {
  if (!resets?.count) return [];
  if (!Array.isArray(resets.each) || resets.each.length !== resets.count) return [];
  const cards = resets.each.map((item) => ({
    id: item?.id,
    until: item?.until ?? null,
    expiry: item?.until == null ? Infinity : Date.parse(item.until),
  }));
  if (cards.some(({ id, until, expiry }) => typeof id !== "string" || !id.trim() ||
      (until !== null && typeof until !== "string") || !(expiry > Date.now()))) return [];
  if (new Set(cards.map((card) => card.id)).size !== cards.length) return [];
  if (new Set(cards.map((card) => card.expiry)).size !== cards.length) return [];
  return cards.sort((a, b) => a.expiry - b.expiry);
}

async function readSnapshot(run, user) {
  const rows = JSON.parse(await run(["accounts", "codex", "--json"]));
  const matches = rows.filter((row) => row.agent === "codex" &&
    [row.user, row.alias].some((name) => typeof name === "string" && name.toLowerCase() === user.toLowerCase()));
  const [row] = matches;
  if (matches.length !== 1 || row.user !== user || !row.on || row.readError || row.error) {
    throw new Error("Codex account unavailable");
  }
  const windows = (row.windows || []).filter((w) => typeof w.name === "string" &&
    Number.isFinite(w.remaining) && w.remaining >= 0 && w.remaining <= 100)
    .map((w) => ({ name: w.name, remainingFraction: w.remaining / 100 }));
  const cards = windows.length ? rankedCards(row.resets) : [];
  return { windows, cards };
}

export function createAccountActions({ magpieUrl, run = runMagpie } = {}) {
  const previews = new Map();
  const busy = new Set();

  async function execute(account, { action, value, ticket, card }) {
    const { user, rawProvider, id } = account;
    if (action === "refresh") {
      const rows = JSON.parse(await run(["quota", "refresh", rawProvider, user, "--json"]));
      if (!Array.isArray(rows) || rows.length !== 1 || rows[0].provider !== rawProvider ||
          rows[0].user !== user || rows[0].error || rows[0].readError) {
        throw new Error("Could not refresh account");
      }
      return {};
    }
    if (rawProvider !== "codex" || account.readError || !/^[^\s@/]+@[^\s@/]+$/.test(user)) {
      throw new Error("Expected a local Codex account");
    }
    const preview = previews.get(user);
    if (action === "inspect") {
      previews.delete(user);
      const [{ windows, cards }, policies] = await Promise.all([readSnapshot(run, user), readPolicies(run, user)]);
      const ticket = randomUUID();
      previews.set(user, { id, ticket, expires: Date.now() + confirmationMs, cards, windows });
      return { ticket, cards: cards.map(({ until }) => ({ until })), windows, ...policies };
    }
    if (!preview || preview.id !== id || preview.ticket !== ticket || preview.expires <= Date.now()) {
      throw new Error("Confirmation expired");
    }
    previews.delete(user);
    const snapshot = await readSnapshot(run, user);
    if (preview.expires <= Date.now()) throw new Error("Confirmation expired");
    if (action === "reset") {
      if (!Number.isInteger(card) || card < 1 || card > snapshot.cards.length ||
          JSON.stringify(preview.cards) !== JSON.stringify(snapshot.cards) ||
          JSON.stringify(preview.windows) !== JSON.stringify(snapshot.windows)) {
        throw new Error("Check the current card and quota before confirming");
      }
      await run(["quota", "reset", user, "--card", String(card), "--yes"]);
    } else if (action === "credits" && ["on", "off", "first", "last"].includes(value)) {
      await run(["quota", "credits", user, value]);
    } else if (["week", "expiring"].includes(action) && ["on", "off"].includes(value)) {
      await run(["quota", "auto-reset", user, action, value]);
    } else {
      throw new Error("Unknown account action");
    }
    return {};
  }

  return async (account, body) => {
    const { user, rawProvider } = account;
    if (resolveMagpieBaseUrl(magpieUrl) !== "http://127.0.0.1:3425" ||
        account.source !== "magpie" || account.remotePrefix ||
        typeof rawProvider !== "string" || !/^[a-z][\w.-]*$/i.test(rawProvider) ||
        canonicalProviderKey(rawProvider) !== account.provider || account.provider === "antigravity" ||
        typeof user !== "string" || !/^[^-\s/][^\s/]*$/.test(user) || busy.has(user)) {
      throw new Error("Account unavailable");
    }
    busy.add(user);
    try {
      return await execute(account, body);
    } catch {
      // CLI errors can contain account names, card IDs and the entire command line.
      throw new Error("Check current account status before retrying");
    } finally {
      busy.delete(user);
    }
  };
}
