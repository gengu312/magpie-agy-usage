import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildT3QuotaResponse,
  normalizeExtraProviders,
  readT3WireStatus,
  refreshT3CodeSource,
  T3_SOURCE_KEY,
  unwireT3CodeSource,
  wireT3CodeSource,
} from "../service/t3bridge.mjs";
import { startService } from "../service/server.mjs";

const sampleSnapshot = [
  {
    id: "t3:antigravity",
    instanceId: "antigravity",
    label: "Antigravity (antigravity)",
    source: "t3",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "g5", window: "5h", remainingFraction: 0.6, resetTime: "2026-12-07T16:00:00Z", disabled: false },
            { id: "g7", window: "weekly", remainingFraction: 0.8, resetTime: "2026-12-13T16:00:00Z", disabled: false },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "c5", window: "5h", remainingFraction: 1, resetTime: "1970-01-01T00:00:00Z", disabled: false },
            { id: "c7", window: "weekly", remainingFraction: 1, resetTime: "1970-01-01T00:00:00Z", disabled: false },
          ],
        },
      ],
    },
  },
  {
    id: "t3:antigravity_2",
    instanceId: "antigravity_2",
    label: "Antigravity (antigravity_2)",
    source: "t3",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "g5", window: "5h", remainingFraction: 0.9, resetTime: "2026-12-07T18:00:00Z", disabled: false },
            { id: "g7", window: "weekly", remainingFraction: 0.95, resetTime: "2026-12-14T00:00:00Z", disabled: false },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "c5", window: "5h", remainingFraction: 0, resetTime: "2026-12-12T00:00:00Z", disabled: true },
            { id: "c7", window: "weekly", remainingFraction: 0, resetTime: "2026-12-12T00:00:00Z", disabled: false },
          ],
        },
      ],
    },
  },
  {
    id: "default",
    instanceId: null,
    label: "Default CLI",
    source: "cli",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "g5", window: "5h", remainingFraction: 0.5, resetTime: "2026-12-07T16:00:00Z", disabled: false },
          ],
        },
      ],
    },
  },
];

test("buildT3QuotaResponse all-mark-active marks active instance, applies aliases, filters, and hidden", () => {
  const res = buildT3QuotaResponse(sampleSnapshot, {
    hidden: ["default"],
    aliases: {
      "t3:antigravity": "主力",
      "t3:antigravity_2": "备用",
    },
    sidebarMode: "all-mark-active",
    instanceFilters: {
      "t3:antigravity_2": { gemini: true, claude: false, win5h: true, win7d: false },
    },
  });

  assert.equal(res.version, 1);
  assert.equal(res.accounts.length, 2);

  // Perspective 1: antigravity active
  const acc1 = res.accounts[0];
  assert.equal(acc1.providerInstanceId, "antigravity");
  assert.equal(acc1.label, "主力");
  // Main has 4 windows (default by-window: Gemini 5h, Claude 5h, Gemini 7d, Claude 7d), Backup has 1 window (Gemini 5h only)
  assert.equal(acc1.windows.length, 5);
  assert.equal(acc1.windows[0].label, "● 主力 · Gemini 5h");
  assert.equal(acc1.windows[0].kind, "session");
  assert.equal(acc1.windows[0].usedPercent, 40);
  assert.equal(acc1.windows[0].resetsAt, "2026-12-07T16:00:00Z");
  // Epoch 0 reset time should be omitted (Claude 5h is index 1 under by-window)
  assert.equal(acc1.windows[1].label, "● 主力 · Claude 5h");
  assert.equal(acc1.windows[1].resetsAt, undefined);
  assert.equal(acc1.windows[2].label, "● 主力 · Gemini 7d");
  assert.equal(acc1.windows[3].label, "● 主力 · Claude 7d");
  // Backup appears after Main with equal-width hollow dot, and with Claude & 7d filtered out
  assert.equal(acc1.windows[4].label, "○ 备用 · Gemini 5h");
  assert.equal(acc1.windows[4].usedPercent, 10);

  // Perspective 2: antigravity_2 active (keeps user order: 主力 first with ○, 备用 second with ●)
  const acc2 = res.accounts[1];
  assert.equal(acc2.providerInstanceId, "antigravity_2");
  assert.equal(acc2.label, "备用");
  assert.equal(acc2.windows.length, 5);
  assert.equal(acc2.windows[0].label, "○ 主力 · Gemini 5h");
  assert.equal(acc2.windows[1].label, "○ 主力 · Claude 5h");
  assert.equal(acc2.windows[2].label, "○ 主力 · Gemini 7d");
  assert.equal(acc2.windows[3].label, "○ 主力 · Claude 7d");
  assert.equal(acc2.windows[4].label, "● 备用 · Gemini 5h");

  // Explicit by-model ordering
  const byModel = buildT3QuotaResponse(sampleSnapshot, {
    hidden: ["default"],
    aliases: { "t3:antigravity": "主力" },
    sidebarMode: "per-instance",
    sortBy: "by-model",
  });
  assert.deepEqual(
    byModel.accounts[0].windows.map((w) => w.label),
    ["Gemini 5h", "Gemini 7d", "Claude 5h", "Claude 7d"],
  );
});

test("buildT3QuotaResponse others-only mode excludes the active instance to avoid duplicating native rows", () => {
  const res = buildT3QuotaResponse(sampleSnapshot, {
    hidden: ["default"],
    aliases: {
      "t3:antigravity": "AGY-P",
      "t3:antigravity_2": "AGY-U",
    },
    sidebarMode: "others-only",
    instanceFilters: {
      "t3:antigravity": { gemini: true, claude: false, win5h: true, win7d: true },
    },
  });

  assert.equal(res.accounts.length, 2);
  // When antigravity_2 (AGY-U) is active, only AGY-P windows appear
  const acc2 = res.accounts.find((a) => a.providerInstanceId === "antigravity_2");
  assert.deepEqual(
    acc2.windows.map((w) => w.label),
    ["AGY-P · Gemini 5h", "AGY-P · Gemini 7d"],
  );
});

test("buildT3QuotaResponse per-instance mode isolates each T3 instance cleanly", () => {
  const res = buildT3QuotaResponse(sampleSnapshot, {
    hidden: ["default"],
    aliases: { "t3:antigravity": "Main" },
    sidebarMode: "per-instance",
    instanceFilters: {
      "t3:antigravity": { gemini: true, claude: false, win5h: true, win7d: true },
    },
  });

  assert.equal(res.accounts.length, 2);
  assert.equal(res.accounts[0].providerInstanceId, "antigravity");
  assert.equal(res.accounts[0].label, "Main");
  assert.deepEqual(
    res.accounts[0].windows.map((w) => w.label),
    ["Gemini 5h", "Gemini 7d"],
  );
  // Disabled 5h window on antigravity_2 reports usedPercent 100
  const claude5h = res.accounts[1].windows.find((w) => w.label === "Claude 5h");
  assert.equal(claude5h.usedPercent, 100);
});

test("wireT3CodeSource and unwireT3CodeSource preserve existing settings and manage dedicated key", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-t3wire-"));
  const settingsPath = path.join(tmpDir, "settings.json");
  fs.writeFileSync(
    settingsPath,
    JSON.stringify({
      defaultTheme: "dark",
      usageLimitSources: {
        "other-source": { kind: "http", url: "http://127.0.0.1:9999/quotas", enabled: true },
      },
    }),
    "utf8",
  );

  const key = "agy_testkey1234567890";
  const before = readT3WireStatus({ settingsPath, port: 37412, managementKey: key });
  assert.equal(before.wired, false);

  const wired = wireT3CodeSource({ settingsPath, port: 37412, managementKey: key });
  assert.equal(wired.ok, true);

  const after = readT3WireStatus({ settingsPath, port: 37412, managementKey: key });
  assert.equal(after.wired, true);
  assert.equal(after.inSync, true);

  const saved = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  assert.equal(saved.defaultTheme, "dark");
  assert.ok(saved.usageLimitSources["other-source"]);
  assert.equal(saved.usageLimitSources[T3_SOURCE_KEY].kind, "http");
  assert.equal(saved.usageLimitSources[T3_SOURCE_KEY].url, "http://127.0.0.1:37412/v1/t3/quotas");

  const first = refreshT3CodeSource({ settingsPath, port: 37412 });
  const second = refreshT3CodeSource({ settingsPath, port: 37412 });
  assert.notEqual(first, second);
  saved.usageLimitSources[T3_SOURCE_KEY].url += `?refresh=${second}`;
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, "utf8")), saved);
  assert.equal(readT3WireStatus({ settingsPath, port: 37412, managementKey: key }).inSync, true);

  const unwired = unwireT3CodeSource({ settingsPath });
  assert.equal(unwired.ok, true);
  const afterUnwire = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  assert.equal(afterUnwire.usageLimitSources[T3_SOURCE_KEY], undefined);
  assert.ok(afterUnwire.usageLimitSources["other-source"]);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("refresh leaves disabled or unrelated T3 sources intact", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-refresh-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingsPath = path.join(dir, "settings.json");
  const url = "http://127.0.0.1:37412/v1/t3/quotas";
  for (const entry of [{ url, enabled: false }, { url: `${url}/other` }, { url: "https://example.org" }]) {
    const original = JSON.stringify({ usageLimitSources: { [T3_SOURCE_KEY]: { kind: "http", ...entry } } });
    fs.writeFileSync(settingsPath, original);
    assert.throws(() => refreshT3CodeSource({ settingsPath, port: 37412 }));
    assert.equal(fs.readFileSync(settingsPath, "utf8"), original);
  }
});

test("HTTP GET /v1/t3/quotas enforces Bearer auth and returns HttpQuotaResponse v1", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-t3http-"));
  const cacheFile = path.join(tmpDir, "cache.json");
  const settingsPath = path.join(tmpDir, "settings.json");
  fs.writeFileSync(settingsPath, JSON.stringify({}), "utf8");

  const svc = await startService({
    port: 0,
    host: "127.0.0.1",
    quiet: true,
    cacheFile,
    t3SettingsPath: settingsPath,
    discoverInstances: () => [
      { id: "t3:antigravity", instanceId: "antigravity", label: "Antigravity", source: "t3", exists: true },
    ],
  });

  // Seed cached data directly via store records
  svc.store.records["t3:antigravity"] = {
    lastAttemptAt: Date.now(),
    lastFetchedAt: Date.now(),
    error: null,
    data: sampleSnapshot[0].data,
  };

  // Unauthorized without Bearer token
  const unauth = await fetch(`http://127.0.0.1:${svc.port}/v1/t3/quotas`);
  assert.equal(unauth.status, 401);

  // Authorized with store's managementKey
  const auth = await fetch(`http://127.0.0.1:${svc.port}/v1/t3/quotas`, {
    headers: { Authorization: `Bearer ${svc.store.t3.managementKey}` },
  });
  assert.equal(auth.status, 200);
  const body = await auth.json();
  assert.equal(body.version, 1);
  assert.equal(body.accounts.length, 1);
  assert.equal(body.accounts[0].providerInstanceId, "antigravity");

  await svc.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("buildT3QuotaResponse falls back to t3DisplayName when alias is unset", () => {
  const withDisplayName = [
    { ...sampleSnapshot[0], t3DisplayName: "Antigrivity 1" },
    { ...sampleSnapshot[1], t3DisplayName: "Antigrivity 2" },
  ];
  const res = buildT3QuotaResponse(withDisplayName, { aliases: {}, sidebarMode: "all-mark-active" });
  assert.equal(res.accounts[0].label, "Antigrivity 1");
  assert.equal(res.accounts[0].windows[0].label, "● Antigrivity 1 · Gemini 5h");
  assert.equal(res.accounts[1].label, "Antigrivity 2");
});

test("buildT3QuotaResponse defaults to clean per-instance, honors custom groupLabels, and cross-forwards Codex/Claude", () => {
  const cleanRes = buildT3QuotaResponse(sampleSnapshot, {
    hidden: ["default"],
    groupLabels: { gemini: "Gemini 4", claude: "Claude 5.5", codex: "GPT Codex" },
  });
  // Clean default is per-instance: each AGY instance only gets its own windows
  assert.equal(cleanRes.accounts.length, 2);
  assert.equal(cleanRes.accounts[0].providerInstanceId, "antigravity");
  assert.equal(cleanRes.accounts[0].windows[0].label, "Gemini 4 5h");
  assert.equal(cleanRes.accounts[0].windows[1].label, "Claude 5.5 5h");

  // With extraProviders + forwardToOtherChats enabled, Codex is forwarded into Antigravity & Claude chats
  const extraAccounts = [
    {
      id: "magpie:codex:alice",
      provider: "codex",
      source: "magpie",
      label: "alice · plus",
      windows: [
        { window: "5h", name: "5 hours", remainingFraction: 0.9, usedPercent: 10, resetTime: "2026-12-09T12:00:00Z" },
      ],
    },
  ];
  const fwdRes = buildT3QuotaResponse(sampleSnapshot, {
    hidden: ["default"],
    sidebarMode: "all-mark-active",
    aliases: { "magpie:codex:alice": "Codex主力" },
    groupLabels: { gemini: "Gemini 4", claude: "Claude 5.5", codex: "GPT Codex" },
    extraProviders: {
      enabled: true,
      codexSource: "magpie",
      enabledProviders: ["codex"],
      forwardToOtherChats: true,
    },
    extraAccounts,
    t3Instances: [
      { id: "antigravity", provider: "antigravity", displayName: "Antigravity 1" },
      { id: "magpie", provider: "claudeAgent", displayName: "Magpie · Claude" },
      { id: "magpie-codex", provider: "codex", displayName: "Magpie · Codex" },
    ],
  });

  // In Antigravity chat, Codex is cross-forwarded -> hollow circle ○
  const agyAcct = fwdRes.accounts.find((a) => a.providerInstanceId === "antigravity");
  assert.ok(agyAcct);
  assert.ok(agyAcct.windows.some((w) => w.label === "○ Codex主力 · 5h" && w.usedPercent === 10));

  // In Claude chat, Codex is cross-forwarded -> hollow circle ○
  const claudeChatAcct = fwdRes.accounts.find((a) => a.providerInstanceId === "magpie");
  assert.ok(claudeChatAcct);
  assert.equal(claudeChatAcct.windows[0].label, "○ Codex主力 · 5h");

  // In Codex chat, Codex is the active provider -> solid circle ●
  const codexChatAcct = fwdRes.accounts.find((a) => a.providerInstanceId === "magpie-codex");
  assert.ok(codexChatAcct);
  assert.equal(codexChatAcct.windows[0].label, "● Codex主力 · 5h");
});

test("showCreditsInT3 is disabled by default and requires a boolean opt-in", () => {
  assert.equal(normalizeExtraProviders(null).showCreditsInT3, false);
  assert.equal(normalizeExtraProviders({ showCreditsInT3: "true" }).showCreditsInT3, false);
  assert.equal(normalizeExtraProviders({ showCreditsInT3: true }).showCreditsInT3, true);
});

test("T3 credit labels preserve aliases, active markers, and window IDs across layouts and chats", () => {
  const options = {
    hidden: ["default"],
    aliases: { "magpie:codex:alice": "Codex主力" },
    extraProviders: { enabled: true, forwardToOtherChats: true, forwardTargets: ["antigravity"] },
    extraAccounts: [{
      id: "magpie:codex:alice",
      provider: "codex",
      balance: "43277.67 credits",
      windows: [{ window: "5h", usedPercent: 10 }, { window: "weekly", usedPercent: 20 }],
    }],
    t3Instances: [
      { id: "antigravity", provider: "antigravity", displayName: "Antigravity" },
      { id: "magpie-codex", provider: "codex", displayName: "Magpie · Codex" },
      { id: "magpie-claude", provider: "claude", displayName: "Magpie · Claude" },
    ],
  };

  for (const sidebarMode of ["all-mark-active", "others-only", "per-instance"]) {
    const enabled = buildT3QuotaResponse(sampleSnapshot, {
      ...options,
      sidebarMode,
      extraProviders: { ...options.extraProviders, showCreditsInT3: true },
    });
    const disabled = buildT3QuotaResponse(sampleSnapshot, { ...options, sidebarMode });

    for (const [instanceId, circle] of [["magpie-codex", "● "], ["antigravity", "○ "]]) {
      const windowsFor = (response) => response.accounts
        .find((a) => a.providerInstanceId === instanceId)
        .windows.filter((w) => w.id.includes(":magpie:codex:alice:"));
      const marker = sidebarMode === "all-mark-active" ? circle : "";
      const baseline = windowsFor(disabled);
      assert.deepEqual(baseline.map((w) => w.label), [
        `${marker}Codex主力 · 5h`,
        `${marker}Codex主力 · 7d`,
      ]);
      assert.deepEqual(windowsFor(enabled), baseline.map((w) => ({
        ...w,
        label: `${w.label} · 43.3k cr`,
      })));
    }
    assert.ok(!enabled.accounts.some((a) => a.providerInstanceId === "magpie-claude"));
  }
});

test("standalone T3 credit labels distinguish zero, missing and invalid balances, and other providers", () => {
  const windows = [{ window: "5h", usedPercent: 10 }];
  const extraAccounts = [
    { id: "codex:empty", provider: "codex", label: "Empty", balance: " 0.00 credits ", windows },
    { id: "codex:small", provider: "codex", label: "Small", balance: "0.01 credits", windows },
    { id: "codex:local", provider: "codex", label: "Local", windows },
    { id: "codex:invalid", provider: "codex", label: "Invalid", balance: "unknown credits", windows },
    { id: "claude", provider: "claude", balance: "50 credits", windows },
  ];
  const response = buildT3QuotaResponse([], {
    sidebarMode: "all-mark-active",
    extraProviders: { enabled: true, showCreditsInT3: true },
    extraAccounts,
  });

  assert.deepEqual(response.accounts.map((a) => a.windows[0].label), [
    "○ Codex (Empty) · 5h · 0 cr",
    "○ Codex (Small) · 5h · 0.01 cr",
    "○ Codex (Local) · 5h",
    "○ Codex (Invalid) · 5h",
    "○ Claude · 5h",
  ]);
});

test('T3 reset count and low quota markers are opt-in and keep window IDs', () => {
  const extraAccounts = [{
    id: 'home', label: 'Home', provider: 'codex', resets: { count: 2 },
    windows: [{ window: 'weekly', remainingFraction: 0.2 }, { window: '5h', remainingFraction: 0.8 }],
  }];
  const windows = options => buildT3QuotaResponse([], {
    extraAccounts, extraProviders: { enabled: true, ...options },
  }).accounts[0].windows;
  const before = windows({});
  const after = windows({ showResetsInT3: true, showAlertsInT3: true });
  assert.deepEqual(after.map(w => w.id), before.map(w => w.id));
  assert.ok(before.every(w => !/[↻⚠]/.test(w.label)));
  assert.ok(after.every(w => w.label.includes('↻ 2')));
  assert.deepEqual(after.map(w => w.label.includes('⚠')), [false, true]);
});

test('per-account T3 targets override automatic matches and forwarding without exposing hidden accounts', () => {
  const extraAccounts = ['a', 'b', 'c'].map(label => ({
    id: `magpie:codex:${label}`, provider: 'codex', label,
    windows: [{ window: 'weekly', remainingFraction: 0.6 }],
  }));
  const selected = { 'magpie:codex:a': ['pi', 'pi'], 'magpie:codex:b': [] };
  const build = (accountTargets, t3Instances, hidden = []) => buildT3QuotaResponse([], {
    extraAccounts, t3Instances, hidden,
    extraProviders: { enabled: true, forwardToOtherChats: true, accountTargets },
  }).accounts;
  const instances = [{ id: 'codex' }, { id: 'pi' }, { id: 'antigravity' }];
  const accounts = build(selected, instances);
  assert.deepEqual(accounts.map(a => a.windows.length), [1, 2, 1]);
  assert.equal(accounts[1].windows[0].label, 'Codex (a) · 7d');
  assert.deepEqual(build(selected, instances, ['magpie:codex:a']).map(a => a.windows.length), [1, 1, 1]);
  assert.deepEqual(build(selected, []).map(a => a.id), ['ext:magpie:codex:c']);
  assert.deepEqual(build({}, instances).map(a => a.windows.length), [3, 3, 3]);
});

test('AGY forwarding is opt-in, scoped, and independent of extra provider monitoring', () => {
  const t3Instances = [
    { id: 'antigravity', provider: 'antigravity' },
    { id: 'work', provider: 'codex' },
    { id: 'pi', provider: 'pi' },
  ];
  for (const sidebarMode of ['per-instance', 'all-mark-active', 'others-only']) {
    const build = (extraProviders) => buildT3QuotaResponse(sampleSnapshot, {
      t3Instances, sidebarMode, hidden: ['default'], extraProviders,
      instanceFilters: { 't3:antigravity': { win7d: false } },
    }).accounts;
    const original = build({});
    assert.ok(!original.some(a => a.providerInstanceId === 'work'));
    const forwarded = build({ agyTargets: ['work', 'work', 'antigravity'] });
    assert.deepEqual(forwarded.slice(0, -1), original);
    assert.equal(forwarded.at(-1).providerInstanceId, 'work');
    const overrides = build({ agyTargets: ['work'], accountTargets: {
      't3:antigravity': ['pi'], [sampleSnapshot[1].id]: [],
    } });
    assert.deepEqual(overrides.map(a => a.providerInstanceId), ['pi']);
    assert.equal(overrides[0].windows.length, 2);
    assert.ok(overrides[0].windows.every(w => w.kind === 'session'));
  }
});
