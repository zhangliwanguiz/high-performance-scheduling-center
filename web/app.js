/* app.js — 代理调度中心（Core 版）
 * 与原版同款侧栏 SPA：概览 / 模型路由 / 调度策略 / 服务商 / 在线试聊 / 请求日志 / 全局设置 / 接入说明。
 * 去掉了 AI 工具箱与免费额度页。只依赖本机网关接口，无外部 CDN。
 */
'use strict';

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const I = {
  models: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>',
  tokens: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5.5" rx="8" ry="2.8"/><path d="M4 5.5v6c0 1.6 3.6 2.9 8 2.9s8-1.3 8-2.9v-6"/><path d="M4 11.5v6c0 1.6 3.6 2.9 8 2.9s8-1.3 8-2.9v-6"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
};

const MODEL_CATEGORIES = [
  { id: 1, alias: 'auto', name: '免费 / 日常模型', desc: '免费额度与日常够用的模型' },
  { id: 2, alias: 'autof', name: '付费主力模型', desc: '付费但稳定强力的模型' },
  { id: 3, alias: 'autom', name: '备用小模型', desc: '轻量便宜的小模型' },
];

const PROVIDER_PRESETS = [
  { key: 'openai', name: 'OpenAI 官方', type: 'openai', base_url: 'https://api.openai.com/v1', note: '官方 / OpenAI 兼容' },
  { key: 'deepseek', name: 'DeepSeek', type: 'openai', base_url: 'https://api.deepseek.com/v1', note: '深度求索官方' },
  { key: 'gemini', name: 'Google Gemini', type: 'gemini', base_url: 'https://generativelanguage.googleapis.com', note: '有免费额度，常需代理' },
  { key: 'anthropic', name: 'Anthropic', type: 'anthropic', base_url: 'https://api.anthropic.com', note: 'Claude 系列原生' },
  { key: 'siliconflow', name: '硅基流动', type: 'openai', base_url: 'https://api.siliconflow.cn/v1', note: '聚合平台，含免费模型' },
  { key: 'openrouter', name: 'OpenRouter', type: 'openai', base_url: 'https://openrouter.ai/api/v1', note: '海外聚合平台' },
  { key: 'tencent', name: '腾讯云', type: 'openai', base_url: 'https://api.hunyuan.cloud.tencent.com/v1', note: '混元 / 开源模型' },
  { key: 'ollama', name: 'Ollama 本地', type: 'openai', base_url: 'http://127.0.0.1:11434/v1', note: '本地模型，无需密钥' },
];

const S = {
  page: 'overview',
  config: null,
  stats: null,
  overview: null,
  health: null,
  mFilters: { search: '', provider: 'all', category: 'all', status: 'all' },
  strategyCat: 1,
  strategy: null,
  logFilter: 'all',
  logAuto: true,
  logs: [],
  pgModel: 'auto',
  pgBusy: false,
  pgController: null,
  modalOnClose: null,
  timers: {},
};

/* ---------------- 基础设施 ---------------- */
async function api(path, opts) {
  const o = Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {});
  if (o.body && typeof o.body !== 'string') o.body = JSON.stringify(o.body);
  const res = await fetch(path, o);
  let j = null;
  try { j = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || (j && j.error)) {
    const msg = j && j.error && j.error.message ? j.error.message : ('HTTP ' + res.status);
    throw new Error(msg);
  }
  return j;
}

function toast(msg, type) {
  const root = $('#toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast ' + (type || 'ok');
  el.innerHTML = '<span class="toast-dot"></span><span>' + esc(msg) + '</span>';
  root.appendChild(el);
  const ttl = type === 'err' ? 4600 : 3000;
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 240); }, ttl);
}

function openModal(opt) {
  closeModal();
  const root = $('#modal-root');
  root.innerHTML = '<div class="modal-backdrop" data-backdrop><div class="modal ' + (opt.size || '') + '" role="dialog" aria-modal="true">'
    + '<header class="modal-head"><div><h2>' + esc(opt.title) + '</h2>' + (opt.subtitle ? '<p>' + esc(opt.subtitle) + '</p>' : '') + '</div>'
    + '<button class="icon-btn" type="button" data-close aria-label="关闭">✕</button></header>'
    + '<div class="modal-body">' + opt.body + '</div>'
    + '<footer class="modal-foot">' + (opt.footer || '') + '</footer></div></div>';
  document.body.classList.add('modal-open');
  S.modalOnClose = null;
  const backdrop = root.querySelector('[data-backdrop]');
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  return root;
}

function closeModal() {
  const root = $('#modal-root');
  if (!root || !root.innerHTML) return;
  const cb = S.modalOnClose;
  S.modalOnClose = null;
  root.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (cb) cb();
}

function confirmDialog(opt) {
  return new Promise((resolve) => {
    const root = openModal({
      title: opt.title,
      size: 'slim',
      body: '<p class="confirm-text">' + esc(opt.message) + '</p>',
      footer: '<button class="btn" type="button" data-no>取消</button><button class="btn ' + (opt.danger ? 'danger-solid' : 'primary') + '" type="button" data-yes>' + esc(opt.confirmText || '确定') + '</button>',
    });
    let done = false;
    const finish = (v) => { if (done) return; done = true; S.modalOnClose = null; closeModal(); resolve(v); };
    S.modalOnClose = () => finish(false);
    root.querySelector('[data-no]').addEventListener('click', () => finish(false));
    root.querySelector('[data-yes]').addEventListener('click', () => finish(true));
  });
}

async function copyText(text, okMsg) {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    toast(okMsg || '已复制');
  } catch (e) { toast('复制失败：' + e.message, 'err'); }
}

/* ---------------- 格式化 ---------------- */
function fmtNum(n) {
  n = Number(n) || 0;
  if (n >= 1e8) return (n / 1e8).toFixed(2).replace(/\.?0+$/, '') + ' 亿';
  if (n >= 1e4) return (n / 1e4).toFixed(2).replace(/\.?0+$/, '') + ' 万';
  return String(n);
}
function fmtCompact(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n);
}
function fmtPrio(p) { return String(Math.round(Number(p) || 0)); }
function fmtLatency(ms) { const n = Number(ms) || 0; return n > 0 ? (n >= 1000 ? (n / 1000).toFixed(1) + 's' : n + 'ms') : '—'; }
function fmtWeight(w) { const n = Number(w) || 0; return Number.isInteger(n) ? String(n) : n.toFixed(1); }

function statusMeta(st) {
  const status = (st && st.status) || 'disabled';
  if (status === 'ready') return { label: '可用', cls: 'ok' };
  if (status === 'cooling') return { label: '冷却 ' + (st.cooldown_sec || st.cooling_sec || 0) + 's', cls: 'warn' };
  if (status === 'exhausted') return { label: '今日额度用尽', cls: 'err' };
  if (status === 'disabled') return { label: '已停用', cls: 'off' };
  if (status === 'nokey') return { label: '未配置密钥', cls: 'off' };
  if (status === 'provider_off') return { label: '服务商停用', cls: 'off' };
  return { label: status, cls: 'off' };
}
function codeBadge(code) {
  code = Number(code);
  if (!Number.isFinite(code)) return '<span class="muted">—</span>';
  if (code === 200) return '<span class="badge ok">200</span>';
  if (code === 0) return '<span class="badge err">网络</span>';
  if (code === 429 || code === 503) return '<span class="badge warn">' + code + '</span>';
  return '<span class="badge err">' + code + '</span>';
}
function modelTagsHTML(m, maxTags) {
  const tags = Array.isArray(m && m.tags) ? m.tags.filter(Boolean) : [];
  if (!tags.length) return '';
  const limit = maxTags || 3;
  return '<div class="m-tag-list">'
    + tags.slice(0, limit).map((t) => '<span class="m-tag">' + esc(t) + '</span>').join('')
    + (tags.length > limit ? '<span class="m-tag more" title="' + esc(tags.slice(limit).join('、')) + '">+' + (tags.length - limit) + '</span>' : '')
    + '</div>';
}
function meterHTML(label, cls, used, limit, remain) {
  const unlim = !limit || limit <= 0;
  const pct = unlim ? 0 : Math.min(100, (used / limit) * 100);
  const hot = !unlim && pct >= 80;
  const val = unlim ? '不限 · ' + fmtCompact(used) : fmtCompact(used) + '/' + fmtCompact(limit)
    + (remain !== undefined && remain !== null ? ' · 剩' + fmtCompact(remain) : '');
  return '<div class="meter ' + cls + (hot ? ' hot' : '') + (unlim ? ' unlim' : '') + '">'
    + '<span class="meter-label">' + label + '</span>'
    + '<div class="meter-bar"><i style="width:' + pct.toFixed(1) + '%"></i></div>'
    + '<span class="meter-val">' + val + '</span></div>';
}
function catInfoOf(m) {
  const id = Number(m && m.category) || 1;
  return MODEL_CATEGORIES.find((c) => c.id === id) || MODEL_CATEGORIES[0];
}

/* ---------------- 路由 ---------------- */
const PAGES = {
  overview: { title: '概览', sub: '模型可用性、今日用量与最近请求', render: renderOverview },
  models: { title: '模型路由', sub: '对外暴露的模型与自动调度池', render: renderModels },
  strategy: { title: '调度策略', sub: '三个自动调度别名各自的选择规则', render: renderStrategy },
  providers: { title: '服务商', sub: '上游平台 / 中转站的接入与密钥', render: renderProviders },
  playground: { title: '在线试聊', sub: '用任意已接入模型发起一次对话', render: renderPlayground },
  logs: { title: '请求日志', sub: '每次上游调用与自动切换记录', render: renderLogs },
  settings: { title: '全局设置', sub: '网关参数、限流与维护', render: renderSettings },
  docs: { title: '接入说明', sub: '把任何 OpenAI SDK 指到本网关', render: renderDocs },
};

function stopTimers() {
  Object.values(S.timers).forEach((t) => clearInterval(t));
  S.timers = {};
}

async function route() {
  const h = (location.hash || '#/overview').replace(/^#\//, '');
  const page = h.split('?')[0] || 'overview';
  const view = $('#view');
  stopTimers();
  if (!PAGES[page]) { location.hash = '#/overview'; return; }
  S.page = page;
  $$('#nav .nav-item').forEach((a) => a.classList.toggle('active', a.dataset.page === page));
  $('#page-title').textContent = PAGES[page].title;
  $('#page-sub').textContent = PAGES[page].sub;
  $('#topbar-actions').innerHTML = '';
  try { await PAGES[page].render(view); }
  catch (err) { view.innerHTML = '<div class="empty-card"><h3>加载失败</h3><p>' + esc(err.message) + '</p></div>'; }
}

async function loadConfig() {
  S.config = await api('/api/config');
}
async function loadStats() {
  S.stats = await api('/api/stats');
}

/* ---------------- 概览 ---------------- */
async function renderOverview(view) {
  $('#topbar-actions').innerHTML = '<span class="live-chip"><i></i>LIVE</span><button class="btn sm" id="ov-refresh">刷新</button>';
  const [ov, health] = await Promise.all([api('/api/overview'), api('/api/health-check').catch(() => null)]);
  S.overview = ov; S.health = health;
  view.innerHTML = ''
    + '<div id="ov-onboard"></div>'
    + '<div id="ov-health"></div>'
    + '<div class="kpi-grid" id="ov-kpis"></div>'
    + '<div class="section-head"><div><h2>实时模型状态<span class="section-sub">按优先级排序 · 每 2.5 秒自动刷新</span></h2></div></div>'
    + '<div class="model-grid" id="ov-models"></div>'
    + '<div class="section-head"><div><h2>最近请求<span class="section-sub">每次上游尝试都会记录</span></h2></div><a class="link" href="#/logs">查看全部 →</a></div>'
    + '<div class="card table-card"><div class="table-scroll"><table class="data-table"><thead><tr><th>时间</th><th>模型</th><th>服务商</th><th>状态</th><th class="num">耗时</th><th class="num">Tokens</th><th>说明</th></tr></thead><tbody id="ov-recent"></tbody></table></div></div>';
  paintOverview(); paintHealthCard();
  $('#ov-refresh').onclick = async () => {
    try { $('#ov-refresh').classList.add('loading'); S.overview = await api('/api/overview'); paintOverview(); toast('已刷新'); }
    catch (err) { toast(err.message, 'err'); }
    finally { $('#ov-refresh').classList.remove('loading'); }
  };
  S.timers.ov = setInterval(async () => {
    if (S.page !== 'overview') return;
    try { S.overview = await api('/api/overview'); if (S.page === 'overview') paintOverview(); } catch (e) { /* ignore */ }
  }, 2500);
}

function paintHealthCard() {
  const ob = $('#ov-health');
  if (!ob) return;
  const h = S.health;
  if (!h) { ob.innerHTML = ''; return; }
  const items = h.items || [];
  const risky = items.filter((x) => x.level === 'error' || x.level === 'warn').length;
  const cls = !h.ok ? 'err' : (risky > 0 ? 'warn' : 'ok');
  const badge = h.ok && risky === 0 ? '状态良好' : (!h.ok ? '待处理 ' + items.filter((x) => x.level === 'error').length + ' 项' : risky + ' 项建议');
  let html = '<div class="health-card ' + cls + '">'
    + '<div class="health-head"><div class="health-title"><span class="health-dot"></span><strong>智能体检</strong>'
    + '<span class="health-score">' + h.score + ' 分 · ' + badge + '</span></div>'
    + '<div class="health-actions">'
    + (items.length ? '<button class="btn sm ghost" id="hc-toggle">' + (S.healthOpen ? '收起' : '展开') + '</button>' : '')
    + '<button class="btn sm ghost" id="hc-recheck">重新体检</button></div></div>';
  if (items.length && S.healthOpen) {
    html += '<div class="health-items">' + items.map((it) => {
      const lv = it.level === 'error' ? '错误' : (it.level === 'warn' ? '建议' : '提示');
      return '<div class="health-item ' + it.level + '"><span class="health-level">' + lv + '</span>'
        + '<div class="health-text"><strong>' + esc(it.title) + '</strong><span>' + esc(it.detail) + '</span></div>'
        + (it.page ? '<button class="btn sm" data-hc-go="' + esc(it.page) + '">' + esc(it.action || '去处理') + ' →</button>' : '')
        + '</div>';
    }).join('') + '</div>';
  } else if (!items.length) {
    html += '<div class="health-empty">服务商、模型与额度均正常，可以直接开始使用。</div>';
  }
  html += '</div>';
  ob.innerHTML = html;
  const toggle = $('#hc-toggle');
  if (toggle) toggle.onclick = () => { S.healthOpen = !S.healthOpen; paintHealthCard(); };
  const recheck = $('#hc-recheck');
  if (recheck) recheck.onclick = async () => {
    try { recheck.classList.add('loading'); S.health = await api('/api/health-check'); paintHealthCard(); toast('体检完成'); }
    catch (err) { toast(err.message, 'err'); }
    finally { recheck.classList.remove('loading'); }
  };
  ob.querySelectorAll('[data-hc-go]').forEach((btn) => { btn.onclick = () => { location.hash = '#/' + btn.dataset.hcGo; }; });
}

function paintOverview() {
  const ov = S.overview;
  if (!ov) return;
  const c = ov.counts, d = ov.daily, t = ov.totals;
  const obEl = $('#ov-onboard');
  if (obEl) {
    if (c.configured_providers === 0) {
      obEl.innerHTML = '<div class="onboard-banner"><div class="onboard-icon">' + I.alert + '</div>'
        + '<div class="onboard-text"><strong>还没有可用的服务商密钥</strong><span>填入任意平台的 API Key（Gemini 免费额度、DeepSeek、硅基流动或自建中转站），模型即可开始接单。</span></div>'
        + '<button class="btn primary" id="ob-go">去配置服务商</button></div>';
    } else if (c.ready_models === 0 && c.cooling === 0) {
      obEl.innerHTML = '<div class="onboard-banner"><div class="onboard-icon">' + I.alert + '</div>'
        + '<div class="onboard-text"><strong>暂时没有可接单的模型</strong><span>模型可能被停用、额度用尽，或所属服务商未启用。到「模型路由」检查状态。</span></div>'
        + '<button class="btn primary" id="ob-go">查看模型路由</button></div>';
    } else obEl.innerHTML = '';
    const go = $('#ob-go');
    if (go) go.onclick = () => { location.hash = '#/' + (c.configured_providers === 0 ? 'providers' : 'models'); };
  }
  const kpis = [
    { label: '可用模型', value: fmtNum(c.ready_models), unit: '/ ' + c.enabled_models, sub: c.providers + ' 个服务商 · ' + c.configured_providers + ' 个已配置', icon: I.models, tone: 'green' },
    { label: '总输入 token 数', value: fmtNum(t.prompt_tokens), unit: '', sub: '累计提示词消耗 · 今日 ' + fmtNum(d.prompt_tokens), icon: I.tokens, tone: 'blue' },
    { label: '总输出 token 数', value: fmtNum(t.completion_tokens), unit: '', sub: '累计回复消耗 · 今日 ' + fmtNum(d.completion_tokens), icon: I.tokens, tone: 'violet' },
    { label: '总请求次数', value: fmtNum(t.requests), unit: '', sub: '成功 ' + fmtNum(t.ok) + ' · 失败 ' + fmtNum(t.fail) + ' · 自动切换 ' + fmtNum(t.failovers) + ' 次', icon: I.chat, tone: 'amber' },
  ];
  const kpiEl = $('#ov-kpis');
  if (kpiEl) kpiEl.innerHTML = kpis.map((k) => '<div class="kpi-card"><div class="kpi-icon ' + k.tone + '">' + k.icon + '</div>'
    + '<div class="kpi-main"><span class="kpi-value">' + esc(k.value) + (k.unit ? '<em>' + esc(k.unit) + '</em>' : '') + '</span>'
    + '<span class="kpi-label">' + esc(k.label) + '</span><span class="kpi-sub">' + esc(k.sub) + '</span></div></div>').join('');
  const grid = $('#ov-models');
  if (grid) {
    const models = (ov.models || []).slice(0, 12);
    grid.innerHTML = models.length ? models.map((m) => {
      const sm = statusMeta(m);
      const footRight = m.status === 'ready' ? '就绪' : (m.status === 'cooling' ? (m.cooldown_sec + 's 后恢复') : (m.status === 'exhausted' ? '今日额度用尽' : (m.status === 'nokey' ? '待配置密钥' : (m.status === 'provider_off' ? '服务商停用' : '待命中'))));
      return '<article class="mcard" data-status="' + esc(m.status) + '" title="' + esc(m.note || '') + '">'
        + '<div class="mcard-top"><div class="mcard-title"><h3>' + esc(m.display_name) + '</h3><code>' + esc(m.id) + '</code></div>'
        + '<span class="badge ' + sm.cls + '">' + esc(sm.label) + '</span></div>'
        + '<div class="mcard-sub"><span>' + esc(m.provider_name) + '</span><span class="dot-sep"></span><span class="mono">优先级 ' + fmtPrio(m.priority) + '</span></div>'
        + modelTagsHTML(m, 3)
        + meterHTML('RPM', 'rpm', m.rpm_used, m.rpm_limit)
        + meterHTML('TPM', 'tpm', m.tpm_used, m.tpm_limit)
        + meterHTML('RPD', 'rpd', m.rpd_used, m.rpd_limit, m.rpd_remaining)
        + '<div class="mcard-foot"><span>并发 ' + m.inflight + '/' + m.max_inflight + '</span><span>延迟 ' + fmtLatency(m.latency_ms) + '</span><span>' + footRight + '</span></div>'
        + '</article>';
    }).join('') : '<div class="empty-card">还没有模型，到「模型路由」新建。</div>';
  }
  const recentEl = $('#ov-recent');
  if (recentEl) {
    const rows = (ov.recent || []).slice(0, 9);
    recentEl.innerHTML = rows.length ? rows.map((l) => '<tr>'
      + '<td class="mono-cell">' + esc(l.time) + '</td>'
      + '<td>' + (l.model && l.model !== '-' ? '<code class="chip-id">' + esc(l.model) + '</code>' : '<span class="sub-line">—</span>') + '</td>'
      + '<td>' + esc(l.provider_name || '—') + '</td>'
      + '<td>' + codeBadge(l.code) + '</td>'
      + '<td class="num">' + l.ms + 'ms</td>'
      + '<td class="num">' + fmtNum(l.tokens) + '</td>'
      + '<td class="note-cell">' + esc(l.note || '') + '</td></tr>').join('')
      : '<tr class="empty-row"><td colspan="7">还没有请求记录，去「在线试聊」发一条试试</td></tr>';
  }
}

/* ---------------- 模型路由 ---------------- */
function modelRows() {
  const statMap = new Map(((S.stats && S.stats.models) || []).map((m) => [m.id, m]));
  const list = (S.config.models || []).slice()
    .map((m) => ({ m: m, st: statMap.get(m.id) || {} }))
    .sort((a, b) => (Number(b.m.priority) || 0) - (Number(a.m.priority) || 0));
  const q = S.mFilters.search.trim().toLowerCase();
  return list.filter((row) => {
    const m = row.m;
    const status = row.st.status || (m.enabled ? 'ready' : 'disabled');
    if (S.mFilters.provider !== 'all' && m.provider_id !== S.mFilters.provider) return false;
    if (S.mFilters.category !== 'all' && String(Number(m.category) || 1) !== String(S.mFilters.category)) return false;
    const f = S.mFilters.status;
    if (f === 'ready' && status !== 'ready') return false;
    if (f === 'cooling' && status !== 'cooling') return false;
    if (f === 'exhausted' && status !== 'exhausted') return false;
    if (f === 'off' && ['ready', 'cooling', 'exhausted'].includes(status)) return false;
    if (q) {
      const ci = catInfoOf(m);
      const hay = [m.id, m.display_name, m.remote_name, m.note, (m.tags || []).join(' '), row.st.provider_name || '', ci.name, ci.alias].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function paintModelRows() {
  const rows = modelRows();
  const countEl = $('#m-count');
  if (countEl) countEl.textContent = '共 ' + (S.config.models || []).length + ' 个模型 · 当前显示 ' + rows.length + ' 个';
  const tbody = $('#m-body');
  if (!tbody) return;
  if (!rows.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="9">没有匹配的模型</td></tr>'; return; }
  const ordered = (S.config.models || []).slice().sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));
  const fullOrder = ordered.map((x) => x.id);
  tbody.innerHTML = rows.map((row) => {
    const m = row.m, st = row.st;
    const sm = statusMeta(st);
    const idx = fullOrder.indexOf(m.id);
    const ci = catInfoOf(m);
    return '<tr data-id="' + esc(m.id) + '">'
      + '<td><div class="order-btns"><button type="button" data-act="up" title="上移（重排优先级）" ' + (idx <= 0 ? 'disabled' : '') + '>▲</button>'
      + '<button type="button" data-act="down" title="下移（重排优先级）" ' + (idx >= fullOrder.length - 1 ? 'disabled' : '') + '>▼</button></div></td>'
      + '<td><div class="model-cell"><strong>' + esc(m.display_name || m.id) + '</strong>'
      + ' <span class="badge info plain m-cat-badge" title="类别 ' + ci.id + '：' + esc(ci.name) + '；自动调度 model=' + ci.alias + ' 只在类别 ' + ci.id + ' 内选模型">' + ci.alias + ' · ' + esc(ci.name) + '</span>'
      + modelTagsHTML(m, 3)
      + '<div class="sub-line" title="' + esc(m.note || '') + '"><code>' + esc(m.id) + '</code>' + (m.note ? ' · ' + esc(m.note) : '') + '</div></div></td>'
      + '<td><span class="prov-chip type-' + esc(st.provider_type || 'openai') + '"><span>' + esc(st.provider_name || m.provider_id || '未绑定') + '</span></span></td>'
      + '<td class="mono-cell">' + (Number(m.rpm) || '∞') + ' / ' + (Number(m.tpm) ? fmtCompact(m.tpm) : '∞') + ' / ' + (Number(m.rpd) ? fmtCompact(m.rpd) : '∞')
      + '<div class="sub-line">RPM / TPM / RPD'
      + (st.rpd_limit > 0 && st.rpd_remaining != null ? ' · 今日剩 ' + fmtNum(st.rpd_remaining) + ' 次' : '') + '</div></td>'
      + '<td class="num">' + fmtPrio(m.priority) + '</td>'
      + '<td class="num">' + (Number(m.max_inflight) || 1) + '<div class="sub-line">' + fmtLatency(st.latency_ms) + '</div></td>'
      + '<td><span class="badge ' + sm.cls + '">' + esc(sm.label) + '</span></td>'
      + '<td><label class="switch"><input type="checkbox" data-act="toggle" ' + (m.enabled ? 'checked' : '') + '><span></span></label></td>'
      + '<td class="actions-cell"><button class="btn sm ghost" type="button" data-act="test">测试</button>'
      + '<button class="btn sm ghost" type="button" data-act="edit">编辑</button>'
      + '<button class="btn sm ghost danger-text" type="button" data-act="del">删除</button></td>'
      + '</tr>';
  }).join('');
}

function reorderModel(id, dir) {
  const ordered = (S.config.models || []).slice().sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));
  const i = ordered.findIndex((x) => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ordered.length) return;
  [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
  const n = ordered.length;
  ordered.forEach((m, idx) => { m.priority = (n - idx) * 10; });
}

async function saveConfig() {
  const res = await api('/api/config', { method: 'POST', body: S.config });
  S.config = res.config;
  await loadStats();
}

async function renderModels(view) {
  $('#topbar-actions').innerHTML = '<button class="btn sm" id="m-refresh">刷新</button><button class="btn primary sm" id="m-add">＋ 新建模型</button>';
  await Promise.all([loadConfig(), loadStats()]);
  const provs = S.config.providers || [];
  const statusOptions = [['all', '全部状态'], ['ready', '可用'], ['cooling', '冷却中'], ['exhausted', '今日额度用尽'], ['off', '已停用 / 未配置']];
  view.innerHTML = ''
    + '<div class="toolbar">'
    + '<div class="search-box">' + I.search + '<input type="text" id="m-search" placeholder="搜索模型 / ID / 服务商 / 备注" value="' + esc(S.mFilters.search) + '"></div>'
    + '<select id="m-provider"><option value="all">全部服务商</option>' + provs.map((p) => '<option value="' + esc(p.id) + '"' + (S.mFilters.provider === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select>'
    + '<select id="m-category"><option value="all">全部类别</option>' + MODEL_CATEGORIES.map((c) => '<option value="' + c.id + '"' + (String(S.mFilters.category) === String(c.id) ? ' selected' : '') + '>' + c.id + ' · ' + esc(c.name) + '（' + c.alias + '）</option>').join('') + '</select>'
    + '<select id="m-status">' + statusOptions.map((x) => '<option value="' + x[0] + '"' + (S.mFilters.status === x[0] ? ' selected' : '') + '>' + x[1] + '</option>').join('') + '</select>'
    + '<span class="spacer"></span><span class="count" id="m-count"></span></div>'
    + '<div class="card table-card"><div class="table-scroll"><table class="data-table">'
    + '<thead><tr><th>顺序</th><th>模型</th><th>服务商</th><th>限额 RPM / TPM / RPD</th><th class="num">优先级</th><th class="num">并发 / 延迟</th><th>状态</th><th>启用</th><th class="actions-cell">操作</th></tr></thead>'
    + '<tbody id="m-body"></tbody></table></div></div>'
    + '<p class="hint" style="margin-top:10px">「顺序」上下移动会按新顺序重写优先级（从头到尾步长 10）；限额填 0 表示不限。优先级只是基础分，调度时还会实时扣减 RPM / TPM 占用、并发与延迟。类别决定自动调度范围：<code>model=auto</code> 只在类别 1 内选模型，<code>model=autof</code> 只在类别 2 内选，<code>model=autom</code> 只在类别 3 内选；要让某个别名固定只用一个模型，请到「调度策略」页设置。</p>';
  paintModelRows();

  $('#m-search').addEventListener('input', (e) => { S.mFilters.search = e.target.value; paintModelRows(); });
  $('#m-provider').addEventListener('change', (e) => { S.mFilters.provider = e.target.value; paintModelRows(); });
  $('#m-category').addEventListener('change', (e) => { S.mFilters.category = e.target.value; paintModelRows(); });
  $('#m-status').addEventListener('change', (e) => { S.mFilters.status = e.target.value; paintModelRows(); });
  $('#m-refresh').onclick = async () => {
    try { $('#m-refresh').classList.add('loading'); await Promise.all([loadConfig(), loadStats()]); paintModelRows(); toast('已刷新'); }
    catch (err) { toast(err.message, 'err'); }
    finally { $('#m-refresh').classList.remove('loading'); }
  };
  $('#m-add').onclick = () => openModelModal(null);

  $('#m-body').onclick = async (e) => {
    const orderBtn = e.target.closest('[data-act="up"],[data-act="down"]');
    if (orderBtn) {
      const tr = orderBtn.closest('tr[data-id]');
      reorderModel(tr.dataset.id, orderBtn.dataset.act === 'up' ? -1 : 1);
      try { await saveConfig(); paintModelRows(); } catch (err) { toast(err.message, 'err'); }
      return;
    }
    const toggle = e.target.closest('[data-act="toggle"]');
    if (toggle) {
      const tr = toggle.closest('tr[data-id]');
      const m = (S.config.models || []).find((x) => x.id === tr.dataset.id);
      if (m) { m.enabled = toggle.checked; try { await saveConfig(); await loadStats(); paintModelRows(); toast(m.enabled ? '已启用 ' + m.id : '已停用 ' + m.id); } catch (err) { toast(err.message, 'err'); toggle.checked = !toggle.checked; } }
      return;
    }
    const btn = e.target.closest('[data-act="test"],[data-act="edit"],[data-act="del"]');
    if (!btn) return;
    const tr = btn.closest('tr[data-id]');
    const m = (S.config.models || []).find((x) => x.id === tr.dataset.id);
    if (!m) return;
    if (btn.dataset.act === 'edit') openModelModal(m);
    else if (btn.dataset.act === 'del') {
      const ok = await confirmDialog({ title: '删除模型', danger: true, confirmText: '删除', message: '确定删除模型「' + (m.display_name || m.id) + '」？删除后使用该模型名的请求会立刻失败。' });
      if (!ok) return;
      S.config.models = S.config.models.filter((x) => x.id !== m.id);
      try { await saveConfig(); paintModelRows(); toast('已删除 ' + m.id); } catch (err) { toast(err.message, 'err'); }
    } else if (btn.dataset.act === 'test') {
      btn.classList.add('loading'); btn.disabled = true;
      try {
        const res = await api('/api/test', { method: 'POST', body: { model_id: m.id } });
        if (res.ok) toast('✅ ' + m.id + ' 调用成功：' + String(res.result || '').slice(0, 60));
        else toast('❌ ' + m.id + ' 失败：' + String(res.result || '').slice(0, 120), 'err');
        await loadStats(); paintModelRows();
      } catch (err) { toast(err.message, 'err'); }
      finally { btn.classList.remove('loading'); btn.disabled = false; }
    }
  };

  S.timers.m = setInterval(async () => {
    if (S.page !== 'models') return;
    try { await loadStats(); if (S.page === 'models') paintModelRows(); } catch (e) { /* ignore */ }
  }, 4000);
}

function openModelModal(existing) {
  const isEdit = !!existing;
  const m = existing || {
    id: '', provider_id: (S.config.providers[0] || {}).id || '', remote_name: '', display_name: '',
    category: 1, rpm: 0, tpm: 0, rpd: 0, priority: (S.config.models.length + 1) * 10, max_inflight: 2,
    tags: [], enabled: true, note: '',
  };
  const body = '<div class="form-grid">'
    + '<div class="field"><label>对外模型名（id）</label><input type="text" id="mf-id" value="' + esc(m.id) + '" placeholder="请求里 model= 这个名字" ' + (isEdit ? 'disabled' : '') + '><p class="hint">建好后客户端用 <code>model=' + esc(m.id || 'name') + '</code> 调用；也支持 <code>auto / autof / autom</code> 自动调度。</p></div>'
    + '<div class="field"><label>显示名</label><input type="text" id="mf-display" value="' + esc(m.display_name) + '" placeholder="界面上展示的名字"></div>'
    + '<div class="field"><label>所属服务商</label><select id="mf-provider">' + (S.config.providers || []).map((p) => '<option value="' + esc(p.id) + '"' + (m.provider_id === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select></div>'
    + '<div class="field"><label>上游模型名（remote_name）</label><input type="text" id="mf-remote" value="' + esc(m.remote_name) + '" placeholder="服务商侧的真实模型 ID，例如 gemini-2.0-flash"></div>'
    + '<div class="field"><label>调度类别</label><select id="mf-cat">' + MODEL_CATEGORIES.map((c) => '<option value="' + c.id + '"' + (Number(m.category) === c.id ? ' selected' : '') + '>' + c.id + ' · ' + esc(c.name) + '（' + c.alias + '）</option>').join('') + '</select></div>'
    + '<div class="field"><label>优先级（越大越优先）</label><input type="number" id="mf-prio" value="' + esc(Number(m.priority) || 10) + '"></div>'
    + '<div class="field"><label>RPM 限额（0 = 不限）</label><input type="number" id="mf-rpm" min="0" value="' + esc(Number(m.rpm) || 0) + '"></div>'
    + '<div class="field"><label>TPM 限额（0 = 不限）</label><input type="number" id="mf-tpm" min="0" value="' + esc(Number(m.tpm) || 0) + '"></div>'
    + '<div class="field"><label>RPD 每日限额（0 = 不限）</label><input type="number" id="mf-rpd" min="0" value="' + esc(Number(m.rpd) || 0) + '"></div>'
    + '<div class="field"><label>最大并发</label><input type="number" id="mf-inflight" min="1" value="' + esc(Number(m.max_inflight) || 1) + '"></div>'
    + '<div class="field span-2"><label>标签（逗号分隔）</label><input type="text" id="mf-tags" value="' + esc((m.tags || []).join(', ')) + '" placeholder="免费, 快速, 视觉"></div>'
    + '<div class="field span-2"><label>备注</label><input type="text" id="mf-note" value="' + esc(m.note) + '" placeholder="如：免费档，每日 200 次"></div>'
    + '</div>';
  const root = openModal({
    title: isEdit ? '编辑模型' : '新建模型',
    body: body,
    footer: '<button class="btn" type="button" data-close>取消</button><button class="btn primary" type="button" id="mf-save">保存</button>',
  });
  $('#mf-save', root).onclick = async () => {
    const id = String($('#mf-id').value || '').trim();
    const remote = String($('#mf-remote').value || '').trim();
    if (!id) { toast('对外模型名不能为空', 'warn'); $('#mf-id').focus(); return; }
    if (!remote) { toast('上游模型名不能为空', 'warn'); $('#mf-remote').focus(); return; }
    if (!isEdit && (S.config.models || []).some((x) => x.id === id)) { toast('已存在同名模型：' + id, 'err'); return; }
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    const rec = {
      id, remote_name: remote,
      display_name: String($('#mf-display').value || '').trim() || id,
      provider_id: $('#mf-provider').value,
      category: Number($('#mf-cat').value) || 1,
      priority: num($('#mf-prio').value, 10),
      rpm: num($('#mf-rpm').value, 0), tpm: num($('#mf-tpm').value, 0), rpd: num($('#mf-rpd').value, 0),
      max_inflight: Math.max(1, num($('#mf-inflight').value, 1)),
      tags: String($('#mf-tags').value || '').split(/[,，]/).map((x) => x.trim()).filter(Boolean),
      note: String($('#mf-note').value || '').trim(),
      enabled: isEdit ? m.enabled !== false : true,
    };
    if (isEdit) Object.assign(m, rec, { id: m.id });
    else S.config.models.push(rec);
    try { await saveConfig(); closeModal(); paintModelRows(); toast(isEdit ? '已保存 ' + id : '已新建 ' + id); }
    catch (err) { toast(err.message, 'err'); }
  };
}

/* ---------------- 调度策略 ---------------- */
function strategyModeLabel(mode) {
  return mode === 'priority' ? '严格优先级' : '综合评分';
}

async function renderStrategy(view) {
  $('#topbar-actions').innerHTML = '<button class="btn sm" id="st-refresh">刷新</button>';
  let wantCat = S.strategyCat;
  const hm = (location.hash || '').match(/[?&]cat=(\d+)/);
  if (hm) wantCat = Number(hm[1]);
  const catId = MODEL_CATEGORIES.some((c) => c.id === wantCat) ? wantCat : 1;
  S.strategyCat = catId;
  const previews = await Promise.all([1, 2, 3].map((c) => api('/api/strategy?cat=' + c)));
  const data = previews[catId - 1];
  S.strategy = data;
  S.strategyPreviews = previews;
  const catInfo = MODEL_CATEGORIES.find((c) => c.id === catId);

  const rangeRow = (id, key, label, min, max, step, val, desc) => '<div class="st-range">'
    + '<div class="st-range-head"><label for="' + id + '">' + label + ' <code class="st-key">' + key + '</code></label>'
    + '<output id="' + id + '-val" for="' + id + '">' + fmtWeight(val) + '</output></div>'
    + '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + esc(val) + '">'
    + '<p class="hint">' + desc + '</p></div>';

  const manualOptions = '<option value="">不固定（按策略自动选）</option>'
    + data.models.map((id) => '<option value="' + esc(id) + '"' + (data.fixed_model === id ? ' selected' : '') + '>' + esc(id) + '</option>').join('');

  view.innerHTML = ''
    + '<div class="st-stack">'
    + '<div class="card st-alias-card" id="st-alias-card">'
    + '<div class="section-head"><div><h2>三个类别 · 各自独立的调度策略<span class="section-sub">先点选一个类别，再在下方设置它的调用策略；<code>model=auto</code> / <code>autof</code> / <code>autom</code> 各用各的，互不影响</span></h2></div><span class="badge info plain">点选卡片切换类别</span></div>'
    + '<div class="st-alias-grid" id="st-aliases">'
    + MODEL_CATEGORIES.map((c) => {
      const pv = previews[c.id - 1];
      const ready = pv.candidates.filter((x) => !x.blocked).length;
      const on = c.id === catId;
      return '<div class="st-alias-tile st-alias-cat' + c.id + (on ? ' is-active' : '') + '" role="button" tabindex="0"'
        + ' data-cat="' + c.id + '" aria-pressed="' + (on ? 'true' : 'false') + '"'
        + ' title="点击切换：设置 model=' + esc(c.alias) + ' 的调度策略">'
        + '<div class="st-alias-head"><code class="st-alias-name">model=' + esc(c.alias) + '</code>'
        + '<span class="st-alias-flag">' + (on ? '正在设置' : '点击设置') + '</span></div>'
        + '<div class="st-alias-catline"><span class="badge info plain">类别 ' + c.id + ' · ' + esc(c.name) + '</span></div>'
        + '<div class="st-alias-usage"><span>可接单 <b>' + ready + '</b> / ' + pv.candidates.length + ' 个模型</span></div>'
        + '<div class="st-alias-strat">' + esc(strategyModeLabel(pv.sched_mode)) + ' · 余量 ' + (pv.rpm_margin_pct != null ? pv.rpm_margin_pct : '—') + '% · 排队 ' + fmtWeight(pv.max_queue_wait) + 's</div>'
        + '<div class="st-alias-next">下一个会用：<b>' + (pv.fixed_model ? esc(pv.fixed_model) + '（已固定）' : esc(pv.next || '无')) + '</b></div>'
        + '</div>';
    }).join('')
    + '</div>'
    + '</div>'

    + '<div class="st-adjust-grid">'
    + '<div class="card st-control-card st-panel-cat' + catId + '" id="st-controls">'
    + '<div class="st-panel-head"><div class="st-panel-title"><span class="st-cat-pill st-cat-pill' + catId + '">类别 ' + catId + '</span>'
    + '<h2>设置 <code>model=' + esc(catInfo.alias) + '</code> 的调度策略</h2></div>'
    + '<p class="hint">' + esc(catInfo.name) + '：这里的参数只影响 <code>model="' + esc(catInfo.alias) + '"</code> 的自动调度；另外两个类别各用各的策略。</p></div>'
    + '<div class="st-two">'
    + '<div class="field"><label for="st-mode">调度模式</label><select id="st-mode">'
    + '<option value="score"' + (data.sched_mode === 'score' ? ' selected' : '') + '>综合评分（推荐 · 优先级 + 负载/延迟扣分）</option>'
    + '<option value="priority"' + (data.sched_mode === 'priority' ? ' selected' : '') + '>严格优先级（只看优先级，谁高选谁）</option></select></div>'
    + '<div class="field"><label for="st-queue">最长排队等待（秒）</label><input type="number" id="st-queue" min="0" max="300" step="1" value="' + esc(data.max_queue_wait) + '"></div>'
    + '</div>'
    + '<p class="hint">全部模型不可接单时最多排队「最长排队等待」秒，超时返回 429。</p>'
    + '<div class="st-range st-range-single st-margin-row">'
    + '<div class="st-range-head"><label for="st-margin">RPM 安全余量 <code class="st-key">rpm_margin_pct</code></label><output id="st-margin-val" for="st-margin">' + Number(data.rpm_margin_pct) + '%</output></div>'
    + '<input type="range" id="st-margin" min="0" max="50" step="1" value="' + Number(data.rpm_margin_pct) + '">'
    + '<p class="hint">实际可用 RPM = 上限预留该比例余量（至少 1 个），比如 15 RPM 预留 10% → 有效 14；0 表示不预留。</p></div>'
    + '<details class="st-fold st-fold-inner" id="st-fold-weights" data-fold="weights">'
    + '<summary class="st-fold-summary"><span class="st-fold-arrow" aria-hidden="true">' + I.chevron + '</span>'
    + '<span class="st-fold-title">高级评分权重 <span class="section-sub">5 项滑块</span></span></summary>'
    + '<div class="st-fold-body"><div class="st-weights" id="st-weights">'
    + rangeRow('st-w-rpm', 'w_rpm', 'RPM 占用惩罚权重', 0, 30, 0.5, data.w_rpm, '扣分 = 权重 × 已用 RPM / 有效 RPM；数值越大，越不愿意继续压榨接近 RPM 上限的模型。')
    + rangeRow('st-w-tpm', 'w_tpm', 'TPM 占用惩罚权重', 0, 30, 0.5, data.w_tpm, '扣分 = 权重 × 已用 TPM / TPM 上限；避免把大上下文请求继续压到高 TPM 占用的模型。')
    + rangeRow('st-w-inflight', 'w_inflight', '并发占用惩罚权重', 0, 20, 0.5, data.w_inflight, '扣分 = 权重 × 当前并发 / 最大并发；并发越满扣分越多，分散压力。')
    + rangeRow('st-w-latency', 'w_latency', '延迟惩罚权重（每秒）', 0, 30, 0.5, data.w_latency, '扣分 = 权重 × 延迟秒数（延迟为最近成功调用的 EWMA）；权重 5 时 1 秒扣 5 分。')
    + rangeRow('st-w-recent', 'w_recent', '刚使用避让权重', 0, 20, 0.5, data.w_recent, '同一模型 50ms 内刚接过单时扣除该分数，避免连续命中间隔极短的同一模型。')
    + '</div></div></details>'
    + '<div class="st-actions"><span id="st-dirty" class="st-dirty"></span>'
    + '<button class="btn" type="button" id="st-reset">填入默认参数</button>'
    + '<button class="btn primary" type="button" id="st-save">保存本类别策略</button></div>'
    + '</div>'

    + '<div class="card st-preview-card">'
    + '<div class="st-preview-head"><div><h2>实时预览 <span class="badge info plain">model=' + esc(catInfo.alias) + '</span><span class="section-sub">按左侧参数模拟下一个请求会选谁</span></h2></div>'
    + '<label class="st-est-label">预估 tokens <input type="number" id="st-est" min="1" max="2000000" step="100" value="1000"></label></div>'
    + '<div id="st-summary"></div>'
    + '<div class="st-updated" id="st-updated"></div>'
    + '</div>'
    + '</div>'

    + '<details class="card st-fold st-manual-card' + (data.fixed_model ? ' manual-on' : '') + '" id="st-manual" data-fold="manual"' + (data.fixed_model ? ' open' : '') + '>'
    + '<summary class="st-fold-summary"><span class="st-fold-arrow" aria-hidden="true">' + I.chevron + '</span>'
    + '<span class="st-fold-title"><span class="st-manual-badge">固定模型</span> 让 <code>model=' + esc(catInfo.alias) + '</code> 只用指定的一个模型</span>'
    + '<span class="st-fold-sumbox" id="st-manual-sum">' + (data.fixed_model ? '已固定：' + esc(data.fixed_model) : '未固定 · 按策略自动选') + '</span></summary>'
    + '<div class="st-fold-body">'
    + '<p class="hint"><b>不固定（默认）</b>：<code>model=' + esc(catInfo.alias) + '</code> 按本类别策略自动选模型，失败自动换。<b>固定后</b>：<code>model=' + esc(catInfo.alias) + '</code> 只调用选定的这一个模型，失败、冷却或额度用尽直接报错，不切换。</p>'
    + '<div class="st-manual-control"><select id="st-manual-select" aria-label="固定模型">' + manualOptions + '</select><button class="btn primary" type="button" id="st-manual-apply">应用</button></div>'
    + '</div></details>'

    + '<details class="card st-fold st-explain" id="st-fold-explain" data-fold="explain">'
    + '<summary class="st-fold-summary"><span class="st-fold-arrow" aria-hidden="true">' + I.chevron + '</span>'
    + '<span class="st-fold-title">一次请求是怎么选出模型的？ <span class="section-sub">引擎实际执行的 4 步</span></span></summary>'
    + '<div class="st-fold-body"><div class="st-steps">'
    + '<div class="st-step"><span class="st-step-no">01</span><div><h3>过 5 道准入闸门</h3><p>冷却中、今日 RPD 用尽、RPM 达到有效上限、TPM 余量不足、并发已满 —— 任意一项不通过，该模型此刻不能接单。</p></div></div>'
    + '<div class="st-step"><span class="st-step-no">02</span><div><h3>算实时得分</h3><p>通过闸门的模型按所属类别的策略算分：综合评分看优先级并扣减 RPM / TPM / 并发 / 延迟 / 连续命中；严格优先级只看优先级。</p></div></div>'
    + '<div class="st-step"><span class="st-step-no">03</span><div><h3>最高分接单</h3><p>选类别内得分最高的模型；全部不可接单时，在「最长排队等待」内等待，超时返回 429。若「固定模型」已指定，则跳过本步直接调用固定模型。</p></div></div>'
    + '<div class="st-step"><span class="st-step-no">04</span><div><h3>失败自动换</h3><p>429 / 503 / 5xx 冷却后换下一模型；401 / 403 冷却较久；400 / 422 这类请求错误不切换，直接把上游错误返回。</p></div></div>'
    + '</div></div></details>'
    + '</div>';

  const preview = async () => {
    const est = Number($('#st-est').value) || 1000;
    try {
      const d = await api('/api/strategy?cat=' + S.strategyCat + '&est=' + est);
      const sum = $('#st-summary');
      if (sum) {
        const rows = d.candidates.map((x) => '<tr class="' + (x.blocked ? 'row-off' : '') + '">'
          + '<td>' + esc(x.display_name) + '<div class="sub-line"><code>' + esc(x.id) + '</code></div></td>'
          + '<td class="num">' + fmtPrio(x.priority) + '</td>'
          + '<td class="num">' + (x.score != null ? esc(String(x.score)) : '—') + '</td>'
          + '<td>' + (x.blocked ? '<span class="badge off">' + esc(x.blocked) + '</span>' : '<span class="badge ok">可接单</span>') + '</td>'
          + (x.id === d.next ? '<td><span class="badge info plain">下一个会用它</span></td>' : '<td></td>')
          + '</tr>').join('');
        sum.innerHTML = '<div class="st-next"><span>下一个 <code>model=' + esc(d.alias) + '</code> 请求会调用：</span>'
          + '<strong>' + (d.fixed_model ? esc(d.fixed_model) + '（已固定）' : esc(d.next || '无可接单模型')) + '</strong></div>'
          + '<div class="table-scroll"><table class="data-table st-table"><thead><tr><th>模型</th><th class="num">优先级</th><th class="num">得分</th><th>状态</th><th></th></tr></thead><tbody>'
          + (rows || '<tr class="empty-row"><td colspan="5">该类别暂无模型</td></tr>') + '</tbody></table></div>';
      }
      const upd = $('#st-updated');
      if (upd) upd.textContent = '更新于 ' + new Date().toLocaleTimeString();
      // 刷新类别卡片上的可用数
      try {
        const all = await Promise.all([1, 2, 3].map((c) => api('/api/strategy?cat=' + c)));
        S.strategyPreviews = all;
        $$('#st-aliases .st-alias-tile').forEach((el) => {
          const pv = all[Number(el.dataset.cat) - 1];
          if (!pv) return;
          const usage = $('.st-alias-usage b', el);
          if (usage) usage.textContent = String(pv.candidates.filter((x) => !x.blocked).length);
          const nxt = $('.st-alias-next b', el);
          if (nxt) nxt.textContent = pv.fixed_model ? pv.fixed_model + '（已固定）' : (pv.next || '无');
          const strat = $('.st-alias-strat', el);
          if (strat) strat.textContent = strategyModeLabel(pv.sched_mode) + ' · 余量 ' + (pv.rpm_margin_pct != null ? pv.rpm_margin_pct : '—') + '% · 排队 ' + fmtWeight(pv.max_queue_wait) + 's';
        });
      } catch (e) { /* 忽略卡片刷新失败 */ }
    } catch (err) { toast(err.message, 'err'); }
  };
  preview();

  // 滑块即时显示数值
  $$('#st-controls input[type="range"]').forEach((r) => {
    r.addEventListener('input', () => { const o = $('#' + r.id + '-val'); if (o) o.textContent = r.id === 'st-margin' ? r.value + '%' : fmtWeight(r.value); });
  });
  $('#st-est').addEventListener('change', preview);
  $('#st-refresh').onclick = async () => { location.reload(); };
  $('#st-save').onclick = async () => {
    const overrides = {
      sched_mode: $('#st-mode').value,
      max_queue_wait: Number($('#st-queue').value) || 0,
      rpm_margin_pct: Number($('#st-margin').value) || 0,
      w_rpm: Number($('#st-w-rpm').value) || 0,
      w_tpm: Number($('#st-w-tpm').value) || 0,
      w_inflight: Number($('#st-w-inflight').value) || 0,
      w_latency: Number($('#st-w-latency').value) || 0,
      w_recent: Number($('#st-w-recent').value) || 0,
    };
    try {
      await api('/api/strategy', { method: 'POST', body: { cat: S.strategyCat, overrides } });
      toast('已保存类别 ' + S.strategyCat + ' 的调度策略');
      const btn = $('#st-save'); btn.classList.add('loading');
      await preview();
    } catch (err) { toast(err.message, 'err'); }
  };
  $('#st-reset').onclick = () => {
    $('#st-mode').value = 'score'; $('#st-queue').value = 15; $('#st-margin').value = 5;
    $('#st-w-rpm').value = 2; $('#st-w-tpm').value = 2; $('#st-w-inflight').value = 20;
    $('#st-w-latency').value = 1; $('#st-w-recent').value = 5;
    $$('#st-controls input[type="range"]').forEach((r) => { const o = $('#' + r.id + '-val'); if (o) o.textContent = r.id === 'st-margin' ? r.value + '%' : fmtWeight(r.value); });
    toast('已填入默认参数，点击保存生效');
  };
  $('#st-manual-apply').onclick = async () => {
    const fm = $('#st-manual-select').value;
    try {
      await api('/api/strategy', { method: 'POST', body: { cat: S.strategyCat, fixed_model: fm } });
      $('#st-manual-sum').textContent = fm ? '已固定：' + fm : '未固定 · 按策略自动选';
      $('#st-manual').classList.toggle('manual-on', !!fm);
      toast(fm ? '已固定 model=' + (MODEL_CATEGORIES.find((c) => c.id === S.strategyCat) || {}).alias + ' → ' + fm : '已取消固定');
      await preview();
    } catch (err) { toast(err.message, 'err'); }
  };
  $('#st-aliases').onclick = (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b || Number(b.dataset.cat) === S.strategyCat) return;
    location.hash = '#/strategy?cat=' + b.dataset.cat;
  };
}

/* ---------------- 服务商 ---------------- */
function paintProviders(view) {
  const wrap = $('#p-list');
  if (!wrap) return;
  const provs = S.config.providers || [];
  const modelCount = (pid) => (S.config.models || []).filter((m) => m.provider_id === pid).length;
  const typeLabel = { openai: 'OpenAI 兼容', anthropic: 'Anthropic 原生', gemini: 'Gemini 原生' };
  wrap.innerHTML = provs.length ? provs.map((p) => {
    const off = !p.enabled;
    const nokey = !p.has_key;
    return '<div class="pcard' + (off ? ' off' : '') + '" data-id="' + esc(p.id) + '">'
      + '<div class="pcard-head"><div class="pcard-title"><h3>' + esc(p.name) + '</h3>'
      + '<span class="prov-chip type-' + esc(p.type) + '"><span>' + esc(typeLabel[p.type] || p.type) + '</span></span>'
      + (nokey && !off ? '<span class="badge warn plain">未配置密钥</span>' : '')
      + (off ? '<span class="badge off plain">已停用</span>' : '') + '</div>'
      + '<label class="switch" title="启用 / 停用"><input type="checkbox" data-pact="toggle" ' + (p.enabled ? 'checked' : '') + '><span></span></label></div>'
      + '<div class="pcard-sub"><code>' + esc(p.base_url || '未填写 Base URL') + '</code>'
      + '<span class="dot-sep"></span><span>' + (p.has_key ? '密钥 ' + esc(p.api_key_masked || '••••') : '无密钥') + '</span>'
      + '<span class="dot-sep"></span><span>' + modelCount(p.id) + ' 个模型</span></div>'
      + (p.note ? '<div class="pcard-note">' + esc(p.note) + '</div>' : '')
      + '<div class="pcard-actions"><button class="btn sm ghost" type="button" data-pact="test">测试</button>'
      + '<button class="btn sm ghost" type="button" data-pact="edit">编辑</button>'
      + '<button class="btn sm ghost danger-text" type="button" data-pact="del">删除</button></div>'
      + '</div>';
  }).join('') : '<div class="empty-card"><h3>还没有服务商</h3><p>点右上角「添加服务商」，选一个预设并填入 API Key。</p></div>';
}

async function renderProviders(view) {
  $('#topbar-actions').innerHTML = '<button class="btn primary sm" id="p-add">＋ 添加服务商</button>';
  await loadConfig();
  view.innerHTML = '<div id="p-list" class="p-list"></div>';
  paintProviders(view);
  $('#p-add').onclick = () => openProviderModal(null);

  view.onclick = async (e) => {
    const toggle = e.target.closest('[data-pact="toggle"]');
    if (toggle) {
      const card = toggle.closest('.pcard');
      const p = (S.config.providers || []).find((x) => x.id === card.dataset.id);
      if (p) { p.enabled = toggle.checked; try { await saveConfig(); paintProviders(view); toast(p.enabled ? '已启用 ' + p.name : '已停用 ' + p.name); } catch (err) { toast(err.message, 'err'); toggle.checked = !toggle.checked; } }
      return;
    }
    const btn = e.target.closest('[data-pact="test"],[data-pact="edit"],[data-pact="del"]');
    if (!btn) return;
    const card = btn.closest('.pcard');
    const p = (S.config.providers || []).find((x) => x.id === card.dataset.id);
    if (!p) return;
    if (btn.dataset.pact === 'edit') { openProviderModal(p); return; }
    if (btn.dataset.pact === 'del') {
      const cnt = (S.config.models || []).filter((m) => m.provider_id === p.id).length;
      const ok = await confirmDialog({
        title: '删除服务商', danger: true, confirmText: '删除',
        message: '确定删除服务商「' + p.name + '」？' + (cnt ? '它名下的 ' + cnt + ' 个模型会一并被删除，并且无法恢复。' : ''),
      });
      if (!ok) return;
      try {
        const res = await api('/api/providers/' + encodeURIComponent(p.id), { method: 'DELETE' });
        toast('已删除服务商' + (res.deleted_models && res.deleted_models.length ? '，同时移除 ' + res.deleted_models.length + ' 个模型' : ''));
        await loadConfig(); paintProviders(view);
      } catch (err) { toast(err.message, 'err'); }
      return;
    }
    if (btn.dataset.pact === 'test') {
      btn.classList.add('loading'); btn.disabled = true;
      try {
        const res = await api('/api/providers/' + encodeURIComponent(p.id) + '/test', { method: 'POST', body: {} });
        showProviderTestResult(p, res);
      } catch (err) { toast(err.message, 'err'); }
      finally { btn.classList.remove('loading'); btn.disabled = false; }
    }
  };
}

function showProviderTestResult(p, res) {
  const ok = !!res.ok;
  let body = '<div class="test-result-head"><div class="test-result-icon ' + (ok ? 'ok' : 'fail') + '">' + (ok ? '✓' : '!') + '</div>'
    + '<div><strong>' + (ok ? '连接正常' : '连接失败') + '</strong><span>' + esc(p.name) + ' · ' + esc(p.base_url) + '</span></div></div>';
  if (ok) {
    body += '<div class="kv-grid"><div class="kv-item"><span class="k">往返耗时</span><span class="v">' + res.latency_ms + ' ms</span></div>'
      + '<div class="kv-item"><span class="k">获取到模型</span><span class="v">' + (res.count || 0) + ' 个</span></div>'
      + '<div class="kv-item"><span class="k">协议</span><span class="v">' + esc(p.type) + '</span></div></div>';
    if (res.models && res.models.length) {
      body += '<div class="model-id-list" style="margin-top:12px">' + res.models.slice(0, 18).map((m) => '<span class="model-id-pill" style="cursor:default">' + esc(m) + '</span>').join('') + (res.models.length > 18 ? '<span class="model-id-pill" style="cursor:default">… 共 ' + res.count + ' 个</span>' : '') + '</div>';
    }
  } else {
    body += '<div class="pf-test-result show fail" style="display:block">' + esc(res.error || '未知错误') + '</div>';
  }
  openModal({ title: '服务商连接测试', size: 'slim', body: body, footer: '<button class="btn primary" type="button" data-close>关闭</button>' });
}

function openProviderModal(existing) {
  const isEdit = !!existing;
  const p = existing || { id: '', name: '', type: 'openai', base_url: '', has_key: false, api_key_masked: '', headers: {}, enabled: true, note: '' };
  const presetsHTML = !isEdit
    ? '<div class="preset-grid" id="pf-presets">' + PROVIDER_PRESETS.map((pr) => '<button type="button" class="preset" data-preset="' + pr.key + '"><span class="preset-name">' + esc(pr.name) + '</span><span class="preset-note">' + esc(pr.note) + '</span></button>').join('') + '</div>'
    : '';
  const body = presetsHTML
    + '<div class="form-grid">'
    + '<div class="field"><label>名称</label><input type="text" id="pf-name" value="' + esc(p.name) + '" placeholder="例如 DeepSeek 官方 / 某某中转站" autocomplete="off"></div>'
    + '<div class="field"><label>协议类型</label><select id="pf-type">'
    + '<option value="openai">OpenAI 兼容（绝大多数平台 / 中转站）</option>'
    + '<option value="anthropic">Anthropic 原生（/v1/messages）</option>'
    + '<option value="gemini">Gemini 原生（generateContent）</option></select></div>'
    + '<div class="field span-2"><label>Base URL</label><input type="text" id="pf-base" value="' + esc(p.base_url) + '" placeholder="https://api.example.com/v1" autocomplete="off"></div>'
    + '<div class="field span-2"><label>API Key</label>'
    + '<div class="key-row"><input type="password" id="pf-key" value="" placeholder="' + (isEdit && p.has_key ? '留空保持当前密钥不变（' + esc(p.api_key_masked) + '）' : '粘贴平台或中转站提供的密钥') + '" autocomplete="new-password" spellcheck="false"><button class="btn" type="button" id="pf-eye">显示</button></div>'
    + '<p class="hint">密钥只保存在本机 config/router.json 中，保存后界面只显示末 4 位。' + (isEdit && p.has_key ? ' <a href="#" class="link" id="pf-clear-key">清除密钥</a>' : '') + '</p></div>'
    + '<div class="field span-2"><label>备注</label><input type="text" id="pf-note" value="' + esc(p.note || '') + '" placeholder="如：免费档，速率 15 RPM"></div>'
    + '<div class="field"><label>自定义请求头（JSON，可选）</label><input type="text" id="pf-headers" value="' + esc(p.headers && Object.keys(p.headers).length ? JSON.stringify(p.headers) : '') + '" placeholder=\'{"HTTP-Referer":"https://example.com"}\'></div>'
    + '</div>';
  const root = openModal({
    title: isEdit ? '编辑服务商' : '添加服务商',
    body: body,
    footer: '<button class="btn" type="button" data-close>取消</button><button class="btn primary" type="button" id="pf-save">保存</button>',
  });
  const typeSel = $('#pf-type', root);
  typeSel.value = p.type || 'openai';
  const setBase = (key) => {
    const pr = PROVIDER_PRESETS.find((x) => x.key === key);
    if (pr) { $('#pf-base', root).value = pr.base_url; if (pr.type) typeSel.value = pr.type; if (!isEdit && !$('#pf-name', root).value) $('#pf-name', root).value = pr.name; }
  };
  const presets = $('#pf-presets', root);
  if (presets) presets.onclick = (e) => {
    const b = e.target.closest('[data-preset]');
    if (b) { $$('.preset', presets).forEach((x) => x.classList.toggle('active', x === b)); setBase(b.dataset.preset); }
  };
  $('#pf-eye', root).onclick = () => {
    const inp = $('#pf-key', root);
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    $('#pf-eye', root).textContent = show ? '隐藏' : '显示';
  };
  const clearLink = $('#pf-clear-key', root);
  if (clearLink) clearLink.onclick = (e) => { e.preventDefault(); $('#pf-key', root).value = '__CLEAR__'; toast('已标记为清除密钥，保存后生效'); };
  $('#pf-save', root).onclick = async () => {
    const name = String($('#pf-name', root).value || '').trim();
    const base = String($('#pf-base', root).value || '').trim();
    if (!name) { toast('名称不能为空', 'warn'); return; }
    if (!base) { toast('Base URL 不能为空', 'warn'); return; }
    let headers = {};
    const hraw = String($('#pf-headers', root).value || '').trim();
    if (hraw) { try { headers = JSON.parse(hraw); } catch (e) { toast('自定义请求头不是合法 JSON', 'warn'); return; } }
    let pid = p.id;
    if (!isEdit) {
      pid = 'p_' + Math.random().toString(36).slice(2, 8);
      S.config.providers.push({ id: pid, name: name, type: typeSel.value, base_url: base, api_key: '', headers: headers, enabled: true, note: String($('#pf-note', root).value || '').trim() });
    }
    const rec = (S.config.providers || []).find((x) => x.id === pid);
    rec.name = name; rec.type = typeSel.value; rec.base_url = base;
    rec.headers = headers;
    rec.note = String($('#pf-note', root).value || '').trim();
    const keyVal = String($('#pf-key', root).value || '').trim();
    rec.api_key = keyVal || (keyVal === '' ? '' : rec.api_key);
    if (keyVal === '__CLEAR__') rec.api_key = '__CLEAR__';
    try { await saveConfig(); closeModal(); paintProviders($('#view')); toast(isEdit ? '已保存 ' + name : '已添加 ' + name); }
    catch (err) { toast(err.message, 'err'); }
  };
}

/* ---------------- 在线试聊 ---------------- */
function renderPlayground(view) {
  view.innerHTML = ''
    + '<div class="pgc-wrap">'
    + '<div class="card pgc-side">'
    + '<div class="field"><label>模型</label><select id="pg-model"><option value="auto">auto · 自动调度（类别 1）</option><option value="autof">autof · 自动调度（类别 2）</option><option value="autom">autom · 自动调度（类别 3）</option></select><p class="hint">也可以在「模型路由」里复制具体模型名填进来。</p></div>'
    + '<div class="field"><label>系统提示（可选）</label><textarea id="pg-system" rows="3" placeholder="例如：用简洁的中文回答"></textarea></div>'
    + '<div class="field"><label>温度（0-2，可选）</label><input type="number" id="pg-temp" min="0" max="2" step="0.1" value="0.7"></div>'
    + '<div class="pgc-meta" id="pg-meta">模型列表来自 <code>/v1/models</code></div>'
    + '</div>'
    + '<div class="card pgc-main">'
    + '<div class="pgc-thread" id="pg-thread"><div class="pgc-empty">选好模型，在下方输入并发送。支持流式输出。</div></div>'
    + '<div class="pgc-input"><textarea id="pg-input" rows="2" placeholder="输入消息，Enter 发送，Shift+Enter 换行"></textarea>'
    + '<button class="btn primary" id="pg-send" type="button">' + I.send + '发送</button>'
    + '<button class="btn danger" id="pg-stop" type="button" hidden>停止</button></div>'
    + '</div>'
    + '</div>';

  const paintModels = (ids) => {
    const sel = $('#pg-model');
    const cur = sel.value;
    const list = ids || [];
    const opts = ['<option value="auto">auto · 自动调度（类别 1）</option>', '<option value="autof">autof · 自动调度（类别 2）</option>', '<option value="autom">autom · 自动调度（类别 3）</option>']
      .concat(list.filter((x) => !['auto', 'autof', 'autom'].includes(x)).map((x) => '<option value="' + esc(x) + '">' + esc(x) + '</option>'));
    sel.innerHTML = opts.join('');
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  };
  api('/v1/models').then((r) => paintModels((r.data || []).map((x) => x.id))).catch(() => { /* ignore */ });

  const thread = $('#pg-thread');
  const addBubble = (role) => {
    const el = document.createElement('div');
    el.className = 'pgc-msg ' + (role === 'user' ? 'user' : 'bot');
    el.innerHTML = '<div class="pgc-role">' + (role === 'user' ? '你' : '助手') + '</div><div class="pgc-text"></div>';
    thread.appendChild(el);
    thread.scrollTop = thread.scrollHeight;
    return el.querySelector('.pgc-text');
  };

  const send = async () => {
    if (S.pgBusy) return;
    const text = $('#pg-input').value.trim();
    if (!text) return;
    const empty = $('.pgc-empty', thread);
    if (empty) empty.remove();
    $('#pg-input').value = '';
    addBubble('user').textContent = text;
    const botEl = addBubble('bot');
    botEl.textContent = '';
    S.pgBusy = true;
    $('#pg-send').disabled = true; $('#pg-stop').hidden = false;
    const ctrl = new AbortController();
    S.pgController = ctrl;
    const t0 = performance.now();
    let usageLine = '';
    try {
      const payload = {
        model: $('#pg-model').value,
        stream: true,
        messages: [],
      };
      const sys = $('#pg-system').value.trim();
      if (sys) payload.messages.push({ role: 'system', content: sys });
      payload.messages.push({ role: 'user', content: text });
      const temp = Number($('#pg-temp').value);
      if (Number.isFinite(temp)) payload.temperature = temp;
      const res = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        let msg = 'HTTP ' + res.status;
        try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) { /* ignore */ }
        throw new Error(msg);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let full = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop();
        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          try {
            const j = JSON.parse(data);
            const delta = ((j.choices || [])[0] || {}).delta || {};
            if (delta.content) { full += delta.content; botEl.textContent = full; thread.scrollTop = thread.scrollHeight; }
            if (j.usage) usageLine = '输入 ' + (j.usage.prompt_tokens || 0) + ' + 输出 ' + (j.usage.completion_tokens || 0) + ' tokens';
          } catch (e) { /* ignore */ }
        }
      }
      if (!full) botEl.textContent = '（空回复：可能 max_tokens 太小，或模型把额度用在思考上）';
      $('#pg-meta').textContent = fmtLatency(Math.round(performance.now() - t0)) + (usageLine ? ' · ' + usageLine : '');
    } catch (err) {
      if (err.name === 'AbortError') botEl.textContent += '\n（已停止）';
      else { botEl.textContent = '❌ ' + err.message; toast(err.message, 'err'); }
    } finally {
      S.pgBusy = false;
      $('#pg-send').disabled = false; $('#pg-stop').hidden = true;
      S.pgController = null;
    }
  };

  $('#pg-send').onclick = send;
  $('#pg-stop').onclick = () => { if (S.pgController) S.pgController.abort(); };
  $('#pg-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
}

/* ---------------- 请求日志 ---------------- */
async function renderLogs(view) {
  $('#topbar-actions').innerHTML = '<button class="btn sm" id="lg-refresh">刷新</button><button class="btn sm danger" id="lg-clear-top">清空日志</button>';
  view.innerHTML = ''
    + '<div class="toolbar">'
    + '<div class="chip-group" id="lg-chips"><button type="button" data-f="all" class="' + (S.logFilter === 'all' ? 'active' : '') + '">全部</button><button type="button" data-f="ok" class="' + (S.logFilter === 'ok' ? 'active' : '') + '">成功 200</button><button type="button" data-f="fail" class="' + (S.logFilter === 'fail' ? 'active' : '') + '">失败 / 切换</button></div>'
    + '<span class="count logs-meta" id="lg-meta">加载中…</span><span class="spacer"></span>'
    + '<label class="auto-refresh">自动刷新<span class="switch"><input type="checkbox" id="lg-auto" ' + (S.logAuto ? 'checked' : '') + '><span></span></span></label>'
    + '</div>'
    + '<div class="card table-card"><div class="table-scroll"><table class="data-table"><thead><tr><th>时间</th><th>类型</th><th>请求</th><th>模型</th><th>服务商</th><th>状态</th><th class="num">耗时</th><th class="num">Tokens</th><th>说明</th><th>详情</th></tr></thead><tbody id="lg-body"><tr class="empty-row"><td colspan="10">加载中…</td></tr></tbody></table></div></div>';
  const fetchLogs = async () => {
    const j = await api('/api/logs?limit=200');
    S.logs = (j.logs || []).slice().reverse();
  };
  const paintLogs = () => {
    const rows = S.logs.filter((l) => S.logFilter === 'all' || (S.logFilter === 'ok' ? l.ok : !l.ok));
    const meta = $('#lg-meta');
    if (meta) meta.textContent = '显示 ' + rows.length + ' / ' + S.logs.length + ' 条';
    const tbody = $('#lg-body');
    if (!tbody) return;
    tbody.innerHTML = rows.length ? rows.map((l, i) => '<tr data-lid="' + i + '">'
      + '<td class="mono-cell">' + esc(new Date((l.ts || 0) * 1000).toLocaleTimeString()) + '</td>'
      + '<td>' + (l.ok ? '<span class="badge ok">成功</span>' : '<span class="badge err">失败</span>') + '</td>'
      + '<td class="mono-cell">' + esc(l.requested || '-') + '</td>'
      + '<td>' + (l.model ? '<code class="chip-id">' + esc(l.model) + '</code>' : '—') + '</td>'
      + '<td>' + esc(l.provider_name || '—') + '</td>'
      + '<td>' + codeBadge(l.code) + '</td>'
      + '<td class="num">' + (l.ms || '-') + 'ms</td>'
      + '<td class="num">' + (l.tokens != null ? fmtNum(l.tokens) : '-') + '</td>'
      + '<td class="note-cell">' + esc(l.note || '') + '</td>'
      + '<td><button class="btn sm ghost" type="button">查看</button></td>'
      + '</tr>').join('') : '<tr class="empty-row"><td colspan="10">暂无日志</td></tr>';
  };
  await fetchLogs();
  paintLogs();
  $('#lg-body').onclick = (e) => {
    const tr = e.target.closest('tr[data-lid]');
    if (!tr) return;
    openLogDetail(S.logs[Number(tr.dataset.lid)]);
  };
  $('#lg-chips').onclick = (e) => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    S.logFilter = b.dataset.f;
    $$('#lg-chips button').forEach((x) => x.classList.toggle('active', x === b));
    paintLogs();
  };
  $('#lg-auto').onchange = (e) => { S.logAuto = e.target.checked; };
  $('#lg-refresh').onclick = async () => {
    try { $('#lg-refresh').classList.add('loading'); await fetchLogs(); paintLogs(); } catch (err) { toast(err.message, 'err'); }
    finally { $('#lg-refresh').classList.remove('loading'); }
  };
  const doClear = async () => {
    const ok = await confirmDialog({ title: '清空请求日志', confirmText: '清空', danger: true, message: '会清空本机保存的全部请求日志（data/logs.jsonl），不影响用量统计与配置。确定继续？' });
    if (!ok) return;
    try { await api('/api/logs/clear', { method: 'POST', body: {} }); S.logs = []; paintLogs(); toast('日志已清空'); }
    catch (err) { toast(err.message, 'err'); }
  };
  $('#lg-clear-top').onclick = doClear;
  S.timers.lg = setInterval(async () => {
    if (S.page !== 'logs' || !S.logAuto) return;
    try { await fetchLogs(); if (S.page === 'logs') paintLogs(); } catch (e) { /* ignore */ }
  }, 3000);
}

function openLogDetail(l) {
  if (!l) return;
  const attempts = (l.attempts || []).map((a, i) => '<div class="lg-attempt">'
    + '<span class="lg-step">#' + (i + 1) + '</span><code>' + esc(a.model) + '</code>'
    + '<span class="badge ' + (a.status === 200 ? 'ok' : 'err') + '">' + esc(String(a.status)) + '</span>'
    + (a.ms ? '<span class="muted">' + a.ms + 'ms</span>' : '')
    + (a.error ? '<div class="lg-err">' + esc(a.error) + '</div>' : '')
    + '</div>').join('') || '<p class="muted">无尝试记录</p>';
  openModal({
    title: '请求详情',
    size: 'slim',
    body: '<div class="kv-grid">'
      + '<div class="kv-item"><span class="k">时间</span><span class="v">' + esc(new Date((l.ts || 0) * 1000).toLocaleString()) + '</span></div>'
      + '<div class="kv-item"><span class="k">请求模型</span><span class="v">' + esc(l.requested || '-') + '</span></div>'
      + '<div class="kv-item"><span class="k">最终命中</span><span class="v">' + esc(l.model || '-') + '</span></div>'
      + '<div class="kv-item"><span class="k">状态</span><span class="v">' + codeBadge(l.code) + '</span></div>'
      + '<div class="kv-item"><span class="k">耗时 / Tokens</span><span class="v">' + (l.ms || '-') + 'ms · ' + (l.tokens != null ? fmtNum(l.tokens) : '-') + '</span></div>'
      + (l.error ? '<div class="kv-item"><span class="k">错误</span><span class="v">' + esc(l.error) + '</span></div>' : '')
      + '</div>'
      + '<h3 class="lg-h">调用链</h3>' + attempts,
    footer: '<button class="btn primary" type="button" data-close>关闭</button>',
  });
}

/* ---------------- 全局设置 ---------------- */
async function renderSettings(view) {
  $('#topbar-actions').innerHTML = '<button class="btn primary sm" id="set-save-top">保存设置</button>';
  await loadConfig();
  const s = S.config.settings;
  const base = location.origin;
  const numField = (id, key, label, hint, attrs) => '<div class="field"><label>' + label + '</label><input type="number" id="' + id + '" data-setting="' + key + '" value="' + esc(s[key]) + '" ' + (attrs || '') + '><p class="hint">' + hint + '</p></div>';
  view.innerHTML = ''
    + '<div class="settings-stack">'
    + '<div class="card set-card"><div class="set-head"><h2>服务与接入</h2><p>客户端把请求发到这里。修改端口后需要重启服务进程才会监听新端口。</p></div>'
    + '<div class="form-grid">'
    + '<div class="field span-2"><label>接入地址（Base URL）</label><div class="endpoint-row"><code class="endpoint-url" id="set-endpoint-text">' + esc(base) + '/v1</code><button class="btn sm" type="button" id="set-copy-endpoint">复制</button></div><p class="hint">OpenAI SDK 的 base_url 填这个地址；对话请求路径为 /v1/chat/completions。</p></div>'
    + numField('s-port', 'port', '服务端口', '修改后需重启服务（python server.py）才会生效', 'min="1" max="65535" step="1"')
    + '<div class="field"><label>监听地址</label><input type="text" value="' + esc(s.host) + '" disabled><p class="hint">默认仅监听本机回环地址（127.0.0.1），管理界面与接口只对本机开放；要局域网调用可用 <code>--host 0.0.0.0</code> 启动。</p></div>'
    + '<div class="field span-2"><label>网关密钥（可选）</label><div class="key-row"><input type="password" id="s-gateway" placeholder="' + (s.has_gateway_key ? '留空保持不变（当前 ' + esc(s.gateway_key_masked) + '）' : '不设置则任何能访问本机端口的程序都可以调用 /v1/*') + '" autocomplete="new-password"><button class="btn" type="button" id="s-gateway-eye">显示</button>' + (s.has_gateway_key ? '<button class="btn danger" type="button" id="s-gateway-clear">清除</button>' : '') + '</div><p class="hint">设置后，调用 /v1/* 需要带请求头 Authorization: Bearer &lt;网关密钥&gt; 或 X-API-Key。</p></div>'
    + '</div></div>'
    + '<div class="card set-card"><div class="set-head"><h2>调度与限流（全局默认值）</h2><p>类别策略在「调度策略」页单独设置，没有覆盖时使用这里的默认值。这些参数改动后立即生效。</p></div><div class="form-grid">'
    + numField('s-max_queue_wait', 'max_queue_wait', '最长排队等待（秒）', '全部模型限流或冷却时，单次请求最多排队多久；超时返回 429。', 'min="0" max="300" step="1"')
    + numField('s-call_timeout', 'call_timeout', '上游调用超时（秒）', '单次上游调用的超时上限。', 'min="3" max="600" step="1"')
    + numField('s-cooldown', 'cooldown', '常规冷却（秒）', '密钥 / 权限异常（401/403）时冷却时长。', 'min="5" max="7200" step="10"')
    + numField('s-rate_cooldown_max', 'rate_cooldown_max', '429 冷却上限（秒）', '429 限流时冷却这么久再重试。', 'min="5" max="1800" step="5"')
    + numField('s-overload_cooldown', 'overload_cooldown', '过载冷却（秒）', '503 多表示免费模型临时过载，冷却这么久后重试。', 'min="1" max="1800" step="1"')
    + numField('s-net_cooldown', 'net_cooldown', '网络失败冷却（秒）', '网络层失败后的短冷却。', 'min="1" max="1800" step="1"')
    + numField('s-day_offset_hours', 'day_offset_hours', '配额日偏移（小时，相对 UTC）', 'RPD 每日额度何时重置。Gemini 按 UTC-8（北京时间 16:00 换日）填 -8；按北京时间零点重置填 8；按 UTC 填 0。', 'min="-12" max="14" step="1"')
    + '</div></div>'
    + '<div class="card set-card"><div class="set-head"><h2>数据与维护</h2><p>配置、用量与日志都保存在本机。</p></div>'
    + '<div class="path-list"><div class="path-row"><span class="k">配置文件</span><code>' + esc((S.config.paths || {}).config || 'config/router.json') + '</code></div>'
    + '<div class="path-row"><span class="k">用量持久化</span><code>' + esc((S.config.paths || {}).usage || 'data/usage.json') + '</code></div>'
    + '<div class="path-row"><span class="k">请求日志</span><code>' + esc((S.config.paths || {}).logs || 'data/logs.jsonl') + '</code></div></div>'
    + '<div class="data-actions">'
    + '<button class="btn" type="button" id="set-reset-usage">重置今日用量与冷却</button>'
    + '<button class="btn" type="button" id="set-clear-logs">清空请求日志</button></div></div>'
    + '<div class="save-bar"><span class="note">修改后点击保存；端口变更需要重启进程才会生效。</span>'
    + '<button class="btn" type="button" id="set-reload">还原</button><button class="btn primary" type="button" id="set-save">保存设置</button></div>'
    + '</div>';

  $('#set-copy-endpoint').onclick = () => copyText(base + '/v1', '已复制接入地址');
  $('#s-gateway-eye').onclick = () => {
    const inp = $('#s-gateway');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    $('#s-gateway-eye').textContent = show ? '隐藏' : '显示';
  };
  const clearGw = $('#s-gateway-clear');
  if (clearGw) clearGw.onclick = async () => {
    const ok = await confirmDialog({ title: '清除网关密钥', danger: true, confirmText: '清除', message: '清除后任何能访问本机端口的程序都可以直接调用 /v1 接口，确定继续？' });
    if (!ok) return;
    try { await api('/api/settings', { method: 'POST', body: { gateway_key: '__CLEAR__' } }); toast('网关密钥已清除'); await renderSettings(view); }
    catch (err) { toast(err.message, 'err'); }
  };
  const save = async () => {
    const payload = {};
    let bad = null;
    $$('[data-setting]', view).forEach((el) => {
      const raw = el.value.trim();
      if (raw === '') { bad = bad || el; return; }
      const n = Number(raw);
      if (!Number.isFinite(n)) { bad = bad || el; return; }
      payload[el.dataset.setting] = n;
    });
    if (bad) { toast('请检查数字项是否填写正确', 'warn'); bad.focus(); return; }
    const gw = $('#s-gateway').value.trim();
    if (gw) payload.gateway_key = gw;
    const btns = [$('#set-save-top'), $('#set-save')].filter(Boolean);
    btns.forEach((b) => { b.disabled = true; b.classList.add('loading'); });
    try {
      const res = await api('/api/settings', { method: 'POST', body: payload });
      if (res.restart_required) toast('设置已保存；端口变更需要重启服务后生效', 'warn');
      else toast('设置已保存并立即生效');
      await renderSettings(view);
    } catch (err) {
      toast(err.message, 'err');
      btns.forEach((b) => { b.disabled = false; b.classList.remove('loading'); });
    }
  };
  $('#set-save').onclick = save;
  $('#set-save-top').onclick = save;
  $('#set-reload').onclick = async () => { await renderSettings(view); toast('已还原为当前生效的设置'); };
  $('#set-reset-usage').onclick = async () => {
    const ok = await confirmDialog({ title: '重置今日用量', confirmText: '重置', message: '会把所有模型的当日 RPD 用量清零，并清除冷却状态（不清空最近 60 秒的 RPM 统计，避免立刻触发 429）。确定继续？' });
    if (!ok) return;
    try { await api('/api/usage/reset', { method: 'POST', body: {} }); toast('已重置今日用量与冷却'); await renderSettings(view); }
    catch (err) { toast(err.message, 'err'); }
  };
  $('#set-clear-logs').onclick = async () => {
    const ok = await confirmDialog({ title: '清空请求日志', confirmText: '清空', danger: true, message: '会清空本机保存的全部请求日志，不影响用量统计与配置。确定继续？' });
    if (!ok) return;
    try { await api('/api/logs/clear', { method: 'POST', body: {} }); toast('日志已清空'); }
    catch (err) { toast(err.message, 'err'); }
  };
}

/* ---------------- 接入说明 ---------------- */
async function renderDocs(view) {
  $('#topbar-actions').innerHTML = '';
  await loadConfig();
  const baseV1 = location.origin + '/v1';
  const gw = S.config.settings.has_gateway_key;
  const enabledIds = (S.config.models || []).filter((m) => m.enabled).map((m) => m.id).slice(0, 8);
  const authBlock = gw
    ? '<code>Authorization: Bearer &lt;你的网关密钥&gt;</code>'
    : '（当前未设置网关密钥，本机调用无需鉴权；建议在「全局设置」里配置）';
  view.innerHTML = ''
    + '<div class="docs-wrap">'
    + '<div class="card doc-card"><h2>1. 接入地址</h2>'
    + '<p>把任何 OpenAI SDK / 客户端的 <code>base_url</code> 指到：</p>'
    + '<div class="endpoint-row"><code class="endpoint-url">' + esc(baseV1) + '</code><button class="btn sm" id="doc-copy">复制</button></div>'
    + '<p class="hint">鉴权：' + authBlock + '</p></div>'
    + '<div class="card doc-card"><h2>2. curl 示例</h2>'
    + '<pre class="doc-code">curl ' + esc(baseV1) + '/chat/completions \\\n'
    + '  -H "Content-Type: application/json" \\\n'
    + (gw ? '  -H "Authorization: Bearer YOUR_KEY" \\\n' : '')
    + '  -d \'{"model":"auto","messages":[{"role":"user","content":"你好"}]}\'</pre>'
    + '<p class="hint"><code>model</code> 可填：具体模型 ID（' + (enabledIds.map(esc).join('、') || '暂无') + '…）或自动调度别名 <code>auto</code> / <code>autof</code> / <code>autom</code>。</p></div>'
    + '<div class="card doc-card"><h2>3. Python 示例</h2>'
    + '<pre class="doc-code">from openai import OpenAI\n'
    + 'client = OpenAI(base_url="' + esc(baseV1) + '", api_key="' + (gw ? 'YOUR_KEY' : 'not-needed') + '")\n'
    + 'resp = client.chat.completions.create(\n'
    + '    model="auto",\n'
    + '    messages=[{"role": "user", "content": "你好"}],\n'
    + ')\n'
    + 'print(resp.choices[0].message.content)</pre></div>'
    + '<div class="card doc-card"><h2>4. 自动调度别名</h2>'
    + '<div class="table-scroll"><table class="data-table"><thead><tr><th>别名</th><th>类别</th><th>含义</th></tr></thead><tbody>'
    + MODEL_CATEGORIES.map((c) => '<tr><td><code>' + c.alias + '</code></td><td>类别 ' + c.id + '</td><td>' + esc(c.name) + '</td></tr>').join('')
    + '</tbody></table></div>'
    + '<p class="hint">想让某个别名只用一个模型：到「调度策略」页设置「固定模型」。</p></div>'
    + '<div class="card doc-card"><h2>5. 常见状态码</h2>'
    + '<div class="table-scroll"><table class="data-table"><thead><tr><th>状态码</th><th>含义</th><th>建议</th></tr></thead><tbody>'
    + '<tr><td><span class="badge ok">200</span></td><td>成功</td><td>—</td></tr>'
    + '<tr><td><span class="badge err">400</span></td><td>请求参数错误（上游返回透传）</td><td>检查 messages / max_tokens 等</td></tr>'
    + '<tr><td><span class="badge err">401</span></td><td>网关密钥不对</td><td>核对 Authorization 头</td></tr>'
    + '<tr><td><span class="badge err">404</span></td><td>模型名不存在</td><td>看「模型路由」里的对外 id</td></tr>'
    + '<tr><td><span class="badge warn">429</span></td><td>全部模型限流 / 冷却 / 失败</td><td>稍后重试；或提高限额 / 启用更多模型</td></tr>'
    + '<tr><td><span class="badge err">502</span></td><td>上游网络不可达</td><td>检查本机代理与网络</td></tr>'
    + '</tbody></table></div></div>'
    + '</div>';
  $('#doc-copy').onclick = () => copyText(baseV1, '已复制接入地址');
}

/* ---------------- 启动 ---------------- */
async function boot() {
  // 侧栏收起
  const sideToggle = $('#side-toggle');
  if (sideToggle) {
    sideToggle.onclick = () => {
      document.getElementById('app').classList.toggle('side-collapsed');
      sideToggle.textContent = document.getElementById('app').classList.contains('side-collapsed') ? '›' : '‹';
    };
  }
  // 健康灯与端点
  const refreshSide = async () => {
    try {
      const h = await api('/health');
      $('.signal-dot').style.background = 'var(--signal)';
      $('#side-status-text').textContent = '服务运行中 · ' + h.models + ' 模型';
    } catch (e) {
      const dot = $('.signal-dot');
      if (dot) dot.style.background = 'var(--bad)';
      const t = $('#side-status-text');
      if (t) t.textContent = '连接中断';
    }
    $('#side-endpoint').textContent = location.host || '127.0.0.1:8010';
  };
  refreshSide();
  setInterval(refreshSide, 10000);
  window.addEventListener('hashchange', route);
  await route();
}

boot();
