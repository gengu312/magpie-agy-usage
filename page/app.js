(() => {
  const V = globalThis.AgyQuotaView;
  const VALID_AUTO_MINUTES = new Set([0, 15, 30, 60]);
  const $ = (id) => document.getElementById(id);

  const state = {
    lang: navigator.language || "en",
    autoRefreshMinutes: 0,
    instances: [],
    loaded: false,
    error: null,
  };

  let autoTimer = null;

  function applyBootTheme() {
    const m = location.hash.match(/#boot=([^&]+)/);
    if (!m) return;
    try {
      const payload = JSON.parse(decodeURIComponent(m[1]));
      if (payload?.lang) state.lang = payload.lang;
      if (typeof payload?.dark === "boolean") {
        document.documentElement.dataset.theme = payload.dark ? "dark" : "light";
        document.documentElement.style.colorScheme = payload.dark ? "dark" : "light";
      }
      if (payload?.tokens && typeof payload.tokens === "object") {
        for (const [k, v] of Object.entries(payload.tokens)) {
          if (typeof v === "string" && /^[a-z0-9-]+$/i.test(k)) {
            document.documentElement.style.setProperty(`--magpie-${k}`, v);
          }
        }
      }
    } catch {
      // ignore malformed hash
    }
  }

  function applyI18n() {
    const t = V.text(state.lang);
    document.querySelectorAll("[data-t]").forEach((el) => {
      const key = el.dataset.t;
      if (typeof t[key] === "string") {
        el.textContent = t[key];
      }
    });
  }

  function paintAutoSeg() {
    $("autoSeg")
      .querySelectorAll("button")
      .forEach((b) => {
        b.setAttribute("aria-selected", String(Number(b.dataset.minutes) === state.autoRefreshMinutes));
      });
  }

  async function apiFetch(relPath, init) {
    const res = await fetch(`../api/${relPath.replace(/^\/+/, "")}`, init);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function computeStatusBadge(inst, cdSec, t) {
    if (!inst.exists) return { cls: "badge missing", text: t.statusMissing };
    if (inst.refreshing) return { cls: "badge refreshing", text: t.statusRefreshing };
    if (inst.error) return { cls: "badge error", text: t.statusError };
    if (cdSec > 0) return { cls: "badge cooldown", text: t.statusCooldown };
    if (inst.data) return { cls: "badge ok", text: t.statusOk };
    return { cls: "badge", text: t.statusIdle };
  }

  /**
   * Updates countdowns, cooldown badges, and button states in-place every second
   * without tearing down DOM nodes (preserves click targets & hover tooltips).
   */
  function tickTimers() {
    const t = V.text(state.lang);
    const nowMs = Date.now();

    const anyReady = state.instances.some(
      (inst) => inst.exists && !inst.refreshing && V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs) === 0,
    );
    $("refreshAll").disabled = !anyReady;

    for (const inst of state.instances) {
      const card = document.querySelector(`.card[data-inst-id="${CSS.escape(inst.id)}"]`);
      if (!card) continue;

      const cdSec = V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs);
      const isRefreshing = Boolean(inst.refreshing);

      const statusBadge = card.querySelector("[data-role='status']");
      if (statusBadge) {
        const s = computeStatusBadge(inst, cdSec, t);
        statusBadge.className = s.cls;
        statusBadge.textContent = s.text;
      }

      const meta = card.querySelector("[data-role='meta']");
      if (meta) {
        const updatedStr = V.formatUpdatedTime(inst.lastFetchedAt, state.lang);
        const cdStr = cdSec > 0 ? `${t.nextRefreshIn} ${cdSec}s` : t.readyToRefresh;
        meta.textContent = `${updatedStr} · ${cdStr}`;
      }

      const btn = card.querySelector("[data-role='refresh-btn']");
      if (btn) {
        btn.disabled = !inst.exists || isRefreshing || cdSec > 0;
        btn.textContent = isRefreshing ? t.refreshing : cdSec > 0 ? t.cooldownFmt(cdSec) : t.refresh;
      }

      card.querySelectorAll("[data-reset-time]").forEach((el) => {
        const iso = el.dataset.resetTime;
        const cd = V.formatCountdown(iso, nowMs);
        el.textContent = cd === "0m" ? t.resetDue : t.resetsIn(cd);
      });
    }
  }

  function render() {
    const t = V.text(state.lang);
    const nowMs = Date.now();

    paintAutoSeg();

    const anyReady = state.instances.some(
      (inst) => inst.exists && !inst.refreshing && V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs) === 0,
    );
    $("refreshAll").disabled = !anyReady;

    if (state.error) {
      $("notice").hidden = false;
      $("noticeText").textContent = `${t.serviceError}: ${state.error}`;
    } else {
      $("notice").hidden = true;
    }

    if (state.loaded && state.instances.length === 0 && !state.error) {
      $("empty").hidden = false;
      $("empty").textContent = t.noInstances;
    } else {
      $("empty").hidden = true;
    }

    const isSingle = state.instances.length === 1;
    document.querySelector(".shell")?.classList.toggle("single", isSingle);
    const container = $("instances");
    container.classList.toggle("single", isSingle);

    const cards = state.instances.map((inst) => {
      const card = document.createElement("article");
      card.className = "card";
      card.dataset.instId = inst.id;

      const cdSec = V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs);
      const isRefreshing = Boolean(inst.refreshing);

      const head = document.createElement("div");
      head.className = "card-head";

      const left = document.createElement("div");
      const titleRow = document.createElement("div");
      titleRow.className = "card-title-row";

      const title = document.createElement("h2");
      title.className = "card-title";
      title.textContent = V.instanceTitle(inst, state.lang);
      titleRow.append(title);

      if (inst.isolated) {
        const isoBadge = document.createElement("span");
        isoBadge.className = "badge";
        isoBadge.textContent = inst.source === "acp" ? t.sourceIsolatedAcp : t.sourceIsolatedT3;
        titleRow.append(isoBadge);
      }

      if (Array.isArray(inst.sharedWith) && inst.sharedWith.length > 0) {
        const names = inst.sharedWith.map((s) => s.label).join(", ");
        const sharedBadge = document.createElement("span");
        sharedBadge.className = "badge shared";
        sharedBadge.textContent = t.sharedWith(names);
        titleRow.append(sharedBadge);
      }

      const statusBadge = document.createElement("span");
      statusBadge.dataset.role = "status";
      const s = computeStatusBadge(inst, cdSec, t);
      statusBadge.className = s.cls;
      statusBadge.textContent = s.text;
      titleRow.append(statusBadge);

      const meta = document.createElement("div");
      meta.className = "card-meta";
      meta.dataset.role = "meta";
      const updatedStr = V.formatUpdatedTime(inst.lastFetchedAt, state.lang);
      const cdStr = cdSec > 0 ? `${t.nextRefreshIn} ${cdSec}s` : t.readyToRefresh;
      meta.textContent = `${updatedStr} · ${cdStr}`;

      left.append(titleRow, meta);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      btn.dataset.role = "refresh-btn";
      btn.disabled = !inst.exists || isRefreshing || cdSec > 0;
      btn.textContent = isRefreshing ? t.refreshing : cdSec > 0 ? t.cooldownFmt(cdSec) : t.refresh;
      btn.addEventListener("click", () => refreshOne(inst.id));

      head.append(left, btn);
      card.append(head);

      if (inst.error) {
        const errBox = document.createElement("div");
        errBox.className = "card-error";
        errBox.textContent = inst.error;
        card.append(errBox);
      }

      const groups = inst.data?.groups;
      if (Array.isArray(groups) && groups.length > 0) {
        const groupsEl = document.createElement("div");
        groupsEl.className = "groups";

        for (const group of groups) {
          const groupEl = document.createElement("section");
          groupEl.className = "group";

          const gHead = document.createElement("div");
          gHead.className = "group-head";

          const gTitle = document.createElement("h3");
          gTitle.className = "group-title";
          gTitle.textContent = group.name;
          gHead.append(gTitle);

          const modelHint = V.stripGroupModelHint(group.description);
          if (modelHint) {
            const gModels = document.createElement("div");
            gModels.className = "group-models";
            gModels.textContent = modelHint.replace(/,\s*/g, " · ");
            gHead.append(gModels);
          }

          groupEl.append(gHead);

          const bucketsEl = document.createElement("div");
          bucketsEl.className = "buckets";

          for (const bucket of V.sortBuckets(group.buckets)) {
            const bEl = document.createElement("div");
            bEl.className = "bucket" + (bucket.disabled ? " disabled" : "");
            if (bucket.description) {
              bEl.title = bucket.description;
            }

            const row = document.createElement("div");
            row.className = "bucket-row";

            const labelWrap = document.createElement("span");
            labelWrap.className = "bucket-label";
            const tag = document.createElement("span");
            tag.className = "win-tag";
            tag.textContent = V.windowTag(bucket, state.lang);
            const labelTxt = document.createElement("span");
            labelTxt.textContent = V.bucketLabel(bucket, state.lang);
            labelWrap.append(tag, labelTxt);

            const values = document.createElement("span");
            values.className = "bucket-values";

            const tone = V.toneForFraction(bucket.remainingFraction, bucket.disabled);
            const pctEl = document.createElement("span");
            pctEl.className = `pct ${tone}`;
            pctEl.textContent = bucket.disabled ? t.disabled : V.formatPercent(bucket.remainingFraction);

            values.append(pctEl);

            if (!bucket.disabled && V.isValidResetTime(bucket.resetTime)) {
              const cd = V.formatCountdown(bucket.resetTime, nowMs);
              const resetEl = document.createElement("span");
              resetEl.className = "reset";
              resetEl.dataset.resetTime = bucket.resetTime;
              resetEl.textContent = cd === "0m" ? t.resetDue : t.resetsIn(cd);
              resetEl.title = bucket.resetTime;
              values.append(resetEl);
            } else if (!bucket.disabled && bucket.remainingFraction >= 1) {
              const resetEl = document.createElement("span");
              resetEl.className = "reset";
              resetEl.textContent = t.unusedWindow;
              values.append(resetEl);
            }

            row.append(labelWrap, values);

            const bar = document.createElement("div");
            bar.className = "bar" + (tone === "low" ? " low" : "");
            const fill = document.createElement("i");
            fill.className = tone;
            const widthPct = bucket.disabled
              ? 0
              : Math.max(0, Math.min(100, Math.round((Number(bucket.remainingFraction) || 0) * 100)));
            fill.style.width = `${widthPct}%`;
            bar.append(fill);

            bEl.append(row, bar);
            bucketsEl.append(bEl);
          }

          groupEl.append(bucketsEl);
          groupsEl.append(groupEl);
        }

        card.append(groupsEl);
      } else if (!inst.error) {
        const emptyMsg = document.createElement("p");
        emptyMsg.className = "card-empty";
        emptyMsg.textContent = t.noDataYet;
        card.append(emptyMsg);
      }

      if (Array.isArray(inst.sharedWith) && inst.sharedWith.length > 0) {
        const guide = document.createElement("details");
        guide.className = "guide";
        const summary = document.createElement("summary");
        summary.textContent = t.guideSummary;
        const body = document.createElement("p");
        body.textContent = t.guideBody;
        guide.append(summary, body);
        card.append(guide);
      }

      return card;
    });

    container.replaceChildren(...cards);
  }

  async function loadCached(retries = 0) {
    try {
      const res = await apiFetch("usage");
      state.instances = res.instances || [];
      if (VALID_AUTO_MINUTES.has(Number(res.autoRefreshMinutes))) {
        state.autoRefreshMinutes = Number(res.autoRefreshMinutes);
        resetAutoTimer();
      }
      state.loaded = true;
      state.error = null;
      render();
      return true;
    } catch (err) {
      if (retries > 0) {
        await new Promise((r) => setTimeout(r, 800));
        return loadCached(retries - 1);
      }
      state.loaded = true;
      state.error = err.message;
      render();
      return false;
    }
  }

  async function refreshOne(instanceId) {
    const target = state.instances.find((i) => i.id === instanceId);
    if (target) {
      target.refreshing = true;
      tickTimers();
    }
    try {
      const res = await apiFetch("refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instanceId }),
      });
      state.instances = res.instances || state.instances;
      state.error = null;
    } catch (err) {
      state.error = err.message;
      await loadCached(0);
      return;
    }
    render();
  }

  async function refreshAll() {
    for (const inst of state.instances) {
      if (inst.exists && V.remainingCooldownSeconds(inst.nextAllowedAt) === 0) {
        inst.refreshing = true;
      }
    }
    tickTimers();
    try {
      const res = await apiFetch("refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instanceId: "all" }),
      });
      state.instances = res.instances || state.instances;
      state.error = null;
    } catch (err) {
      state.error = err.message;
      await loadCached(0);
      return;
    }
    render();
  }

  function resetAutoTimer() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
    if (state.autoRefreshMinutes >= 15) {
      autoTimer = setInterval(() => {
        if (document.hidden) return;
        refreshAll();
      }, state.autoRefreshMinutes * 60_000);
    }
  }

  async function saveAutoOption(minutes) {
    state.autoRefreshMinutes = VALID_AUTO_MINUTES.has(minutes) ? minutes : 0;
    resetAutoTimer();
    paintAutoSeg();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoRefreshMinutes: state.autoRefreshMinutes }),
      });
    } catch {
      // best-effort persistence
    }
  }

  async function init() {
    applyBootTheme();

    $("refreshAll").addEventListener("click", refreshAll);
    $("retryBtn").addEventListener("click", () => loadCached(0));
    $("autoSeg").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const mins = Number(btn.dataset.minutes);
      if (mins === state.autoRefreshMinutes) return;
      saveAutoOption(mins);
    });

    applyI18n();
    paintAutoSeg();
    await loadCached(2);

    // Update cooldown & reset countdowns in-place once per second (no DOM rebuilds, no network calls)
    setInterval(tickTimers, 1000);
  }

  init();
})();
