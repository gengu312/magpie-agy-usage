(() => {
  const V = globalThis.AgyQuotaView;
  const VALID_AUTO_MINUTES = new Set([0, 5, 15, 30, 60]);
  const VALID_VIEW_MODES = new Set(["cards", "list"]);
  const $ = (id) => document.getElementById(id);

  const state = {
    lang: navigator.language || "en",
    autoRefreshMinutes: 0,
    viewMode: "cards",
    hidden: [],
    aliases: {},
    t3: {
      sidebarMode: "all-mark-active",
      sortBy: "by-window",
      instanceFilters: {},
    },
    t3Status: null,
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
    $("autoSeg")
      .querySelectorAll("button")
      .forEach((b) => {
        b.setAttribute("aria-selected", String(Number(b.dataset.minutes) === state.autoRefreshMinutes));
      });
    $("viewSeg")
      .querySelectorAll("button")
      .forEach((b) => {
        b.setAttribute("aria-selected", String(b.dataset.view === state.viewMode));
      });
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

  async function apiFetch(relPath, init = {}) {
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

  function computeStatusBadge(inst, cdSec, t) {
    if (!inst.exists) return { cls: "badge missing", text: t.statusMissing };
    if (inst.refreshing) return { cls: "badge refreshing", text: t.statusRefreshing };
    if (inst.error) return { cls: "badge error", text: t.statusError };
    if (cdSec > 0) return { cls: "badge cooldown", text: t.statusCooldown };
    if (inst.data) return { cls: "badge ok", text: t.statusOk };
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
    if (card && inst) {
      const titleEl = card.querySelector(".card-title");
      if (titleEl) {
        const txt = V.instanceTitle(inst, state.lang);
        titleEl.textContent = txt;
        titleEl.title = txt;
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
  function tickTimers() {
    const t = V.text(state.lang);
    const nowMs = Date.now();
    const visible = visibleInstances();

    const anyReady = visible.some(
      (inst) => inst.exists && !inst.refreshing && V.remainingCooldownSeconds(inst.nextAllowedAt, nowMs) === 0,
    );
    $("refreshAll").disabled = !anyReady;

    for (const inst of visible) {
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
    $("refreshAll").disabled = !anyReady;

    if (state.error) {
      $("notice").hidden = false;
      $("noticeText").textContent = `${t.serviceError}: ${state.error}`;
    } else {
      $("notice").hidden = true;
    }

    if (state.loaded && visible.length === 0 && !state.error) {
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

      const title = document.createElement("h2");
      title.className = "card-title";
      title.textContent = V.instanceTitle(inst, state.lang);
      title.title = title.textContent;

      const t3Origin = V.t3OriginText(inst, state.lang);
      let originEl = null;
      if (t3Origin) {
        originEl = document.createElement("div");
        originEl.className = "card-origin";
        originEl.textContent = t3Origin;
        originEl.title = t3Origin;
      }

      const badgesRow = document.createElement("div");
      badgesRow.className = "card-badges";

      if (inst.isolated) {
        const isoBadge = document.createElement("span");
        isoBadge.className = "badge";
        isoBadge.textContent = inst.source === "acp" ? t.sourceIsolatedAcp : t.sourceIsolatedT3;
        badgesRow.append(isoBadge);
      }

      if (Array.isArray(inst.sharedWith) && inst.sharedWith.length > 0) {
        const names = inst.sharedWith.map((s) => s.label).join(", ");
        const sharedBadge = document.createElement("span");
        sharedBadge.className = "badge shared";
        sharedBadge.textContent = t.sharedWith(names);
        badgesRow.append(sharedBadge);
      }

      const statusBadge = document.createElement("span");
      statusBadge.dataset.role = "status";
      const s = computeStatusBadge(inst, cdSec, t);
      statusBadge.className = s.cls;
      statusBadge.textContent = s.text;
      badgesRow.append(statusBadge);

      const meta = document.createElement("div");
      meta.className = "card-meta";
      meta.dataset.role = "meta";
      const updatedStr = V.formatUpdatedTime(inst.lastFetchedAt, state.lang);
      const cdStr = cdSec > 0 ? `${t.nextRefreshIn} ${cdSec}s` : t.readyToRefresh;
      meta.textContent = `${updatedStr} · ${cdStr}`;

      if (originEl) {
        left.append(title, originEl, badgesRow, meta);
      } else {
        left.append(title, badgesRow, meta);
      }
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

        if (t3Origin) {
          const originRow = document.createElement("div");
          originRow.className = "editor-row";
          const originLbl = document.createElement("span");
          originLbl.className = "editor-label";
          originLbl.textContent = t.t3OriginLabel;
          const originVal = document.createElement("span");
          originVal.className = "editor-static";
          originVal.textContent =
            inst.t3DisplayName && inst.instanceId && inst.t3DisplayName !== inst.instanceId
              ? `${inst.t3DisplayName} (${inst.instanceId})`
              : inst.t3DisplayName || inst.label || inst.instanceId;
          originRow.append(originLbl, originVal);
          editor.append(originRow);
        }

        const aliasRow = document.createElement("div");
        aliasRow.className = "editor-row";
        const aliasLbl = document.createElement("span");
        aliasLbl.className = "editor-label";
        aliasLbl.textContent = t.aliasLabel;
        const aliasInput = document.createElement("input");
        aliasInput.type = "text";
        aliasInput.className = "editor-input";
        aliasInput.maxLength = 48;
        aliasInput.placeholder = inst.t3DisplayName || t.aliasPlaceholder;
        aliasInput.value = inst.alias || state.aliases[inst.id] || "";
        aliasInput.addEventListener("input", () => saveAlias(inst.id, aliasInput.value));
        aliasInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            state.editingIds.delete(inst.id);
            render();
          }
        });
        aliasRow.append(aliasLbl, aliasInput);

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

        editor.append(aliasRow, filterRow);
        card.append(editor);
      }

      if (inst.error) {
        const errBox = document.createElement("div");
        errBox.className = "card-error";
        errBox.textContent = inst.error;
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
    if (hiddenList.length > 0) {
      hiddenBar.hidden = false;
      const label = document.createElement("span");
      label.textContent = `${t.hiddenLabel} (${hiddenList.length}):`;
      const chips = hiddenList.map((inst) => {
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
      });
      hiddenBar.replaceChildren(label, ...chips);
    } else {
      hiddenBar.hidden = true;
      hiddenBar.replaceChildren();
    }

    renderT3Panel();
  }

  function renderT3Panel() {
    const panel = $("t3Panel");
    if (!panel) return;
    if (!state.loaded || state.instances.length === 0) {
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
    wireBtn.disabled = st?.settingsFound === false;
    wireBtn.addEventListener("click", () => (wired ? unwireT3() : wireT3()));

    controls.append(modeSeg, sortSeg, wireBtn);
    head.append(titleWrap, controls);

    const hint = document.createElement("p");
    hint.className = "t3-hint";
    hint.textContent = t.t3Hint;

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

    panel.replaceChildren(head, hint, manual);
  }

  async function loadCached(retries = 0) {
    try {
      const res = await apiFetch("usage");
      state.instances = res.instances || [];
      if (VALID_AUTO_MINUTES.has(Number(res.autoRefreshMinutes))) {
        state.autoRefreshMinutes = Number(res.autoRefreshMinutes);
        resetAutoTimer();
      }
      if (VALID_VIEW_MODES.has(res.viewMode)) {
        state.viewMode = res.viewMode;
      }
      if (Array.isArray(res.hidden)) {
        state.hidden = res.hidden;
      }
      if (res.aliases && typeof res.aliases === "object") {
        state.aliases = { ...res.aliases };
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
      state.error = null;
    } catch (err) {
      state.error = err.message;
      await loadCached(0);
      return;
    }
    render();
  }

  async function refreshAll() {
    for (const inst of visibleInstances()) {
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
    if (state.autoRefreshMinutes >= 5) {
      // Backend handles scheduled agy CLI refreshes even when this tab is closed;
      // the UI simply polls cached snapshots every 30s while visible to stay in sync.
      autoTimer = setInterval(() => {
        if (document.hidden) return;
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

  async function init() {
    applyBootTheme();

    $("refreshAll").addEventListener("click", refreshAll);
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
    $("autoSeg").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const mins = Number(btn.dataset.minutes);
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
  }

  init();
})();
