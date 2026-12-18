(() => {
  const V = globalThis.AgyQuotaView;
  const Accounts = globalThis.QuotaAccounts;
  const VALID_AUTO_MINUTES = new Set([0, 5, 15, 30, 60]);
  const VALID_VIEW_MODES = new Set(["cards", "list"]);
  const $ = (id) => document.getElementById(id);

  const state = {
    lang: navigator.language || "en",
    autoRefreshMinutes: 0,
    viewMode: "cards",
    maskAccounts: false,
    hidden: [],
    aliases: {},
    plans: {},
    groupLabels: {},
    extraProviders: {
      enabled: false,
      codexSource: "magpie",
      enabledProviders: [],
      forwardToOtherChats: false,
      showCreditsInT3: false,
      forwardTargets: [],
      accountTargets: {},
      agyTargets: [],
    },
    extraAccounts: [],
    extraStatus: {},
    refreshingExtra: false,
    settingsOpen: false,
    t3: {
      sidebarMode: "per-instance",
      sortBy: "by-window",
      instanceFilters: {},
    },
    t3Status: null,
    t3Refreshing: false,
    t3Feedback: "",
    t3ModeOpen: false,
    t3Manual: null,
    editingIds: new Set(),
    instances: [],
    loaded: false,
    error: null,
  };

  let autoTimer = null;
  let draggingId = null;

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
    document.querySelectorAll("[data-t-title]").forEach((el) => {
      const key = el.dataset.tTitle;
      if (typeof t[key] === "string") {
        el.title = t[key];
      }
    });
  }

  function paintControls() {
    const t = V.text(state.lang);
    const autoSel = $("autoSelect");
    if (autoSel) {
      autoSel.value = String(state.autoRefreshMinutes);
      autoSel.querySelectorAll("option").forEach((opt) => {
        const mins = Number(opt.value);
        opt.textContent = mins === 0 ? `${t.autoRefreshPrefix} ${t.off}` : `${t.autoRefreshPrefix} ${mins}m`;
      });
    }
    $("viewSeg")
      .querySelectorAll("button")
      .forEach((b) => {
        b.setAttribute("aria-selected", String(b.dataset.view === state.viewMode));
      });
    const maskBtn = $("maskToggle");
    if (maskBtn) {
      const t = V.text(state.lang);
      const masked = Boolean(state.maskAccounts);
      maskBtn.classList.toggle("active", masked);
      maskBtn.setAttribute("aria-pressed", String(masked));
      maskBtn.title = masked ? t.unmaskAccounts : t.maskAccounts;
      maskBtn.setAttribute("aria-label", maskBtn.title);
      maskBtn.innerHTML = masked
        ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5l11 11M6.4 6.5a2.2 2.2 0 0 0 3.1 3.1M4.3 4.8C2.8 5.8 1.9 7.2 1.5 8c1 2.2 3.5 4 6.5 4 1.1 0 2.1-.2 3-.6M7.1 4.1c.3-.1.6-.1.9-.1 3 0 5.5 1.8 6.5 4-.4.9-1.1 1.8-2 2.5"/></svg>'
        : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8c1.1-2.4 3.5-4 6.5-4s5.4 1.6 6.5 4c-1.1 2.4-3.5 4-6.5 4S2.6 10.4 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>';
    }
  }

  const UI_TOKEN = document.querySelector('meta[name="agy-token"]')?.getAttribute("content") || "";

  function tryReloadForFreshToken() {
    try {
      const now = Date.now();
      const prev = Number(window.name.match(/^agyReload:(\d+)$/)?.[1] || 0);
      if (now - prev < 10_000) return false;
      window.name = `agyReload:${now}`;
      location.reload();
      return true;
    } catch {
      return false;
    }
  }

  async function isServiceReachable() {
    try {
      await fetch("./icon.svg", { mode: "no-cors", cache: "no-store" });
      return true;
    } catch {
      return false;
    }
  }

  let settingsWrite = Promise.resolve();
  let settingsRevision = 0;

  function apiFetch(relPath, init = {}) {
    if (relPath !== "settings") return request(relPath, init);
    settingsRevision++;
    state.t3Feedback = "";
    const save = () => request(relPath, init);
    settingsWrite = settingsWrite.then(save, save);
    return settingsWrite;
  }

  async function request(relPath, init) {
    const headers = new Headers(init.headers || {});
    if (UI_TOKEN) {
      headers.set("X-Agy-Token", UI_TOKEN);
    }
    let res;
    try {
      res = await fetch(`../api/${relPath.replace(/^\/+/, "")}`, { ...init, headers });
    } catch (err) {
      // Under `<iframe sandbox="allow-scripts">` (`Origin: null`), a 403 without ACAO
      // after a service restart surfaces as a CORS fetch error (`Load failed`).
      if (await isServiceReachable()) {
        tryReloadForFreshToken();
      }
      throw err;
    }
    const data = await res.json().catch(() => null);
    if (res.status === 403 && data?.code === "INVALID_UI_TOKEN") {
      tryReloadForFreshToken();
    }
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function computeStatusBadge(inst, _cdSec, t) {
    if (!inst.exists) return { cls: "badge missing", text: t.statusMissing };
    if (inst.refreshing) return { cls: "badge refreshing", text: t.statusRefreshing };
    if (inst.error) return { cls: "badge error", text: t.statusError };
    if (inst.data) return null;
    return { cls: "badge", text: t.statusIdle };
  }

  function visibleInstances() {
    const hiddenSet = new Set(state.hidden);
    return state.instances.filter((inst) => !hiddenSet.has(inst.id));
  }

  function hiddenInstances() {
    const hiddenSet = new Set(state.hidden);
    return state.instances.filter((inst) => hiddenSet.has(inst.id));
  }

  async function setHidden(nextHidden) {
    state.hidden = [...new Set(nextHidden)];
    render();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: state.hidden }),
      });
    } catch {
      // best-effort persistence
    }
  }

  function hideInstance(id) {
    if (state.hidden.includes(id)) return;
    setHidden([...state.hidden, id]);
  }

  function getFilter(instId) {
    const raw = state.t3.instanceFilters?.[instId];
    return {
      gemini: raw?.gemini !== false,
      claude: raw?.claude !== false,
      win5h: raw?.win5h !== false,
      win7d: raw?.win7d !== false,
    };
  }

  function classifyGroupKey(group) {
    const name = String(group?.name || "").toLowerCase();
    if (name.includes("gemini")) return "gemini";
    if (name.includes("claude") || name.includes("gpt")) return "claude";
    return "other";
  }

  async function saveAlias(instId, nextAlias) {
    const clean = String(nextAlias || "").trim().slice(0, 48);
    if (clean) {
      state.aliases[instId] = clean;
    } else {
      delete state.aliases[instId];
    }
    const inst = state.instances.find((i) => i.id === instId);
    if (inst) inst.alias = clean;

    // Update card title in-place without destroying the focused input
    const card = document.querySelector(`.card[data-inst-id="${CSS.escape(instId)}"]`);
    if (card) {
      const titleEl = card.querySelector(".card-title");
      if (titleEl) {
        if (inst) {
          const txt = V.instanceTitle(inst, state.lang);
          titleEl.textContent = txt;
          titleEl.title = txt;
        } else {
          const extra = state.extraAccounts.find((a) => a.id === instId);
          if (extra) {
            const txt = clean || V.maskAccountLabel(extra.label, state.maskAccounts);
            titleEl.textContent = txt;
            titleEl.title = txt;
          }
        }
      }
    }

    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aliases: { [instId]: clean } }),
      });
    } catch {
      // best-effort persistence
    }
  }

  async function savePlan(instId, nextPlan) {
    const clean = String(nextPlan || "").trim().slice(0, 24);
    if (clean) {
      state.plans[instId] = clean;
    } else {
      delete state.plans[instId];
    }
    const inst = state.instances.find((i) => i.id === instId);
    if (inst) inst.plan = clean;
    render();

    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plans: { [instId]: clean } }),
      });
    } catch {
      // best-effort persistence
    }
  }

  const PLAN_CYCLE = ["Ultra", "Pro", "Plus", "Free", ""];

  function nextPlanInCycle(currentPlan) {
    const cur = V.formatPlanLabel(currentPlan).toLowerCase();
    const idx = PLAN_CYCLE.findIndex((p) => p.toLowerCase() === cur);
    return PLAN_CYCLE[(idx + 1) % PLAN_CYCLE.length];
  }

  function createPlanBadge(rawPlan, onCycle, t) {
    const label = V.formatPlanLabel(rawPlan);
    if (!label) return null;
    const tone = V.planTone(label);
    const badge = document.createElement("span");
    badge.className = tone ? `badge plan plan-${tone}` : "badge plan";
    badge.textContent = label;
    if (typeof onCycle === "function") {
      badge.classList.add("clickable");
      if (t?.clickCyclePlan) badge.title = t.clickCyclePlan;
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        onCycle();
      });
    }
    return badge;
  }

  function attachInlineTitleEdit(titleEl, targetId, currentAlias, placeholder, t) {
    titleEl.classList.add("editable");
    titleEl.title = titleEl.title ? `${titleEl.title} · ${t.dblClickRename}` : t.dblClickRename;
    titleEl.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      const wrap = document.createElement("span");
      wrap.className = "inline-title-edit";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "editor-input";
      input.maxLength = 48;
      input.placeholder = placeholder || t.aliasPlaceholder;
      input.value = currentAlias || "";
      const done = document.createElement("button");
      done.type = "button";
      done.className = "btn small primary";
      done.textContent = t.doneBtn;
      let finished = false;
      const commit = (cancel = false) => {
        if (finished) return;
        finished = true;
        if (!cancel) {
          saveAlias(targetId, input.value);
        }
        render();
      };
      input.addEventListener("input", () => saveAlias(targetId, input.value));
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") commit(false);
        if (ev.key === "Escape") commit(true);
      });
      input.addEventListener("blur", (ev) => {
        if (ev.relatedTarget === done) return;
        commit(false);
      });
      done.addEventListener("click", () => commit(false));
      wrap.append(input, done);
      titleEl.replaceWith(wrap);
      input.focus();
      input.select();
    });
  }

  function appendAliasEditorRow(editor, targetId, currentAlias, placeholder, t) {
    const aliasRow = document.createElement("div");
    aliasRow.className = "editor-row";
    const aliasLbl = document.createElement("span");
    aliasLbl.className = "editor-label";
    aliasLbl.textContent = t.aliasLabel;
    const aliasInput = document.createElement("input");
    aliasInput.type = "text";
    aliasInput.className = "editor-input";
    aliasInput.maxLength = 48;
    aliasInput.placeholder = placeholder || t.aliasPlaceholder;
    aliasInput.value = currentAlias || "";
    aliasInput.addEventListener("input", () => saveAlias(targetId, aliasInput.value));
    aliasInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        state.editingIds.delete(targetId);
        render();
      }
    });
    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = "btn small";
    doneBtn.textContent = t.doneBtn;
    doneBtn.addEventListener("click", () => {
      saveAlias(targetId, aliasInput.value);
      state.editingIds.delete(targetId);
      render();
    });
    aliasRow.append(aliasLbl, aliasInput, doneBtn);
    editor.append(aliasRow);
  }

  function appendPlanEditorRow(editor, instId, currentPlan, t) {
    const planRow = document.createElement("div");
    planRow.className = "editor-row";
    const planLbl = document.createElement("span");
    planLbl.className = "editor-label";
    planLbl.textContent = t.planLabel;

    const wrap = document.createElement("div");
    wrap.className = "plan-editor-wrap";
    const chips = document.createElement("div");
    chips.className = "filter-chips";
    const normalizedCurrent = V.formatPlanLabel(currentPlan).toLowerCase();
    for (const preset of ["Ultra", "Pro", "Plus", "Free"]) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "filter-chip";
      const isActive = normalizedCurrent === preset.toLowerCase();
      chip.setAttribute("aria-pressed", String(isActive));
      chip.textContent = preset;
      chip.addEventListener("click", () => savePlan(instId, isActive ? "" : preset));
      chips.append(chip);
    }

    const planInput = document.createElement("input");
    planInput.type = "text";
    planInput.className = "editor-input plan-custom-input";
    planInput.maxLength = 24;
    planInput.placeholder = t.planPlaceholder;
    planInput.value = currentPlan || "";
    planInput.addEventListener("change", () => savePlan(instId, planInput.value));
    planInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        savePlan(instId, planInput.value);
        state.editingIds.delete(instId);
        render();
      }
    });
    const planDone = document.createElement("button");
    planDone.type = "button";
    planDone.className = "btn small";
    planDone.textContent = t.doneBtn;
    planDone.addEventListener("click", () => {
      savePlan(instId, planInput.value);
      state.editingIds.delete(instId);
      render();
    });

    wrap.append(chips, planInput, planDone);
    planRow.append(planLbl, wrap);
    editor.append(planRow);
  }

  async function toggleInstanceFilter(instId, key) {
    const cur = getFilter(instId);
    const next = { ...cur, [key]: !cur[key] };
    state.t3.instanceFilters = { ...state.t3.instanceFilters, [instId]: next };
    render();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t3: { instanceFilters: { [instId]: next } } }),
      });
    } catch {
      // best-effort persistence
    }
  }

  async function saveT3Mode(mode) {
    if (mode !== "all-mark-active" && mode !== "others-only" && mode !== "per-instance") return;
    state.t3.sidebarMode = mode;
    renderT3Panel();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t3: { sidebarMode: mode } }),
      });
    } catch {
      // best-effort persistence
    }
  }

  async function saveT3Sort(sortBy) {
    if (sortBy !== "by-window" && sortBy !== "by-model") return;
    state.t3.sortBy = sortBy;
    renderT3Panel();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t3: { sortBy } }),
      });
    } catch {
      // best-effort persistence
    }
  }

  async function refreshT3() {
    if (state.t3Refreshing) return;
    const t = V.text(state.lang);
    state.t3Refreshing = true;
    state.t3Feedback = "";
    renderT3Panel();
    try {
      await flushGroupLabels();
      await settingsWrite;
      const revision = settingsRevision;
      const result = await apiFetch("t3/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (revision === settingsRevision) {
        state.t3Feedback = result.received ? t.t3Received : t.t3Waiting;
      }
    } catch (error) {
      state.t3Feedback = `${t.t3RefreshFailed} ${error.message}`;
    } finally {
      state.t3Refreshing = false;
      renderT3Panel();
    }
  }

  async function wireT3() {
    try {
      const res = await apiFetch("t3/wire", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (res?.t3Status) state.t3Status = res.t3Status;
      state.error = null;
    } catch (err) {
      state.error = err.message;
    }
    render();
  }

  async function unwireT3() {
    try {
      const res = await apiFetch("t3/unwire", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (res?.t3Status) state.t3Status = res.t3Status;
      state.error = null;
    } catch (err) {
      state.error = err.message;
    }
    render();
  }

  async function loadT3ManualInfo() {
    if (state.t3Manual) return state.t3Manual;
    try {
      const res = await apiFetch("t3/status");
      state.t3Manual = { url: res.url };
      return state.t3Manual;
    } catch {
      return null;
    }
  }

  function showInstance(id) {
    if (!state.hidden.includes(id)) return;
    setHidden(state.hidden.filter((x) => x !== id));
  }

  /**
   * Updates countdowns, cooldown badges, and button states in-place every second
   * without tearing down DOM nodes (preserves click targets, drag state & hover tooltips).
   */
  function formatCardMeta(inst, _t, _cdSec) {
    const updatedStr = V.formatUpdatedTime(inst.lastFetchedAt, state.lang);
    const accountStr = inst.account ? V.maskAccount(inst.account, state.maskAccounts) : "";
    const parts = [];
    if (accountStr) {
      parts.push(accountStr);
    } else {
      const t3Origin = V.t3OriginText(inst, state.lang);
      if (t3Origin) parts.push(t3Origin.replace(/\s*\([^)]+\)\s*$/, ""));
    }
    parts.push(updatedStr.replace(/^(上次更新|Updated)\s*/i, ""));
    return parts.join(" · ");
  }

  function updateRefreshButtons(anyReady, t) {
    const cd = V.remainingCooldownSeconds(state.extraStatus.nextAllowedAt);
    const extraReady = state.extraProviders.enabled && !state.refreshingExtra && !cd;
    $("refreshAll").disabled = state.refreshingExtra || (!anyReady && !extraReady);
    const refresh = $("refreshExtra");
    if (refresh) {
      refresh.disabled = !extraReady;
      refresh.textContent = state.refreshingExtra ? t.refreshing : cd ? t.cooldownFmt(cd) : t.refresh;
    }
  }

  function tickTimers() {
    const t = V.text(state.lang);
    const nowMs = Date.now();
    const visible = visibleInstances();

    const anyReady = visible.some(
      (inst) => inst.exists && !inst.refreshing && V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs) === 0,
    );
    updateRefreshButtons(anyReady, t);

    for (const inst of visible) {
      const card = document.querySelector(`.card[data-inst-id="${CSS.escape(inst.id)}"]`);
      if (!card) continue;

      const cdSec = V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs);
      const isRefreshing = Boolean(inst.refreshing);

      const previousError = card.querySelector(".card-error");
      if (previousError) previousError.hidden = isRefreshing;

      const statusBadge = card.querySelector("[data-role='status']");
      if (statusBadge) {
        const s = computeStatusBadge(inst, cdSec, t);
        if (s) {
          statusBadge.hidden = false;
          statusBadge.className = s.cls;
          statusBadge.textContent = s.text;
        } else {
          statusBadge.hidden = true;
        }
      }

      const meta = card.querySelector("[data-role='meta']");
      if (meta) {
        meta.textContent = formatCardMeta(inst, t, cdSec);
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

    const extraSec = $("extraSection");
    if (extraSec && !extraSec.hidden) {
      for (const button of extraSec.querySelectorAll(".account-refresh")) {
        const remaining = Math.ceil((Number(button.dataset.after) - nowMs) / 1000);
        const pending = pendingAccounts.has(button.closest(".card").dataset.instId);
        button.disabled = pending || remaining > 0;
        button.textContent = pending ? "…" : remaining > 0 ? `${remaining}s` : "↻";
        button.classList.toggle("cooling", remaining > 0);
      }
      extraSec.querySelectorAll("[data-reset-time]").forEach((el) => {
        const iso = el.dataset.resetTime;
        const cd = V.formatCountdown(iso, nowMs);
        el.textContent = cd === "0m" ? t.resetDue : t.resetsIn(cd);
      });
    }
  }

  async function reorderInstances(fromId, toId) {
    if (!fromId || !toId || fromId === toId) return;
    const fromIdx = state.instances.findIndex((i) => i.id === fromId);
    const toIdx = state.instances.findIndex((i) => i.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;

    const next = [...state.instances];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    state.instances = next;
    render();

    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order: state.instances.map((i) => i.id) }),
      });
    } catch {
      // best-effort persistence
    }
  }

  function makeDragHandle(hintText) {
    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.title = hintText;
    handle.setAttribute("aria-label", hintText);
    handle.innerHTML =
      '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="3.5" cy="2.5" r="1"/><circle cx="8.5" cy="2.5" r="1"/><circle cx="3.5" cy="6" r="1"/><circle cx="8.5" cy="6" r="1"/><circle cx="3.5" cy="9.5" r="1"/><circle cx="8.5" cy="9.5" r="1"/></svg>';
    return handle;
  }

  function render() {
    const t = V.text(state.lang);
    const nowMs = Date.now();
    const visible = visibleInstances();
    const hiddenList = hiddenInstances();

    paintControls();

    const anyReady = visible.some(
      (inst) => inst.exists && !inst.refreshing && V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs) === 0,
    );
    updateRefreshButtons(anyReady, t);

    if (state.error) {
      $("notice").hidden = false;
      $("noticeText").textContent = `${t.serviceError}: ${state.error}`;
    } else {
      $("notice").hidden = true;
    }

    if (state.loaded && visible.length === 0 && !state.error && !state.extraProviders.enabled) {
      $("empty").hidden = false;
      $("empty").textContent = hiddenList.length > 0 ? t.allHidden : t.noInstances;
    } else {
      $("empty").hidden = true;
    }

    const isList = state.viewMode === "list";
    const isSingle = !isList && visible.length === 1;
    document.querySelector(".shell")?.classList.toggle("single", isSingle);
    const container = $("instances");
    container.classList.toggle("single", isSingle);
    container.classList.toggle("list", isList);

    const canReorder = visible.length > 1;

    const cards = visible.map((inst) => {
      const card = document.createElement("article");
      card.className = "card";
      card.dataset.instId = inst.id;

      if (canReorder) {
        card.draggable = true;
        card.addEventListener("dragstart", (e) => {
          if (e.target && e.target.closest && e.target.closest("input, button, .card-editor")) {
            e.preventDefault();
            return;
          }
          draggingId = inst.id;
          card.classList.add("dragging");
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", inst.id);
          }
        });
        card.addEventListener("dragend", () => {
          draggingId = null;
          card.classList.remove("dragging");
          document.querySelectorAll(".card.drag-over").forEach((el) => el.classList.remove("drag-over"));
        });
        card.addEventListener("dragover", (e) => {
          if (!draggingId || draggingId === inst.id) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          card.classList.add("drag-over");
        });
        card.addEventListener("dragleave", () => {
          card.classList.remove("drag-over");
        });
        card.addEventListener("drop", (e) => {
          e.preventDefault();
          card.classList.remove("drag-over");
          const fromId = draggingId || e.dataTransfer?.getData("text/plain");
          if (fromId && fromId !== inst.id) {
            reorderInstances(fromId, inst.id);
          }
        });
      }

      const cdSec = V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs);
      const isRefreshing = Boolean(inst.refreshing);

      const head = document.createElement("div");
      head.className = "card-head";

      const headLeft = document.createElement("div");
      headLeft.className = "card-head-left";
      if (canReorder) {
        headLeft.append(makeDragHandle(t.dragHint));
      }

      const left = document.createElement("div");
      left.className = "card-head-main";

      const titleRow = document.createElement("div");
      titleRow.className = "card-title-row";

      const title = document.createElement("h2");
      title.className = "card-title";
      title.textContent = V.instanceTitle(inst, state.lang);
      title.title = title.textContent;
      attachInlineTitleEdit(title, inst.id, inst.alias || state.aliases[inst.id] || "", inst.t3DisplayName || t.aliasPlaceholder, t);
      titleRow.append(title);

      const curPlan = inst.plan || state.plans[inst.id] || "";
      const planBadge = createPlanBadge(curPlan, () => savePlan(inst.id, nextPlanInCycle(curPlan)), t);
      if (planBadge) {
        titleRow.append(planBadge);
      }

      const t3Origin = V.t3OriginText(inst, state.lang);

      if (inst.isolated && !t3Origin) {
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
      if (s) {
        statusBadge.className = s.cls;
        statusBadge.textContent = s.text;
      } else {
        statusBadge.hidden = true;
      }
      titleRow.append(statusBadge);

      const meta = document.createElement("span");
      meta.className = "card-meta";
      meta.dataset.role = "meta";
      const updatedStr = V.formatUpdatedTime(inst.lastFetchedAt, state.lang);
      meta.textContent = formatCardMeta(inst, t, cdSec);
      const metaTitleParts = [];
      if (inst.account) metaTitleParts.push(V.maskAccount(inst.account, state.maskAccounts));
      if (t3Origin) metaTitleParts.push(t3Origin);
      metaTitleParts.push(updatedStr);
      meta.title = metaTitleParts.join(" · ");
      titleRow.append(meta);

      left.append(titleRow);
      headLeft.append(left);

      const headActions = document.createElement("div");
      headActions.className = "card-head-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "icon-btn" + (state.editingIds.has(inst.id) ? " active" : "");
      editBtn.title = t.editItem;
      editBtn.setAttribute("aria-label", t.editItem);
      editBtn.innerHTML =
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L6.2 12l-3 .8.8-3 7.3-7.1z"/></svg>';
      editBtn.addEventListener("click", () => {
        if (state.editingIds.has(inst.id)) {
          state.editingIds.delete(inst.id);
        } else {
          state.editingIds.add(inst.id);
        }
        render();
      });

      const hideBtn = document.createElement("button");
      hideBtn.type = "button";
      hideBtn.className = "icon-btn";
      hideBtn.title = t.hideItem;
      hideBtn.setAttribute("aria-label", t.hideItem);
      hideBtn.innerHTML =
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5l11 11M6.4 6.5a2.2 2.2 0 0 0 3.1 3.1M4.3 4.8C2.8 5.8 1.9 7.2 1.5 8c1 2.2 3.5 4 6.5 4 1.1 0 2.1-.2 3-.6M7.1 4.1c.3-.1.6-.1.9-.1 3 0 5.5 1.8 6.5 4-.4.9-1.1 1.8-2 2.5"/></svg>';
      hideBtn.addEventListener("click", () => hideInstance(inst.id));

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      btn.dataset.role = "refresh-btn";
      btn.disabled = !inst.exists || isRefreshing || cdSec > 0;
      btn.textContent = isRefreshing ? t.refreshing : cdSec > 0 ? t.cooldownFmt(cdSec) : t.refresh;
      btn.addEventListener("click", () => refreshOne(inst.id));

      headActions.append(editBtn, hideBtn, btn);
      head.append(headLeft, headActions);
      card.append(head);

      if (state.editingIds.has(inst.id)) {
        const editor = document.createElement("div");
        editor.className = "card-editor";

        if (inst.account) {
          const acctRow = document.createElement("div");
          acctRow.className = "editor-row";
          const acctLbl = document.createElement("span");
          acctLbl.className = "editor-label";
          acctLbl.textContent = t.accountLabel;
          const acctVal = document.createElement("span");
          acctVal.className = "editor-static";
          acctVal.textContent = V.maskAccount(inst.account, state.maskAccounts);
          acctRow.append(acctLbl, acctVal);
          editor.append(acctRow);
        }

        if (t3Origin) {
          const originRow = document.createElement("div");
          originRow.className = "editor-row";
          const originLbl = document.createElement("span");
          originLbl.className = "editor-label";
          originLbl.textContent = t.t3OriginLabel;
          const originVal = document.createElement("span");
          originVal.className = "editor-static";
          originVal.textContent = t3Origin.replace(/^T3:\s*/, "");
          originRow.append(originLbl, originVal);
          editor.append(originRow);
        }

        appendAliasEditorRow(editor, inst.id, inst.alias || state.aliases[inst.id] || "", inst.t3DisplayName || t.aliasPlaceholder, t);

        const filterRow = document.createElement("div");
        filterRow.className = "editor-row";
        const filterLbl = document.createElement("span");
        filterLbl.className = "editor-label";
        filterLbl.textContent = t.filterLabel;
        const chipsWrap = document.createElement("div");
        chipsWrap.className = "filter-chips";
        const flt = getFilter(inst.id);
        const chipSpecs = [
          ["gemini", t.filterGemini],
          ["claude", t.filterClaude],
          ["win5h", t.filter5h],
          ["win7d", t.filter7d],
        ];
        for (const [fKey, fLabel] of chipSpecs) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "filter-chip";
          chip.setAttribute("aria-pressed", String(Boolean(flt[fKey])));
          chip.textContent = fLabel;
          chip.addEventListener("click", () => toggleInstanceFilter(inst.id, fKey));
          chipsWrap.append(chip);
        }
        filterRow.append(filterLbl, chipsWrap);

        editor.append(filterRow);
        appendPlanEditorRow(editor, inst.id, inst.plan || state.plans[inst.id] || "", t);
        card.append(editor);
      }

      if (inst.error) {
        const errBox = document.createElement("div");
        errBox.className = "card-error";
        errBox.hidden = isRefreshing;
        errBox.textContent = V.usageError(inst, state.lang);
        card.append(errBox);
      }

      const flt = getFilter(inst.id);
      const groups = inst.data?.groups;
      if (Array.isArray(groups) && groups.length > 0) {
        const groupsEl = document.createElement("div");
        groupsEl.className = "groups";

        for (const group of groups) {
          const gKey = classifyGroupKey(group);
          if (gKey === "gemini" && !flt.gemini) continue;
          if (gKey === "claude" && !flt.claude) continue;

          const visibleBuckets = V.sortBuckets(group.buckets).filter((bucket) => {
            if (bucket?.window === "5h" && !flt.win5h) return false;
            if (bucket?.window === "weekly" && !flt.win7d) return false;
            return true;
          });
          if (visibleBuckets.length === 0) continue;

          const groupEl = document.createElement("section");
          groupEl.className = "group";

          const gHead = document.createElement("div");
          gHead.className = "group-head";

          const gTitle = document.createElement("h3");
          gTitle.className = "group-title";
          const customGroupName =
            gKey === "gemini"
              ? state.groupLabels.gemini
              : gKey === "claude"
                ? state.groupLabels.claude
                : "";
          gTitle.textContent = customGroupName || group.name;
          gHead.append(gTitle);

          const modelHint = V.stripGroupModelHint(group.description);
          if (modelHint) {
            const cleanModels = modelHint.replace(/,\s*/g, " · ");
            gTitle.title = cleanModels;
            groupEl.title = cleanModels;
          }

          groupEl.append(gHead);

          const bucketsEl = document.createElement("div");
          bucketsEl.className = "buckets";

          for (const bucket of visibleBuckets) {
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
            pctEl.textContent = bucket.disabled
              ? V.disabledLabel(bucket, group, state.lang)
              : V.formatPercent(bucket.remainingFraction);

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

    const hiddenBar = $("hiddenBar");
    const hiddenSet = new Set(state.hidden);
    const hiddenExtras = state.extraProviders.enabled
      ? state.extraAccounts.filter((a) => a && hiddenSet.has(a.id))
      : [];
    const totalHidden = hiddenList.length + hiddenExtras.length;
    if (totalHidden > 0) {
      hiddenBar.hidden = false;
      const label = document.createElement("span");
      label.textContent = `${t.hiddenLabel} (${totalHidden}):`;
      const chips = [
        ...hiddenList.map((inst) => {
          const chip = document.createElement("span");
          chip.className = "hidden-chip";
          const name = document.createElement("span");
          name.textContent = V.instanceTitle(inst, state.lang);
          const showBtn = document.createElement("button");
          showBtn.type = "button";
          showBtn.textContent = t.showItem;
          showBtn.addEventListener("click", () => showInstance(inst.id));
          chip.append(name, showBtn);
          return chip;
        }),
        ...hiddenExtras.map((acct) => {
          const chip = document.createElement("span");
          chip.className = "hidden-chip";
          const name = document.createElement("span");
          const provDisplay =
            state.groupLabels[acct.provider] ||
            acct.provider.charAt(0).toUpperCase() + acct.provider.slice(1);
          const maskedLbl = V.maskAccountLabel(acct.label, state.maskAccounts);
          name.textContent = state.aliases[acct.id] || `${provDisplay} · ${maskedLbl}`;
          const showBtn = document.createElement("button");
          showBtn.type = "button";
          showBtn.textContent = t.showItem;
          showBtn.addEventListener("click", () => showInstance(acct.id));
          chip.append(name, showBtn);
          return chip;
        }),
      ];
      hiddenBar.replaceChildren(label, ...chips);
    } else {
      hiddenBar.hidden = true;
      hiddenBar.replaceChildren();
    }

    renderSettingsPanel();
    renderExtraSection();
    renderT3Panel();
  }

  let groupLabelTimer = null;
  let pendingLabels = {};
  async function flushGroupLabels() {
    clearTimeout(groupLabelTimer);
    if (!Object.keys(pendingLabels).length) return;
    const groupLabels = pendingLabels;
    pendingLabels = {};
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupLabels }),
      });
    } catch (error) {
      pendingLabels = { ...groupLabels, ...pendingLabels };
      throw error;
    }
  }

  function saveGroupLabel(key, value) {
    const clean = String(value || "").trim().slice(0, 32);
    if (clean) {
      state.groupLabels[key] = clean;
    } else {
      delete state.groupLabels[key];
    }
    pendingLabels[key] = clean;
    clearTimeout(groupLabelTimer);
    groupLabelTimer = setTimeout(async () => {
      try {
        await flushGroupLabels();
        if (!document.activeElement?.closest("#settingsPanel")) render();
      } catch (error) {
        state.error = error.message;
        render();
      }
    }, 300);
  }

  async function saveExtraProviders(patch) {
    const previous = state.extraProviders;
    state.extraProviders = {
      ...state.extraProviders,
      ...patch,
    };
    renderSettingsPanel();
    renderExtraSection();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extraProviders: patch }),
      });
      await loadCached(0, { discoverExtra: state.settingsOpen || state.extraProviders.enabled });
    } catch (error) {
      state.extraProviders = previous;
      state.error = error.message;
      render();
    }
  }

  function renderSettingsPanel() {
    const panel = $("settingsPanel");
    const toggleBtn = $("settingsToggle");
    if (!panel) return;
    if (toggleBtn) {
      toggleBtn.classList.toggle("active", state.settingsOpen);
      toggleBtn.setAttribute("aria-expanded", String(state.settingsOpen));
    }
    if (!state.settingsOpen) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const t = V.text(state.lang);
    const ep = state.extraProviders;

    // Section 1: Unified global display names
    const namesBlock = document.createElement("div");
    namesBlock.className = "settings-block";
    const namesHead = document.createElement("div");
    namesHead.className = "settings-head";
    const namesTitle = document.createElement("span");
    namesTitle.className = "settings-title";
    namesTitle.textContent = t.settingsNamesTitle;
    const namesHint = document.createElement("span");
    namesHint.className = "settings-hint";
    namesHint.textContent = t.settingsNamesHint;
    namesHead.append(namesTitle, namesHint);

    const namesGrid = document.createElement("div");
    namesGrid.className = "settings-names-grid";
    const nameFields = [
      { key: "gemini", label: t.labelGemini, placeholder: "Gemini" },
      { key: "claude", label: t.labelClaude, placeholder: "Claude" },
      { key: "codex", label: t.labelCodex, placeholder: "Codex" },
    ];
    const seenNameKeys = new Set(nameFields.map((f) => f.key));
    for (const a of state.extraAccounts) {
      const p = String(a?.provider || "").toLowerCase();
      if (p && !seenNameKeys.has(p)) {
        seenNameKeys.add(p);
        const nice = p.charAt(0).toUpperCase() + p.slice(1);
        nameFields.push({ key: p, label: nice, placeholder: nice });
      }
    }
    for (const f of nameFields) {
      const wrap = document.createElement("label");
      wrap.className = "settings-field";
      const lbl = document.createElement("span");
      lbl.className = "settings-field-lbl";
      lbl.textContent = f.label;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "editor-input";
      inp.maxLength = 32;
      inp.placeholder = f.placeholder;
      inp.value = state.groupLabels[f.key] || "";
      inp.addEventListener("input", () => saveGroupLabel(f.key, inp.value));
      wrap.append(lbl, inp);
      namesGrid.append(wrap);
    }
    namesBlock.append(namesHead, namesGrid);

    // Section 2: Extra AI providers (Codex, Claude, Grok, Kiro, etc.) & cross-chat forwarding
    const extraBlock = document.createElement("div");
    extraBlock.className = "settings-block";
    const extraHead = document.createElement("div");
    extraHead.className = "settings-head";
    const extraTitle = document.createElement("span");
    extraTitle.className = "settings-title";
    extraTitle.textContent = t.settingsExtraTitle;

    const enableWrap = document.createElement("label");
    enableWrap.className = "settings-toggle";
    const enableChk = document.createElement("input");
    enableChk.type = "checkbox";
    enableChk.checked = Boolean(ep.enabled);
    enableChk.addEventListener("change", () => {
      const nextEnabled = enableChk.checked;
      let nextProvs = ep.enabledProviders;
      if (nextEnabled && nextProvs.length === 0 && state.extraAccounts.length > 0) {
        nextProvs = [...new Set(state.extraAccounts.map((a) => a.provider))];
      }
      saveExtraProviders({ enabled: nextEnabled, enabledProviders: nextProvs });
    });
    const enableTxt = document.createElement("span");
    enableTxt.textContent = t.settingsExtraEnable;
    enableWrap.append(enableChk, enableTxt);
    extraHead.append(extraTitle, enableWrap);
    extraBlock.append(extraHead);

    if (ep.enabled) {
      const controls = document.createElement("div");
      controls.className = "settings-extra-controls";

      // Codex source selector
      const srcRow = document.createElement("div");
      srcRow.className = "settings-inline-row";
      const srcLbl = document.createElement("span");
      srcLbl.className = "settings-field-lbl";
      srcLbl.textContent = t.codexSourceLabel;
      const srcSeg = document.createElement("div");
      srcSeg.className = "seg";
      for (const opt of [
        { val: "magpie", label: t.codexSourceMagpie },
        { val: "local", label: t.codexSourceLocal },
        { val: "both", label: t.codexSourceBoth },
      ]) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = opt.label;
        b.setAttribute("aria-selected", String((ep.codexSource || "magpie") === opt.val));
        b.addEventListener("click", () => saveExtraProviders({ codexSource: opt.val }));
        srcSeg.append(b);
      }
      srcRow.append(srcLbl, srcSeg);
      controls.append(srcRow);

      // Provider chips
      const provCounts = new Map();
      for (const a of state.extraAccounts) {
        provCounts.set(a.provider, (provCounts.get(a.provider) || 0) + 1);
      }
      const allProvs = [...new Set([...provCounts.keys(), ...(ep.enabledProviders || [])])];
      const provRow = document.createElement("div");
      provRow.className = "settings-inline-row";
      const provLbl = document.createElement("span");
      provLbl.className = "settings-field-lbl";
      provLbl.textContent = t.extraProvidersLabel;
      if (allProvs.length > 0) {
        const chips = document.createElement("div");
        chips.className = "filter-chips";
        const activeSet = new Set(ep.enabledProviders || []);
        for (const p of allProvs) {
          const isOn = activeSet.size === 0 || activeSet.has(p);
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "filter-chip";
          chip.setAttribute("aria-pressed", String(isOn));
          const cnt = provCounts.get(p) || 0;
          const display = state.groupLabels[p] || p.charAt(0).toUpperCase() + p.slice(1);
          chip.textContent = cnt > 0 ? `${display} (${cnt})` : display;
          chip.addEventListener("click", () => {
            const next = new Set(activeSet.size === 0 ? allProvs : activeSet);
            if (next.has(p)) {
              next.delete(p);
            } else {
              next.add(p);
            }
            saveExtraProviders({ enabledProviders: [...next] });
          });
          chips.append(chip);
        }
        provRow.append(provLbl, chips);
      } else {
        const emptyHint = document.createElement("span");
        emptyHint.className = "settings-hint";
        emptyHint.textContent = t.extraNoneDetected;
        provRow.append(provLbl, emptyHint);
      }
      controls.append(provRow);

      for (const [key, label] of [
        ["forwardToOtherChats", t.forwardOtherChats],
        ["showCreditsInT3", t.showCreditsInT3],
        ...Accounts.settings.map(([key, cn, en]) => [key, state.lang.startsWith("zh") ? cn : en]),
      ]) {
        const wrap = document.createElement("label");
        wrap.className = "settings-toggle";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.name = key;
        input.checked = Boolean(ep[key]);
        input.addEventListener("change", () => saveExtraProviders({ [key]: input.checked }));
        wrap.append(input, label);
        controls.append(wrap);
      }

      extraBlock.append(controls);
    }

    panel.replaceChildren(namesBlock, extraBlock);
  }

  const expandedAccounts = new Set();

  function usageLine(parent, label, value) {
    const row = document.createElement("div");
    row.className = "usage-line";
    const number = document.createElement("strong");
    number.textContent = value;
    row.append(label, number);
    parent.append(row);
  }

  function appendUsageDetails(card, acct, t) {
    const details = document.createElement("details");
    details.className = "usage-details";
    const summary = document.createElement("summary");
    summary.textContent = t.details;
    details.append(summary);
    const date = (iso) => new Date(iso).toLocaleString(state.lang, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
    if (V.isValidResetTime(acct.lastServedAt)) usageLine(details, t.lastServed, date(acct.lastServedAt));
    if (V.isValidResetTime(acct.until)) {
      usageLine(details, t.expires, `${date(acct.until)} · ${V.formatCountdown(acct.until)}`);
    }
    const expiries = acct.resets?.each?.map((item) => item.until).filter(V.isValidResetTime) || [];
    if (!expiries.length && V.isValidResetTime(acct.resets?.until)) expiries.push(acct.resets.until);
    for (const expiry of expiries) usageLine(details, t.resetExpiry, date(expiry));
    if (Number.isFinite(acct.resetsUsed)) usageLine(details, t.resetsUsed, acct.resetsUsed);
    const backed = acct.windows.filter((item) => item.credits);
    if (backed.length) usageLine(details, t.creditWindow, backed.map((item) => item.name).join(" · "));
    for (const item of acct.windows) {
      const usage = item.holds?.routed || item.holds;
      if (!usage) continue;
      const section = document.createElement("section");
      section.textContent = item.holds.routed ? `${item.name} · Magpie` : item.name;
      for (const [label, value] of [["Token", usage.tokens], [t.calls, usage.calls], [t.cacheRead, usage.cacheRead]]) {
        if (Number.isFinite(value)) usageLine(section, label, value.toLocaleString(state.lang));
      }
      if (Number.isFinite(usage.cost)) usageLine(section, t.cost, `$${usage.cost.toFixed(4)}`);
      if (section.childElementCount) details.append(section);
    }
    const history = document.createElement("section");
    if (acct.source === "magpie") details.append(history);
    if (details.childElementCount === 1) return;
    details.addEventListener("toggle", () => {
      if (!details.isConnected) return;
      if (!details.open) {
        expandedAccounts.delete(acct.id);
        return;
      }
      expandedAccounts.add(acct.id);
      if (history.isConnected) {
        globalThis.AgyInsights.render(history, acct, {
          lang: state.lang,
          showPace: state.extraProviders.showPace === true,
          fetchHistory: (days) => apiFetch(`history?id=${encodeURIComponent(acct.id)}&days=${days}`),
          usageLine, t,
        });
      }
    });
    details.open = expandedAccounts.has(acct.id);
    card.append(details);
  }

  function visibleExtraAccounts() {
    const enabled = state.extraProviders.enabledProviders;
    return state.extraAccounts.filter(a => !state.hidden.includes(a.id) &&
      (!enabled.length || enabled.includes(a.provider)));
  }

  function renderExtraSection() {
    const sec = $("extraSection");
    if (!sec) return;
    const ep = state.extraProviders;
    if (!ep.enabled) {
      Accounts.alerts(state, visibleInstances(), []);
      sec.hidden = true;
      sec.replaceChildren();
      return;
    }
    const active = visibleExtraAccounts();
    Accounts.alerts(state, visibleInstances(), active);

    sec.hidden = false;
    const t = V.text(state.lang);
    const nowMs = Date.now();

    const head = document.createElement("div");
    head.className = "extra-head";
    const h = document.createElement("h3");
    h.className = "extra-title";
    h.textContent = t.extraSectionTitle;
    head.append(h);
    const best = Accounts.order(active, state, head, saveExtraProviders);
    const refresh = Accounts.button(t.refresh, () => refreshAll("extra"));
    refresh.id = "refreshExtra";
    head.append(refresh);
    if (state.extraStatus.readError) h.textContent += ` · ${t.stale}`;
    if (!active.length) {
      sec.replaceChildren(head, document.createTextNode(t.extraNoneDetected));
      tickTimers();
      return;
    }

    const grid = document.createElement("div");
    const isList = state.viewMode === "list";
    const isSingle = !isList && active.length === 1;
    grid.className = isList ? "instances list" : isSingle ? "instances single" : "instances";

    for (const acct of active) {
      const card = document.createElement("article");
      card.className = "card";
      card.dataset.instId = acct.id;
      if (best.has(acct.id)) card.classList.add("best-account");

      const provDisplay =
        state.groupLabels[acct.provider] ||
        acct.provider.charAt(0).toUpperCase() + acct.provider.slice(1);
      const maskedLabel = V.maskAccountLabel(acct.label, state.maskAccounts);
      const defaultTitle = maskedLabel || provDisplay;

      const cHead = document.createElement("div");
      cHead.className = "card-head";
      const headLeft = document.createElement("div");
      headLeft.className = "card-head-left";
      const left = document.createElement("div");
      left.className = "card-head-main";

      const titleRow = document.createElement("div");
      titleRow.className = "card-title-row";
      const title = document.createElement("h2");
      title.className = "card-title";
      title.textContent = state.aliases[acct.id] || defaultTitle;
      title.title = state.aliases[acct.id] ? `${state.aliases[acct.id]} (${defaultTitle})` : defaultTitle;
      attachInlineTitleEdit(title, acct.id, state.aliases[acct.id] || "", defaultTitle, t);
      titleRow.append(title);

      const effectivePlan = state.plans[acct.id] || acct.plan || "";
      const planBadge = createPlanBadge(effectivePlan, () => savePlan(acct.id, nextPlanInCycle(effectivePlan)), t);
      if (planBadge) {
        titleRow.append(planBadge);
      }

      const srcBadge = document.createElement("span");
      srcBadge.className = "badge";
      srcBadge.textContent = acct.source === "local" ? t.sourceLocal : t.sourceMagpie;
      titleRow.append(srcBadge);

      if (acct.readError || acct.last) {
        const statusBadge = document.createElement("span");
        statusBadge.className = acct.readError ? "badge error" : "badge ok";
        statusBadge.textContent = acct.readError ? t.stale : t.lastServed;
        titleRow.append(statusBadge);
      }
      if (best.has(acct.id)) {
        const star = document.createElement("span");
        star.className = "best-star";
        star.textContent = "★";
        titleRow.append(star);
      }

      const meta = document.createElement("span");
      meta.className = "card-meta";
      const metaParts = [];
      if (state.aliases[acct.id] && maskedLabel) {
        const planTag = V.formatPlanLabel(effectivePlan);
        const cleanLabel = planTag
          ? maskedLabel.replace(new RegExp(`\\s*[·•-]\\s*${planTag}$`, "i"), "").trim()
          : maskedLabel;
        if (cleanLabel) metaParts.push(cleanLabel);
      }
      if (!state.aliases[acct.id] && !defaultTitle.toLowerCase().includes(provDisplay.toLowerCase())) {
        metaParts.push(provDisplay);
      }
      if (V.isValidResetTime(acct.until)) {
        metaParts.push(`${t.expires} ${new Date(acct.until).toLocaleDateString(state.lang, { month: "short", day: "numeric" })}`);
      }
      const updatedStr = V.formatUpdatedTime(acct.asOf || acct.readAt, state.lang);
      metaParts.push(updatedStr.replace(/^(上次更新|Updated)\s*/i, ""));
      meta.textContent = metaParts.join(" · ");
      const fullMeta = [maskedLabel, provDisplay, V.formatPlanLabel(effectivePlan), updatedStr].filter(Boolean).join(" · ");
      meta.title = fullMeta;
      titleRow.append(meta);

      left.append(titleRow);
      headLeft.append(left);

      const cActions = document.createElement("div");
      cActions.className = "card-head-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "icon-btn" + (state.editingIds.has(acct.id) ? " active" : "");
      editBtn.title = t.editItem;
      editBtn.setAttribute("aria-label", t.editItem);
      editBtn.innerHTML =
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L6.2 12l-3 .8.8-3 7.3-7.1z"/></svg>';
      editBtn.addEventListener("click", () => {
        if (state.editingIds.has(acct.id)) {
          state.editingIds.delete(acct.id);
        } else {
          state.editingIds.add(acct.id);
        }
        render();
      });

      const hideBtn = document.createElement("button");
      hideBtn.type = "button";
      hideBtn.className = "icon-btn";
      hideBtn.title = t.hideItem;
      hideBtn.setAttribute("aria-label", t.hideItem);
      hideBtn.innerHTML =
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5l11 11M6.4 6.5a2.2 2.2 0 0 0 3.1 3.1M4.3 4.8C2.8 5.8 1.9 7.2 1.5 8c1 2.2 3.5 4 6.5 4 1.1 0 2.1-.2 3-.6M7.1 4.1c.3-.1.6-.1.9-.1 3 0 5.5 1.8 6.5 4-.4.9-1.1 1.8-2 2.5"/></svg>';
      hideBtn.addEventListener("click", () => hideInstance(acct.id));

      if (acct.canRefresh) {
        const single = Accounts.button("↻", () => refreshAccount(acct, single), "icon-btn account-refresh");
        single.title = t.refresh;
        single.setAttribute("aria-label", `${t.refresh} ${defaultTitle}`);
        single.dataset.after = String(acct.refreshAfter || 0);
        single.disabled = pendingAccounts.has(acct.id);
        cActions.append(single);
      }
      cActions.append(editBtn, hideBtn);
      cHead.append(headLeft, cActions);
      card.append(cHead);

      if (state.editingIds.has(acct.id)) {
        const editor = document.createElement("div");
        editor.className = "card-editor";

        if (maskedLabel) {
          const acctRow = document.createElement("div");
          acctRow.className = "editor-row";
          const acctLbl = document.createElement("span");
          acctLbl.className = "editor-label";
          acctLbl.textContent = t.accountLabel;
          const acctVal = document.createElement("span");
          acctVal.className = "editor-static";
          acctVal.textContent = maskedLabel;
          acctRow.append(acctLbl, acctVal);
          editor.append(acctRow);
        }

        appendAliasEditorRow(editor, acct.id, state.aliases[acct.id] || "", defaultTitle, t);
        appendPlanEditorRow(editor, acct.id, effectivePlan, t);
        card.append(editor);
      }

      const groupsEl = document.createElement("div");
      groupsEl.className = "groups";

      const groupEl = document.createElement("section");
      groupEl.className = "group";

      const gHead = document.createElement("div");
      gHead.className = "group-head";
      const gTitle = document.createElement("h3");
      gTitle.className = "group-title";
      gTitle.textContent = provDisplay;
      gHead.append(gTitle);
      if (acct.balance) {
        const credits = /^([\d,]+(?:\.\d+)?)\s+credits?$/i.exec(acct.balance);
        const value = credits
          ? credits[1].replace(/^\d+/, (digits) => BigInt(digits).toLocaleString(state.lang))
          : acct.balance;
        usageLine(gHead, credits ? t.credits : t.balance, value);
      }
      if (acct.rawProvider === "codex" && acct.source === "magpie" && !acct.remotePrefix && acct.canRefresh) {
        const label = Number.isFinite(acct.resets?.count) ? `${t.resets} ${acct.resets.count} ›` : `${t.credits} ›`;
        const manage = Accounts.button(label, () => Accounts.manage(acct, state, postAccount, reloadAccount), "policy-link");
        manage.disabled = !acct.canManage;
        manage.title = acct.readError ? t.stale : (state.lang.startsWith("zh") ? "管理重置卡与积分" : "Manage resets and credits");
        gHead.append(manage);
      } else if (Number.isFinite(acct.resets?.count)) usageLine(gHead, t.resets, acct.resets.count);
      groupEl.append(gHead);

      const bucketsEl = document.createElement("div");
      bucketsEl.className = "buckets";

      for (const w of V.sortBuckets(acct.windows || [])) {
        const bEl = document.createElement("div");
        bEl.className = "bucket" + (w.disabled ? " disabled" : "");
        const row = document.createElement("div");
        row.className = "bucket-row";

        const labelWrap = document.createElement("span");
        labelWrap.className = "bucket-label";
        const tag = document.createElement("span");
        tag.className = "win-tag";
        tag.textContent = V.windowTag(w, state.lang);
        const lbl = document.createElement("span");
        lbl.textContent = V.bucketLabel(w, state.lang);
        labelWrap.append(tag, lbl);

        const values = document.createElement("span");
        values.className = "bucket-values";
        const tone = V.toneForFraction(w.remainingFraction, Boolean(w.disabled));
        const pctEl = document.createElement("span");
        pctEl.className = `pct ${tone}`;
        pctEl.textContent = V.formatPercent(w.remainingFraction);
        values.append(pctEl);

        if (!w.disabled && V.isValidResetTime(w.resetTime)) {
          const cd = V.formatCountdown(w.resetTime, nowMs);
          const resetEl = document.createElement("span");
          resetEl.className = "reset";
          resetEl.dataset.resetTime = w.resetTime;
          resetEl.textContent = cd === "0m" ? t.resetDue : t.resetsIn(cd);
          resetEl.title = w.resetTime;
          values.append(resetEl);
        } else if (!w.disabled && w.remainingFraction >= 1) {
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
        const widthPct = w.disabled
          ? 0
          : Math.max(0, Math.min(100, Math.round((Number(w.remainingFraction) || 0) * 100)));
        fill.style.width = `${widthPct}%`;
        bar.append(fill);

        bEl.append(row, bar);
        bucketsEl.append(bEl);
      }

      if (bucketsEl.childElementCount) groupEl.append(bucketsEl);
      groupsEl.append(groupEl);
      card.append(groupsEl);
      appendUsageDetails(card, acct, t);
      grid.append(card);
    }

    Accounts.addSearch(state, head, grid);
    sec.replaceChildren(head, grid);
    tickTimers();
  }

  function renderT3Panel() {
    const panel = $("t3Panel");
    if (!panel) return;
    if (!state.loaded || (!state.instances.length && !state.extraProviders.enabled && !state.t3Status?.wired)) {
      panel.hidden = true;
      return;
    }

    const t = V.text(state.lang);
    const st = state.t3Status;
    const wired = Boolean(st?.wired && st?.enabled);
    panel.hidden = false;

    const head = document.createElement("div");
    head.className = "t3-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "t3-title-wrap";
    const h = document.createElement("h3");
    h.className = "t3-title";
    h.textContent = t.t3BridgeTitle;
    const pill = document.createElement("span");
    pill.className = wired ? "badge ok" : "badge";
    pill.textContent = wired ? t.t3Wired : t.t3NotWired;
    titleWrap.append(h, pill);

    const modeSummaryLabel =
      state.t3.sidebarMode === "all-mark-active"
        ? t.t3ModeAll
        : state.t3.sidebarMode === "others-only"
          ? t.t3ModeOthers
          : t.t3ModePer;
    const sortSummaryLabel = (state.t3.sortBy || "by-window") === "by-model" ? t.t3SortModel : t.t3SortWindow;
    if (wired) {
      const modePill = document.createElement("span");
      modePill.className = "t3-summary-pill";
      modePill.textContent = `${modeSummaryLabel} · ${sortSummaryLabel}`;
      titleWrap.append(modePill);
    }

    const controls = document.createElement("div");
    controls.className = "t3-controls";

    const modeSeg = document.createElement("div");
    modeSeg.className = "seg";
    modeSeg.setAttribute("role", "tablist");
    for (const [mVal, mLabel] of [
      ["all-mark-active", t.t3ModeAll],
      ["others-only", t.t3ModeOthers],
      ["per-instance", t.t3ModePer],
    ]) {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(state.t3.sidebarMode === mVal));
      b.textContent = mLabel;
      b.addEventListener("click", () => saveT3Mode(mVal));
      modeSeg.append(b);
    }

    const sortSeg = document.createElement("div");
    sortSeg.className = "seg";
    sortSeg.setAttribute("role", "tablist");
    for (const [sVal, sLabel] of [
      ["by-window", t.t3SortWindow],
      ["by-model", t.t3SortModel],
    ]) {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String((state.t3.sortBy || "by-window") === sVal));
      b.textContent = sLabel;
      b.addEventListener("click", () => saveT3Sort(sVal));
      sortSeg.append(b);
    }

    const wireBtn = document.createElement("button");
    wireBtn.type = "button";
    wireBtn.className = wired ? "btn small" : "btn small primary";
    wireBtn.textContent = wired ? t.t3UnwireBtn : t.t3WireBtn;
    wireBtn.disabled = st?.settingsFound === false || state.t3Refreshing;
    wireBtn.addEventListener("click", () => (wired ? unwireT3() : wireT3()));

    if (wired) {
      const refresh = document.createElement("button");
      refresh.type = "button";
      refresh.className = "btn small primary";
      refresh.id = "refreshT3";
      refresh.textContent = state.t3Refreshing ? t.refreshing : t.t3Refresh;
      refresh.disabled = state.t3Refreshing;
      refresh.addEventListener("click", refreshT3);
      controls.append(refresh);
    } else {
      controls.append(modeSeg, sortSeg);
    }
    controls.append(wireBtn);
    head.append(titleWrap, controls);

    const hint = document.createElement("p");
    hint.className = "t3-hint";
    hint.setAttribute("role", "status");
    hint.textContent = wired && state.t3Feedback ? state.t3Feedback : t.t3Hint;

    const manual = document.createElement("details");
    manual.className = "t3-manual";
    const summary = document.createElement("summary");
    summary.textContent = t.t3ManualSummary;
    const grid = document.createElement("div");
    grid.className = "t3-manual-grid";
    manual.append(summary, grid);

    manual.addEventListener("toggle", async () => {
      if (!manual.open) return;
      const info = await loadT3ManualInfo();
      if (!info) return;
      grid.replaceChildren();
      const rows = [[t.t3UrlLabel, info.url, true]];
      const isZh = String(state.lang || "").toLowerCase().startsWith("zh");
      rows.push([
        t.t3KeyLabel,
        isZh
          ? "保存在 ~/.config/magpie/plugin-data/magpie-agy-usage/cache.json（推荐直接点上方同步按钮）"
          : "Stored in ~/.config/magpie/plugin-data/magpie-agy-usage/cache.json (use the Sync button above)",
        false,
      ]);
      for (const [lbl, val, copyable] of rows) {
        const row = document.createElement("div");
        row.className = "t3-kv";
        const span = document.createElement("span");
        span.textContent = `${lbl}:`;
        const code = document.createElement("code");
        code.textContent = val || "";
        if (!copyable) {
          row.append(span, code);
          grid.appendChild(row);
          continue;
        }
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn small";
        copyBtn.textContent = t.t3Copy;
        copyBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(val || "");
            copyBtn.textContent = t.t3Copied;
            setTimeout(() => {
              copyBtn.textContent = t.t3Copy;
            }, 1400);
          } catch {
            // clipboard unavailable
          }
        });
        row.append(span, code, copyBtn);
        grid.append(row);
      }
    });

    const accounts = visibleInstances().map(inst => ({
      id: inst.id, provider: "AGY", label: V.instanceTitle(inst, state.lang),
    }));
    if (state.extraProviders.enabled) accounts.push(...visibleExtraAccounts());
    const preview = Accounts.sidebarPreview(state, accounts,
      async () => {
        await flushGroupLabels();
        await settingsWrite;
        return apiFetch("t3/preview");
      }, saveExtraProviders);
    const modeDetails = wired ? document.createElement("details") : null;
    if (modeDetails) {
      modeDetails.className = "t3-manual";
      modeDetails.open = state.t3ModeOpen;
      const modeSummary = document.createElement("summary");
      modeSummary.textContent = t.t3SettingsSummary;
      const modeBody = document.createElement("div");
      modeBody.className = "t3-mode-row";
      modeBody.append(modeSeg, sortSeg);
      modeDetails.append(modeSummary, modeBody);
      modeDetails.addEventListener("toggle", () => {
        state.t3ModeOpen = modeDetails.open;
      });
    }

    const tailNodes = [head, ...(wired && state.t3Feedback ? [hint] : []), ...(modeDetails ? [modeDetails] : []), ...(preview ? [preview] : []), manual];
    panel.replaceChildren(...tailNodes);
  }

  async function loadCached(retries = 0, opts = {}) {
    try {
      const revision = settingsRevision;
      await settingsWrite.catch(() => {});
      const qs = opts.discoverExtra ? "?discoverExtra=1" : "";
      const res = await apiFetch(`usage${qs}`);
      if (settingsRevision !== revision) return false;
      state.instances = res.instances || [];
      if (VALID_AUTO_MINUTES.has(Number(res.autoRefreshMinutes))) {
        state.autoRefreshMinutes = Number(res.autoRefreshMinutes);
      }
      if (VALID_VIEW_MODES.has(res.viewMode)) {
        state.viewMode = res.viewMode;
      }
      if (typeof res.maskAccounts === "boolean") {
        state.maskAccounts = res.maskAccounts;
      }
      if (Array.isArray(res.hidden)) {
        state.hidden = res.hidden;
      }
      if (res.aliases && typeof res.aliases === "object") {
        state.aliases = { ...res.aliases };
      }
      if (res.plans && typeof res.plans === "object") {
        state.plans = { ...res.plans };
      }
      if (res.groupLabels && typeof res.groupLabels === "object" && !Object.keys(pendingLabels).length) {
        state.groupLabels = { ...res.groupLabels };
      }
      if (res.extraProviders && typeof res.extraProviders === "object") {
        state.extraProviders = {
          enabled: Boolean(res.extraProviders.enabled),
          codexSource: res.extraProviders.codexSource || "magpie",
          enabledProviders: Array.isArray(res.extraProviders.enabledProviders)
            ? [...res.extraProviders.enabledProviders]
            : [],
          forwardToOtherChats: Boolean(res.extraProviders.forwardToOtherChats),
          showCreditsInT3: res.extraProviders.showCreditsInT3 === true,
          accountSort: res.extraProviders.accountSort,
          accountTargets: res.extraProviders.accountTargets || {},
          agyTargets: res.extraProviders.agyTargets || [],
          ...Object.fromEntries(Accounts.settings.map(([key]) => [key, res.extraProviders[key] === true])),
          forwardTargets: Array.isArray(res.extraProviders.forwardTargets)
            ? [...res.extraProviders.forwardTargets]
            : [],
        };
      }
      resetAutoTimer();
      state.extraStatus = res.extraStatus || {};
      if (Array.isArray(res.extraAccounts)) {
        state.extraAccounts = res.extraAccounts;
      }
      if (res.t3 && typeof res.t3 === "object") {
        if (res.t3.sidebarMode) state.t3.sidebarMode = res.t3.sidebarMode;
        if (res.t3.sortBy) state.t3.sortBy = res.t3.sortBy;
        if (res.t3.instanceFilters && typeof res.t3.instanceFilters === "object") {
          state.t3.instanceFilters = { ...res.t3.instanceFilters };
        }
      }
      if (res.t3Status) {
        state.t3Status = res.t3Status;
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
      state.extraStatus = res.extraStatus || {};
      if (Array.isArray(res.extraAccounts)) {
        state.extraAccounts = res.extraAccounts;
      }
      state.error = null;
    } catch (err) {
      state.error = err.message;
      await loadCached(0);
      return;
    }
    render();
  }

  const pendingAccounts = new Set();
  function postAccount(body) {
    return apiFetch("account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function reloadAccount(syncT3) {
    await loadCached();
    if (syncT3 && state.t3Status?.wired) await refreshT3();
  }

  async function refreshAccount(acct, button) {
    if (pendingAccounts.has(acct.id)) return;
    pendingAccounts.add(acct.id);
    button.disabled = true;
    button.textContent = "…";
    try {
      await postAccount({ action: "refresh", id: acct.id, binding: acct.binding });
      await loadCached();
    } catch (error) {
      await loadCached();
      state.error = state.lang.startsWith("zh") ? "账号刷新失败，请核对 Magpie 里的账号状态。" : error.message;
    } finally {
      pendingAccounts.delete(acct.id);
      render();
    }
  }

  async function refreshAll(target = "all") {
    if (state.refreshingExtra) return;
    state.refreshingExtra = true;
    for (const inst of target === "all" ? visibleInstances() : []) {
      if (inst.exists && V.remainingCooldownSeconds(inst.nextAllowedAt) === 0) {
        inst.refreshing = true;
      }
    }
    tickTimers();
    try {
      const res = await apiFetch("refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instanceId: target }),
      });
      state.instances = res.instances || state.instances;
      state.extraStatus = res.extraStatus || {};
      if (Array.isArray(res.extraAccounts)) {
        state.extraAccounts = res.extraAccounts;
      }
      state.error = null;
    } catch (err) {
      state.error = err.message;
      await loadCached(0);
    } finally {
      state.refreshingExtra = false;
      render();
    }
  }

  function resetAutoTimer() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
    if (state.autoRefreshMinutes >= 5 || state.extraProviders.lowAlert || state.extraProviders.recoveryAlert) {
      // Backend handles scheduled agy CLI refreshes even when this tab is closed;
      // the UI simply polls cached snapshots every 30s while visible to stay in sync.
      autoTimer = setInterval(() => {
        if (document.hidden || state.settingsOpen || state.editingIds.size || document.querySelector("dialog[open], .sidebar-preview[open]")) return;
        loadCached(0);
      }, 30_000);
    }
  }

  async function saveAutoOption(minutes) {
    state.autoRefreshMinutes = VALID_AUTO_MINUTES.has(minutes) ? minutes : 0;
    resetAutoTimer();
    paintControls();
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

  async function saveViewMode(mode) {
    state.viewMode = VALID_VIEW_MODES.has(mode) ? mode : "cards";
    render();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ viewMode: state.viewMode }),
      });
    } catch {
      // best-effort persistence
    }
  }

  async function toggleMaskAccounts() {
    state.maskAccounts = !state.maskAccounts;
    render();
    try {
      await apiFetch("settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maskAccounts: state.maskAccounts }),
      });
    } catch {
      // best-effort persistence
    }
  }

  async function init() {
    applyBootTheme();

    $("maskToggle")?.addEventListener("click", toggleMaskAccounts);
    $("settingsToggle")?.addEventListener("click", async () => {
      state.settingsOpen = !state.settingsOpen;
      if (state.settingsOpen) renderSettingsPanel();
      else render();
      if (state.settingsOpen && state.extraAccounts.length === 0) {
        await loadCached(0, { discoverExtra: true });
      }
    });
    $("refreshAll").addEventListener("click", () => refreshAll());
    $("retryBtn").addEventListener("click", async () => {
      const ok = await loadCached(0);
      if (!ok && (await isServiceReachable())) {
        try {
          window.name = "";
        } catch {
          // ignore
        }
        location.reload();
      }
    });
    $("autoSelect").addEventListener("change", (e) => {
      const mins = Number(e.target.value);
      if (mins === state.autoRefreshMinutes) return;
      saveAutoOption(mins);
    });
    $("viewSeg").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const mode = btn.dataset.view;
      if (!mode || mode === state.viewMode) return;
      saveViewMode(mode);
    });

    applyI18n();
    paintControls();
    await loadCached(2);

    // Update cooldown & reset countdowns in-place once per second (no DOM rebuilds, no network calls)
    setInterval(tickTimers, 1000);
    setInterval(() => {
      if (document.hidden || !state.extraProviders.enabled || !state.extraProviders.expiryAlert) return;
      Accounts.alerts(state, visibleInstances(), visibleExtraAccounts());
    }, 60_000);
  }

  init();
})();
