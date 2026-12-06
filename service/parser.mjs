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
