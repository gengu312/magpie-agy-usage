import assert from "node:assert/strict";
import test from "node:test";
import { createAccountActions } from "../service/actions.mjs";
import { normalizeMagpieQuotas } from "../service/providers.mjs";

const user = "me@example.test";
const magpieUrl = "http://127.0.0.1:3425";
const [account] = normalizeMagpieQuotas([{ provider: "codex", user, alias: "Home", balance: "10 credits" }]);

function fixture() {
  const rows = [{
    agent: "codex", user, on: true,
    windows: [{ name: "5 hours", remaining: 12 }],
    resets: { count: 2, each: [{ id: "never" }, { id: "soon", until: "2099-04-01T00:00:00Z" }] },
  }];
  const writes = [];
  const run = async (args) => {
    if (args[0] === "accounts") return JSON.stringify(rows);
    if (args[1] === "auto-reset" && args.length === 2) return `● ${user} uses a reset by itself before one expires`;
    if (args[1] === "credits" && args.length === 2) return `● ${user} spends its credits before moving to another account`;
    writes.push(args);
    return "";
  };
  return { rows, writes, run, act: createAccountActions({ magpieUrl, run }) };
}

test("Codex preview is sanitized, expiry-ranked and bound to a single confirmed action", async () => {
  const { act, writes } = fixture();
  const { ticket, ...preview } = await act(account, { action: "inspect" });
  assert.deepEqual(preview, {
    windows: [{ name: "5 hours", remainingFraction: 0.12 }],
    cards: [{ until: "2099-04-01T00:00:00Z" }, { until: null }],
    week: false, expiring: true, credits: "first",
  });
  assert.deepEqual(writes, []);
  const confirm = { action: "reset", ticket, card: 2 };
  const attempts = await Promise.allSettled([act(account, confirm), act(account, confirm)]);
  assert.deepEqual(attempts.map((r) => r.status), ["fulfilled", "rejected"]);
  await assert.rejects(act(account, confirm));
  assert.deepEqual(writes, [["quota", "reset", user, "--card", "2", "--yes"]]);
});

test("changed identity, quota, ambiguous ranks or expired cards prevent spending", async () => {
  for (const change of [
    ([row]) => { row.resets.each[0].id = "replaced"; },
    ([row]) => { row.windows[0].remaining = 100; },
    ([row]) => { row.resets.each[0].until = row.resets.each[1].until; },
    ([row]) => { row.resets.each[0].until = "2000-01-01T00:00:00Z"; },
    ([row]) => { row.resets.count = 1; },
    ([row]) => { row.on = false; },
    ([row]) => { row.readError = true; },
    (rows) => rows.push({ ...rows[0], user: user.toUpperCase() }),
    (rows) => rows.push({ ...rows[0], user: "other@example.test", alias: user }),
  ]) {
    const { act, rows, writes } = fixture();
    const { ticket } = await act(account, { action: "inspect" });
    change(rows);
    await assert.rejects(act(account, { action: "reset", card: 1, ticket }));
    assert.deepEqual(writes, []);
  }
});

test("policy changes require a new preview and only accept Magpie policy choices", async () => {
  const { act, writes } = fixture();
  for (const [action, value] of [["week", "on"], ["expiring", "off"], ["credits", "last"]]) {
    const { ticket } = await act(account, { action: "inspect" });
    await act(account, { action, value, ticket });
    await assert.rejects(act(account, { action, value, ticket }));
  }
  for (const invalid of [{ action: "credits", value: "--yes" }, { action: "week", value: "last" },
    { action: "reset", card: 0 }, { action: "reset", card: 3 }, { action: "reset", card: "2" }]) {
    const { ticket } = await act(account, { action: "inspect" });
    await assert.rejects(act(account, { ...invalid, ticket }));
  }
  assert.deepEqual(writes, [
    ["quota", "auto-reset", user, "week", "on"],
    ["quota", "auto-reset", user, "expiring", "off"],
    ["quota", "credits", user, "last"],
  ]);
});

test("a timeout cannot replay the same reset and CLI errors stay private", async () => {
  const { run, writes } = fixture();
  const act = createAccountActions({ magpieUrl, run: async (args) => {
    const text = await run(args);
    if (args[1] === "reset") throw new Error(`timeout: ${user}`);
    return text;
  } });
  const { ticket } = await act(account, { action: "inspect" });
  const confirm = { action: "reset", card: 1, ticket };
  await assert.rejects(act(account, confirm), (err) => !err.message.includes(user));
  await assert.rejects(act(account, confirm));
  assert.equal(writes.length, 1);
});

test("tickets expire, are superseded by another preview, and never cross account aliases", async (t) => {
  const { act, writes } = fixture();
  const { ticket: old } = await act(account, { action: "inspect" });
  const { ticket } = await act(account, { action: "inspect" });
  const confirm = { action: "reset", card: 1, ticket };
  await assert.rejects(act(account, { ...confirm, ticket: old }));
  await assert.rejects(act({ ...account, user, id: "magpie:codex:other" }, confirm));
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 121_000);
  await assert.rejects(act(account, confirm));
  assert.deepEqual(writes, []);
});

test("default, missing and unrecognized Magpie policy output remain distinguishable", async () => {
  const { run } = fixture();
  let readable = true;
  const act = createAccountActions({ magpieUrl, run: async (args) => {
    if (args[0] === "accounts") return run(args);
    if (args[1] === "credits") {
      if (!readable) throw new Error("unavailable");
      return "every ChatGPT account spends its credits once its allowance is used up · magpie quota credits";
    }
    return readable ? "no ChatGPT account uses a reset by itself · magpie quota auto-reset" : "unknown";
  } });
  const known = await act(account, { action: "inspect" });
  assert.deepEqual([known.week, known.expiring, known.credits], [false, false, "on"]);
  readable = false;
  const unknown = await act(account, { action: "inspect" });
  assert.deepEqual([unknown.week, unknown.expiring, unknown.credits], [null, null, null]);
});

test("single refresh targets the local server-side provider and login only", async () => {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    return JSON.stringify([{ provider: "claude", user }]);
  };
  const act = createAccountActions({ magpieUrl, run });
  const target = { ...account, user, provider: "claude", rawProvider: "claude", readError: true };
  const request = { action: "refresh", user: "wrong@example.test", rawProvider: "codex" };
  await act(target, request);
  for (const changes of [{ source: "local" }, { remotePrefix: "external" }, { user: "--invalid" },
    { provider: "antigravity" }, { rawProvider: "remote/codex" }]) {
    await assert.rejects(act({ ...target, ...changes }, request));
  }
  await assert.rejects(createAccountActions({ magpieUrl: "https://example.test", run })(target, request));
  assert.deepEqual(calls, [["quota", "refresh", "claude", user, "--json"]]);
});
