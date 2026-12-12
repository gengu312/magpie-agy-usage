(() => {
  const HOUR = 3600000;
  const DAY = 24 * HOUR;
  const ranges = new Map();

  // A refill or a new window breaks the series even if the window name stayed the same.
  function sameRun(previous, next) {
    return previous.start === next.start && previous.resetsAt === next.resetsAt &&
      next.left <= previous.left && previous.at < next.at;
  }

  function estimate(points, quota, now) {
    const last = points.at(-1);
    if (!last?.start || !quota || quota.disabled || quota.credits) return null;
    const start = Date.parse(last.start);
    const reset = Date.parse(last.resetsAt);
    const at = Date.parse(last.at);
    if (!(start <= at && at <= now && now < reset) || reset !== Date.parse(quota.resetTime)) return null;
    if (now - at > Math.min(HOUR, (reset - start) / 10)) return null;
    if (!(Math.abs(last.left - quota.remainingFraction * 100) <= 0.5)) return null;

    const result = {
      elapsed: (now - start) / (reset - start) * 100,
      used: 100 - last.left,
      budget: last.left / Math.max(1, (reset - now) / DAY),
    };
    let firstIndex = points.length - 1;
    while (firstIndex > 0 && sameRun(points[firstIndex - 1], points[firstIndex])) firstIndex--;
    const first = points[firstIndex];
    const span = at - Date.parse(first.at);
    // Changes are sparse. Avoid extrapolating a single burst or a partial first minute.
    if (points.length - firstIndex < 3 || span < HOUR / 2 || first.left <= last.left || !last.left) {
      return result;
    }
    const rate = (first.left - last.left) / span;
    result.hourly = rate * HOUR;
    const exhaustion = at + last.left / rate;
    if (exhaustion > now) result.exhaustion = exhaustion < reset ? exhaustion : null;
    return result;
  }

  function drawChart(container, points, now, days) {
    const chart = document.createElement("canvas");
    chart.width = 640;
    chart.height = 68;
    chart.setAttribute("aria-hidden", "true");
    container.append(chart);
    const context = chart.getContext("2d");
    context.strokeStyle = getComputedStyle(chart).color;
    context.lineWidth = 3;
    context.lineJoin = "round";
    context.lineCap = "round";
    let previous;
    for (const point of points) {
      const x = chart.width * (1 - (now - Date.parse(point.at)) / (days * DAY));
      const y = 2 + 0.64 * (100 - point.left);
      if (!previous || !sameRun(previous, point)) context.moveTo(x, y);
      context.lineTo(x, y);
      previous = point;
    }
    context.stroke();
  }

  function showEstimate(container, data, options) {
    const { usageLine, lang } = options;
    const zh = lang.startsWith("zh");
    const pct = (value) => `${Number(value.toFixed(1))}%`;
    if (!data) {
      container.append(zh ? "暂无可用的当前周期数据" : "Current cycle unavailable");
      return;
    }
    usageLine(container, zh ? "已用额度 / 已过时间" : "Quota used / time elapsed",
      `${pct(data.used)} / ${pct(data.elapsed)}`);
    usageLine(container, zh ? "未来 24 小时均摊预算" : "Next 24h budget", pct(data.budget));
    if (data.used === 100) return;
    if (!data.hourly) {
      container.append(zh ? "当前周期样本不足，暂不预测" : "Insufficient data for a forecast");
      return;
    }
    const rate = data.hourly < 0.01 ? "<0.01" : Number(data.hourly.toFixed(2));
    usageLine(container, zh ? "本周期平均消耗" : "Average use this cycle", `${rate}${zh ? "% / 小时" : "% / h"}`);
    if (data.exhaustion === undefined) return;
    const eta = data.exhaustion === null
      ? (zh ? "可用至重置" : "Lasts until reset")
      : new Date(data.exhaustion).toLocaleString(lang, {
          month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
        });
    usageLine(container, zh ? "按均速预计耗尽" : "Estimated depletion", eta);
  }

  // The Magpie iframe can restrict both downloads and clipboard access.
  // Export only series numbers (in display order), timestamps and percentages.
  function toCsv(series) {
    const rows = ["series,at_utc,remaining_percent,start_utc,reset_utc"];
    series.forEach((points, index) => {
      for (const point of points) {
        rows.push([index + 1, point.at, point.left, point.start, point.resetsAt].join(","));
      }
    });
    return rows.join("\r\n");
  }

  function appendExport(content, series, zh) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn small";
    button.textContent = zh ? "复制 CSV" : "Copy CSV";
    button.title = zh ? "按展示顺序编号，不含账号" : "Series in display order, without account names";
    button.addEventListener("click", async () => {
      const csv = toCsv(series);
      try {
        await navigator.clipboard.writeText(csv);
        button.textContent = zh ? "已复制" : "Copied";
      } catch {
        const text = document.createElement("textarea");
        text.setAttribute("aria-label", zh ? "手动复制 CSV" : "Copy CSV manually");
        text.readOnly = true;
        text.value = csv;
        button.replaceWith(text);
        text.select();
      }
    });
    content.append(button);
  }

  function render(container, account, options) {
    const { lang, fetchHistory, usageLine, showPace, t } = options;
    const zh = lang.startsWith("zh");
    const head = document.createElement("div");
    head.className = "history-head";
    head.append(zh ? "剩余额度" : "Remaining quota");
    const controls = document.createElement("div");
    controls.className = "seg";
    head.append(controls);
    const body = document.createElement("div");
    body.setAttribute("aria-live", "polite");
    container.replaceChildren(head, body);

    async function load(days) {
      ranges.set(account.id, days);
      for (const button of controls.children) {
        button.setAttribute("aria-pressed", String(Number(button.value) === days));
      }
      const content = document.createElement("div");
      content.textContent = "…";
      body.replaceChildren(content);
      try {
        const { lines, autoReset } = await fetchHistory(days);
        if (!content.isConnected) return;
        const now = Date.now();
        content.replaceChildren();
        const series = [];
        for (const line of lines) {
          const points = line.points.filter(({ at }) => {
            const time = Date.parse(at);
            return time >= now - days * DAY && time <= now;
          });
          if (!points.length) continue;
          series.push(points);
          const first = points[0];
          const last = points.at(-1);
          usageLine(content, line.name, first === last ? `${last.left}%` : `${first.left}% → ${last.left}%`);
          if (points.length > 1) drawChart(content, points, now, days);
          if (showPace && !account.readError) {
            const matches = account.windows.filter((item) => item.name === line.name);
            if (matches.length === 1) showEstimate(content, estimate(points, matches[0], now), options);
          }
        }
        if (!content.childElementCount) content.textContent = zh ? `近 ${days} 天暂无记录` : `No readings in ${days} days`;
        if (t.resetModes[autoReset]) usageLine(content, t.autoReset, t.resetModes[autoReset]);
        if (series.length) appendExport(content, series, zh);
      } catch {
        content.textContent = t.historyError;
      }
    }

    for (const days of [7, 30]) {
      const button = document.createElement("button");
      button.type = "button";
      button.value = String(days);
      button.textContent = zh ? `${days} 天` : `${days}d`;
      button.addEventListener("click", () => load(days));
      controls.append(button);
    }
    load(ranges.get(account.id) || 7);
  }

  globalThis.AgyInsights = { render, estimate, toCsv };
})();
