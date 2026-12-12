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

test("normalizeMagpieQuotas retains display metadata and accounts with only a balance", () => {
  const timestamp = "2026-12-09T11:00:00Z";
  const [codex, deepseek] = normalizeMagpieQuotas({
    data: [
      {
        provider: "codex",
        balance: " 43277.67 credits ",
        until: timestamp,
        last: false,
        lastServedAt: timestamp,
        readAt: timestamp,
        readError: "provider error details",
        resets: {
          count: 2,
          until: timestamp,
          each: [{ until: timestamp, id: "private-reset-id" }, { until: null }],
        },
        resetsUsed: 0,
        windows: [
          {
            name: "5 hours",
            used: 0,
            credits: true,
            holds: {
              tokens: 0,
              cost: 1.25,
              baseCost: 2,
              routed: { calls: 2, tokens: 10, cacheRead: 0, cost: 0.25, baseCost: 0.5 },
            },
          },
          {
            name: "7 days",
            used: "25",
            credits: false,
            holds: {
              tokens: null,
              cost: Infinity,
              routed: { calls: "2", tokens: NaN, cacheRead: 5, cost: null },
            },
          },
        ],
      },
      {
        provider: "deepseek",
        balance: "¥0.00",
        readError: false,
        last: "true",
        resetsUsed: "1",
        windows: [],
      },
    ],
  });

  assert.equal(codex.balance, "43277.67 credits");
  assert.equal(codex.until, timestamp);
  assert.equal(codex.last, false);
  assert.equal(codex.lastServedAt, timestamp);
  assert.equal(codex.readAt, timestamp);
  assert.equal(codex.readError, true);
  assert.deepEqual(codex.resets, { count: 2, until: timestamp, each: [{ until: timestamp }] });
  assert.equal(codex.resetsUsed, 0);
  assert.equal(codex.windows[0].credits, true);
  assert.equal(codex.windows[0].usedPercent, 0);
  assert.deepEqual(codex.windows[0].holds, {
    tokens: 0,
    cost: 1.25,
    routed: { calls: 2, tokens: 10, cacheRead: 0, cost: 0.25 },
  });
  assert.equal(codex.windows[1].credits, false);
  assert.equal(codex.windows[1].usedPercent, 25);
  assert.deepEqual(codex.windows[1].holds, { routed: { cacheRead: 5 } });

  assert.equal(deepseek.provider, "deepseek");
  assert.equal(deepseek.balance, "¥0.00");
  assert.equal(deepseek.readError, false);
  assert.equal(deepseek.last, undefined);
  assert.equal(deepseek.resetsUsed, undefined);
  assert.deepEqual(deepseek.windows, []);
});

test("normalizeMagpieQuotas skips blank usage and balance values", () => {
  const accounts = normalizeMagpieQuotas([
    {
      provider: "codex",
      balance: " ",
      windows: [null, "", " ", false, [], {}].map((used) => ({ used })),
    },
    {
      provider: "claude",
      balance: null,
      windows: [{ name: "7 days", used: 0, credits: "true", holds: { tokens: null } }],
    },
  ]);

  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].provider, "claude");
  assert.equal(accounts[0].balance, undefined);
  assert.equal(accounts[0].windows[0].usedPercent, 0);
  assert.equal(accounts[0].windows[0].credits, undefined);
  assert.equal(accounts[0].windows[0].holds, undefined);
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
        payload: {
          rate_limits: {
            primary: { used_percent: null },
            secondary: null,
            credits: { has_credits: false, unlimited: false, balance: null },
          },
        },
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

test("readLocalCodexQuota picks the newest usable credit balance with or without windows", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-codex-balance-"));
  const filePath = path.join(tmpDir, "rollout.jsonl");
  try {
    for (const [credits, expected] of [
      [{ has_credits: false, unlimited: false, balance: 0 }, { balance: "0 credits", windows: 0 }],
      [{ has_credits: false, unlimited: false, balance: "0" }, { balance: "0 credits", windows: 0 }],
      [{ has_credits: true, unlimited: false, balance: " 42.50 " }, { balance: "42.50 credits", windows: 0 }],
      [{ has_credits: true, unlimited: true, balance: null }, { balance: "Unlimited credits", windows: 0 }],
      [{ has_credits: false, unlimited: false, balance: null }, { balance: undefined, windows: 1 }],
      [{ has_credits: false, unlimited: false, balance: " " }, { balance: undefined, windows: 1 }],
    ]) {
      const lines = [
        { rate_limits: { primary: { used_percent: 25 } } },
        { payload: { rate_limits: { credits } } },
      ];
      fs.writeFileSync(filePath, lines.map((line) => JSON.stringify(line)).join("\n"));

      const acct = readLocalCodexQuota({ codexSessionsDir: tmpDir });
      assert.equal(acct?.balance, expected.balance);
      assert.equal(acct?.windows.length, expected.windows);
    }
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
