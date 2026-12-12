import { resolveMagpieBaseUrl } from "./providers.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";

const HISTORY_TIMEOUT_MS = 8_000;

export function autoResetMode(output, user) {
  const prefix = `● ${user} `;
  const row = output.split(/\r?\n/).find((line) => line.startsWith(prefix));
  switch (row?.slice(prefix.length).trim()) {
    case "uses a reset by itself before one expires": return "expiring";
    case "uses a reset by itself when its week runs out": return "week";
    case "uses a reset by itself when its week runs out, or before one expires": return "both";
    default: return undefined;
  }
}

export async function readAutoReset(account, magpieUrl) {
  if (account.rawProvider !== "codex" || !account.user ||
      resolveMagpieBaseUrl(magpieUrl) !== "http://127.0.0.1:3425") return;
  const run = promisify(execFile);
  for (const binary of ["magpie", path.join(os.homedir(), ".local", "bin", "magpie")]) {
    try {
      const { stdout } = await run(binary, ["quota", "auto-reset"], { timeout: 2500 });
      return autoResetMode(stdout, account.user);
    } catch (error) {
      if (error.code !== "ENOENT") return;
    }
  }
}

export async function fetchMagpieQuotaHistory(account, options = {}) {
  const provider = account.rawProvider;
  if (!provider || typeof account.user !== "string" || !account.user.trim()) return [];

  // Magpie stores history by original provider and lowercased user.
  const user = account.user.toLowerCase();
  const days = options.days === 30 || options.days === "30" ? "30" : "7";
  const query = new URLSearchParams({ days, provider, user });
  const baseUrl = resolveMagpieBaseUrl(options.magpieUrl);
  const response = await fetch(`${baseUrl}/v1/magpie/quotas/history?${query}`, {
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("Magpie quota history request failed");

  const { data } = await response.json();
  if (!Array.isArray(data)) throw new Error("Invalid Magpie quota history");
  const entries = data.filter((entry) => entry?.provider === provider && entry.user === user);
  if (entries.length !== 1 || !Array.isArray(entries[0].lines)) return [];

  const lines = [];
  for (const line of entries[0].lines) {
    if (typeof line?.name !== "string" || !line.name.trim() || !Array.isArray(line.points)) continue;
    const points = [];
    for (const point of line.points) {
      if (typeof point?.at !== "string" || !Number.isFinite(point.left) || point.left < 0 || point.left > 100) {
        continue;
      }
      const timestamp = Date.parse(point.at);
      if (!Number.isFinite(timestamp)) continue;
      const reading = { at: new Date(timestamp).toISOString(), left: point.left };
      const start = typeof point.start === "string" ? Date.parse(point.start) : NaN;
      const end = typeof point.resetsAt === "string" ? Date.parse(point.resetsAt) : NaN;
      if (start > 0 && start <= timestamp && timestamp < end) {
        reading.start = new Date(start).toISOString();
        reading.resetsAt = new Date(end).toISOString();
      }
      points.push(reading);
    }
    points.sort((a, b) => a.at.localeCompare(b.at));
    if (points.length > 0) lines.push({ name: line.name, points });
  }
  return lines;
}
