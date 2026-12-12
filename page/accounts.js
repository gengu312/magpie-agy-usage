(() => {
  const V = globalThis.AgyQuotaView;
  const previous = new Map();
  const recovering = new Set();
  let search = '';
  let dismissed = '';
  const zh = (state) => state.lang.startsWith('zh');
  const settings = [
    ['showResetsInT3', 'T3 显示重置卡数量', 'Reset count in T3'],
    ['showAlertsInT3', 'T3 标记剩余 ≤20% 的窗口', 'Mark ≤20% left in T3'],
    ['showPace', '详情中估算消耗速度与预算', 'Estimate pace and budget in details'],
    ['highlightBest', '突出同厂商可用额度最多的账号', 'Highlight most available per provider'],
    ['expiryAlert', '提醒 24 小时内到期的重置卡', 'Flag resets expiring within 24h'],
    ['lowAlert', '页面提醒剩余 ≤20%', 'Show low quota alerts (≤20%)'],
    ['recoveryAlert', '页面提醒额度恢复', 'Show quota recovery alerts'],
  ];

  function element(tag, text, cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function button(label, handler, cls = 'btn small') {
    const node = element('button', label, cls);
    node.type = 'button';
    node.addEventListener('click', handler);
    return node;
  }

  function availability(acct) {
    if (acct.readError) return -1;
    const values = acct.windows.filter(w => !w.disabled && !w.credits).map(w => w.remainingFraction).filter(Number.isFinite);
    return values.length ? Math.min(...values) : -1;
  }

  function nextReset(acct) {
    const times = acct.windows.map(w => Date.parse(w.resetTime)).filter(time => time > Date.now());
    return Math.min(...times, Infinity);
  }

  function order(active, state, head, save) {
    const select = element('select', '', 'account-sort');
    const labels = zh(state) ? ['默认排序', '剩余额度优先', '最近重置优先'] : ['Default order', 'Most remaining', 'Next reset'];
    ['default', 'remaining', 'reset'].forEach((key, i) => select.add(new Option(labels[i], key)));
    select.value = state.extraProviders.accountSort || 'default';
    select.setAttribute('aria-label', zh(state) ? '账号排序' : 'Account order');
    select.onchange = () => save({ accountSort: select.value });
    head.append(select);
    if (select.value === 'remaining') active.sort((a, b) => availability(b) - availability(a));
    if (select.value === 'reset') active.sort((a, b) => nextReset(a) - nextReset(b));
    const best = new Set();
    if (state.extraProviders.highlightBest) {
      for (const acct of active) {
        const peers = active.filter(other => other.provider === acct.provider);
        if (peers.length > 1 && availability(acct) > 0 && peers.every(other => availability(other) <= availability(acct))) best.add(acct.id);
      }
    }
    return best;
  }

  function addSearch(state, head, grid) {
    if (grid.children.length < 3) {
      search = '';
      return;
    }
    const field = element('input', '', 'account-search editor-input');
    field.type = 'search';
    field.placeholder = zh(state) ? '搜索账号' : 'Search accounts';
    field.setAttribute('aria-label', field.placeholder);
    field.value = search;
    const empty = element('div', zh(state) ? '没有匹配的账号' : 'No matches', 'settings-hint');
    function filter() {
      search = field.value;
      const query = search.toLowerCase().trim();
      let matches = 0;
      for (const card of grid.querySelectorAll('.card')) {
        const name = card.querySelector('.card-head-main').textContent.toLowerCase();
        card.hidden = !name.includes(query);
        if (!card.hidden) matches++;
      }
      empty.hidden = matches > 0;
    }
    field.oninput = filter;
    head.insertBefore(field, head.querySelector('select'));
    grid.append(empty);
    filter();
  }

  function alerts(state, instances, active) {
    const ep = state.extraProviders;
    const messages = [];
    const seen = new Set();
    function observe(id, title, windows) {
      const quota = availability({ windows });
      if (quota < 0) return;
      seen.add(id);
      if (quota <= 0.2) {
        recovering.delete(id);
        if (ep.lowAlert) messages.push(`${title} · ${zh(state) ? '最低剩余' : 'Lowest remaining'} ${V.formatPercent(quota)}`);
      } else if (previous.get(id) <= 0.2) recovering.add(id);
      if (ep.recoveryAlert && recovering.has(id)) messages.push(`${title} · ${zh(state) ? '额度已恢复' : 'Quota recovered'}`);
      previous.set(id, quota);
    }
    for (const inst of instances) {
      if (!inst.error && inst.data) observe(inst.id, state.aliases[inst.id] || inst.label, inst.data.groups.flatMap(g => g.buckets));
    }
    for (const acct of active) {
      const title = state.aliases[acct.id] || V.maskAccountLabel(acct.label, state.maskAccounts);
      if (!acct.readError) observe(acct.id, title, acct.windows);
      const expiry = Date.parse(acct.resets?.until);
      if (ep.expiryAlert && expiry > Date.now() && expiry - Date.now() <= 86400000) {
        const date = new Date(expiry).toLocaleString(state.lang, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
        messages.push(`${title} · ${zh(state) ? '重置卡到期' : 'Reset expires'} ${date}${acct.readError ? (zh(state) ? ' (待核实)' : ' (stale)') : ''}`);
      }
    }
    for (const id of previous.keys()) if (!seen.has(id)) {
      previous.delete(id);
      recovering.delete(id);
    }
    const panel = document.getElementById('quotaAlerts');
    const signature = messages.join('\n');
    if (!signature) dismissed = '';
    panel.hidden = !messages.length || signature === dismissed;
    panel.replaceChildren(...messages.map(text => element('div', text)));
    if (messages.length) panel.append(button(zh(state) ? '知道了' : 'Dismiss', () => {
      dismissed = signature;
      recovering.clear();
      panel.hidden = true;
    }));
  }

  function manage(acct, state, post, reload) {
    const cn = zh(state);
    const dialog = element('dialog', '', 'quota-dialog');
    const title = element('h3', cn ? '重置卡与积分' : 'Resets & credits');
    const name = element('div', V.maskAccountLabel(acct.label, state.maskAccounts));
    const snapshot = acct.windows.map(w => `${w.name} ${V.formatPercent(w.remainingFraction)}`).join(' · ');
    const body = element('div', snapshot);
    for (const card of acct.resets?.each || []) {
      body.append(element('div', `${cn ? '重置卡到期' : 'Reset expires'} · ${new Date(card.until).toLocaleString(state.lang)}`));
    }
    body.append(element('div', cn ? '以上为缓存，正在核对账号…' : 'Cached values. Checking account…'));
    const close = button(cn ? '关闭' : 'Close', () => dialog.close());
    dialog.append(title, name, body, close);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    let busy = false;
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    const request = (action, fields) => post({ id: acct.id, binding: acct.binding, action, ...fields });
    const failure = cn ? '请先刷新并核对账号、卡片和策略。结果未知时请勿重复使用。' : 'Refresh and verify account, resets and policies before trying again.';
    async function inspect(message = '') {
      try {
        const data = await request('inspect');
        if (!dialog.open) return;
        const quota = data.windows.map(w => `${w.name} ${V.formatPercent(w.remainingFraction)}`).join(' · ');
        function confirmChange(action, fields, description) {
          const cancel = button(cn ? '返回' : 'Back', () => inspect());
          const confirm = button(cn ? '确认' : 'Confirm', async () => {
            if (busy) return;
            busy = close.disabled = true;
            body.textContent = cn ? '正在提交…' : 'Applying…';
            try {
              await request(action, { ticket: data.ticket, ...fields });
              body.textContent = cn ? '已提交，正在更新…' : 'Applied. Updating…';
              await reload(action === 'reset');
              if (action === 'reset') body.textContent = cn ? '已使用一张重置卡。' : 'One reset used.';
              else await inspect(cn ? '策略已更新' : 'Policy updated');
            } catch {
              body.textContent = failure;
            } finally {
              busy = close.disabled = false;
            }
          }, 'btn small primary');
          body.replaceChildren(element('strong', description), element('div', quota));
          if (action === 'reset') body.append(element('p', cn ? '将消耗一张卡并重置当前额度窗口。此操作无法撤销。' : 'Spend one reset and restart current windows. This cannot be undone.'));
          body.append(cancel, confirm);
        }
        body.replaceChildren(element('div', message || quota));
        for (const [i, card] of data.cards.entries()) {
          const expiry = card.until ? new Date(card.until).toLocaleString(state.lang) : (cn ? '长期有效' : 'No expiry');
          const label = `${cn ? '重置卡' : 'Reset'} ${i + 1} · ${expiry}`;
          const row = element('div', label, 'policy-row');
          row.append(button(cn ? '使用' : 'Use', () => confirmChange('reset', { card: i + 1 }, label)));
          body.append(row);
        }
        if (!data.cards.length) body.append(element('div', cn ? '当前没有可核实的重置卡' : 'No verified resets available'));
        for (const [action, label] of [['expiring', cn ? '临期自动使用' : 'Auto-use before expiry'], ['week', cn ? '周额度耗尽自动使用' : 'Auto-use on weekly limit'], ['credits', cn ? '积分策略' : 'Credit policy']]) {
          const row = element('label', label, 'policy-row');
          const select = element('select');
          const choices = action === 'credits' ? ['on', 'first', 'last', 'off'] : ['on', 'off'];
          const labels = { on: cn ? '开启' : 'On', off: cn ? '关闭' : 'Off', first: cn ? '优先使用' : 'First', last: cn ? '最后使用' : 'Last' };
          for (const value of choices) select.add(new Option(labels[value], value));
          const current = typeof data[action] === 'boolean' ? (data[action] ? 'on' : 'off') : data[action];
          if (!choices.includes(current)) select.add(new Option(cn ? '未知' : 'Unknown', ''));
          select.value = current || '';
          select.onchange = () => {
            if (select.value) confirmChange(action, { value: select.value }, `${label} → ${labels[select.value]}`);
          };
          row.append(select);
          body.append(row);
        }
      } catch {
        body.textContent = failure;
      }
    }
    inspect();
  }
  const previewState = { open: false, account: '', target: '' };
  function sidebarPreview(state, accounts, load, save) {
    const cn = zh(state);
    const details = element('details', '', 't3-manual sidebar-preview');
    const summary = element('summary', cn ? '侧栏预览与账号分配' : 'Sidebar preview & account routing');
    const body = element('div', '', 'preview-body');
    details.append(summary, body);
    details.open = previewState.open;
    details.ontoggle = async () => {
      if (!details.isConnected) return;
      previewState.open = details.open;
      if (!details.open) return;
      body.textContent = cn ? '正在读取…' : 'Loading…';
      let targets;
      try {
        ({ targets } = await load());
      } catch {
        body.textContent = cn ? '无法读取预览，请重新打开。' : 'Reopen to retry preview.';
        return;
      }
      if (!details.isConnected || !details.open) return;
      body.replaceChildren();
      const masked = state.maskAccounts;
      const targetName = target => masked
        ? `${target.provider || 'T3'} ${targets.indexOf(target) + 1}` : target.displayName;
      async function persist(patch) {
        const controls = body.querySelectorAll('button, select');
        for (const input of controls) input.disabled = true;
        try {
          await save(patch);
        } finally {
          for (const input of controls) input.disabled = false;
        }
      }
      const destinations = targets.filter(t => t.provider !== 'antigravity');
      if (destinations.length && accounts.some(a => a.provider === 'AGY')) {
        const { agyTargets } = state.extraProviders;
        const chips = element('div', '', 'filter-chips');
        for (const target of destinations) {
          const active = agyTargets.includes(target.id);
          const control = button(targetName(target), () => {
            const next = active ? agyTargets.filter(id => id !== target.id) : [...agyTargets, target.id];
            previewState.target = target.id;
            return persist({ agyTargets: next });
          }, 'filter-chip');
          control.setAttribute('aria-pressed', String(active));
          chips.append(control);
        }
        body.append(element('span', cn ? '将 AGY 额度透传到' : 'Forward AGY quotas to'), chips);
      }
      function selection(label, entries, key, update) {
        const row = element('label', label, 'settings-inline-row');
        const select = element('select', '', 'account-sort');
        entries.forEach(([id, name]) => select.add(new Option(name, id)));
        if (entries.some(([id]) => id === previewState[key])) select.value = previewState[key];
        select.onchange = () => {
          previewState[key] = select.value;
          update(select.value);
        };
        row.append(select);
        body.append(row);
        select.onchange();
      }
      if (accounts.length) {
        const choices = element('div', '', 'filter-chips');
        const names = accounts.map((a, i) => {
          if (masked) return [a.id, `${a.provider} ${i + 1}`];
          const name = state.aliases[a.id] || a.label || a.provider;
          return [a.id, name.toLowerCase().startsWith(a.provider.toLowerCase()) ? name : `${a.provider} · ${name}`];
        });
        selection(cn ? '账号' : 'Account', names, 'account', id => {
          const overrides = state.extraProviders.accountTargets;
          const selected = overrides[id];
          function chip(text, active, value) {
            const control = button(text, async () => {
              if (active && (value === undefined || selected?.length === 0)) return;
              const next = { ...overrides };
              if (value === undefined) delete next[id];
              else next[id] = value;
              await persist({ accountTargets: next });
            }, 'filter-chip');
            control.setAttribute('aria-pressed', String(active));
            choices.append(control);
          }
          choices.replaceChildren();
          chip(cn ? '跟随全局' : 'Use global rules', !selected, undefined);
          chip(cn ? '仅 Magpie' : 'Magpie only', selected?.length === 0, []);
          for (const target of targets) {
            const on = Boolean(selected?.includes(target.id));
            const next = on ? selected.filter(t => t !== target.id) : [...(selected || []), target.id];
            chip(targetName(target), on, next);
          }
          const missing = selected?.filter(id => !targets.some(t => t.id === id)) || [];
          for (const id of missing) {
            chip(`${masked ? '•••' : id} (${cn ? '未启用' : 'inactive'})`, true, selected.filter(t => t !== id));
          }
        });
        body.append(choices, element('span', cn ? '可多选。指定后只在所选实例显示，取代全局规则。' : 'Select one or more instances to override forwarding for this account.'));
      }
      if (!targets.length) {
        body.append(element('span', cn ? '未检测到启用的 T3 实例' : 'No enabled T3 instances'));
        return;
      }
      const rows = element('div', '', 'preview-rows');
      selection(cn ? '本插件输出' : 'Plugin output', targets.map(t => [t.id, `${targetName(t)} (${t.windows.length})`]), 'target', id => {
        const { windows } = targets.find(target => target.id === id);
        rows.replaceChildren();
        if (!windows.length) rows.textContent = cn ? '此实例没有额度行' : 'No quota rows for this instance';
        windows.forEach((w, i) => {
          const label = masked ? `${cn ? '额度' : 'Quota'} ${i + 1}` : w.label;
          const row = element('div', label, 'usage-line');
          row.append(element('strong', V.formatPercent((100 - w.usedPercent) / 100)));
          rows.append(row);
        });
      });
      body.append(rows);
    };
    return details;
  }

  globalThis.QuotaAccounts = { settings, order, alerts, manage, button, addSearch, sidebarPreview };
})();
