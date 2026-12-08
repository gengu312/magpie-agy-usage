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
  const targetUrl = `${normalizedBase}/ui/#boot=${hash}`;
  const healthUrl = `${normalizedBase}/ui/icon.svg`;
  const bootEl = document.getElementById("boot");
  const isZh = String(bootPayload.lang || "").toLowerCase().startsWith("zh");

  if (bootEl && isZh) {
    bootEl.textContent = "正在连接 AGY 额度服务…";
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let isCrossOrigin = false;
  try {
    isCrossOrigin = new URL(healthUrl, location.href).origin !== location.origin;
  } catch {
    isCrossOrigin = true;
  }
  let healthy = false;
  for (let attempt = 0; attempt < 15; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1000);
      const res = await fetch(healthUrl, {
        cache: "no-store",
        mode: isCrossOrigin ? "no-cors" : "same-origin",
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (isCrossOrigin || res.ok || res.status === 403) {
        healthy = true;
        break;
      }
    } catch {
      // Service may still be taking over the port during a Magpie rolling restart.
    }
    await sleep(350);
  }

  if (healthy) {
    location.replace(targetUrl);
    return;
  }

  // Fallback: still attempt direct navigation in case fetch was blocked by CSP/sandbox.
  location.replace(targetUrl);
  setTimeout(() => {
    if (!bootEl) return;
    bootEl.innerHTML = "";
    const msg = document.createElement("div");
    msg.textContent = isZh
      ? "无法连接到 AGY 额度本地服务（127.0.0.1:37412），请点击重试或在 Magpie 插件页重新启用。"
      : "Could not connect to AGY Quota local service (127.0.0.1:37412). Click Retry or re-enable the plugin.";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = isZh ? "重试连接" : "Retry";
    btn.style.cssText =
      "margin-top:12px;padding:6px 14px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer;font:inherit;";
    btn.onclick = () => location.reload();
    bootEl.append(msg, btn);
  }, 1500);
})();
