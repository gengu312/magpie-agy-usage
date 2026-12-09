import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  loadExtraProviderAccounts,
  normalizeMagpieQuotas,
  readLocalCodexQuota,
} from "../service/providers.mjs";

test("normalizeMagpieQuotas extracts Codex, Claude, and other providers while skipping AGY and errors", () => {
  const raw = [
    {
      provider: "codex",
      name: "ChatGPT",
      user: "alice@example.com",
      plan: "plus",
      windows: [
        { name: "5 hours", used: 10, resetsAt: "2026-12-09T11:00:00Z" },
        { name: "7 days", used: 25, resetsAt: "2026-12-16T00:00:00Z" },
      ],
    },
    {
      provider: "codex",
      user: "expired@example.com",
      error: "sign-in has expired",
      windows: [],
    },
    {
      provider: "ram/claude",
      user: "team-claude",
      plan: "max",
      windows: [{ name: "5 hours", used: 40, resetsAt: "2026-12-09T12:00:00Z" }],
    },
    {
      provider: "agy-cli",
      user: "skip-me",
      windows: [{ name: "Gemini · 5 hours", used: 5 }],
    },
  ];

  const accounts = normalizeMagpieQuotas(raw);
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0].provider, "codex");
  assert.equal(accounts[0].source, "magpie");
  assert.equal(accounts[0].windows.length, 2);
  assert.equal(accounts[0].windows[0].window, "5h");
  assert.equal(accounts[0].windows[0].remainingFraction, 0.9);

  assert.equal(accounts[1].provider, "claude");
  assert.equal(accounts[1].remotePrefix, "ram");
  assert.equal(accounts[1].windows[0].remainingFraction, 0.6);
});

test("readLocalCodexQuota parses the newest session jsonl containing non-null rate_limits", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-codex-local-"));
  try {
    const sessDir = path.join(tmpDir, "2026", "12", "09");
    fs.mkdirSync(sessDir, { recursive: true });
    const filePath = path.join(sessDir, "rollout-latest.jsonl");
    const lines = [
      JSON.stringify({
        timestamp: "2026-12-09T01:00:00Z",
        payload: {
          rate_limits: {
            plan_type: "plus",
            primary: { used_percent: 12, window_minutes: 300, resets_at: 1796800000 },
            secondary: { used_percent: 35, window_minutes: 10080, resets_at: 1797200000 },
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-09T01:05:00Z",
        payload: { rate_limits: { primary: null, secondary: null } },
      }),
    ];
    fs.writeFileSync(filePath, lines.join("\n"));

    const acct = readLocalCodexQuota({ codexSessionsDir: tmpDir });
    assert.ok(acct);
    assert.equal(acct.id, "local:codex");
    assert.equal(acct.provider, "codex");
    assert.equal(acct.source, "local");
    assert.equal(acct.windows.length, 2);
    assert.equal(acct.windows[0].window, "5h");
    assert.equal(acct.windows[0].usedPercent, 12);
    assert.equal(acct.windows[1].window, "weekly");
    assert.equal(acct.windows[1].usedPercent, 35);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("loadExtraProviderAccounts switches between magpie, local, and both for Codex", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-codex-mode-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "rollout.jsonl"),
      JSON.stringify({
        payload: {
          rate_limits: {
            plan_type: "pro",
            primary: { used_percent: 20, window_minutes: 300 },
          },
        },
      }),
    );
    const fakeFetch = async () => ({
      ok: true,
      json: async () => [
        { provider: "codex", user: "magpie-u", windows: [{ name: "5 hours", used: 5 }] },
        { provider: "claude", user: "claude-u", windows: [{ name: "5 hours", used: 15 }] },
      ],
    });

    const magpieOnly = await loadExtraProviderAccounts({
      codexSource: "magpie",
      codexSessionsDir: tmpDir,
      fetchImpl: fakeFetch,
    });
    assert.deepEqual(
      magpieOnly.map((a) => `${a.source}:${a.provider}`),
      ["magpie:codex", "magpie:claude"],
    );

    const localOnly = await loadExtraProviderAccounts({
      codexSource: "local",
      codexSessionsDir: tmpDir,
      fetchImpl: fakeFetch,
    });
    assert.deepEqual(
      localOnly.map((a) => `${a.source}:${a.provider}`),
      ["magpie:claude", "local:codex"],
    );

    const both = await loadExtraProviderAccounts({
      codexSource: "both",
      codexSessionsDir: tmpDir,
      fetchImpl: fakeFetch,
    });
    assert.deepEqual(
      both.map((a) => `${a.source}:${a.provider}`),
      ["magpie:codex", "magpie:claude", "local:codex"],
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
