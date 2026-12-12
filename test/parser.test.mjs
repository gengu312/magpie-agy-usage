import test from "node:test";
import assert from "node:assert/strict";
import { parseLoginStatusOutput, parseUsageOutput } from "../service/parser.mjs";

const SAMPLE = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      description: "Quota description",
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.939,
              reset_time: "2026-12-13T01:20:59Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.987,
              reset_time: "2026-12-06T16:20:59Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0,
              reset_time: "2026-12-12T02:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              disabled: true,
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
});

test("parseUsageOutput normalizes groups and buckets", () => {
  const parsed = parseUsageOutput(SAMPLE);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[0].name, "Gemini Models");
  assert.equal(parsed.groups[0].buckets[0].window, "weekly");
  assert.equal(parsed.groups[0].buckets[0].remainingFraction, 0.939);
  assert.equal(parsed.groups[0].buckets[0].disabled, false);
  assert.equal(parsed.groups[1].buckets[1].disabled, true);
  assert.equal(parsed.groups[1].buckets[1].resetTime, null);
});

test("parseUsageOutput rejects invalid JSON and non-success status", () => {
  assert.throws(() => parseUsageOutput("not json"), /Invalid JSON/);
  assert.throws(() => parseUsageOutput(JSON.stringify({ status: "ERROR" })), /status ERROR/);
  assert.throws(() => parseUsageOutput(JSON.stringify({ status: "SUCCESS", command: {} })), /Missing command.data.groups/);
});

test("parseLoginStatusOutput extracts signed-in email and handles unauthenticated output", () => {
  assert.equal(parseLoginStatusOutput("Signed in as alice@example.com (Google OAuth).\n"), "alice@example.com");
  assert.equal(parseLoginStatusOutput("Logged in as bob.dev@gmail.com."), "bob.dev@gmail.com");
  assert.equal(parseLoginStatusOutput("Not signed in."), null);
  assert.equal(parseLoginStatusOutput(""), null);
});
