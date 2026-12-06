// Magpie plugin host entry: starts the local loopback service for the
// Antigravity Quota sidebar page when Magpie loads the plugin.
// Never writes to stdout (stdout is Magpie plugin-host's JSON-RPC channel).

import { DEFAULT_PORT, startService } from "./service/server.mjs";

let started = false;

export const AgyQuotaService = async () => {
  if (!started) {
    started = true;
    const port = Number(process.env.MAGPIE_PAGE_PORT || process.env.PORT || DEFAULT_PORT);
    await startService({ port, host: "127.0.0.1", unref: true, quiet: true });
  }
  return {};
};
