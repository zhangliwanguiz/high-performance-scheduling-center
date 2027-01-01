/* 代理调度中心 · 免费 AI 调用接口额度（free-quota）
 * 独立页面模块：window.FQ.mount(view) / window.FQ.unmount()
 * 依赖 app.js 的全局辅助函数：api / toast / copyText / openModal / closeModal / esc / fmtNum / fmtCompact
 * 说明：所有来自外部数据源的文本在写入 DOM 前都经过 esc()，外链经过 safeUrl() 只允许 http/https。
 */
(function () {
  'use strict';

  const STATUS_LABEL = { new: '待领取', claimed: '已领取', used_up: '已用完', ignored: '已忽略' };
  const STATUS_OPTS = [['new', '待领取'], ['claimed', '已领取'], ['used_up', '已用完'], ['ignored', '已忽略']];
  const TYPE_LABEL = {
    permanent: '永久免费', daily: '每日重置', monthly: '每月重置',
    one_time: '新用户一次性', limited: '限时免费', other: '其他免费',
  };
  const TYPE_CLASS = { permanent: 'perm', daily: 'daily', monthly: 'monthly', one_time: 'one_time', limited: 'limited', other: 'other' };
  const INTERVAL_LABELS = { 1: '每 1 小时', 3: '每 3 小时', 6: '每 6 小时', 12: '每 12 小时', 24: '每 24 小时' };
  const SOURCE_SHORT = { limzero: '凌零集清单', nightly: '夜间实测', openrouter: 'OpenRouter' };
  const AVATAR_GRADIENTS = [
    'linear-gradient(135deg, #2563eb, #60a5fa)',
    'linear-gradient(135deg, #0d7d86, #38bdf8)',
    'linear-gradient(135deg, #5b46c2, #a78bfa)',
    'linear-gradient(135deg, #0f7a53, #34d399)',
    'linear-gradient(135deg, #a13b63, #fb7185)',
    'linear-gradient(135deg, #b45309, #fbbf24)',
  ];
  const EVENT_FILTERS = [
    { id: 'all', label: '全部' },
    { id: 'quota', label: '额度与收录' },
    { id: 'status', label: '实测状态' },
    { id: 'openrouter', label: '免费模型' },
    { id: 'system', label: '系统与数据源' },
  ];
  const EVENT_GROUPS = {
    added: 'quota', removed: 'quota', quota: 'quota', changed: 'quota',
    status: 'status',
    or_added: 'openrouter', or_removed: 'openrouter',
    system: 'system', source_ok: 'system', source_fail: 'system',
  };

  const ICON = {
    radar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7a5 5 0 1 0 5 5"/><path d="M12 12 19 5"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v12H8l-4 4V4Z"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.8 19h18.4L12 3Z"/><path d="M12 9v4.5M12 16.5h.01"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/></svg>',
    server: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h5M11 16.5h5"/></svg>',
    spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5v-9Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/></svg>',
  };

  const state = {
    view: null, root: null, data: null, loading: true, error: '', mounted: false,
    tab: 'quota', filters: defaultFilters(), radar: { q: '', cap: 'all' },
    eventFilter: 'all', eventsLimit: 50,
    refreshing: false, updatingSlug: '', pollTimer: null, clockTimer: null, ticking: false, clockSkew: 0,
  };

  function defaultFilters() {
    return { q: '', status: 'all', type: 'all', network: 'all', req: 'all', compat: 'all', sort: 'smart' };
  }

  /* ---------------- 基础工具 ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  function safeUrl(url, fallback) {
    if (!url) return fallback || '';
    try {
      const u = new URL(String(url), location.origin);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch (e) {}
    return fallback || '';
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtShortDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtRelTime(ts) {
    let sec = Number(ts || 0);
    if (!sec) return '';
    if (sec > 1e12) sec = sec / 1000;
    const diff = Math.max(0, Math.floor(Date.now() / 1000 - sec));
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    if (diff < 86400 * 30) return Math.floor(diff / 86400) + ' 天前';
    return fmtShortDate(new Date(sec * 1000).toISOString());
  }

  function fmtDuration(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    if (sec < 60) return sec + ' 秒';
    if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (h < 24) return h + ' 小时 ' + m + ' 分';
    return Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 小时';
  }

  function fmtCtx(n) {
    n = Number(n || 0);
    if (!n) return '—';
    if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'K';
    return String(n);
  }

  function fmtTtft(ms) {
    ms = Number(ms || 0);
    if (!ms) return '—';
    if (ms >= 1000) return (ms / 1000).toFixed(2).replace(/\.?0+$/, '') + 's';
    return Math.round(ms) + 'ms';
  }

  function nowServer() { return Date.now() / 1000 + state.clockSkew; }

  function liveKind(status) {
    if (status === 'Working') return 'live-ok';
    if (status === 'Partly') return 'live-part';
    if (status === 'Down') return 'live-down';
    return 'live-doc';
  }

  function avatarBg(id) {
    let h = 0;
    const s = String(id || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length];
  }

  function avatarLetter(name) {
    const s = String(name || '?').replace(/^[\s\u3000]+/, '');
    const ch = Array.from(s)[0] || '?';
    return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
  }

  function entryById(slug) {
    if (!state.data) return null;
    return (state.data.entries || []).find((e) => e.id === slug) || null;
  }

  function entryState(slug) {
    const map = (state.data && state.data.state && state.data.state.entries) || {};
    const row = map[slug];
    if (!row) return { status: 'new', note: '', updated_at: '' };
    return { status: STATUS_LABEL[row.status] ? row.status : 'new', note: row.note || '', updated_at: row.updated_at || '' };
  }

  function stateCounts(entries) {
    const c = { all: entries.length, new: 0, claimed: 0, used_up: 0, ignored: 0 };
    entries.forEach((e) => {
      const st = entryState(e.id).status;
      if (c[st] === undefined) c[st] = 0;
      c[st] += 1;
    });
    return c;
  }

  function scoreEntry(e) {
    let s = 0;
    const live = e.live;
    if (live) {
      if (live.status === 'Working') s += 28;
      else if (live.status === 'Partly') s += 12;
      else if (live.status === 'Down') s -= 18;
      else s += 2;
    }
    if (e.free_type_key === 'permanent') s += 18;
    else if (e.free_type_key === 'daily') s += 14;
    else if (e.free_type_key === 'monthly') s += 10;
    else if (e.free_type_key === 'one_time') s += 6;
    else if (e.free_type_key === 'limited') s += 3;
    if (e.direct) s += 8;
    if (!e.realname) s += 5;
    if (!e.credit_card) s += 4;
    if (e.openai) s += 4;
    if (e.integration) s += 10;
    const st = entryState(e.id).status;
    if (st === 'ignored' || st === 'used_up') s -= 30;
    else if (st === 'claimed') s -= 6;
    return s;
  }

  function filteredEntries() {
    const entries = (state.data && state.data.entries) || [];
    const f = state.filters;
    const needle = String(f.q || '').trim().toLowerCase();
    let list = entries.filter((e) => {
      const st = entryState(e.id).status;
      if (f.status !== 'all' && st !== f.status) return false;
      if (f.type !== 'all' && e.free_type_key !== f.type) return false;
      if (f.network === 'domestic' && !e.direct) return false;
      if (f.network === 'overseas' && e.direct) return false;
      if (f.req === 'no_realname' && e.realname) return false;
      if (f.req === 'no_card' && e.credit_card) return false;
      if (f.req === 'free_both' && (e.realname || e.credit_card)) return false;
      if (f.compat === 'openai' && !e.openai) return false;
      if (f.compat === 'integrated' && !e.integration) return false;
      if (needle) {
        const hay = [e.name, e.id, e.quota, e.free_type, e.access, (e.tags || []).join(' '),
          e.integration && e.integration.provider_name].join(' ').toLowerCase();
        if (hay.indexOf(needle) < 0) return false;
      }
      return true;
    });
    list = list.slice();
    if (f.sort === 'name') {
      list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN'));
    } else if (f.sort === 'permanent') {
      const rank = { permanent: 0, daily: 1, monthly: 2, one_time: 3, limited: 4, other: 5 };
      list.sort((a, b) => (rank[a.free_type_key] === undefined ? 9 : rank[a.free_type_key]) - (rank[b.free_type_key] === undefined ? 9 : rank[b.free_type_key]) || (a.order || 0) - (b.order || 0));
    } else if (f.sort === 'domestic') {
      list.sort((a, b) => (b.direct ? 1 : 0) - (a.direct ? 1 : 0) || scoreEntry(b) - scoreEntry(a) || (a.order || 0) - (b.order || 0));
    } else {
      list.sort((a, b) => scoreEntry(b) - scoreEntry(a) || (a.order || 0) - (b.order || 0));
    }
    return list;
  }

  function hasActiveFilters() {
    const f = state.filters;
    return !!(String(f.q || '').trim() || f.status !== 'all' || f.type !== 'all' || f.network !== 'all'
      || f.req !== 'all' || f.compat !== 'all' || f.sort !== 'smart');
  }

  function activeFilterCount() {
    const f = state.filters;
    let n = 0;
    if (String(f.q || '').trim()) n++;
    ['status', 'type', 'network', 'req', 'compat', 'sort'].forEach((k) => { if (f[k] !== 'all' && !(k === 'sort' && f[k] === 'smart')) n++; });
    return n;
  }

  function pickTags(e) {
    const seen = new Set();
    const out = [];
    const skip = [e.free_type, e.access].filter(Boolean);
    (e.tags || []).forEach((raw) => {
      const tag = String(raw || '').trim();
      if (!tag || seen.has(tag)) return;
      if (skip.indexOf(tag) >= 0) return;
      if (/直连|海外网络|国内可访问|海外可访问/.test(tag)) return;
      if (tag === TYPE_LABEL[e.free_type_key] || tag === e.free_type) return;
      seen.add(tag);
      out.push(tag);
    });
    return out;
  }

  function eventGroup(ev) { return EVENT_GROUPS[ev.type] || 'system'; }

  /* ---------------- 生命周期 ---------------- */
  async function mount(view) {
    stopTimers();
    state.view = view;
    state.root = null;
    state.data = null;
    state.loading = true;
    state.error = '';
    state.tab = 'quota';
    state.filters = defaultFilters();
    state.radar = { q: '', cap: 'all' };
    state.eventFilter = 'all';
    state.eventsLimit = 50;
    state.refreshing = false;
    state.updatingSlug = '';
    state.ticking = false;
    state.clockSkew = 0;
    state.mounted = true;
    view.innerHTML = '<div class="fq-root" id="fq-root"><div class="loading-block"><span class="spinner"></span>正在读取全网免费额度情报…</div></div>';
    state.root = view.querySelector('#fq-root');
    bindRoot(state.root);
    await loadData(false);
    if (!state.mounted) return;
    startTimers();
  }

  function unmount() {
    state.mounted = false;
    stopTimers();
    try {
      const mr = document.querySelector('#modal-root');
      if (mr && mr.querySelector('.fq-m-head') && typeof closeModal === 'function') closeModal();
    } catch (e) {}
    state.root = null;
    state.view = null;
    state.data = null;
    state.refreshing = false;
  }

  function startTimers() {
    stopTimers();
    state.clockTimer = setInterval(updateCountdown, 1000);
    state.pollTimer = setInterval(pollOnce, 25000);
  }

  function stopTimers() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    if (state.clockTimer) { clearInterval(state.clockTimer); state.clockTimer = null; }
  }

  async function loadData(silent) {
    try {
      const data = await api('/api/free-quota');
      if (!state.mounted) return false;
      applyData(data);
      state.loading = false;
      state.error = '';
      paintAll();
      return true;
    } catch (err) {
      if (!state.mounted) return false;
      state.loading = false;
      if (!state.data) {
        state.error = err && err.message ? err.message : '加载失败';
        paintError();
      } else if (!silent) {
        toast('刷新免费额度信息失败：' + (err && err.message ? err.message : '未知错误'), 'err');
      }
      return false;
    }
  }

  function applyData(data) {
    state.data = data || {};
    if (!state.data.settings) state.data.settings = { auto_refresh: true, interval_hours: 6 };
    if (!state.data.summary) state.data.summary = {};
    if (!Array.isArray(state.data.entries)) state.data.entries = [];
    if (!Array.isArray(state.data.events)) state.data.events = [];
    if (!state.data.openrouter) state.data.openrouter = { checked_at: '', total_models: 0, free_models: 0, models: [] };
    if (!Array.isArray(state.data.openrouter.models)) state.data.openrouter.models = [];
    if (!Array.isArray(state.data.my_providers)) state.data.my_providers = [];
    if (!Array.isArray(state.data.sources)) state.data.sources = [];
    const serverTs = Number(state.data.server_ts || 0);
    state.clockSkew = serverTs ? serverTs - Date.now() / 1000 : 0;
  }

  async function pollOnce() {
    if (!state.mounted || state.ticking || state.refreshing || state.updatingSlug) return;
    if (document.visibilityState !== 'visible') return;
    if (typeof S !== 'undefined' && S.page && S.page !== 'free-quota') return;
    const mr = document.querySelector('#modal-root');
    if (mr && mr.innerHTML) return;
    if (!state.data) return;
    state.ticking = true;
    try {
      const data = await api('/api/free-quota');
      // 请求期间若用户点了「立即刷新」/改了状态/打开了弹窗，丢弃这次轮询结果，避免覆盖进行中的状态
      if (!state.mounted || !state.data || state.refreshing || state.updatingSlug) return;
      const mrNow = document.querySelector('#modal-root');
      if (mrNow && mrNow.innerHTML) return;
      const prev = state.data;
      const seqChanged = Number(data.refresh_seq || 0) !== Number(prev.refresh_seq || 0);
      const refChanged = !!data.refreshing !== !!prev.refreshing;
      const revChanged = Number(data.revision || 0) !== Number(prev.revision || 0);
      const setChanged = JSON.stringify(data.settings || {}) !== JSON.stringify(prev.settings || {});
      if (seqChanged || refChanged || revChanged || setChanged) {
        applyData(data);
        paintAll();
        if (seqChanged) toast(data.refreshing ? '正在同步最新免费额度…' : '免费额度信息已自动更新', data.refreshing ? 'warn' : 'ok');
      } else {
        applyData(data);
        updateCountdown();
      }
    } catch (e) {
      // 静默轮询失败不打扰用户，下一次继续
    } finally {
      state.ticking = false;
    }
  }

  async function reload() {
    if (!state.root) return;
    state.loading = true;
    state.error = '';
    state.root.innerHTML = '<div class="loading-block"><span class="spinner"></span>正在读取全网免费额度情报…</div>';
    const ok = await loadData(false);
    if (ok && !state.clockTimer) startTimers();
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindRoot(root) {
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('input', onInput);
    root.addEventListener('keydown', onKeydown);
  }

  function onClick(e) {
    const t = e.target;
    if (!t || !t.closest) return;
    const tabBtn = t.closest('[data-tab]');
    if (tabBtn && state.root.contains(tabBtn)) {
      const tab = tabBtn.dataset.tab;
      if (tab && tab !== state.tab) { state.tab = tab; state.eventsLimit = 50; paintAll(); }
      return;
    }
    const statusSeg = t.closest('[data-status-seg]');
    if (statusSeg && state.root.contains(statusSeg)) {
      state.filters.status = statusSeg.dataset.statusSeg || 'all';
      syncQuotaControls();
      paintQuotaResults();
      return;
    }
    const evf = t.closest('[data-event-filter]');
    if (evf && state.root.contains(evf)) {
      state.eventFilter = evf.dataset.eventFilter || 'all';
      state.eventsLimit = 50;
      paintAll();
      return;
    }
    const actEl = t.closest('[data-act]');
    if (actEl && state.root.contains(actEl)) {
      const act = actEl.dataset.act;
      const slug = actEl.dataset.slug || '';
      if (act === 'refresh') { refreshNow(actEl); return; }
      if (act === 'retry') { reload(); return; }
      if (act === 'clear-filters') { resetFilters(); return; }
      if (act === 'search-clear') {
        state.filters.q = '';
        const inp = $('#fq-q', state.root);
        if (inp) { inp.value = ''; inp.focus(); }
        syncQuotaControls();
        paintQuotaResults();
        return;
      }
      if (act === 'radar-clear' || act === 'radar-reset') {
        state.radar.q = '';
        if (act === 'radar-reset') state.radar.cap = 'all';
        const inp = $('#fq-radar-q', state.root);
        if (inp) { inp.value = ''; if (act === 'radar-clear') inp.focus(); }
        const capSel = $('#fq-radar-cap', state.root);
        if (capSel) capSel.value = state.radar.cap;
        const cl = $('[data-act="radar-clear"]', state.root);
        if (cl) cl.hidden = true;
        paintRadarResults();
        return;
      }
      if (act === 'copy') {
        copyText(actEl.dataset.copy || '', actEl.dataset.copyMsg || '已复制');
        return;
      }
      if (act === 'detail' || act === 'guide') { openDetail(slug, act); return; }
      if (act === 'more-events') { state.eventsLimit += 50; paintEventsList(); return; }
      return;
    }
    const nameEl = t.closest('.fq-name[data-slug]');
    if (nameEl && state.root.contains(nameEl)) { openDetail(nameEl.dataset.slug, 'detail'); return; }
    const quotaEl = t.closest('.fq-quota[data-slug]');
    if (quotaEl && state.root.contains(quotaEl)) { openDetail(quotaEl.dataset.slug, 'detail'); return; }
  }

  function onChange(e) {
    const target = e.target;
    if (!target || !state.root || !state.root.contains(target)) return;
    if (target.matches('[data-entry-status]')) {
      const slug = target.dataset.slug || '';
      const val = target.value;
      const cur = entryState(slug).status;
      if (val === cur) return;
      if (state.updatingSlug) { target.value = cur; return; }
      updateEntry(slug, { status: val }, target);
      return;
    }
    if (target.id === 'fq-auto') {
      updateSettings({ auto_refresh: !!target.checked });
      return;
    }
    if (target.id === 'fq-interval') {
      const h = parseInt(target.value, 10);
      if (h && h !== Number((state.data.settings || {}).interval_hours)) updateSettings({ interval_hours: h });
      return;
    }
    const map = { 'fq-f-type': 'type', 'fq-f-network': 'network', 'fq-f-req': 'req', 'fq-f-compat': 'compat', 'fq-f-sort': 'sort' };
    if (map[target.id]) {
      state.filters[map[target.id]] = target.value;
      syncQuotaControls();
      paintQuotaResults();
      return;
    }
    if (target.id === 'fq-radar-cap') {
      state.radar.cap = target.value;
      paintRadarResults();
      return;
    }
  }

  function onInput(e) {
    const target = e.target;
    if (!target) return;
    if (target.id === 'fq-q') {
      state.filters.q = target.value;
      const cl = $('[data-act="search-clear"]', state.root);
      if (cl) cl.hidden = !target.value;
      const clear = $('#fq-clear', state.root);
      if (clear) clear.hidden = !hasActiveFilters();
      paintQuotaResults();
      return;
    }
    if (target.id === 'fq-radar-q') {
      state.radar.q = target.value;
      const cl = $('[data-act="radar-clear"]', state.root);
      if (cl) cl.hidden = !target.value;
      paintRadarResults();
      return;
    }
  }

  function onKeydown(e) {
    if (e.key !== 'Escape') return;
    const t = e.target;
    if (!t) return;
    if (t.id === 'fq-q' && t.value) {
      t.value = '';
      state.filters.q = '';
      syncQuotaControls();
      paintQuotaResults();
      e.stopPropagation();
    } else if (t.id === 'fq-radar-q' && t.value) {
      t.value = '';
      state.radar.q = '';
      const cl = $('[data-act="radar-clear"]', state.root);
      if (cl) cl.hidden = true;
      paintRadarResults();
      e.stopPropagation();
    }
  }

  /* ---------------- 数据操作 ---------------- */
  async function refreshNow(btn) {
    if (state.refreshing) return;
    state.refreshing = true;
    if (state.data) state.data.refreshing = true;
    if (btn) {
      btn.classList.add('loading');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner light"></span>同步中…';
    }
    const line = state.root && $('[data-fq-topline]', state.root);
    if (line) line.innerHTML = '<span class="fq-live-dot busy"></span><span>正在同步最新免费额度…</span>';
    updateCountdown();
    let res = null;
    let failedMsg = '';
    try {
      res = await api('/api/free-quota/refresh', { method: 'POST', body: {} });
      if (!state.mounted) return;
      if (res && res.view) applyData(res.view);
      if (res && res.ok) {
        const changes = Number(res.changes || 0);
        if (res.errors && res.errors.length) toast('同步完成，部分数据源失败：' + res.errors[0], 'warn');
        else toast(changes > 0 ? ('同步完成：发现 ' + changes + ' 项更新') : '同步完成：暂无新变化', 'ok');
      } else {
        toast((res && res.error) || '同步失败：所有数据源暂时不可用', 'err');
      }
    } catch (err) {
      if (!state.mounted) return;
      failedMsg = err && err.message ? err.message : '未知错误';
      toast('同步失败：' + failedMsg, 'err');
      try {
        const fresh = await api('/api/free-quota');
        if (state.mounted) applyData(fresh);
      } catch (e2) {}
    }
    state.refreshing = false;
    if (state.data) state.data.refreshing = false;
    if (state.mounted) paintAll();
  }

  async function updateEntry(slug, patch, sourceEl) {
    if (state.updatingSlug) return false;
    state.updatingSlug = slug;
    if (sourceEl) sourceEl.disabled = true;
    try {
      const body = Object.assign({ slug: slug }, patch);
      const data = await api('/api/free-quota/state', { method: 'PUT', body: body });
      if (!state.mounted) return false;
      applyData(data);
      state.updatingSlug = '';
      paintAll();
      if (patch.status) toast('已将「' + (entryById(slug) ? entryById(slug).name : slug) + '」标记为：' + (STATUS_LABEL[patch.status] || patch.status), 'ok');
      else if (Object.prototype.hasOwnProperty.call(patch, 'note')) toast('备注已保存', 'ok');
      return true;
    } catch (err) {
      state.updatingSlug = '';
      toast('保存失败：' + (err && err.message ? err.message : '未知错误'), 'err');
      if (state.mounted) {
        if (sourceEl) sourceEl.disabled = false;
        paintAll();
      }
      return false;
    }
  }

  async function updateSettings(patch) {
    try {
      const data = await api('/api/free-quota/settings', { method: 'PUT', body: patch });
      if (!state.mounted) return;
      applyData(data);
      toast(patch.auto_refresh === false ? '已暂停自动刷新（后台服务不再定时同步）' : (patch.auto_refresh === true ? '已开启自动刷新' : '自动刷新间隔已更新'), 'ok');
      paintAll();
    } catch (err) {
      toast('设置保存失败：' + (err && err.message ? err.message : '未知错误'), 'err');
      if (state.mounted) {
        try {
          const fresh = await api('/api/free-quota');
          if (state.mounted) { applyData(fresh); paintAll(); }
        } catch (e2) { paintAll(); }
      }
    }
  }

  function resetFilters() {
    state.filters = defaultFilters();
    syncQuotaControls();
    paintQuotaResults();
  }

  function syncQuotaControls() {
    if (!state.root) return;
    const f = state.filters;
    $$('[data-status-seg]', state.root).forEach((b) => b.classList.toggle('active', b.dataset.statusSeg === f.status));
    const map = { 'fq-f-type': 'type', 'fq-f-network': 'network', 'fq-f-req': 'req', 'fq-f-compat': 'compat', 'fq-f-sort': 'sort' };
    Object.keys(map).forEach((id) => {
      const el = $('#' + id, state.root);
      if (el && el.value !== f[map[id]]) el.value = f[map[id]];
    });
    const qi = $('#fq-q', state.root);
    if (qi && qi.value !== f.q) qi.value = f.q;
    const cl = $('[data-act="search-clear"]', state.root);
    if (cl) cl.hidden = !f.q;
    const clear = $('#fq-clear', state.root);
    if (clear) clear.hidden = !hasActiveFilters();
  }

  /* ---------------- 焦点 / 滚动保持 ---------------- */
  function captureFocus() {
    const ae = document.activeElement;
    const scroll = window.scrollY || window.pageYOffset || 0;
    if (!ae || !state.root || !state.root.contains(ae) || !ae.id) return { scroll: scroll };
    let start = null, end = null;
    try {
      if (typeof ae.selectionStart === 'number') { start = ae.selectionStart; end = ae.selectionEnd; }
    } catch (e) {}
    return { id: ae.id, start: start, end: end, scroll: scroll };
  }

  function restoreFocus(f) {
    if (!f) return;
    if (typeof f.scroll === 'number') {
      try { window.scrollTo(0, f.scroll); } catch (e) {}
    }
    if (!f.id) return;
    const el = document.getElementById(f.id);
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
      if (f.start !== null && typeof el.setSelectionRange === 'function') el.setSelectionRange(f.start, f.end);
    } catch (e) {}
  }

  /* ---------------- 全局渲染入口 ---------------- */
  function paintAll() {
    if (!state.root || !state.data) return;
    const f = captureFocus();
    state.root.innerHTML = buildHtml();
    restoreFocus(f);
    updateCountdown();
  }

  function buildHtml() {
    return topHtml() + kpisHtml() + mineHtml() + tabsHtml() + tabBodyHtml();
  }

  function tabBodyHtml() {
    if (state.tab === 'radar') return radarTabHtml();
    if (state.tab === 'events') return eventsTabHtml();
    return quotaTabHtml();
  }

  function paintError() {
    if (!state.root) return;
    state.root.innerHTML = '<div class="empty-card"><h3>免费额度情报加载失败</h3><p>' + esc(state.error || '无法连接调度中心服务') + '</p><button class="btn primary" type="button" data-act="retry">重新加载</button></div>';
  }

  /* ---------------- 顶部状态 ---------------- */
  function countdownText() {
    const d = state.data;
    if (!d) return '';
    if (state.refreshing || d.refreshing) return '正在抓取三个数据源，请稍候…（不阻塞其他页面）';
    const settings = d.settings || {};
    if (!settings.auto_refresh) return '自动刷新已暂停 · 仍可随时点击「立即刷新」获取最新信息';
    const next = Number(d.next_refresh_ts || 0);
    if (!next) return '自动刷新已开启 · 正在计算下次同步时间…';
    const left = Math.max(0, next - nowServer());
    const val = left <= 0.5 ? '即将自动同步…' : (fmtDuration(left) + ' 后');
    const gen = d.generated_at ? ('上次成功 ' + fmtDateTime(d.generated_at)) : '尚未成功同步';
    return '下次自动刷新：<b data-fq-countdown-val>' + esc(val) + '</b> · 间隔每 ' + esc(String(settings.interval_hours || 6)) + ' 小时 · ' + esc(gen);
  }

  function updateCountdown() {
    if (!state.root || !state.data) return;
    const el = $('[data-fq-countdown]', state.root);
    if (el) el.innerHTML = countdownText();
  }

  function topHtml() {
    const d = state.data;
    const settings = d.settings || {};
    const sources = d.sources || [];
    const failed = sources.filter((s) => s.ok === false);
    const anyOk = sources.some((s) => s.ok === true);
    const okCount = sources.filter((s) => s.ok === true).length;
    const dotCls = (state.refreshing || d.refreshing) ? 'busy' : (failed.length ? (anyOk ? 'warn' : 'err') : (okCount === sources.length && okCount > 0 ? 'ok' : 'idle'));
    let topline = '';
    if (state.refreshing || d.refreshing) topline = '正在同步最新免费额度…';
    else if (okCount === sources.length && okCount > 0) topline = '额度情报已同步 · 上次同步 ' + fmtDateTime(d.last_attempt_at || d.generated_at);
    else if (failed.length && !anyOk) topline = '数据源暂时不可用 · 上次尝试 ' + fmtDateTime(d.last_attempt_at);
    else if (failed.length) topline = '部分数据源同步失败 · 上次同步 ' + fmtDateTime(d.last_attempt_at);
    else topline = '尚未同步 · 首次启动会自动抓取';
    const intervals = (d.interval_choices && d.interval_choices.length ? d.interval_choices : [1, 3, 6, 12, 24]);
    const interval = Number(settings.interval_hours || 6);
    const options = intervals.slice();
    if (options.indexOf(interval) < 0) options.push(interval);
    options.sort((a, b) => a - b);

    const srcPills = sources.map((s) => {
      const dot = s.ok === true ? 'ok' : (s.ok === false ? 'err' : 'idle');
      const short = SOURCE_SHORT[s.id] || s.name || s.id;
      let tip = '';
      let cnt = '待同步';
      if (s.ok === true) {
        tip = (s.name || short) + ' · 同步成功 · ' + (s.count || 0) + ' 条 · ' + fmtDateTime(s.fetched_at);
        cnt = (s.count || 0) + ' 条';
      } else if (s.ok === false) {
        tip = (s.name || short) + ' · 同步失败：' + (s.error || '未知错误') + '（已保留上次成功缓存）';
        cnt = '失败';
      } else {
        tip = (s.name || short) + ' · 尚未同步';
      }
      return '<span class="fq-source-pill" data-ok="' + (s.ok === false ? 'false' : 'true') + '" title="' + esc(tip) + '">'
        + '<span class="fq-live-dot ' + dot + '"></span>' + esc(short)
        + '<span class="fq-src-cnt">' + esc(cnt) + '</span></span>';
    }).join('');
    const cadence = settings.auto_refresh ? ('当前每 ' + esc(String(interval)) + ' 小时自动更新') : '自动刷新已暂停';
    const srcRow = '<div class="fq-source-row"><span class="fq-source-label">数据源</span>' + srcPills
      + '<span class="fq-source-label" style="margin-left:2px">· ' + cadence + '，失败自动保留上次缓存</span></div>';
    let alertHtml = '';
    if (failed.length) {
      alertHtml = '<div class="fq-alert ' + (anyOk ? 'warn' : 'err') + '" style="flex-basis:100%;margin-top:0">' + ICON.alert
        + '<div><b>' + failed.length + ' 个数据源暂时同步失败</b>'
        + (anyOk ? '，其余来源正常，失败来源已保留上次成功缓存。' : '，已保留上次成功缓存。')
        + ' ' + failed.map((s) => esc((SOURCE_SHORT[s.id] || s.name || s.id) + '：' + (s.error || '未知错误'))).join('；')
        + '</div></div>';
    }

    return '<div class="fq-top card">'
      + '<div class="fq-top-main">'
      + '<div class="fq-pulse ' + ((state.refreshing || d.refreshing) ? 'busy' : '') + '">' + ICON.radar + '</div>'
      + '<div class="fq-top-text">'
      + '<div class="fq-top-line"><span class="fq-live-dot ' + dotCls + '"></span><span data-fq-topline>' + esc(topline) + '</span></div>'
      + '<div class="fq-top-sub" data-fq-countdown>' + countdownText() + '</div>'
      + '</div></div>'
      + '<div class="fq-top-ctrl">'
      + '<label class="fq-switch" title="后台服务按间隔自动抓取最新额度和免费模型；关闭浏览器页面也会继续运行"><input type="checkbox" id="fq-auto" ' + (settings.auto_refresh ? 'checked' : '') + '><span class="fq-switch-track"></span><span>自动刷新</span></label>'
      + '<select id="fq-interval" class="fq-select-sm" aria-label="自动刷新间隔">'
      + options.map((h) => '<option value="' + h + '" ' + (Number(settings.interval_hours) === h ? 'selected' : '') + '>' + esc(INTERVAL_LABELS[h] || ('每 ' + h + ' 小时')) + '</option>').join('')
      + '</select>'
      + '<span class="fq-ctrl-divider"></span>'
      + '<button class="btn primary fq-refresh-btn" type="button" data-act="refresh" ' + (d.refreshing ? 'disabled' : '') + '>'
      + (d.refreshing ? '<span class="spinner light"></span>同步中…' : '↻ 立即刷新') + '</button>'
      + '</div>'
      + srcRow + alertHtml
      + '</div>';
  }

  function kpisHtml() {
    const s = state.data.summary || {};
    const kpis = [
      { k: '已收录额度入口', v: s.total || 0, u: '个', sub: '永久 ' + (s.permanent || 0) + ' · 每日 ' + (s.daily || 0) + ' · 每月 ' + (s.monthly || 0), tone: 'blue' },
      { k: '国内可直连', v: s.domestic || 0, u: '/ ' + (s.total || 0), sub: '免实名 ' + (s.no_realname || 0) + ' · 免信用卡 ' + (s.no_card || 0), tone: 'teal' },
      { k: '夜间实测可用', v: s.live_available || 0, u: '个', sub: 'Working / Partly 实测状态', tone: 'green' },
      { k: 'OpenRouter 免费模型', v: s.openrouter_free_models || 0, u: '个', sub: '输入 / 输出价格均为 $0', tone: 'violet' },
      { k: 'OpenAI 兼容', v: s.openai || 0, u: '个', sub: '可直接填入 Base URL 调用', tone: '' },
      { k: '清单全部资源', v: s.limzero_total_resources || 0, u: '条', sub: '凌零集全部类型（含工具）', tone: 'amber' },
    ];
    return '<div class="fq-kpis">' + kpis.map((x) =>
      '<div class="fq-kpi ' + (x.tone || '') + '">'
      + '<div class="fq-kpi-k">' + esc(x.k) + '</div>'
      + '<div class="fq-kpi-v">' + esc(String(x.v)) + '<small>' + esc(x.u) + '</small></div>'
      + '<div class="fq-kpi-s" title="' + esc(x.sub) + '">' + esc(x.sub) + '</div>'
      + '</div>').join('') + '</div>';
  }

  function mineHtml() {
    const list = state.data.my_providers || [];
    let inner = '';
    if (!list.length) {
      inner = '<div class="fq-mine-empty">还没有配置本机服务商，接入后这里会显示你的实时 RPD / Token 额度余量。 <a class="link" href="#/providers">去配置服务商 →</a></div>';
    } else {
      inner = '<div class="fq-mine-list">' + list.map((p) => {
        const stateCls = p.status === 'ready' ? 'ok' : (p.status === 'cooling' ? 'warn' : 'off');
        let stateTxt = '';
        if (p.status === 'ready') stateTxt = '可用 ' + (p.ready || 0) + '/' + (p.enabled_models || 0) + ' 个模型';
        else if (p.status === 'cooling') stateTxt = '冷却中 ' + (p.cooling || 0) + ' 个';
        else if (p.enabled_models) stateTxt = '暂无可用模型';
        else stateTxt = '未启用模型';
        const limits = [];
        if (p.rpd_limited) {
          const ratio = p.rpd_limit ? p.rpd_remaining / p.rpd_limit : 0;
          const cls = p.rpd_remaining <= 0 ? 'empty' : (ratio <= 0.15 ? 'low' : '');
          limits.push('<span class="fq-limit-pill ' + cls + '">RPD 余 ' + fmtNum(p.rpd_remaining) + ' / ' + fmtNum(p.rpd_limit) + '</span>');
        } else {
          limits.push('<span class="fq-limit-pill unlim">RPD 不限</span>');
        }
        if (p.token_limited) {
          const ratio = p.token_quota ? p.token_remaining / p.token_quota : 0;
          const cls = p.token_remaining <= 0 ? 'empty' : (ratio <= 0.15 ? 'low' : '');
          limits.push('<span class="fq-limit-pill token ' + cls + '">Token 余 ' + fmtCompact(p.token_remaining) + ' / ' + fmtCompact(p.token_quota) + '</span>');
        }
        const meta = (p.enabled_models || 0) + '/' + (p.total_models || 0) + ' 个模型启用' + (p.has_key ? '' : ' · 未填写密钥');
        return '<div class="fq-prov" title="' + esc(p.name + ' · ' + stateTxt) + '">'
          + '<div class="fq-prov-top"><span class="fq-live-dot ' + (stateCls === 'ok' ? 'ok' : (stateCls === 'warn' ? 'warn' : 'idle')) + '"></span>'
          + '<span class="fq-prov-name">' + esc(p.name) + '</span>'
          + '<span class="fq-prov-state ' + stateCls + '">' + esc(stateTxt) + '</span></div>'
          + '<div class="fq-prov-meta">' + esc(meta) + '</div>'
          + '<div class="fq-prov-limit">' + limits.join('') + '</div>'
          + '</div>';
      }).join('') + '</div>';
    }
    return '<div class="fq-mine card"><div class="fq-mine-head"><div class="fq-mine-title">' + ICON.server + ' 我的已接入渠道 <span class="fq-mini-tag">本机额度</span></div>'
      + '<a class="link" href="#/models">管理模型 →</a></div>' + inner + '</div>';
  }

  function tabsHtml() {
    const entries = state.data.entries || [];
    const orFree = Number((state.data.openrouter || {}).free_models || (state.data.openrouter || {}).models.length || 0);
    const evCount = (state.data.events || []).length;
    const tabs = [
      ['quota', '额度入口', entries.length],
      ['radar', '免费模型雷达', orFree],
      ['events', '更新动态', evCount],
    ];
    return '<div class="fq-tabs" role="tablist" aria-label="免费额度视图">' + tabs.map((t) =>
      '<button class="fq-tab ' + (state.tab === t[0] ? 'active' : '') + '" type="button" role="tab" aria-selected="' + (state.tab === t[0] ? 'true' : 'false') + '" data-tab="' + t[0] + '">'
      + esc(t[1]) + '<span class="fq-tab-count">' + fmtNum(t[2]) + '</span></button>').join('') + '</div>';
  }

  /* ---------------- 额度入口 ---------------- */
  function quotaTabHtml() {
    const entries = state.data.entries || [];
    const counts = stateCounts(entries);
    const f = state.filters;
    const list = filteredEntries();
    const statuses = [['all', '全部', counts.all], ['new', '待领取', counts.new], ['claimed', '已领取', counts.claimed], ['used_up', '已用完', counts.used_up], ['ignored', '已忽略', counts.ignored]];
    const segHtml = statuses.map((s) =>
      '<button type="button" data-status-seg="' + s[0] + '" class="' + (f.status === s[0] ? 'active' : '') + '" aria-pressed="' + (f.status === s[0] ? 'true' : 'false') + '">'
      + esc(s[1]) + '<span class="fq-seg-n">' + fmtNum(s[2]) + '</span></button>').join('');
    const typeOpts = ['<option value="all"' + (f.type === 'all' ? ' selected' : '') + '>全部类型</option>']
      .concat(Object.keys(TYPE_LABEL).map((k) => '<option value="' + k + '"' + (f.type === k ? ' selected' : '') + '>' + esc(TYPE_LABEL[k]) + '</option>')).join('');
    const netOpts = [['all', '全部网络'], ['domestic', '国内可直连'], ['overseas', '需海外网络']]
      .map((o) => '<option value="' + o[0] + '"' + (f.network === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('');
    const reqOpts = [['all', '全部门槛'], ['free_both', '免实名 + 免信用卡'], ['no_realname', '免实名'], ['no_card', '免信用卡']]
      .map((o) => '<option value="' + o[0] + '"' + (f.req === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('');
    const compOpts = [['all', '全部兼容性'], ['openai', 'OpenAI 兼容'], ['integrated', '只看已接入']]
      .map((o) => '<option value="' + o[0] + '"' + (f.compat === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('');
    const sortOpts = [['smart', '智能推荐'], ['permanent', '永久免费优先'], ['domestic', '国内直连优先'], ['name', '按名称排序']]
      .map((o) => '<option value="' + o[0] + '"' + (f.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('');

    return '<div class="fq-toolbar card">'
      + '<div class="fq-toolbar-row">'
      + '<div class="fq-search">' + ICON.search
      + '<input type="text" id="fq-q" value="' + esc(f.q) + '" placeholder="搜索名称、额度说明、标签…" autocomplete="off" spellcheck="false" aria-label="搜索免费额度">'
      + '<button class="fq-search-clear" type="button" data-act="search-clear" aria-label="清空搜索" ' + (f.q ? '' : 'hidden') + '>✕</button>'
      + '</div>'
      + '<span class="fq-count" id="fq-count">' + countText(list.length, entries.length) + '</span>'
      + '</div>'
      + '<div class="fq-toolbar-row">'
      + '<div class="fq-seg" role="group" aria-label="按领取状态筛选">' + segHtml + '</div>'
      + '<button class="fq-clear-filters" type="button" data-act="clear-filters" id="fq-clear" ' + (hasActiveFilters() ? '' : 'hidden') + '>清空筛选' + (activeFilterCount() > 1 ? '（' + activeFilterCount() + '）' : '') + '</button>'
      + '</div>'
      + '<div class="fq-toolbar-row">'
      + '<select id="fq-f-type" class="fq-filter-select" aria-label="按免费类型筛选">' + typeOpts + '</select>'
      + '<select id="fq-f-network" class="fq-filter-select" aria-label="按网络访问筛选">' + netOpts + '</select>'
      + '<select id="fq-f-req" class="fq-filter-select" aria-label="按领取门槛筛选">' + reqOpts + '</select>'
      + '<select id="fq-f-compat" class="fq-filter-select" aria-label="按兼容性筛选">' + compOpts + '</select>'
      + '<select id="fq-f-sort" class="fq-filter-select" aria-label="排序方式">' + sortOpts + '</select>'
      + '</div>'
      + '</div>'
      + '<div class="fq-grid" id="fq-grid">' + quotaCardsHtml(list, entries) + '</div>';
  }

  function countText(shown, total) {
    if (!total) return '共 <b>0</b> 个入口';
    if (shown === total && !hasActiveFilters()) return '共 <b>' + fmtNum(total) + '</b> 个免费额度入口';
    return '显示 <b>' + fmtNum(shown) + '</b> / ' + fmtNum(total) + ' 个入口';
  }

  function quotaCardsHtml(list, entries) {
    if (!entries.length) {
      return '<div class="fq-empty card" style="grid-column:1/-1"><div class="fq-empty-ico">' + ICON.empty + '</div>'
        + '<h3>暂未获取到额度清单</h3><p>可能是首次同步尚未完成，或来源站暂时不可用。点击「立即刷新」重试，页面也会在后台自动同步。</p>'
        + '<button class="btn primary" type="button" data-act="refresh">↻ 立即刷新</button></div>';
    }
    if (!list.length) {
      return '<div class="fq-empty card" style="grid-column:1/-1"><div class="fq-empty-ico">' + ICON.search + '</div>'
        + '<h3>没有符合条件的免费额度</h3><p>换个关键词或放宽筛选条件试试；已领取 / 已忽略的条目可以按状态单独查看。</p>'
        + '<button class="btn" type="button" data-act="clear-filters">清空全部筛选</button></div>';
    }
    return list.map(entryCardHtml).join('');
  }

  function entryCardHtml(e) {
    const st = entryState(e.id);
    const live = e.live;
    const integ = e.integration;
    const key = TYPE_CLASS[e.free_type_key] ? e.free_type_key : 'other';
    const claim = safeUrl(e.claim_url, safeUrl(e.detail_url, ''));
    const rules = safeUrl(e.rules_url, '');
    const badges = ['<span class="fq-badge ' + TYPE_CLASS[key] + '">' + esc(TYPE_LABEL[key] || e.free_type || '其他免费') + '</span>'];
    if (live) {
      const tip = (live.label || live.status) + ' · 应答 ' + (live.answering || 0) + '/' + (live.models || 0) + ' 个模型' + (live.checked_at_utc ? ' · 实测于 ' + live.checked_at_utc : '');
      badges.push('<span class="fq-badge ' + liveKind(live.status) + '" title="' + esc(tip) + '">' + esc(live.label || live.status || '已实测') + '</span>');
    }
    if (integ) badges.push('<span class="fq-badge integrated">✓ 已接入</span>');
    badges.push(e.direct ? '<span class="fq-badge dom">国内直连</span>' : '<span class="fq-badge over">需海外网络</span>');

    const reqs = '<span class="fq-req-item ' + (e.realname ? 'warn' : 'ok') + '">' + (e.realname ? '需实名' : '免实名') + '</span>'
      + '<span class="fq-req-item ' + (e.credit_card ? 'warn' : 'ok') + '">' + (e.credit_card ? '需信用卡' : '免信用卡') + '</span>'
      + '<span class="fq-req-item ' + (e.openai ? 'ok' : '') + '">' + (e.openai ? 'OpenAI 兼容' : '非 OpenAI 兼容') + '</span>';

    let subParts = [e.source_name ? '凌零集清单' : '免费额度'];
    if (live) {
      subParts.push('实测 ' + (live.answering || 0) + '/' + (live.models || 0) + ' 可用' + (live.fastest_ttft_ms ? ' · 最快 ' + fmtTtft(live.fastest_ttft_ms) : ''));
    } else {
      subParts.push(e.openai ? 'OpenAI 兼容' : '按官网规则领取');
    }
    const subline = subParts.map((x) => '<span>' + esc(x) + '</span>').join('<span class="fq-dot-sep">·</span>');

    const tags = pickTags(e);
    const tagsHtml = tags.length ? '<div class="fq-tags">'
      + tags.slice(0, 4).map((tag) => '<span class="fq-tag">' + esc(tag) + '</span>').join('')
      + (tags.length > 4 ? '<span class="fq-tag more">+' + (tags.length - 4) + '</span>' : '')
      + '</div>' : '';

    let integHtml = '';
    if (integ) {
      const cls = integ.status === 'ready' ? '' : (integ.status === 'cooling' ? 'warn' : 'off');
      const pieces = [];
      if (integ.has_key === false) {
        pieces.push('<b>已配置服务商</b> ' + esc(integ.provider_name) + '（尚未填写密钥）');
      } else {
        pieces.push('<b>已接入</b> ' + esc(integ.provider_name));
        pieces.push('可用 ' + (integ.ready || 0) + '/' + (integ.enabled_models || 0) + ' 个模型');
        pieces.push(integ.rpd_limited ? ('RPD 余 ' + fmtNum(integ.rpd_remaining)) : 'RPD 不限');
        if (integ.token_limited) pieces.push('Token 余 ' + fmtCompact(integ.token_remaining));
      }
      integHtml = '<div class="fq-integ ' + cls + '">' + ICON.check + '<span>' + pieces.join('<span class="fq-integ-sep">·</span>') + '</span></div>';
    }

    const actions = '<a class="btn primary sm" href="' + esc(claim) + '" target="_blank" rel="noopener noreferrer nofollow">去领取 ↗</a>'
      + '<button class="btn sm" type="button" data-act="detail" data-slug="' + esc(e.id) + '" title="查看完整额度说明与接入指引">指引</button>'
      + (rules && rules !== claim ? '<a class="btn ghost sm" href="' + esc(rules) + '" target="_blank" rel="noopener noreferrer nofollow" title="查看该平台的官方额度规则">规则 ↗</a>' : '');

    return '<article class="fq-card" data-free="' + esc(key) + '" data-state="' + esc(st.status) + '" data-slug="' + esc(e.id) + '">'
      + '<div class="fq-card-head">'
      + '<div class="fq-avatar" style="background:' + avatarBg(e.id) + '" aria-hidden="true">' + esc(avatarLetter(e.name)) + '</div>'
      + '<div class="fq-card-title">'
      + '<h3 class="fq-name" data-slug="' + esc(e.id) + '" title="点击查看详情">' + esc(e.name || e.id) + '</h3>'
      + '<div class="fq-name-sub">' + subline + '</div>'
      + '</div></div>'
      + '<div class="fq-badges">' + badges.join('') + '</div>'
      + '<div class="fq-req">' + reqs + '</div>'
      + '<div class="fq-quota" data-slug="' + esc(e.id) + '" title="' + esc(e.quota) + '">' + esc(e.quota) + '</div>'
      + tagsHtml + integHtml
      + '<div class="fq-card-foot">'
      + '<select class="fq-status-select" data-entry-status data-slug="' + esc(e.id) + '" data-state="' + esc(st.status) + '" aria-label="领取状态：' + esc(e.name) + '" title="更新我的领取状态（自动保存）">'
      + STATUS_OPTS.map((o) => '<option value="' + o[0] + '" ' + (st.status === o[0] ? 'selected' : '') + '>' + o[1] + '</option>').join('')
      + '</select>'
      + (st.note ? '<span class="fq-note-flag" title="备注：' + esc(st.note) + '">' + ICON.note + '<span>' + esc(st.note) + '</span></span>' : '')
      + '<div class="fq-card-actions">' + actions + '</div>'
      + '</div>'
      + '</article>';
  }

  function paintQuotaResults() {
    if (!state.root || !state.data) return;
    const entries = state.data.entries || [];
    const list = filteredEntries();
    const grid = $('#fq-grid', state.root);
    if (grid) grid.innerHTML = quotaCardsHtml(list, entries);
    const cnt = $('#fq-count', state.root);
    if (cnt) cnt.innerHTML = countText(list.length, entries.length);
    const clear = $('#fq-clear', state.root);
    if (clear) {
      clear.hidden = !hasActiveFilters();
      const n = activeFilterCount();
      clear.textContent = '清空筛选' + (n > 1 ? '（' + n + '）' : '');
    }
    const cl = $('[data-act="search-clear"]', state.root);
    if (cl) cl.hidden = !state.filters.q;
  }

  /* ---------------- OpenRouter 免费模型雷达 ---------------- */
  function radarFiltered() {
    const or = state.data.openrouter || {};
    const models = or.models || [];
    const q = String(state.radar.q || '').trim().toLowerCase();
    const cap = state.radar.cap || 'all';
    return models.filter((m) => {
      if (cap === 'tools' && !m.tools) return false;
      if (cap === 'reasoning' && !m.reasoning) return false;
      if (cap === 'vision' && !m.vision) return false;
      if (cap === 'audio' && !m.audio) return false;
      if (cap === 'long' && Number(m.context_length || 0) < 100000) return false;
      if (q) {
        const hay = [m.id, m.name, (m.input_modalities || []).join(' '), (m.output_modalities || []).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function radarTabHtml() {
    const or = state.data.openrouter || {};
    const models = or.models || [];
    const meta = state.data.meta || {};
    const keysUrl = safeUrl(meta.openrouter_keys_url, 'https://openrouter.ai/keys');
    const sourceUrl = safeUrl(meta.openrouter_source, 'https://openrouter.ai/models?max_price=0');
    const list = radarFiltered();
    const cap = state.radar.cap || 'all';
    const capOpts = [['all', '全部能力'], ['tools', '支持工具调用'], ['reasoning', '支持推理'], ['vision', '视觉理解'], ['audio', '音频'], ['long', '100K+ 长上下文']]
      .map((o) => '<option value="' + o[0] + '"' + (cap === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('');
    return '<div class="fq-or-head">'
      + '<div class="fq-or-info"><div class="fq-or-ico">' + ICON.spark + '</div>'
      + '<div><div class="fq-or-title">OpenRouter 实时免费模型雷达</div>'
      + '<div class="fq-or-sub">官方目录共 <b>' + fmtNum(or.total_models || 0) + '</b> 个模型，其中输入 / 输出价格均为 $0 的免费模型 <b>' + fmtNum(or.free_models || models.length) + '</b> 个'
      + (or.checked_at ? ' · 更新于 ' + esc(fmtDateTime(or.checked_at)) : ' · 等待首次同步') + '</div></div></div>'
      + '<div class="fq-or-actions"><a class="btn primary" href="' + esc(keysUrl) + '" target="_blank" rel="noopener noreferrer nofollow">领取 OpenRouter Key ↗</a>'
      + '<a class="btn" href="' + esc(sourceUrl) + '" target="_blank" rel="noopener noreferrer nofollow">官方免费模型页 ↗</a></div>'
      + '</div>'
      + '<div class="fq-toolbar card"><div class="fq-toolbar-row">'
      + '<div class="fq-search">' + ICON.search
      + '<input type="text" id="fq-radar-q" value="' + esc(state.radar.q) + '" placeholder="搜索免费模型 ID、名称或模态…" autocomplete="off" spellcheck="false" aria-label="搜索免费模型">'
      + '<button class="fq-search-clear" type="button" data-act="radar-clear" aria-label="清空搜索" ' + (state.radar.q ? '' : 'hidden') + '>✕</button>'
      + '</div>'
      + '<select id="fq-radar-cap" class="fq-filter-select" aria-label="按模型能力筛选">' + capOpts + '</select>'
      + '<span class="fq-count" id="fq-radar-count">' + radarCountText(list.length, models.length) + '</span>'
      + '</div></div>'
      + '<div class="fq-grid" id="fq-radar-grid">' + radarCardsHtml(list, models) + '</div>'
      + '<div class="fq-disclaimer">' + ICON.info + '<span>以上为 OpenRouter 官方 API 实时筛选出的 $0 价格模型，额度与限速可能随时调整；领取 Key 后请以 OpenRouter 官方页面为准。</span></div>';
  }

  function radarCountText(shown, total) {
    if (!total) return '共 <b>0</b> 个免费模型';
    if (shown === total && !String(state.radar.q || '').trim() && state.radar.cap === 'all') return '共 <b>' + fmtNum(total) + '</b> 个免费模型';
    return '显示 <b>' + fmtNum(shown) + '</b> / ' + fmtNum(total) + ' 个免费模型';
  }

  function radarCardsHtml(list, models) {
    if (!models.length) {
      return '<div class="fq-empty card" style="grid-column:1/-1"><div class="fq-empty-ico">' + ICON.spark + '</div>'
        + '<h3>暂未获取到 OpenRouter 免费模型</h3><p>可能是 OpenRouter 暂时下架了全部免费模型，或数据源正在同步；稍后会自动刷新。</p>'
        + '<button class="btn" type="button" data-act="refresh">↻ 立即刷新</button></div>';
    }
    if (!list.length) {
      return '<div class="fq-empty card" style="grid-column:1/-1"><div class="fq-empty-ico">' + ICON.search + '</div>'
        + '<h3>没有符合条件的免费模型</h3><p>试试更换关键词，或把能力筛选恢复为「全部能力」。</p>'
        + '<button class="btn" type="button" data-act="radar-reset">清空筛选</button></div>';
    }
    return list.map((m) => {
      const url = safeUrl(m.url, '');
      const chips = [];
      if (m.context_length) chips.push('<span class="fq-mchip ctx">' + esc(fmtCtx(m.context_length)) + ' 上下文</span>');
      if (m.tools) chips.push('<span class="fq-mchip tools">工具调用</span>');
      if (m.reasoning) chips.push('<span class="fq-mchip reason">推理</span>');
      if (m.vision) chips.push('<span class="fq-mchip vision">视觉</span>');
      if (m.audio) chips.push('<span class="fq-mchip audio">音频</span>');
      if (!m.tools && !m.reasoning && !m.vision && !m.audio) chips.push('<span class="fq-mchip">文本对话</span>');
      let footMeta = m.created_at ? ('上架 ' + fmtShortDate(m.created_at).slice(0, 5)) : '';
      if ((m.output_modalities || []).indexOf('audio') >= 0) footMeta += (footMeta ? ' · ' : '') + '音频输出';
      if ((m.input_modalities || []).indexOf('text') < 0 && (m.input_modalities || []).length) footMeta += (footMeta ? ' · ' : '') + '输入：' + m.input_modalities.join('/');
      return '<div class="fq-model-card">'
        + '<div class="fq-model-top"><div style="min-width:0">'
        + '<div class="fq-model-name">' + esc(m.name || m.id) + '</div>'
        + '<div class="fq-model-id">' + esc(m.id) + '</div>'
        + '</div><span class="fq-price0">$0 / $0</span></div>'
        + '<div class="fq-model-chips">' + chips.join('') + '</div>'
        + '<div class="fq-model-foot"><span class="fq-model-ctx">' + esc(footMeta || 'OpenRouter 免费模型') + '</span>'
        + '<div class="fq-model-acts">'
        + '<button class="btn sm" type="button" data-act="copy" data-copy="' + esc(m.id) + '" data-copy-msg="已复制模型 ID：' + esc(m.id) + '">复制 ID</button>'
        + (url ? '<a class="btn ghost sm" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer nofollow">查看 ↗</a>' : '')
        + '</div></div></div>';
    }).join('');
  }

  function paintRadarResults() {
    if (!state.root || !state.data) return;
    const models = (state.data.openrouter || {}).models || [];
    const list = radarFiltered();
    const grid = $('#fq-radar-grid', state.root);
    if (grid) grid.innerHTML = radarCardsHtml(list, models);
    const cnt = $('#fq-radar-count', state.root);
    if (cnt) cnt.innerHTML = radarCountText(list.length, models.length);
    const cl = $('[data-act="radar-clear"]', state.root);
    if (cl) cl.hidden = !state.radar.q;
  }

  /* ---------------- 更新动态 ---------------- */
  function eventsTabHtml() {
    const events = state.data.events || [];
    const counts = { all: events.length, quota: 0, status: 0, openrouter: 0, system: 0 };
    events.forEach((ev) => { const g = eventGroup(ev); counts[g] = (counts[g] || 0) + 1; });
    const filtered = events.filter((ev) => state.eventFilter === 'all' || eventGroup(ev) === state.eventFilter);
    const segHtml = EVENT_FILTERS.map((g) =>
      '<button type="button" data-event-filter="' + g.id + '" class="' + (state.eventFilter === g.id ? 'active' : '') + '">'
      + esc(g.label) + '<span class="fq-seg-n">' + fmtNum(counts[g.id] || 0) + '</span></button>').join('');
    return '<div class="fq-ev-toolbar card"><div class="fq-seg" role="group" aria-label="按动态类型筛选">' + segHtml + '</div>'
      + '<span class="fq-count">共 <b>' + fmtNum(filtered.length) + '</b> 条动态 · 保留最近 ' + fmtNum(events.length) + ' 条</span></div>'
      + '<div class="fq-timeline card" id="fq-events-list">' + eventsListHtml(filtered) + '</div>';
  }

  function eventsListHtml(filtered) {
    if (!filtered.length) {
      return '<div class="fq-empty" style="padding:34px 12px;box-shadow:none;background:transparent"><div class="fq-empty-ico">' + ICON.radar + '</div>'
        + '<h3>还没有这类更新动态</h3><p>首次同步后，新收录、额度说明变化、实测状态变化与 OpenRouter 免费模型增删都会记录在这里。</p></div>';
    }
    const shown = filtered.slice(0, state.eventsLimit);
    const rows = shown.map((ev) => {
      const entry = ev.entry_id ? entryById(ev.entry_id) : null;
      const src = safeUrl(ev.source_url, '');
      const actions = [];
      if (entry) actions.push('<button type="button" data-act="detail" data-slug="' + esc(ev.entry_id) + '">查看条目</button>');
      if (src) actions.push('<a href="' + esc(src) + '" target="_blank" rel="noopener noreferrer nofollow">查看来源 ↗</a>');
      const timeMeta = ev.ts ? fmtRelTime(ev.ts) : '';
      return '<div class="fq-ev ' + esc(ev.level || 'info') + '">'
        + '<span class="fq-ev-dot" aria-hidden="true"></span>'
        + '<div class="fq-ev-main"><div class="fq-ev-title">' + esc(ev.title || '更新') + '</div>'
        + (ev.detail ? '<div class="fq-ev-detail">' + esc(ev.detail) + '</div>' : '')
        + (actions.length ? '<div class="fq-ev-actions">' + actions.join('') + '</div>' : '')
        + '</div>'
        + '<div class="fq-ev-meta">' + esc(timeMeta) + (ev.time ? '<br>' + esc(fmtShortDate(ev.time)) : '') + '</div>'
        + '</div>';
    }).join('');
    const more = filtered.length > shown.length
      ? '<div class="fq-ev-more"><button class="btn" type="button" data-act="more-events">加载更多动态（还有 ' + (filtered.length - shown.length) + ' 条）</button></div>'
      : '';
    return rows + more;
  }

  function paintEventsList() {
    if (!state.root || !state.data) return;
    const events = state.data.events || [];
    const filtered = events.filter((ev) => state.eventFilter === 'all' || eventGroup(ev) === state.eventFilter);
    const box = $('#fq-events-list', state.root);
    if (box) box.innerHTML = eventsListHtml(filtered);
  }

  /* ---------------- 详情 / 接入指引弹窗 ---------------- */
  function openDetail(slug, mode) {
    const e = entryById(slug);
    if (!e) { toast('该条目已不在当前清单中', 'warn'); return; }
    const st = entryState(slug);
    const key = TYPE_CLASS[e.free_type_key] ? e.free_type_key : 'other';
    const live = e.live;
    const integ = e.integration;
    const claim = safeUrl(e.claim_url, safeUrl(e.detail_url, ''));
    const rules = safeUrl(e.rules_url, '');
    const detailUrl = safeUrl(e.detail_url, '');
    const baseUrl = safeUrl(e.base_url, '');
    const badges = ['<span class="fq-badge ' + TYPE_CLASS[key] + '">' + esc(TYPE_LABEL[key] || e.free_type || '其他免费') + '</span>'];
    if (live) badges.push('<span class="fq-badge ' + liveKind(live.status) + '">' + esc(live.label || live.status) + '</span>');
    if (integ) badges.push('<span class="fq-badge integrated">✓ 已接入本机</span>');
    badges.push(e.direct ? '<span class="fq-badge dom">国内直连</span>' : '<span class="fq-badge over">需海外网络</span>');

    const head = '<div class="fq-m-head"><div class="fq-avatar" style="background:' + avatarBg(e.id) + '">' + esc(avatarLetter(e.name)) + '</div>'
      + '<div style="min-width:0"><div class="fq-m-head-name">' + esc(e.name || e.id) + '</div>'
      + '<div class="fq-m-head-sub"><span>来源：' + esc(e.source_name || '凌零集 · 免费 AI 资源清单') + '</span><span>·</span><span>ID：' + esc(e.id) + '</span></div>'
      + '<div class="fq-badges" style="margin-top:7px">' + badges.join('') + '</div></div></div>';

    const quota = '<div class="fq-m-sec"><h4 class="fq-m-sec-title">额度说明（来源实时抓取）</h4>'
      + '<div class="fq-m-quota">' + esc(e.quota || '额度以官网实时说明为准') + '</div></div>';

    const infoItems = [
      { k: '领取门槛', v: (e.realname ? '需实名' : '免实名') + ' · ' + (e.credit_card ? '需信用卡' : '免信用卡') },
      { k: '接口兼容', v: e.openai ? 'OpenAI 兼容' : '非 OpenAI 兼容（按官网接入方式）' },
      { k: '网络访问', v: e.direct ? '国内可直连' : '需海外网络环境' },
      { k: '官方规则', html: rules ? '<a class="fq-m-link" href="' + esc(rules) + '" target="_blank" rel="noopener noreferrer nofollow">打开规则页 ↗</a>' : '见官网说明' },
    ];
    if (detailUrl) infoItems.push({ k: '来源详情', html: '<a class="fq-m-link" href="' + esc(detailUrl) + '" target="_blank" rel="noopener noreferrer nofollow">查看凌零集详情 ↗</a>' });
    if (integ && integ.has_key !== false) infoItems.push({ k: '本机状态', v: '已接入「' + (integ.provider_name || '') + '」 · 可用 ' + (integ.ready || 0) + '/' + (integ.enabled_models || 0) + ' 个模型' });
    const infoGrid = '<div class="fq-m-sec"><h4 class="fq-m-sec-title">领取条件与状态</h4><div class="fq-m-grid">'
      + infoItems.map((kv) => '<div class="fq-m-kv"><b>' + esc(kv.k) + '</b>' + (kv.html !== undefined ? kv.html : esc(kv.v)) + '</div>').join('')
      + '</div></div>';

    let liveHtml = '';
    if (live) {
      const lines = [];
      lines.push('实测状态：<b>' + esc(live.label || live.status || '—') + '</b> · 应答 ' + (live.answering || 0) + '/' + (live.models || 0) + ' 个模型');
      if (live.fastest_ttft_ms) lines.push('最快首字延迟：' + fmtTtft(live.fastest_ttft_ms));
      if (live.tools_tested) lines.push('工具调用：通过 ' + (live.tools_passed || 0) + '/' + live.tools_tested + ' 项');
      if (live.days_seen) lines.push('近 ' + live.days_seen + ' 天中 ' + (live.days_up || 0) + ' 天可用');
      const notes = (live.notes || []).length ? '<ul>' + live.notes.slice(0, 5).map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul>' : '';
      liveHtml = '<div class="fq-m-sec"><h4 class="fq-m-sec-title">夜间实测状态</h4><div class="fq-m-live">'
        + '<div class="fq-m-live-head">' + lines.map((x, i) => '<span>' + (i ? '· ' : '') + x + '</span>').join('') + '</div>'
        + (live.checked_at_utc ? '<div style="color:var(--muted);font-size:11.5px">实测时间：' + esc(live.checked_at_utc) + ' · 来源 klymentiev.com（CC BY 4.0）</div>' : '')
        + notes + '</div></div>';
    }

    const tags = pickTags(e);
    const tagsHtml = tags.length ? '<div class="fq-m-sec"><h4 class="fq-m-sec-title">标签</h4><div class="fq-m-tags">'
      + tags.map((t) => '<span class="fq-tag">' + esc(t) + '</span>').join('') + '</div></div>' : '';

    let guideHtml = '<div class="fq-m-sec" id="fq-modal-guide"><h4 class="fq-m-sec-title">接入指引</h4>';
    if (baseUrl) {
      guideHtml += '<div class="fq-m-code-row"><code class="fq-m-code" id="fq-modal-base">' + esc(baseUrl) + '</code>'
        + '<button class="btn" type="button" data-modal-copy="' + esc(baseUrl) + '" data-modal-msg="已复制 Base URL">复制 Base URL</button></div>'
        + '<ol class="fq-steps" style="margin-top:10px">'
        + '<li>点击下方「去官方领取 ↗」注册并领取该平台的 API Key（具体额度和门槛以官网实时规则为准）。</li>'
        + '<li>回到本系统「服务商」页新建或编辑服务商，Base URL 填 <code>' + esc(baseUrl) + '</code>，协议选择 OpenAI 兼容，粘贴 API Key。</li>'
        + '<li>在「模型路由」中添加该平台可用的模型 ID（以服务商控制台为准），保存后即可由调度中心统一调用。</li>'
        + '</ol>';
    } else {
      guideHtml += '<p class="fq-m-info-note" style="margin-top:0">该平台暂未内置可确认的 OpenAI 兼容 Base URL，请以官方规则页 / 控制台文档为准；确认兼容地址后可到「服务商」页手动添加。</p>'
        + '<ol class="fq-steps" style="margin-top:8px">'
        + '<li>点击下方「去官方领取 ↗」注册并领取 API Key，仔细核对免费额度范围、重置周期与限速。</li>'
        + '<li>若平台提供 OpenAI 兼容接口，可在本系统「服务商」页按官方文档填写 Base URL 与 API Key 接入调度。</li>'
        + '</ol>';
    }
    guideHtml += '</div>';

    const noteSafe = st.note || '';
    const myHtml = '<div class="fq-m-sec"><h4 class="fq-m-sec-title">我的使用记录（仅保存在本机）</h4>'
      + '<div class="fq-modal-status-row"><span style="font-size:12.5px;color:var(--sub)">领取状态</span>'
      + '<select id="fq-modal-status" data-state="' + esc(st.status) + '" aria-label="领取状态">'
      + STATUS_OPTS.map((o) => '<option value="' + o[0] + '" ' + (st.status === o[0] ? 'selected' : '') + '>' + o[1] + '</option>').join('')
      + '</select><span class="hint">修改后立即保存</span></div>'
      + '<textarea id="fq-modal-note" class="fq-note-area" maxlength="300" placeholder="例如：已注册，还剩 150 万 tokens；或记下领取账号、到期时间…" style="margin-top:9px">' + esc(noteSafe) + '</textarea>'
      + '<div class="fq-note-row"><span class="hint" id="fq-modal-count">' + Array.from(noteSafe).length + '/300 字</span>'
      + '<button class="btn" type="button" id="fq-modal-save-note">保存备注</button></div></div>';

    const disclaimer = '<div class="fq-m-info-note">提示：免费额度、门槛与限速均由各平台随时调整，本站为公开信息聚合，不保证实时完全准确；领取与使用前请以官方规则页为准，切勿在非官方页面提交密钥。</div>';

    const footer = '<span class="fq-m-foot-note">额度以官网为准 · 安全提示：只在官方站点领取</span>'
      + '<a class="btn primary" href="' + esc(claim) + '" target="_blank" rel="noopener noreferrer nofollow">去官方领取 ↗</a>'
      + (rules && rules !== claim ? '<a class="btn" href="' + esc(rules) + '" target="_blank" rel="noopener noreferrer nofollow">查看规则 ↗</a>' : '')
      + '<button class="btn" type="button" data-close>关闭</button>';

    const root = openModal({
      title: e.name || e.id,
      subtitle: (mode === 'guide' && baseUrl) ? '接入指引 · 复制 Base URL 后到「服务商」页接入' : '额度详情 · 来源：凌零集清单 + 夜间实测（如已覆盖）',
      size: 'wide',
      body: head + quota + infoGrid + liveHtml + tagsHtml + guideHtml + myHtml + disclaimer,
      footer: footer,
    });

    root.querySelectorAll('[data-modal-copy]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.dataset.modalCopy || '', btn.dataset.modalMsg || '已复制'));
    });
    const sel = root.querySelector('#fq-modal-status');
    if (sel) {
      sel.addEventListener('change', async () => {
        const next = sel.value;
        const prev = entryState(slug).status;
        if (next === prev) return;
        sel.disabled = true;
        try {
          const data = await api('/api/free-quota/state', { method: 'PUT', body: { slug: slug, status: next } });
          applyData(data);
          sel.dataset.state = next;
          sel.disabled = false;
          toast('状态已更新为：' + (STATUS_LABEL[next] || next), 'ok');
          if (state.mounted) paintAll();
        } catch (err) {
          sel.value = prev;
          sel.disabled = false;
          toast('保存失败：' + (err && err.message ? err.message : '未知错误'), 'err');
        }
      });
    }
    const noteEl = root.querySelector('#fq-modal-note');
    const countEl = root.querySelector('#fq-modal-count');
    const saveBtn = root.querySelector('#fq-modal-save-note');
    if (noteEl && countEl) {
      noteEl.addEventListener('input', () => { countEl.textContent = Array.from(noteEl.value).length + '/300 字'; });
    }
    if (noteEl && saveBtn) {
      saveBtn.addEventListener('click', async () => {
        const val = noteEl.value;
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
        try {
          const data = await api('/api/free-quota/state', { method: 'PUT', body: { slug: slug, note: val } });
          applyData(data);
          const saved = entryState(slug).note || '';
          noteEl.value = saved;
          if (countEl) countEl.textContent = Array.from(saved).length + '/300 字';
          saveBtn.disabled = false;
          saveBtn.textContent = '保存备注';
          toast('备注已保存', 'ok');
          if (state.mounted) paintAll();
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = '保存备注';
          toast('保存失败：' + (err && err.message ? err.message : '未知错误'), 'err');
        }
      });
    }
    if (mode === 'guide') {
      setTimeout(() => {
        const g = root.querySelector('#fq-modal-guide');
        if (g && typeof g.scrollIntoView === 'function') {
          try { g.scrollIntoView({ block: 'nearest' }); } catch (err) {}
        }
      }, 30);
    }
  }

  window.FQ = { mount: mount, unmount: unmount };
})();