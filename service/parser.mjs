/**
 * Parses and normalizes `agy usage --json` stdout into a stable structure.
 */

export function parseUsageOutput(rawText) {
  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON from agy usage: ${err.message}`);
  }

  if (!payload || typeof payload !== "object") {
    throw new Error("Unexpected empty response from agy usage");
  }

  if (payload.status && payload.status !== "SUCCESS") {
    throw new Error(`agy usage returned status ${payload.status}`);
  }

  const data = payload.command?.data;
  if (!data || !Array.isArray(data.groups)) {
    throw new Error("Missing command.data.groups in agy usage output");
  }

  const groups = data.groups.map((g) => ({
    name: String(g?.name || "Unknown Group"),
    description: typeof g?.description === "string" ? g.description : "",
    buckets: Array.isArray(g?.buckets)
      ? g.buckets.map((b) => {
          const disabled = Boolean(b?.disabled);
          const rawFraction = Number(b?.remaining_fraction);
          const remainingFraction = Number.isFinite(rawFraction)
            ? Math.max(0, Math.min(1, rawFraction))
            : null;
          return {
            id: String(b?.id || ""),
            name: String(b?.name || ""),
            window: String(b?.window || ""),
            remainingFraction,
            resetTime: typeof b?.reset_time === "string" && b.reset_time ? b.reset_time : null,
            disabled,
            description: typeof b?.description === "string" ? b.description : "",
          };
        })
      : [],
  }));

  return {
    description: typeof data.description === "string" ? data.description : "",
    groups,
  };
}

/**
 * Parses `agy login --status` stdout (e.g. "Signed in as user@example.com (Google OAuth).")
 * and returns the signed-in account identifier (typically email) or null.
 */
export function parseLoginStatusOutput(rawText) {
  if (typeof rawText !== "string") return null;
  const text = rawText.trim();
  if (!text) return null;
  const signedIn = text.match(/(?:signed|logged)\s+in\s+as\s+([^\s()]+)/i);
  if (signedIn && signedIn[1]) {
    return signedIn[1].replace(/[.,;]+$/, "").trim() || null;
  }
  const email = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return email ? email[0] : null;
}
