// Launcher served by Magpie under `/_magpie/plugin/<token>/index.html`.
// Collects theme & service proxy info from `_magpie/bridge.js`, then hands the
// frame off to our local loopback service (or Magpie's `_magpie/service/` proxy
// under `magpie web`) where the UI and its `/api/*` endpoints live together.
(async () => {
  const DEFAULT_PORT = 37412;
  let base = `http://127.0.0.1:${DEFAULT_PORT}/`;
  const bootPayload = { lang: navigator.language || "en", dark: null, tokens: null };

  if (typeof magpie !== "undefined" && magpie.ready) {
    try {
      const theme = await Promise.race([
        magpie.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (theme) {
        if (theme.lang) bootPayload.lang = theme.lang;
        if (typeof theme.dark === "boolean") bootPayload.dark = theme.dark;
        if (theme.tokens && typeof theme.tokens === "object") {
          bootPayload.tokens = theme.tokens;
        }
      }
      if (magpie.service) {
        base = magpie.service;
      }
    } catch {
      // Fall back to loopback service
    }
  }

  const normalizedBase = String(base).replace(/\/+$/, "");
  const hash = encodeURIComponent(JSON.stringify(bootPayload));
  location.replace(`${normalizedBase}/ui/#boot=${hash}`);
})();
