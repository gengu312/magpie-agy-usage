// Pure formatting & presentation helpers for Antigravity Quota (no DOM dependencies).
(() => {
  const TEXT = {
    en: {
      title: "AGY Quota",
      subtitle: "Cached locally · official agy usage --json only",
      viewCards: "Cards",
      viewList: "List",
      dragHint: "Drag to reorder",
      editItem: "Customize",
      aliasLabel: "Display name",
      aliasPlaceholder: "Custom name (e.g. Main)",
      planLabel: "Plan",
      planPlaceholder: "Custom (e.g. Ultra / Pro)",
      accountLabel: "Account",
      maskAccounts: "Mask account names",
      unmaskAccounts: "Show full account names",
      t3OriginLabel: "T3 Code",
      t3OriginFmt: (name, id) => {
        const cleanName = String(name || "").trim();
        const cleanId = String(id || "").trim();
        if (!cleanName) return cleanId ? `T3: ${cleanId}` : "";
        if (!cleanId || cleanName === cleanId || cleanName.includes(`(${cleanId})`)) {
          return `T3: ${cleanName}`;
        }
        return `T3: ${cleanName} (${cleanId})`;
      },
      filterLabel: "Visible items",
      filterGemini: "Gemini",
      filterClaude: "Claude",
      filter5h: "5h",
      filter7d: "7d",
      doneBtn: "Done",
      clickCyclePlan: "Click to switch plan tier",
      dblClickRename: "Double-click to rename",
      autoRefreshPrefix: "Auto:",
      t3BridgeTitle: "T3 Code Sidebar Bridge",
      t3SettingsSummary: "Mode & ordering",
      t3Wired: "Connected to T3 Code",
      t3NotWired: "Not connected",
      t3ModeAll: "All (● active)",
      t3ModeOthers: "Others only",
      t3ModePer: "Active only",
      t3SortWindow: "5h → 7d",
      t3SortModel: "By model",
      t3WireBtn: "Connect to T3 Code",
      t3UnwireBtn: "Disconnect",
      t3Refresh: "Refresh T3",
      t3Received: "T3 requested the updated quota data.",
      t3Waiting: "Waiting for T3. Open Usage → Limits in T3 and select Refresh limits.",
      t3RefreshFailed: "T3 refresh failed.",
      t3Hint: "T3 periodically reads saved settings. Refresh T3 updates this source’s URL to request an immediate read.",
      t3ManualSummary: "Manual URL & Key",
      t3UrlLabel: "Endpoint",
      t3KeyLabel: "Key",
      t3Copy: "Copy",
      t3Copied: "Copied",
      hideItem: "Hide",
      showItem: "Show",
      hiddenLabel: "Hidden",
      allHidden: "All instances are hidden.",
      off: "Off",
      refreshAll: "Refresh all",
      refresh: "Refresh",
      refreshing: "Refreshing…",
      retry: "Retry",
      cooldownFmt: (s) => `Wait ${s}s`,
      defaultCliTitle: "Default CLI",
      sourceIsolatedT3: "Isolated T3",
      sourceIsolatedAcp: "Isolated ACP",
      sharedWith: (names) => `Shared with ${names}`,
      guideSummary: "Using multiple accounts? How to display them separately",
      guideBody:
        "These instances currently share the default sign-in (macOS Keychain). To separate them into independent cards, add AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 to each T3 Code / ACP instance's environment and sign in again.",
      statusOk: "Cached",
      showCreditsInT3: "Show remaining Codex credits in T3",
      lastServed: "Last used",
      stale: "Refresh failed",
      balance: "Balance",
      credits: "Credits left",
      resets: "Reset cards",
      resetsUsed: "Resets used",
      expires: "Expires",
      resetExpiry: "Reset expires",
      details: "Usage details",
      creditWindow: "Credit-backed windows",
      calls: "Requests",
      cacheRead: "Cached tokens",
      cost: "Estimated cost",
      trend: "Remaining quota · 7 days",
      noHistory: "No readings in the last 7 days",
      historyError: "History unavailable",
      autoReset: "Auto-reset",
      resetModes: { expiring: "Before expiry", week: "Weekly quota exhausted", both: "Before expiry or on weekly exhaustion" },
      statusIdle: "Not fetched",
      statusCooldown: "Cooldown",
      statusRefreshing: "Refreshing",
      statusError: "Error",
      statusMissing: "Missing dir",
      lastUpdated: "Updated",
      never: "Never fetched",
      nextRefreshIn: "Next refresh in",
      readyToRefresh: "Ready",
      win5h: "5h",
      winWeekly: "7d",
      winDaily: "1d",
      winMonthly: "30d",
      win5hLabel: "5-hour window",
      winWeeklyLabel: "7-day window",
      winDailyLabel: "Daily window",
      winMonthlyLabel: "Monthly window",
      disabled: "N/A",
      disabledWeeklyHit: "Weekly limit hit",
      resetsIn: (d) => `Resets in ${d}`,
      resetDue: "Resetting",
      unusedWindow: "Unused",
      noDataYet: "No cached quota yet. Click Refresh to query agy usage --json.",
      noInstances: "No Antigravity instances found.",
      serviceError: "Service unreachable",
      settingsBtn: "Display & forwarding settings",
      settingsNamesTitle: "Display names",
      settingsNamesHint: "Applies to cards & T3 sidebar (leave blank for default)",
      labelGemini: "Gemini",
      labelClaude: "Claude",
      labelCodex: "Codex",
      settingsExtraTitle: "Codex, Claude & other AI quotas",
      settingsExtraEnable: "Show & sync extra AI providers",
      codexSourceLabel: "Codex source",
      codexSourceMagpie: "Magpie",
      codexSourceLocal: "Local",
      codexSourceBoth: "Both",
      extraProvidersLabel: "Providers",
      extraNoneDetected: "No extra providers detected in Magpie or local Codex sessions.",
      forwardOtherChats: "Forward selected AI quotas to other T3 conversations (e.g. show Codex in Antigravity/Claude chats)",
      extraSectionTitle: "Other AI Quotas",
      sourceMagpie: "Magpie",
      sourceLocal: "Local",
    },
    zh: {
      title: "AGY 额度",
      subtitle: "本地缓存 · 仅通过官方 agy usage --json 查询",
      viewCards: "卡片",
      viewList: "列表",
      dragHint: "拖动调整顺序",
      editItem: "自定义条目",
      aliasLabel: "显示名称",
      aliasPlaceholder: "自定义简称（如：主力 / 备用）",
      planLabel: "订阅套餐",
      planPlaceholder: "自定义（如：Ultra / Pro）",
      accountLabel: "登录账号",
      maskAccounts: "隐藏/打码账号名",
      unmaskAccounts: "显示完整账号名",
      t3OriginLabel: "T3 原名",
      t3OriginFmt: (name, id) => {
        const cleanName = String(name || "").trim();
        const cleanId = String(id || "").trim();
        if (!cleanName) return cleanId ? `T3: ${cleanId}` : "";
        if (!cleanId || cleanName === cleanId || cleanName.includes(`(${cleanId})`)) {
          return `T3: ${cleanName}`;
        }
        return `T3: ${cleanName} (${cleanId})`;
      },
      filterLabel: "显示条目",
      filterGemini: "Gemini",
      filterClaude: "Claude",
      filter5h: "5h",
      filter7d: "7d",
      doneBtn: "完成",
      clickCyclePlan: "点击切换套餐等级",
      dblClickRename: "双击修改名称",
      autoRefreshPrefix: "自动:",
      t3BridgeTitle: "T3 Code 右侧栏同步",
      t3SettingsSummary: "显示模式与排序",
      t3Wired: "已接入 T3 Code",
      t3NotWired: "未接入",
      t3ModeAll: "同屏对齐（● 当前）",
      t3ModeOthers: "仅显示其他账号",
      t3ModePer: "仅当前实例",
      t3SortWindow: "先 5h 再 7d",
      t3SortModel: "按模型分组",
      t3WireBtn: "一键接入 T3 Code",
      t3UnwireBtn: "断开接入",
      t3Refresh: "刷新 T3",
      t3Received: "T3 已读取最新额度配置。",
      t3Waiting: "尚未收到 T3 的读取请求。可在 T3 的「用量 → 限额」中点击「刷新限额」。",
      t3RefreshFailed: "刷新 T3 失败。",
      t3Hint: "T3 会定期读取已保存的设置。点击「刷新 T3」会更新本插件接入地址的刷新参数，触发重新读取。",
      t3ManualSummary: "手动配置地址与密钥",
      t3UrlLabel: "接口地址",
      t3KeyLabel: "连接密钥",
      t3Copy: "复制",
      t3Copied: "已复制",
      hideItem: "隐藏",
      showItem: "显示",
      hiddenLabel: "已隐藏",
      allHidden: "所有实例均已隐藏，可在下方恢复显示。",
      off: "关闭",
      refreshAll: "全部刷新",
      refresh: "刷新",
      refreshing: "刷新中…",
      retry: "重试",
      cooldownFmt: (s) => `冷却 ${s}s`,
      defaultCliTitle: "本机默认 CLI",
      sourceIsolatedT3: "T3 独立实例",
      sourceIsolatedAcp: "ACP 独立实例",
      sharedWith: (names) => `共享配置 · ${names}`,
      guideSummary: "登录了多个账号？查看如何分开独立显示",
      guideBody:
        "这些实例当前共用默认登录态（macOS 钥匙串）。如需拆分为独立卡片分别显示，请在对应 T3 Code / ACP 实例的环境变量中添加 AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1，并在客户端内重新登录各实例即可。",
      statusOk: "已缓存",
      showCreditsInT3: "在 T3 侧栏显示 Codex 剩余积分",
      lastServed: "最近使用",
      stale: "刷新失败",
      balance: "余额",
      credits: "剩余积分",
      resets: "重置卡",
      resetsUsed: "已用重置卡",
      expires: "套餐到期",
      resetExpiry: "重置卡到期",
      details: "使用详情",
      creditWindow: "支持积分续用的窗口",
      calls: "请求次数",
      cacheRead: "缓存读取 Token",
      cost: "估算费用",
      trend: "剩余额度 · 近 7 天",
      noHistory: "近 7 天暂无记录",
      historyError: "暂时无法读取历史",
      autoReset: "自动重置",
      resetModes: { expiring: "重置卡到期前", week: "周额度用尽时", both: "重置卡到期前或周额度用尽时" },
      statusIdle: "未查询",
      statusCooldown: "冷却中",
      statusRefreshing: "刷新中",
      statusError: "异常",
      statusMissing: "目录缺失",
      lastUpdated: "上次更新",
      never: "尚未查询",
      nextRefreshIn: "下次可刷新",
      readyToRefresh: "可刷新",
      win5h: "5h",
      winWeekly: "7d",
      winDaily: "1d",
      winMonthly: "30d",
      win5hLabel: "5 小时窗口",
      winWeeklyLabel: "7 天窗口",
      winDailyLabel: "每日窗口",
      winMonthlyLabel: "月度窗口",
      disabled: "暂不适用",
      disabledWeeklyHit: "周额度已用尽",
      resetsIn: (d) => `${d} 后重置`,
      resetDue: "即将重置",
      unusedWindow: "未消耗",
      noDataYet: "暂无本地缓存，点击「刷新」调用 agy usage --json。",
      noInstances: "未发现 Antigravity 实例。",
      serviceError: "无法连接本地服务",
      settingsBtn: "显示与透传设置",
      settingsNamesTitle: "全局显示名称",
      settingsNamesHint: "统一控制卡片与 T3 侧栏名称（留空使用默认）",
      labelGemini: "Gemini",
      labelClaude: "Claude",
      labelCodex: "Codex",
      settingsExtraTitle: "Codex / Claude / 其他 AI 额度",
      settingsExtraEnable: "启用 Codex、Claude 及其他 AI 额度",
      codexSourceLabel: "Codex 来源",
      codexSourceMagpie: "Magpie",
      codexSourceLocal: "本机",
      codexSourceBoth: "两者",
      extraProvidersLabel: "显示厂商",
      extraNoneDetected: "未在 Magpie 或本机 Codex 会话中检测到其他 AI 额度。",
      forwardOtherChats: "透传到其他对话侧栏（如在 Antigravity / Claude 对话中同时显示 Codex 额度）",
      extraSectionTitle: "其他 AI 额度",
      sourceMagpie: "Magpie",
      sourceLocal: "本机",
    },
  };

  function text(lang) {
    return String(lang || "").toLowerCase().startsWith("zh") ? TEXT.zh : TEXT.en;
  }

  function instanceTitle(inst, lang) {
    if (typeof inst?.alias === "string" && inst.alias.trim()) {
      return inst.alias.trim();
    }
    const t = text(lang);
    if (inst?.id === "default") return t.defaultCliTitle;
    if (typeof inst?.t3DisplayName === "string" && inst.t3DisplayName.trim()) {
      return inst.t3DisplayName.trim();
    }
    return inst?.label || inst?.id || "Antigravity";
  }

  function t3OriginText(inst, lang) {
    if (inst?.source !== "t3") return "";
    const t = text(lang);
    const name =
      typeof inst?.t3DisplayName === "string" && inst.t3DisplayName.trim()
        ? inst.t3DisplayName.trim()
        : inst?.label || inst?.instanceId || "";
    return t.t3OriginFmt(name, inst?.instanceId || "");
  }

  function sortBuckets(buckets) {
    const order = { "5h": 0, weekly: 1 };
    return [...(Array.isArray(buckets) ? buckets : [])].sort((a, b) => {
      const oa = a?.window in order ? order[a.window] : 9;
      const ob = b?.window in order ? order[b.window] : 9;
      return oa - ob;
    });
  }

  function formatPercent(fraction) {
    if (fraction === null || fraction === undefined || Number.isNaN(Number(fraction))) {
      return "—";
    }
    const pct = Math.max(0, Math.min(100, Number(fraction) * 100));
    if (pct === 0 || pct === 100) return `${pct.toFixed(0)}%`;
    return `${pct.toFixed(1)}%`;
  }

  function toneForFraction(fraction, disabled) {
    if (disabled) return "disabled";
    if (fraction === null || fraction === undefined) return "good";
    const pct = Number(fraction) * 100;
    if (pct < 20) return "low";
    if (pct < 50) return "warn";
    return "good";
  }

  function isValidResetTime(isoTime) {
    if (!isoTime) return false;
    const target = Date.parse(isoTime);
    // Ignore Unix epoch 0 placeholders like "1970-01-01T00:00:00Z" returned for unused 100% windows
    return !Number.isNaN(target) && target > 86_400_000;
  }

  function formatCountdown(isoTime, nowMs = Date.now()) {
    if (!isValidResetTime(isoTime)) return "";
    const target = Date.parse(isoTime);
    const diffMs = target - nowMs;
    if (diffMs <= 0) return "0m";
    const totalMinutes = Math.floor(diffMs / 60_000);
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${Math.max(1, minutes)}m`;
  }

  function formatUpdatedTime(isoTime, lang) {
    const t = text(lang);
    if (!isoTime) return t.never;
    const d = new Date(isoTime);
    if (Number.isNaN(d.getTime())) return t.never;
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${t.lastUpdated} ${hh}:${mm}:${ss}`;
  }

  function usageError(inst, lang) {
    const zh = lang.startsWith("zh");
    let message = inst.error;
    if (/\b(?:EOF|ECONNRESET|ETIMEDOUT|ENOTFOUND)\b|connection reset|i\/o timeout|network is unreachable/i.test(inst.error)) {
      message = zh ? "AGY 网络连接中断，请稍后刷新。" : "AGY lost its network connection. Retry later.";
    } else if (/please sign in to view account usage/i.test(inst.error)) {
      message = zh ? "AGY 暂时无法验证登录，请稍后刷新。若仍失败，请检查该实例的登录状态。"
        : "AGY could not verify your sign-in. Retry later or check this instance’s sign-in status.";
    }
    if (!inst.data || !inst.lastFetchedAt) return message;
    const updated = formatUpdatedTime(inst.lastFetchedAt, lang);
    return zh ? `${message} 下方为缓存（${updated}）。` : `${message} Showing cached data (${updated}).`;
  }

  function remainingCooldownSeconds(nextAllowedAt, nowMs = Date.now()) {
    if (!nextAllowedAt) return 0;
    const target = Date.parse(nextAllowedAt);
    if (Number.isNaN(target)) return 0;
    const diff = target - nowMs;
    return diff > 0 ? Math.ceil(diff / 1000) : 0;
  }

  function bucketLabel(bucket, lang) {
    const t = text(lang);
    if (bucket.window === "5h") return t.win5hLabel;
    if (bucket.window === "weekly") return t.winWeeklyLabel;
    if (bucket.window === "daily") return t.winDailyLabel;
    if (bucket.window === "monthly") return t.winMonthlyLabel;
    return bucket.name || bucket.window || bucket.id || "Quota";
  }

  function windowTag(bucket, lang) {
    const t = text(lang);
    if (bucket.window === "5h") return t.win5h;
    if (bucket.window === "weekly") return t.winWeekly;
    if (bucket.window === "daily") return t.winDaily;
    if (bucket.window === "monthly") return t.winMonthly;
    return bucket.window || "Q";
  }

  const PLAN_TOKEN_RE = /^(?:free|plus|pro|max|team|teams|business|enterprise|ultra|starter|basic|personal|local codex)$/i;

  function maskAccount(raw, masked) {
    const str = String(raw || "").trim();
    if (!str || !masked) return str;
    const atIdx = str.indexOf("@");
    if (atIdx > 0) {
      const local = str.slice(0, atIdx);
      const domain = str.slice(atIdx + 1);
      const keep = local.length <= 2 ? 1 : 2;
      return `${local.slice(0, keep)}***@${domain}`;
    }
    if (str.length <= 3) return "***";
    return `${str.slice(0, 2)}***${str.slice(-1)}`;
  }

  function maskAccountLabel(label, masked) {
    const str = String(label || "").trim();
    if (!str || !masked) return str;
    return str
      .split(" · ")
      .map((part) => {
        const clean = part.trim();
        if (!clean || PLAN_TOKEN_RE.test(clean)) return clean;
        return maskAccount(clean, true);
      })
      .join(" · ");
  }

  function disabledLabel(bucket, group, lang) {
    const t = text(lang);
    const desc = String(bucket?.description || "").toLowerCase();
    const weeklyZero = Array.isArray(group?.buckets) &&
      group.buckets.some((b) => b?.window === "weekly" && !b?.disabled && Number(b?.remainingFraction) === 0);
    if (desc.includes("weekly limit") || weeklyZero) {
      return t.disabledWeeklyHit;
    }
    return t.disabled;
  }

  function stripGroupModelHint(desc) {
    if (!desc) return "";
    return desc.replace(/^Models within this group:\s*/i, "").trim();
  }

  function formatPlanLabel(raw) {
    const clean = String(raw || "").trim();
    if (!clean) return "";
    const low = clean.toLowerCase();
    if (low === "ultra" || low === "google ai ultra") return "Ultra";
    if (low === "pro" || low === "google ai pro") return "Pro";
    if (low === "plus" || low === "chatgpt plus") return "Plus";
    if (low === "free") return "Free";
    if (low === "team" || low === "teams") return "Team";
    if (low === "max") return "Max";
    if (low === "enterprise") return "Enterprise";
    if (low === "business") return "Business";
    if (low.length <= 16 && /^[a-z0-9 _-]+$/i.test(clean)) {
      return clean.replace(/\b[a-z]/g, (c) => c.toUpperCase());
    }
    return clean;
  }

  function planTone(raw) {
    const low = String(raw || "").trim().toLowerCase();
    if (!low) return "";
    if (low.includes("ultra")) return "ultra";
    if (low.includes("pro") || low === "max") return "pro";
    if (low.includes("plus") || low.includes("team")) return "plus";
    if (low.includes("free")) return "free";
    return "";
  }

  globalThis.AgyQuotaView = {
    text,
    instanceTitle,
    t3OriginText,
    sortBuckets,
    formatPercent,
    toneForFraction,
    isValidResetTime,
    formatCountdown,
    formatUpdatedTime,
    usageError,
    remainingCooldownSeconds,
    bucketLabel,
    windowTag,
    maskAccount,
    maskAccountLabel,
    disabledLabel,
    stripGroupModelHint,
    formatPlanLabel,
    planTone,
  };
})();
