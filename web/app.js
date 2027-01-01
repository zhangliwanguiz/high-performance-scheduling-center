'use strict';

/* ============================================================
 * 代理调度中心 · 前端（原生 JS，无任何外部依赖）
 * ============================================================ */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');
const fmtLogTokens = (l) => (l && l.tokens ? (l.tokens_estimated ? '≈' : '') + fmtNum(l.tokens) : '—');
const fmtCompact = (n) => {
  n = Number(n || 0);
  if (n >= 1e8) return (n / 1e8).toFixed(1).replace(/\.0$/, '') + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + '万';
  return String(n);
};
const fmtBytes = (n) => {
  n = Number(n || 0);
  if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2).replace(/\.?0+$/, '') + ' GB';
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
  return Math.round(n) + ' B';
};
const fmtLatency = (ms) => {
  ms = Number(ms || 0);
  if (ms >= 1000) return (ms / 1000).toFixed(2).replace(/\.?0+$/, '') + 's';
  return Math.round(ms) + 'ms';
};
const fmtPrio = (p) => (Number.isInteger(+p) ? String(+p) : Number(p || 0).toFixed(1));
const pad2 = (n) => String(n).padStart(2, '0');
const nowTime = () => { const d = new Date(); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); };
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-._]+|[-._]+$/g, '').slice(0, 56);

const I = {
  models: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/></svg>',
  tokens: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h8l-1 8 11-13h-8l1-7Z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
  balance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M7 21h10M4 7h16"/><path d="m4 7-3 6h6L4 7Zm16 0-3 6h6l-3-6Z"/></svg>',
  zap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 10-13h-7l1-7Z"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.8l6.5-.9L12 3Z"/></svg>',
  leaf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 3.5C11 3.5 4 7.5 4 14.5a6 6 0 0 0 6 6c7 0 10.5-7 10.5-17Z"/><path d="M4.5 20.5c3-5.5 7-8.5 12-10.5"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
};

/* 模型类别：自动调度别名只在对应类别内选模型 */
const MODEL_CATEGORIES = [
  { id: 1, name: '免费谷歌等好用模型', alias: 'auto', cls: 'ok' },
  { id: 2, name: '付费模型', alias: 'autof', cls: 'warn' },
  { id: 3, name: '硅基流动免费小模型', alias: 'autom', cls: 'info' },
];
const modelCategory = (m) => {
  const n = Number(m && m.category);
  return MODEL_CATEGORIES.some((c) => c.id === n) ? n : 1;
};
/* 某个模型被固定给了哪些别名（如 ['auto'] / ['autom']），用于模型列表展示「固定给 autom」徽章 */
function pinnedAliasesForModel(m, settings) {
  const out = [];
  if (!m || !settings) return out;
  const mm = (settings.manual_models && typeof settings.manual_models === 'object') ? settings.manual_models : {};
  MODEL_CATEGORIES.forEach((c) => {
    const id = mm[c.alias] || (c.alias === 'auto' ? (settings.manual_model || '') : '');
    if (id && id === m.id) out.push(c.alias);
  });
  return out;
}
const modelCategoryInfo = (m) => MODEL_CATEGORIES.find((c) => c.id === modelCategory(m)) || MODEL_CATEGORIES[0];

const S = {
  config: null,
  overview: null,
  health: null,
  stats: null,
  logs: [],
  page: null,
  tickTimer: null,
  modalOnClose: null,
  mFilters: { search: '', provider: 'all', status: 'all', category: 'all' },
  logFilter: 'all',
  logAuto: true,
  strategy: null,
  strategySeq: 0,
  strategySaved: null,
  strategyCat: 1,
  strategyHover: false,
  strategyTimer: null,
  chat: [],
  chatBusy: false,
  chatMeta: null,
};

/* 调度策略场景预设：点击即用，参数全部落在后端校验范围内 */
const STRATEGY_PRESETS = [
  {
    id: 'balanced', name: '均衡通用', tone: 'blue', icon: 'balance',
    for: '日常混合请求',
    desc: '负载、延迟、分散三者兼顾，绝大多数场景直接用这套。',
    values: { sched_mode: 'score', w_rpm: 8, w_tpm: 4, w_inflight: 2, w_latency: 5, w_recent: 1, rpm_margin_pct: 10, max_queue_wait: 15 },
  },
  {
    id: 'fast', name: '速度优先', tone: 'green', icon: 'zap',
    for: '对话 / 在线试聊',
    desc: '重罚延迟、少避让，优先让响应最快的模型接单，结果来得更即时。',
    values: { sched_mode: 'score', w_rpm: 3, w_tpm: 2, w_inflight: 1, w_latency: 18, w_recent: 0.5, rpm_margin_pct: 8, max_queue_wait: 10 },
  },
  {
    id: 'spread', name: '额度均摊', tone: 'violet', icon: 'grid',
    for: '批量 / 高并发',
    desc: '重罚占用与刚用过的模型，把请求摊到更多模型上，避免单个模型先撞限额。',
    values: { sched_mode: 'score', w_rpm: 16, w_tpm: 10, w_inflight: 8, w_latency: 3, w_recent: 14, rpm_margin_pct: 20, max_queue_wait: 20 },
  },
  {
    id: 'priority', name: '质量优先', tone: 'amber', icon: 'star',
    for: '重要 / 高质量任务',
    desc: '严格按优先级选模型，排名靠前的模型优先接单，不看实时负载。',
    values: { sched_mode: 'priority', w_rpm: 0, w_tpm: 0, w_inflight: 0, w_latency: 0, w_recent: 0, rpm_margin_pct: 10, max_queue_wait: 15 },
  },
  {
    id: 'thrift', name: '额度精打细算', tone: 'rose', icon: 'leaf',
    for: '免费额度长期用',
    desc: '预留更宽的 RPM 余量、拉长排队，尽量把每个模型的额度用满再换，适合免费层长期跑。',
    values: { sched_mode: 'score', w_rpm: 4, w_tpm: 3, w_inflight: 1, w_latency: 4, w_recent: 8, rpm_margin_pct: 30, max_queue_wait: 40 },
  },
  {
    id: 'throughput', name: '并发吞吐优先', tone: 'teal', icon: 'bolt',
    for: '最大并发 / 突发洪峰',
    desc: '把每个可接单模型的并发槽位打满：并发惩罚拉到最大，RPM 只留 5% 余量，排队放宽到 60 秒，突发请求尽量不丢。配合「模型路由」调大并发上限效果最佳。',
    values: { sched_mode: 'score', w_rpm: 2, w_tpm: 2, w_inflight: 20, w_latency: 1, w_recent: 5, rpm_margin_pct: 5, max_queue_wait: 60 },
  },
];

/* 预设匹配：只有 8 项参数与预设完全一致时才标记为「当前生效」，
   用户手动微调任意一项后自动显示为自定义，避免误判。 */
const STRATEGY_KEYS = ['sched_mode', 'w_rpm', 'w_tpm', 'w_inflight', 'w_latency', 'w_recent', 'rpm_margin_pct', 'max_queue_wait'];

function strategyPresetMatches(p, saved) {
  if (!saved) return false;
  return STRATEGY_KEYS.every((k) => {
    if (k === 'sched_mode') return p.values[k] === saved[k];
    const a = Number(p.values[k]), b = Number(saved[k]);
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9;
  });
}

function activeStrategyPresetId(saved) {
  const hit = STRATEGY_PRESETS.find((p) => strategyPresetMatches(p, saved));
  return hit ? hit.id : '';
}

/* 折叠面板：展开状态记到 localStorage，刷新页面/自动刷新后保持；没记录过则用默认值 */
function stFoldOpen(id, dft) {
  try {
    const v = localStorage.getItem('rd.stFold.' + id);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch (err) { /* 隐私模式等忽略 */ }
  return !!dft;
}

function stFoldHead(title, sumId, sumText, id, dft) {
  return '<summary class="st-fold-summary"><span class="st-fold-arrow" aria-hidden="true">' + I.chevron + '</span>'
    + '<span class="st-fold-title">' + title + '</span>'
    + '<span class="st-fold-sumbox" id="' + sumId + '">' + esc(sumText || '') + '</span></summary>';
}

function strategyPresetsHTML(saved) {
  const curId = activeStrategyPresetId(saved);
  const hit = STRATEGY_PRESETS.find((p) => p.id === curId);
  const curText = hit ? '当前：' + hit.name : '当前：自定义参数';
  return '<details class="card st-fold st-preset-card" id="st-presets" data-fold="presets"' + (stFoldOpen('presets', false) ? ' open' : '') + '>'
    + stFoldHead('一键场景预设<span class="section-sub">只作用于当前类别；点一下即套用、保存、生效</span>', 'st-preset-current', curText, 'presets', false)
    + '<div class="st-fold-body">'
    + '<p class="hint st-fold-intro">每张卡片是一组调好的调度参数，覆盖常见场景。点击后自动填入下方参数、保存到当前类别并刷新预览；之后仍可手动微调。</p>'
    + '<div class="st-preset-grid">' + STRATEGY_PRESETS.map((p) => {
      const chips = p.values.sched_mode === 'priority'
        ? ['严格优先级', '余量 ' + p.values.rpm_margin_pct + '%', '排队 ' + p.values.max_queue_wait + 's']
        : ['延迟 ' + fmtWeight(p.values.w_latency), '避让 ' + fmtWeight(p.values.w_recent),
           '余量 ' + p.values.rpm_margin_pct + '%', '排队 ' + p.values.max_queue_wait + 's'];
      return '<button class="st-preset tone-' + p.tone + '" type="button" data-preset="' + esc(p.id) + '" aria-pressed="false"'
        + (p.id === curId ? ' aria-current="true"' : '') + '>'
        + '<span class="st-preset-top"><span class="st-preset-icon">' + (I[p.icon] || I.bolt) + '</span>'
        + '<span class="st-preset-state">点击切换</span></span>'
        + '<span class="st-preset-name">' + esc(p.name) + '</span>'
        + '<span class="st-preset-for">适用：' + esc(p.for) + '</span>'
        + '<span class="st-preset-desc">' + esc(p.desc) + '</span>'
        + '<span class="st-preset-chips">' + chips.map((c) => '<span>' + esc(c) + '</span>').join('') + '</span>'
        + '</button>';
    }).join('') + '</div></div></details>';
}

function paintStrategyPresets() {
  const wrap = $('#st-presets');
  if (!wrap) return;
  const activeId = activeStrategyPresetId(S.strategySaved);
  $$('.st-preset', wrap).forEach((el) => {
    const on = el.dataset.preset === activeId;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
    const state = $('.st-preset-state', el);
    if (state) state.textContent = on ? '当前生效' : '点击切换';
  });
  const cur = $('#st-preset-current');
  if (cur) {
    const hit = STRATEGY_PRESETS.find((p) => p.id === activeId);
    cur.textContent = hit ? '当前：' + hit.name : '当前：自定义参数';
    cur.classList.toggle('custom', !hit);
  }
}

/* 把一组策略值写进当前类别面板的控件 */
function fillStrategyControls(v) {
  if (!v) return;
  const setVal = (sel, val) => { const el = $(sel); if (el && val !== undefined && val !== null) el.value = val; };
  setVal('#st-mode', v.sched_mode);
  setVal('#st-w-rpm', v.w_rpm);
  setVal('#st-w-tpm', v.w_tpm);
  setVal('#st-w-inflight', v.w_inflight);
  setVal('#st-w-latency', v.w_latency);
  setVal('#st-w-recent', v.w_recent);
  setVal('#st-margin', v.rpm_margin_pct);
  setVal('#st-queue', v.max_queue_wait);
  setVal('#st-ai-goal', v.ai_goal);
  setVal('#st-ai-timeout', v.ai_timeout_s);
  if (Array.isArray(v.ai_commander_models)) {
    const want = new Set(v.ai_commander_models);
    $$('.st-ai-cmd-check').forEach((cb) => { cb.checked = want.has(cb.value); });
  }
  syncStrategyAiUI();
  updateStrategyFormula();
  syncStrategyDirty();
}

function applyStrategyPreset(p) {
  fillStrategyControls(p.values);
  refreshStrategy(true);
}

/* ---------------- AI 智能调度（指挥模型）--------------- */
function strategyModeLabel(mode) {
  if (mode === 'priority') return '严格优先级';
  if (mode === 'ai') return 'AI 智能调度';
  return '综合评分';
}

const AI_GOAL_PRESETS = [
  { id: 'balanced', name: '均衡省额度', text: '综合任务类型、回答质量、响应速度与实时额度选择最合适的模型；额度、RPM、TPM 或并发紧张的模型尽量避开，把请求均衡分摊到能力匹配的模型上。' },
  { id: 'quality', name: '质量优先', text: '以回答质量和任务匹配度为先：代码、调试、数学推理、长文写作优先能力更强的模型；只有当更强模型冷却、限流或额度不足时才降级到轻量模型。' },
  { id: 'speed', name: '速度优先', text: '以响应速度和低延迟为先：简单对话、短问答优先轻量、低延迟且额度充裕的模型；只有复杂任务才使用更强但更慢的模型。' },
  { id: 'code', name: '代码/推理优先', text: '编程、调试、数学和复杂推理任务优先选择代码/推理能力更强的模型，并确认其额度与并发可接单；简单闲聊和短文本任务仍交给轻量模型，避免浪费高价值额度。' },
  { id: 'thrift', name: '省额度精打细算', text: '优先使用今日 RPD 剩余多、RPM/TPM 占用低、额度充足的模型；把接近限额的模型留给高价值任务或额度刷新后再用，尽量减少 429 与排队。' },
  { id: 'light', name: '翻译/短文本轻量', text: '翻译、摘要、分类、抽取、改写等轻量任务优先便宜快速的轻量模型，避免占用高价值模型额度；只有长文或复杂要求才升级到强模型。' },
];

function strategyAiPanelHTML(data, saved, catId) {
  const selected = Array.isArray(saved.ai_commander_models) ? saved.ai_commander_models : [];
  const selSet = new Set(selected);
  const all = [];
  const seen = new Set();
  strategyAllModels(data).forEach((m) => { if (m && m.id && !seen.has(m.id)) { seen.add(m.id); all.push(m); } });
  const candidates = all.filter((m) => m.enabled && (m.ai_commander_eligible !== false || selSet.has(m.id)));
  const rec = candidates.filter((m) => m.ai_recommended);
  const others = candidates.filter((m) => !m.ai_recommended);
  const sortFn = (a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.id).localeCompare(String(b.id));
  rec.sort(sortFn); others.sort(sortFn);
  const cmdRow = (m) => {
    const stMeta = m.eligible ? ['可接单', 'ok'] : (ST_STATUS[m.status] || [m.status || '不可用', 'off']);
    const rpdTxt = m.rpd_limit > 0
      ? 'RPD 剩 ' + fmtNum(m.rpd_remaining != null ? m.rpd_remaining : Math.max(0, (m.rpd_limit || 0) - (m.rpd_used || 0))) + '/' + fmtNum(m.rpd_limit)
      : 'RPD 不限';
    const rpmTxt = m.rpm_limit > 0 ? ' · RPM ' + fmtNum(m.rpm_used) + '/' + fmtNum(m.rpm_eff) : '';
    const catTxt = (MODEL_CATEGORIES.find((c) => c.id === modelCategory(m)) || {}).name || ('类别 ' + modelCategory(m));
    const provTxt = String(m.provider_name || '');
    const catExtra = provTxt && catTxt.indexOf(provTxt) >= 0 ? catTxt.replace(provTxt, '').replace(/^[·\s-]+/, '') : catTxt;
    const metaParts = [];
    if (provTxt) metaParts.push(provTxt);
    if (m.ai_siliconflow && provTxt.indexOf('硅基') < 0) metaParts.push('硅基流动');
    if (catExtra) metaParts.push(catExtra);
    if (Array.isArray(m.tags) && m.tags.length) metaParts.push(m.tags.slice(0, 3).join(' / '));
    return '<label class="st-ai-cmd' + (selSet.has(m.id) ? ' is-checked' : '') + '" data-ai-cmd-row="' + esc(m.id) + '">'
      + '<input type="checkbox" class="st-ai-cmd-check" value="' + esc(m.id) + '"' + (selSet.has(m.id) ? ' checked' : '') + '>'
      + '<span class="st-ai-cmd-box" aria-hidden="true"></span>'
      + '<span class="st-ai-cmd-main"><b>' + esc(m.display_name || m.id) + '</b><code>' + esc(m.id) + '</code></span>'
      + '<span class="st-ai-cmd-meta">' + esc(metaParts.join(' · ')) + '</span>'
      + '<span class="st-ai-cmd-life"><span class="badge ' + stMeta[1] + ' plain">' + esc(stMeta[0]) + '</span>'
      + '<span class="st-ai-cmd-quota" title="实时额度">' + esc(rpdTxt + rpmTxt) + '</span></span>'
      + '</label>';
  };
  const group = (title, list, sub) => list.length
    ? '<div class="st-ai-cmd-group"><div class="st-ai-cmd-group-title">' + esc(title) + '<span>' + esc(sub) + '</span></div>'
      + list.map(cmdRow).join('') + '</div>'
    : '';
  const listHtml = (rec.length || others.length)
    ? group('推荐 · 硅基流动轻量对话模型', rec, rec.length ? '延迟低、免费额度大，适合当调度指挥官' : '暂无推荐模型')
      + group('其他已启用模型（也可作为指挥官）', others, '支持任意已启用对话模型')
    : '<p class="hint">当前没有可作为指挥官的已启用对话模型，请先到「模型路由」启用模型。</p>';
  return '<div class="st-ai-box" id="st-ai-box">'
    + '<div class="st-ai-head"><div><h3><span class="st-ai-spark" aria-hidden="true">✦</span>AI 智能调度 · 指挥官模型</h3>'
    + '<p class="hint">先由系统硬过滤掉冷却、RPD/RPM/TPM 超限、并发已满或能力不匹配的模型；再由你选择的指挥官模型读取<b>本次请求内容</b>与每个候选的<b>实时 RPD / RPM / TPM / 并发 / 延迟</b>，按你给的方向选出最合适的处理模型。指挥官只负责选模，不直接回答；失败/超时会自动换下一个指挥官，全部不可用则无缝回退综合评分，不影响请求成功。</p></div>'
    + '<span class="badge info plain">最多 8 个 · 自动容灾</span></div>'
    + '<div class="st-ai-grid">'
    + '<div class="st-ai-field"><div class="st-ai-label"><label>选择指挥模型</label><span class="hint-inline">可多选；被选中的模型默认不再作为本类别目标候选，避免既当裁判又当选手</span></div>'
    + '<div class="st-ai-selected" id="st-ai-selected"></div>'
    + '<div class="st-ai-cmd-list" id="st-ai-cmd-list">' + listHtml + '</div>'
    + '<div class="st-ai-cmd-foot"><span id="st-ai-cmd-count">已选 0 / 8</span><button class="link-btn" type="button" id="st-ai-clear">清空已选</button></div>'
    + '</div>'
    + '<div class="st-ai-field"><div class="st-ai-label"><label for="st-ai-goal">调度方向 / 效果目标</label><span class="hint-inline">留空使用默认「均衡省额度」目标</span></div>'
    + '<textarea id="st-ai-goal" class="st-ai-goal" rows="5" maxlength="600" placeholder="例如：代码和推理任务优先给强模型；日常闲聊用轻量快速的模型；额度紧张时优先避开快用完的模型…">' + esc(saved.ai_goal || '') + '</textarea>'
    + '<div class="st-ai-goal-chips" aria-label="调度目标快捷模板">' + AI_GOAL_PRESETS.map((g) => '<button type="button" class="st-ai-goal-chip" data-ai-goal="' + esc(g.id) + '">' + esc(g.name) + '</button>').join('') + '</div>'
    + '<div class="st-ai-field-row"><div><label for="st-ai-timeout">指挥调用超时（秒）</label><input type="number" id="st-ai-timeout" min="2" max="15" step="1" value="' + esc(saved.ai_timeout_s != null ? saved.ai_timeout_s : 6) + '"><p class="hint">超过该时间仍未返回就自动换下一个指挥官；2 ~ 15 秒。</p></div>'
    + '<div class="st-ai-flow"><span>① 硬约束过滤</span><i>→</i><span>② 指挥官选模</span><i>→</i><span>③ 发起调用</span><i>→</i><span>④ 失败换模型</span></div></div>'
    + '</div></div>'
    + '<div class="st-ai-live" id="st-ai-live"><div class="st-ai-live-empty">正在读取 AI 调度实时状态…</div></div>'
    + '</div>';
}

/* 把勾选状态同步到「已选指挥官」标签、计数与面板显隐（不重建列表，避免打断编辑） */
function syncStrategyAiUI() {
  const box = $('#st-ai-box');
  const mode = ($('#st-mode') && $('#st-mode').value) || 'score';
  if (box) box.classList.toggle('is-off', mode !== 'ai');
  const checks = $$('.st-ai-cmd-check');
  const chosen = checks.filter((cb) => cb.checked);
  const sel = $('#st-ai-selected');
  if (sel) {
    if (!chosen.length) {
      sel.innerHTML = '<span class="st-ai-selected-empty">尚未选择指挥官 · 至少勾选 1 个模型才会启用 AI 智能调度</span>';
    } else {
      sel.innerHTML = chosen.map((cb) => {
        const row = cb.closest('.st-ai-cmd');
        const b = row && row.querySelector('.st-ai-cmd-main b');
        const nm = b ? b.textContent : cb.value;
        return '<span class="st-ai-pill" data-ai-pill="' + esc(cb.value) + '"><b>' + esc(nm) + '</b><code>' + esc(cb.value) + '</code>'
          + '<button type="button" class="st-ai-pill-x" data-ai-remove="' + esc(cb.value) + '" aria-label="移除指挥官 ' + esc(nm) + '">×</button></span>';
      }).join('');
    }
  }
  const cnt = $('#st-ai-cmd-count');
  if (cnt) cnt.textContent = '已选 ' + chosen.length + ' / 8';
  checks.forEach((cb) => {
    const row = cb.closest('.st-ai-cmd');
    if (row) row.classList.toggle('is-checked', cb.checked);
  });
}

function paintStrategyAiLive(data) {
  const el = $('#st-ai-live');
  if (!el) return;
  const cat = Number((data && data.category) || S.strategyCat || 1);
  const bundle = ((data && data.categories) || {})[String(cat)] || {};
  const ai = bundle.ai || (data && data.ai) || {};
  const last = ai.last || null;
  const stats = ai.stats || {};
  const cmds = Array.isArray(ai.effective_commanders) ? ai.effective_commanders : [];
  const cmdHtml = cmds.length
    ? cmds.map((c) => {
      const stMeta = c.eligible ? ['可接单', 'ok'] : (ST_STATUS[c.status] || [c.status || '不可用', 'off']);
      const rpd = c.rpd_limit > 0 ? 'RPD 剩 ' + fmtNum(c.rpd_remaining != null ? c.rpd_remaining : 0) + '/' + fmtNum(c.rpd_limit) : 'RPD 不限';
      const rpm = c.rpm_limit > 0 ? ' · RPM ' + fmtNum(c.rpm_used || 0) + '/' + fmtNum(c.rpm_eff || 0) : '';
      return '<span class="st-ai-live-cmd" title="' + esc(c.provider_name || '') + '"><span class="badge ' + stMeta[1] + ' plain">' + esc(stMeta[0]) + '</span>'
        + '<b>' + esc(c.display_name || c.id) + '</b><code>' + esc(c.id) + '</code><span class="st-ai-live-quota">' + esc(rpd + rpm) + '</span></span>';
    }).join('')
    : '<span class="st-ai-live-warn">尚未配置可用指挥官：当前处于「AI 智能调度」模式时所有请求会自动回退综合评分；请在上方勾选至少 1 个指挥模型并保存。</span>';
  let lastHtml = '<div class="st-ai-last is-empty"><span class="st-ai-last-kicker">最近一次决策</span>还没有 AI 调度记录：下一次 <code>model=' + esc(data.alias || '') + '</code> 请求会触发指挥官选模。</div>';
  if (last) {
    if (last.ok && last.direct) {
      lastHtml = '<div class="st-ai-last is-ok"><span class="st-ai-last-kicker">最近一次决策 · ' + esc(last.time || '') + '</span>'
        + '<span class="badge ok plain">直接选择</span><b>' + esc(last.pick_name || last.pick) + '</b> <code>' + esc(last.pick) + '</code>'
        + '<span class="st-ai-last-reason">' + esc(last.reason || '仅 1 个可接单模型') + '</span></div>';
    } else if (last.ok) {
      lastHtml = '<div class="st-ai-last is-ok"><span class="st-ai-last-kicker">最近一次决策 · ' + esc(last.time || '') + '</span>'
        + '<span class="badge info plain">指挥官</span><b>' + esc(last.commander_name || last.commander) + '</b> <code>' + esc(last.commander) + '</code>'
        + '<span class="st-ai-last-arrow">→</span><b>' + esc(last.pick_name || last.pick) + '</b> <code>' + esc(last.pick) + '</code>'
        + '<span class="st-ai-last-reason">“' + esc(last.reason || '') + '”</span>'
        + '<span class="st-ai-last-meta">耗时 ' + fmtNum(last.ms || 0) + ' ms · 指挥消耗 ' + fmtNum(last.tokens || 0) + ' tokens</span></div>';
    } else if (last.fallback) {
      lastHtml = '<div class="st-ai-last is-fallback"><span class="st-ai-last-kicker">最近一次决策 · ' + esc(last.time || '') + '</span>'
        + '<span class="badge warn plain">已回退综合评分</span><span class="st-ai-last-reason">' + esc(last.error || '指挥官暂不可用') + '</span>'
        + '<span class="st-ai-last-meta">耗时 ' + fmtNum(last.ms || 0) + ' ms · 主请求不受影响</span></div>';
    } else {
      lastHtml = '<div class="st-ai-last is-empty"><span class="st-ai-last-kicker">最近一次决策 · ' + esc(last.time || '') + '</span>' + esc(last.error || '暂无可用候选') + '</div>';
    }
  }
  const statsHtml = '<div class="st-ai-stats">'
    + '<span>今日决策 <b>' + fmtNum((Number(stats.ok) || 0)) + '</b></span>'
    + '<span>直接选择 <b>' + fmtNum(Number(stats.direct) || 0) + '</b></span>'
    + '<span>回退评分 <b>' + fmtNum(Number(stats.fallback) || 0) + '</b></span>'
    + '<span>指挥官调用 <b>' + fmtNum(Number(stats.calls) || 0) + '</b></span>'
    + '<span>指挥 tokens <b>' + fmtNum(Number(stats.tokens) || 0) + '</b></span>'
    + '<span>平均耗时 <b>' + fmtNum(Number(stats.avg_ms) || 0) + ' ms</b></span>'
    + '</div>';
  const html = '<div class="st-ai-live-head"><span class="st-ai-live-title">指挥官实时状态</span><span class="hint">按已保存配置显示；顶部与预览每 2.5 秒刷新</span></div>'
    + '<div class="st-ai-live-cmds">' + cmdHtml + '</div>'
    + lastHtml + statsHtml;
  const sig = html;
  if (el.dataset.sig !== sig) { el.innerHTML = html; el.dataset.sig = sig; }
}

/* ---------------- 基础工具 ---------------- */
async function api(path, opts) {
  opts = opts || {};
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  let resp;
  try {
    resp = await fetch(path, init);
  } catch (err) {
    throw new Error('无法连接调度中心服务：' + err.message);
  }
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : {}; } catch (err) { data = null; }
  if (!resp.ok) {
    const msg = (data && data.error && (data.error.message || data.error)) || ('请求失败（HTTP ' + resp.status + '）');
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
  return data || {};
}

let toastSeq = 0;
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

async function copyText(text, okMsg) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(okMsg || '已复制');
    return true;
  } catch (err) {
    toast('复制失败，请手动选择文本复制', 'warn');
    return false;
  }
}

/* ---------------- 弹窗 ---------------- */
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
  if (typeof cb === 'function') cb();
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
    const finish = (v) => {
      if (done) return;
      done = true;
      S.modalOnClose = null;
      closeModal();
      resolve(v);
    };
    S.modalOnClose = () => finish(false);
    root.querySelector('[data-no]').addEventListener('click', () => finish(false));
    root.querySelector('[data-yes]').addEventListener('click', () => finish(true));
  });
}

/* ---------------- 状态与代码徽章 ---------------- */
function statusMeta(st) {
  const status = (st && st.status) || 'disabled';
  if (status === 'ready') return { label: '可用', cls: 'ok' };
  if (status === 'cooling') return { label: '冷却 ' + (st.cooling_sec || 0) + 's', cls: 'warn' };
  if (status === 'exhausted') return { label: '今日额度用尽', cls: 'err' };
  if (status === 'token_exhausted') return { label: 'Token 用尽', cls: 'err' };
  if (status === 'disabled') return { label: '已停用', cls: 'off' };
  if (status === 'nokey') return { label: '未配置密钥', cls: 'off' };
  if (status === 'provider_off') return { label: '服务商停用', cls: 'off' };
  return { label: status, cls: 'off' };
}

function codeBadge(code) {
  code = Number(code);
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

// 总 Token 额度剩余：0 = 不设上限；剩余按生命周期统计，不随每日 RPD 重置
function tokenRemainText(m) {
  const q = Number((m && m.token_quota) || 0);
  if (q <= 0) return '';
  const used = Number((m && m.token_used) || 0);
  const rem = m.token_remaining == null ? Math.max(0, q - used) : Math.max(0, Number(m.token_remaining));
  return '总 Token 剩 ' + fmtNum(rem) + '/' + fmtCompact(q);
}

function meterHTML(label, cls, used, limit, remain) {
  const unlim = !limit || limit <= 0;
  const pct = unlim ? 0 : Math.min(100, (used / limit) * 100);
  const hot = !unlim && pct >= 80;
  const val = unlim ? '不限 · ' + fmtCompact(used) : fmtCompact(used) + '/' + fmtCompact(limit)
    + (remain !== undefined && remain !== null ? ' · 剩' + fmtCompact(remain) : '');
  return '<div class="meter ' + cls + (hot ? ' hot' : '') + (unlim ? ' unlim' : '') + '"' + (label === 'RPD' ? ' title="今日 RPD 剩余 ' + (remain === null || remain === undefined ? '不限' : fmtNum(remain) + ' 次') + '"' : '') + '>'
    + '<span class="meter-label">' + label + '</span>'
    + '<div class="meter-bar"><i style="width:' + pct.toFixed(1) + '%"></i></div>'
    + '<span class="meter-val">' + val + '</span></div>';
}

/* ---------------- 路由 ---------------- */
const PAGES = [
  { id: 'overview', title: '概览', sub: '实时调度状态与累计用量', render: renderOverview, tick: tickOverview },
  { id: 'models', title: '模型路由', sub: '增删模型、调整限额与优先级，全部即时生效，无需改代码', render: renderModels },
  { id: 'strategy', title: '调度策略', sub: '三个类别各自设置调度策略，实时预览与模型排序', render: renderStrategy, tick: tickStrategy },
  { id: 'free-quota', title: '免费 AI 调用接口额度', sub: '聚合全网免费 AI API 额度与实时免费模型，自动刷新最新动态；查看哪些还有额度并前往领取', render: renderFreeQuota },
  { id: 'providers', title: '服务商', sub: '接入各平台与中转站，管理密钥、协议与出口代理', render: renderProviders },
  { id: 'playground', title: '在线试聊', sub: '用真实的调度链路发一条请求，验证配置是否生效', render: renderPlayground },
  { id: 'logs', title: '请求日志', sub: '每次上游尝试的状态、耗时与切换原因', render: renderLogs, tick: tickLogs },
  { id: 'settings', title: '全局设置', sub: '超时、冷却、配额日与出口代理，改完立即生效', render: renderSettings },
  { id: 'docs', title: '接入说明', sub: '把现有应用的 Base URL 指向调度中心即可', render: renderDocs },
];

function currentPage() {
  const raw = (location.hash || '#/overview').replace(/^#\/?/, '').split('?')[0] || 'overview';
  return PAGES.find((p) => p.id === raw) || PAGES[0];
}

function stopTick() {
  if (S.tickTimer) { clearInterval(S.tickTimer); S.tickTimer = null; }
}

async function route() {
  const page = currentPage();
  S.page = page.id;
  stopTick();
  // 离开免费额度页时释放其轮询定时器与弹窗引用，避免后台空跑
  if (window.FQ && typeof window.FQ.unmount === 'function') {
    try { window.FQ.unmount(); } catch (e) {}
  }
  $$('#nav .nav-item').forEach((a) => a.classList.toggle('active', a.dataset.page === page.id));
  $('#page-title').textContent = page.title;
  $('#page-sub').textContent = page.sub;
  $('#topbar-actions').innerHTML = '';
  const view = $('#view');
  view.onclick = null;
  view.onchange = null;
  view.oninput = null;
  view.onkeydown = null;
  // 在线试聊页占满视口高度（消息区内部滚动），其他页面恢复普通文档流
  document.body.classList.toggle('page-pg', page.id === 'playground');
  view.classList.toggle('view-pg', page.id === 'playground');
  view.innerHTML = '<div class="loading-block"><span class="spinner"></span>加载中…</div>';
  view.classList.remove('anim');
  void view.offsetWidth;
  view.classList.add('anim');
  try {
    await page.render(view);
  } catch (err) {
    view.innerHTML = '<div class="empty-card"><h3>加载失败</h3><p>' + esc(err.message) + '</p><button class="btn" id="reload-btn">重新加载</button></div>';
    const rb = $('#reload-btn');
    if (rb) rb.onclick = () => route();
    return;
  }
  if (page.tick) {
    S.tickTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && S.page === page.id && !$('#modal-root').innerHTML) {
        page.tick().catch(() => {});
      }
    }, 2500);
  }
}

/* ============================================================
 * 概览
 * ============================================================ */
async function refreshOverview() {
  S.overview = await api('/api/overview');
}

function paintOverview() {
  const ov = S.overview;
  if (!ov) return;
  const c = ov.counts;
  const d = ov.daily;

  const ob = $('#ov-onboard');
  if (ob && S.health) {
    paintHealthCard(ob);
  } else if (ob) {
    if (c.configured_providers === 0) {
      ob.innerHTML = '<div class="onboard-banner"><div class="onboard-icon">' + I.alert + '</div>'
        + '<div class="onboard-text"><strong>还没有可用的服务商密钥</strong><span>填入任意平台的 API Key（Gemini 免费额度、DeepSeek、OpenRouter 或自建中转站），模型即可开始接单。</span></div>'
        + '<button class="btn primary" id="ob-go">去配置服务商</button></div>';
      const go = $('#ob-go');
      if (go) go.onclick = () => { location.hash = '#/providers'; };
    } else if (c.ready_models === 0 && c.cooling === 0) {
      ob.innerHTML = '<div class="onboard-banner"><div class="onboard-icon">' + I.alert + '</div>'
        + '<div class="onboard-text"><strong>暂时没有可接单的模型</strong><span>模型可能被停用、额度用尽，或所属服务商未启用。到「模型路由」检查状态。</span></div>'
        + '<button class="btn primary" id="ob-go">查看模型路由</button></div>';
      const go = $('#ob-go');
      if (go) go.onclick = () => { location.hash = '#/models'; };
    } else {
      ob.innerHTML = '';
    }
  }

  const t = ov.totals || {};
  const kpis = [
    { label: '可用模型', value: fmtNum(c.ready_models), unit: '/ ' + c.enabled_models, sub: c.providers + ' 个服务商 · ' + c.configured_providers + ' 个已配置', icon: I.models, tone: 'green' },
    { label: '总输入 token 数', value: fmtNum(t.prompt_tokens), unit: '', sub: '累计提示词消耗 · 今日 ' + fmtNum(d.prompt_tokens), icon: I.tokens, tone: 'blue' },
    { label: '总输出 token 数', value: fmtNum(t.completion_tokens), unit: '', sub: '累计回复消耗 · 今日 ' + fmtNum(d.completion_tokens), icon: I.tokens, tone: 'violet' },
    { label: '总请求次数', value: fmtNum(t.requests), unit: '', sub: '成功 ' + fmtNum(t.ok) + ' · 失败 ' + fmtNum(t.fail) + ' · 自动切换 ' + fmtNum(t.failovers) + ' 次', icon: I.chat, tone: 'amber' },
  ];
  const kpiEl = $('#ov-kpis');
  if (kpiEl) {
    kpiEl.innerHTML = kpis.map((k) => '<div class="kpi-card"><div class="kpi-icon ' + k.tone + '">' + k.icon + '</div>'
      + '<div class="kpi-info"><div class="kpi-label">' + k.label + '</div>'
      + '<div class="kpi-value">' + k.value + (k.unit ? '<span class="unit">' + k.unit + '</span>' : '') + '</div>'
      + '<div class="kpi-sub">' + esc(k.sub) + '</div></div></div>').join('');
  }

  const mg = $('#ov-models');
  if (mg) {
    const list = ov.models.filter((m) => m.enabled);
    if (!list.length) {
      mg.innerHTML = '<div class="empty-card" style="grid-column:1/-1"><h3>没有启用中的模型</h3><p>到「模型路由」新建或启用模型。</p><button class="btn primary" id="ov-to-models">去添加模型</button></div>';
      const b = $('#ov-to-models');
      if (b) b.onclick = () => { location.hash = '#/models'; };
    } else {
      mg.innerHTML = list.map((m) => {
        const sm = statusMeta(m);
        const footRight = m.status === 'ready' ? '就绪' : (m.status === 'cooling' ? (m.cooling_sec + 's 后恢复') : (m.status === 'token_exhausted' ? 'Token 用尽' : (m.status === 'exhausted' ? '今日额度用尽' : (m.status === 'nokey' ? '待配置密钥' : '待命中'))));
        return '<article class="mcard" data-status="' + esc(m.status) + '" title="' + esc(m.note || '') + '">'
          + '<div class="mcard-top"><div class="mcard-title"><h3>' + esc(m.display_name) + '</h3><code>' + esc(m.id) + '</code></div>'
          + '<span class="badge ' + sm.cls + '">' + esc(sm.label) + '</span></div>'
          + '<div class="mcard-sub"><span>' + esc(m.provider_name) + '</span><span class="dot-sep"></span><span class="mono">优先级 ' + fmtPrio(m.priority) + '</span></div>'
          + modelTagsHTML(m, 3)
          + meterHTML('RPM', 'rpm', m.rpm_used, m.rpm_limit)
          + meterHTML('TPM', 'tpm', m.tpm_used, m.tpm_limit)
          + meterHTML('RPD', 'rpd', m.rpd_used, m.rpd_limit, m.rpd_remaining)
          + (Number(m.token_quota || 0) > 0 ? meterHTML('总Token', 'token', m.token_used, m.token_quota, m.token_remaining) : '')
          + '<div class="mcard-foot"><span>并发 ' + m.inflight + '/' + m.max_inflight + '</span><span>延迟 ' + fmtLatency(m.latency_ms) + '</span><span>' + footRight + '</span></div>'
          + '</article>';
      }).join('');
    }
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
      + '<td class="num">' + fmtLogTokens(l) + '</td>'
      + '<td class="note-cell">' + esc(l.note || '') + '</td></tr>').join('')
      : '<tr class="empty-row"><td colspan="7">还没有请求记录，去「在线试聊」发一条试试</td></tr>';
  }
}

async function renderOverview(view) {
  $('#topbar-actions').innerHTML = '<span class="live-chip"><i></i>LIVE</span><button class="btn sm" id="ov-refresh">刷新</button>';
  await Promise.all([refreshOverview(), loadHealthCheck()]);
  view.innerHTML = ''
    + '<div id="ov-onboard"></div>'
    + '<div class="kpi-grid" id="ov-kpis"></div>'
    + '<div class="section-head"><div><h2>实时模型状态<span class="section-sub">按优先级排序 · 每 2.5 秒自动刷新</span></h2></div></div>'
    + '<div class="model-grid" id="ov-models"></div>'
    + '<div class="section-head"><div><h2>最近请求<span class="section-sub">每次上游尝试都会记录</span></h2></div><a class="link" href="#/logs">查看全部 →</a></div>'
    + '<div class="card table-card"><div class="table-scroll"><table class="data-table"><thead><tr><th>时间</th><th>模型</th><th>服务商</th><th>状态</th><th class="num">耗时</th><th class="num">Tokens</th><th>说明</th></tr></thead><tbody id="ov-recent"></tbody></table></div></div>';
  paintOverview();
  const btn = $('#ov-refresh');
  if (btn) btn.onclick = async () => {
    try { btn.classList.add('loading'); await refreshOverview(); paintOverview(); toast('已刷新'); }
    catch (err) { toast(err.message, 'err'); }
    finally { btn.classList.remove('loading'); }
  };
}

async function loadHealthCheck() {
  try { S.health = await api('/api/health-check'); }
  catch (e) { S.health = null; }
}

function paintHealthCard(ob) {
  const h = S.health;
  const items = h.items || [];
  const risky = items.filter((x) => x.level === 'error' || x.level === 'warn').length;
  if (S.healthOpen === undefined) S.healthOpen = risky > 0;
  const ok = h.ok && items.length === 0;
  const cls = !h.ok ? 'err' : (risky > 0 ? 'warn' : 'ok');
  const badge = ok ? '状态良好' : (!h.ok ? '待处理 ' + items.filter((x) => x.level === 'error').length + ' 项' : risky + ' 项建议');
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
  } else if (ok) {
    html += '<div class="health-empty">服务商、模型、额度与依赖均正常，可以直接开始使用。</div>';
  }
  html += '</div>';
  ob.innerHTML = html;
  const toggle = $('#hc-toggle');
  if (toggle) toggle.onclick = () => { S.healthOpen = !S.healthOpen; paintHealthCard(ob); };
  const recheck = $('#hc-recheck');
  if (recheck) recheck.onclick = async () => {
    try { recheck.classList.add('loading'); await loadHealthCheck(); if (S.health) paintHealthCard(ob); toast('体检完成'); }
    catch (err) { toast(err.message, 'err'); }
    finally { recheck.classList.remove('loading'); }
  };
  ob.querySelectorAll('[data-hc-go]').forEach((btn) => {
    btn.onclick = () => { location.hash = '#/' + btn.dataset.hcGo; };
  });
}

async function tickOverview() {
  await refreshOverview();
  if (S.page === 'overview') paintOverview();
}

/* ============================================================
 * 模型路由
 * ============================================================ */
async function loadModelsData() {
  const results = await Promise.all([api('/api/config'), api('/api/stats')]);
  S.config = results[0];
  S.stats = results[1];
}

function modelAllSortedIds() {
  return S.config.models.slice().sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0)).map((m) => m.id);
}

function modelRows() {
  const statMap = new Map(((S.stats && S.stats.models) || []).map((m) => [m.id, m]));
  const list = S.config.models.slice()
    .map((m) => ({ m: m, st: statMap.get(m.id) || {} }))
    .sort((a, b) => (Number(b.m.priority) || 0) - (Number(a.m.priority) || 0));
  const q = S.mFilters.search.trim().toLowerCase();
  return list.filter((row) => {
    const m = row.m;
    const status = row.st.status || (m.enabled ? 'ready' : 'disabled');
    if (S.mFilters.provider !== 'all' && m.provider_id !== S.mFilters.provider) return false;
    if (S.mFilters.category !== 'all' && String(modelCategory(m)) !== String(S.mFilters.category)) return false;
    const f = S.mFilters.status;
    if (f === 'ready' && status !== 'ready') return false;
    if (f === 'cooling' && status !== 'cooling') return false;
    if (f === 'exhausted' && status !== 'exhausted') return false;
    if (f === 'token_exhausted' && status !== 'token_exhausted') return false;
    if (f === 'off' && ['ready', 'cooling', 'exhausted', 'token_exhausted'].includes(status)) return false;
    if (q) {
      const ci = modelCategoryInfo(m);
      const hay = [m.id, m.display_name, m.remote_name, m.note, (m.tags || []).join(' '), row.st.provider_name || '', ci.name, ci.alias].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function paintModelRows() {
  const rows = modelRows();
  const allIds = modelAllSortedIds();
  const countEl = $('#m-count');
  if (countEl) countEl.textContent = '共 ' + S.config.models.length + ' 个模型 · 当前显示 ' + rows.length + ' 个';
  const tbody = $('#m-body');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="9">没有匹配的模型</td></tr>';
    return;
  }
  const ordered = S.config.models.slice().sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0))
    .map((m) => ({ m: m, st: ((S.stats && S.stats.models) || []).find((x) => x.id === m.id) || {} }));
  const fullOrder = ordered.map((x) => x.m.id);
  tbody.innerHTML = rows.map((row) => {
    const m = row.m;
    const st = row.st;
    const sm = statusMeta(st);
    const idx = fullOrder.indexOf(m.id);
    const pinnedNow = pinnedAliasesForModel(m, S.config && S.config.settings);
    return '<tr data-id="' + esc(m.id) + '">'
      + '<td><div class="order-btns"><button type="button" data-act="up" title="上移" ' + (idx <= 0 ? 'disabled' : '') + '>▲</button><button type="button" data-act="down" title="下移" ' + (idx >= fullOrder.length - 1 ? 'disabled' : '') + '>▼</button></div></td>'
      + '<td><div class="model-cell"><strong>' + esc(m.display_name || m.id) + '</strong>'
      + (pinnedNow.length ? ' <span class="badge info plain st-pick-badge" title="model=' + esc(pinnedNow.join(' / ')) + ' 的请求会跳过路由直接使用该模型">固定给 ' + esc(pinnedNow.join(' / ')) + '</span>' : '')
      + (() => { const ci = modelCategoryInfo(m); return ' <span class="badge ' + ci.cls + ' plain m-cat-badge" title="类别 ' + ci.id + '：' + esc(ci.name) + '；自动调度 model=' + ci.alias + ' 只在类别 ' + ci.id + ' 内选模型">' + ci.alias + ' · ' + esc(ci.name) + '</span>'; })()
      + (m.tools === false ? ' <span class="badge warn plain" title="该模型不支持工具调用 / Function Calling；带 tools 的请求不会调度到它">无工具调用</span>' : '')
      + modelTagsHTML(m, 3) + '<div class="sub-line" title="' + esc(m.note || '') + '"><code>' + esc(m.id) + '</code>' + (m.note ? ' · ' + esc(m.note) : '') + '</div></div></td>'
      + '<td><span class="prov-chip type-' + esc(st.provider_type || 'openai') + '"><span>' + esc(st.provider_name || '未绑定') + '</span></span></td>'
      + '<td class="mono-cell">' + (m.rpm || '∞') + ' / ' + (m.tpm ? fmtCompact(m.tpm) : '∞') + ' / ' + (m.rpd ? fmtCompact(m.rpd) : '∞') + '<div class="sub-line">RPM / TPM / RPD'
      + (st && st.rpd_limit > 0 && st.rpd_remaining != null ? ' · 今日剩 ' + fmtNum(st.rpd_remaining) + ' 次' : '')
      + (tokenRemainText(st) ? '<div class="sub-line token-sub' + (st.token_exhausted ? ' out' : '') + '">' + tokenRemainText(st) + '</div>' : '') + '</div></td>'
      + '<td class="num">' + fmtPrio(m.priority) + '</td>'
      + '<td class="num">' + m.max_inflight + '<div class="sub-line">' + fmtLatency(st.latency_ms || (m.latency * 1000)) + '</div></td>'
      + '<td><span class="badge ' + sm.cls + '">' + esc(sm.label) + '</span></td>'
      + '<td><label class="switch"><input type="checkbox" data-act="toggle" ' + (m.enabled ? 'checked' : '') + '><span></span></label></td>'
      + '<td class="actions-cell">' + (Number(m.token_quota || 0) > 0 ? '<button class="btn sm ghost" type="button" data-act="tokreset" title="充值后清零该模型的 Token 已用量，今日 RPD 不受影响">清 Token</button>' : '')
      + '<button class="btn sm ghost" type="button" data-act="test">测试</button><button class="btn sm ghost" type="button" data-act="edit">编辑</button><button class="btn sm ghost danger-text" type="button" data-act="del">删除</button></td>'
      + '</tr>';
  }).join('');
}

async function refreshModelsView() {
  await loadModelsData();
  if (S.page === 'models') paintModelRows();
}

async function renderModels(view) {
  $('#topbar-actions').innerHTML = '<button class="btn sm" id="m-refresh">刷新</button><button class="btn primary sm" id="m-add">＋ 新建模型</button>';
  await loadModelsData();
  const provs = S.config.providers;
  const statusOptions = [['all', '全部状态'], ['ready', '可用'], ['cooling', '冷却中'], ['exhausted', '今日额度用尽'], ['token_exhausted', 'Token 用尽'], ['off', '已停用 / 未配置']];
  view.innerHTML = ''
    + '<div class="toolbar">'
    + '<div class="search-box">' + I.search + '<input type="text" id="m-search" placeholder="搜索模型 / ID / 服务商 / 备注" value="' + esc(S.mFilters.search) + '"></div>'
    + '<select id="m-provider"><option value="all">全部服务商</option>' + provs.map((p) => '<option value="' + esc(p.id) + '"' + (S.mFilters.provider === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select>'
    + '<select id="m-category"><option value="all">全部类别</option>' + MODEL_CATEGORIES.map((c) => '<option value="' + c.id + '"' + (String(S.mFilters.category) === String(c.id) ? ' selected' : '') + '>' + c.id + ' · ' + esc(c.name) + '（' + c.alias + '）</option>').join('') + '</select>'
    + '<select id="m-status">' + statusOptions.map((x) => '<option value="' + x[0] + '"' + (S.mFilters.status === x[0] ? ' selected' : '') + '>' + x[1] + '</option>').join('') + '</select>'
    + '<span class="spacer"></span><span class="count" id="m-count"></span></div>'
    + '<div class="card table-card"><div class="table-scroll"><table class="data-table">'
    + '<thead><tr><th>顺序</th><th>模型</th><th>服务商</th><th>限额 RPM / TPM / RPD · 总 Token</th><th class="num">优先级</th><th class="num">并发 / 延迟</th><th>状态</th><th>启用</th><th class="actions-cell">操作</th></tr></thead>'
    + '<tbody id="m-body"></tbody></table></div></div>'
    + '<p class="hint" style="margin-top:10px">「顺序」上下移动会按新顺序重写优先级（从头到尾步长 10）；限额填 0 表示不限。总 Token 额度是按模型累计的生命周期额度，不随每日 RPD 重置；额度用尽后该模型不再接单，充值到账后可点「清 Token」重新计数。优先级只是基础分，调度时还会实时扣减 RPM/TPM 占用、并发与延迟。类别决定自动调度范围：<code>model=auto</code> 只在类别 1（免费谷歌等好用模型）内选，<code>model=autof</code> 只在类别 2（付费模型）内选，<code>model=autom</code> 只在类别 3（硅基流动免费小模型）内选。要让某个别名的请求固定只用某一个模型，请到「调度策略」页选对应类别，在该页「固定模型」里设置。</p>';
  paintModelRows();

  const search = $('#m-search');
  search.addEventListener('input', () => { S.mFilters.search = search.value; paintModelRows(); });
  $('#m-provider').addEventListener('change', (e) => { S.mFilters.provider = e.target.value; paintModelRows(); });
  $('#m-category').addEventListener('change', (e) => { S.mFilters.category = e.target.value; paintModelRows(); });
  $('#m-status').addEventListener('change', (e) => { S.mFilters.status = e.target.value; paintModelRows(); });
  $('#m-refresh').onclick = async () => {
    const btn = $('#m-refresh');
    btn.classList.add('loading');
    try { await refreshModelsView(); toast('已刷新'); } catch (err) { toast(err.message, 'err'); }
    finally { btn.classList.remove('loading'); }
  };
  $('#m-add').onclick = () => {
    if (!S.config.providers.length) { toast('请先添加一个服务商', 'warn'); location.hash = '#/providers'; return; }
    openModelModal(null);
  };

  const tbody = $('#m-body');
  tbody.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = tr && tr.dataset.id;
    if (!id) return;
    const act = btn.dataset.act;
    if (act === 'edit') {
      const m = S.config.models.find((x) => x.id === id);
      if (m) openModelModal(m);
      return;
    }
    if (act === 'del') {
      const m = S.config.models.find((x) => x.id === id);
      const ok = await confirmDialog({
        title: '删除模型', danger: true, confirmText: '删除',
        message: '确定删除模型「' + (m ? (m.display_name || m.id) : id) + '」？删除后调用方再传该模型名会按 auto 自动调度。',
      });
      if (!ok) return;
      try { await api('/api/models/' + encodeURIComponent(id), { method: 'DELETE' }); toast('已删除模型'); await refreshModelsView(); }
      catch (err) { toast(err.message, 'err'); }
      return;
    }
    if (act === 'tokreset') {
      const m = S.config.models.find((x) => x.id === id);
      const ok = await confirmDialog({
        title: '重置 Token 用量',
        confirmText: '确认清零',
        message: '确定把「' + (m ? (m.display_name || m.id) : id) + '」的 Token 已用量清零？仅在新额度到账后使用；此操作不可撤销，今日 RPD 用量不会重置。',
      });
      if (!ok) return;
      btn.classList.add('loading'); btn.disabled = true;
      try {
        await api('/api/models/' + encodeURIComponent(id) + '/reset', { method: 'POST', body: { token: true } });
        toast('Token 用量已清零');
        await refreshModelsView();
      } catch (err) { toast(err.message, 'err'); }
      finally { btn.classList.remove('loading'); btn.disabled = false; }
      return;
    }
    if (act === 'test') {
      btn.classList.add('loading');
      btn.disabled = true;
      try {
        const res = await api('/api/models/' + encodeURIComponent(id) + '/test', { method: 'POST', body: {} });
        showModelTestResult(id, res);
        await refreshModelsView();
      } catch (err) { toast(err.message, 'err'); }
      finally { btn.classList.remove('loading'); btn.disabled = false; }
      return;
    }
    if (act === 'up' || act === 'down') {
      const ids = modelAllSortedIds();
      const i = ids.indexOf(id);
      const j = i + (act === 'up' ? -1 : 1);
      if (i < 0 || j < 0 || j >= ids.length) return;
      const tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp;
      btn.disabled = true;
      try { await api('/api/models/reorder', { method: 'POST', body: { ids: ids } }); await refreshModelsView(); toast('已调整顺序'); }
      catch (err) { toast(err.message, 'err'); btn.disabled = false; }
    }
  });
  tbody.addEventListener('change', async (e) => {
    const cb = e.target.closest('input[data-act="toggle"]');
    if (!cb) return;
    const tr = cb.closest('tr');
    const id = tr && tr.dataset.id;
    if (!id) return;
    cb.disabled = true;
    try {
      await api('/api/models/' + encodeURIComponent(id), { method: 'PUT', body: { enabled: cb.checked } });
      toast(cb.checked ? '模型已启用' : '模型已停用');
      await refreshModelsView();
    } catch (err) { cb.checked = !cb.checked; cb.disabled = false; toast(err.message, 'err'); }
  });
}

function nextPriority() {
  const max = (S.config.models || []).reduce((acc, m) => Math.max(acc, Number(m.priority) || 0), 0);
  return Math.round(max + 10);
}

function showModelTestResult(id, res) {
  const ok = !!res.ok;
  const body = '<div class="test-result-head"><div class="test-result-icon ' + (ok ? 'ok' : 'fail') + '">' + (ok ? '✓' : '!') + '</div>'
    + '<div><strong>' + (ok ? '模型响应正常' : '模型测试失败') + '</strong><span>' + esc(id) + (ok ? ' · 经真实上游调用（不占用调度额度）' : '') + '</span></div></div>'
    + (ok
      ? '<pre class="reply-box">' + esc(res.reply || '（空响应）') + '</pre>'
        + '<div class="kv-grid"><div class="kv-item"><span class="k">耗时</span><span class="v">' + res.latency_ms + ' ms</span></div>'
        + '<div class="kv-item"><span class="k">Total tokens</span><span class="v">' + ((res.usage && res.usage.total_tokens) || '—') + '</span></div>'
        + '<div class="kv-item"><span class="k">状态码</span><span class="v">HTTP ' + res.code + '</span></div></div>'
      : '<div class="pf-test-result show fail">' + esc(res.error || '未知错误') + '</div>');
  openModal({ title: '模型测试', size: 'slim', body: body, footer: '<button class="btn primary" type="button" data-close>关闭</button>' });
}

function openModelModal(existing) {
  const providers = S.config.providers;
  if (!providers.length) { toast('请先添加一个服务商', 'warn'); location.hash = '#/providers'; return; }
  const isEdit = !!existing;
  const m = existing || {
    id: '', provider_id: providers[0].id, remote_name: '', display_name: '',
    rpm: 15, tpm: 250000, rpd: 500, token_quota: 0, priority: nextPriority(), max_inflight: 4,
    latency: 1.0, timeout: 0, enabled: true, category: 1, tags: [], note: '', tools: true,
  };
  const body = ''
    + '<div class="form-grid">'
    + '<div class="field"><label>所属服务商</label><select id="mf-provider">' + providers.map((p) => '<option value="' + esc(p.id) + '"' + (p.id === m.provider_id ? ' selected' : '') + '>' + esc(p.name) + ((p.has_key || p.no_key) ? '' : '（未配置密钥）') + '</option>').join('') + '</select></div>'
    + '<div class="field"><label>类别（自动调度分组）</label><select id="mf-category">' + MODEL_CATEGORIES.map((c) => '<option value="' + c.id + '"' + (modelCategory(m) === c.id ? ' selected' : '') + '>' + c.id + ' · ' + esc(c.name) + '（model=' + c.alias + '）</option>').join('') + '</select>'
    + '<p class="hint">客户端传 <code>model=auto</code> 只在类别 1 内调度，<code>autof</code> 只在类别 2，<code>autom</code> 只在类别 3。</p></div>'
    + '<div class="field"><label>显示名称</label><input type="text" id="mf-display" value="' + esc(m.display_name) + '" placeholder="例如 Gemini 3.5 Flash-Lite" autocomplete="off"></div>'
    + '<div class="field"><label>上游模型名 <span style="font-weight:400;color:var(--muted)">remote_name</span></label>'
    + '<div class="key-row"><input type="text" id="mf-remote" value="' + esc(m.remote_name) + '" placeholder="服务商实际接受的模型名" autocomplete="off"><button class="btn" type="button" id="mf-fetch">拉取列表</button></div>'
    + '<select id="mf-remote-list" style="display:none;margin-top:6px"></select></div>'
    + '<div class="field"><label>公开模型 ID</label><input type="text" id="mf-id" value="' + esc(m.id) + '" placeholder="调用方传入的 model，留空自动生成" autocomplete="off" ' + (isEdit ? 'disabled' : '') + '>'
    + '<p class="hint">' + (isEdit ? '模型 ID 创建后不可修改。' : '仅字母、数字、点、下划线、冒号、短横线；auto / autof / autom 为保留字。') + '</p></div>'
    + '<div class="form-sep">限流与调度</div>'
    + '<div class="field"><label>RPM · 每分钟请求上限</label><input type="number" id="mf-rpm" min="0" step="1" value="' + m.rpm + '"><p class="hint">0 = 不限；实际会留约 10% 安全余量</p></div>'
    + '<div class="field"><label>TPM · 每分钟 Token 上限</label><input type="number" id="mf-tpm" min="0" step="1000" value="' + m.tpm + '"><p class="hint">0 = 不限；按输入 + 预计输出预占</p></div>'
    + '<div class="field"><label>RPD · 每日请求上限</label><input type="number" id="mf-rpd" min="0" step="1" value="' + m.rpd + '"><p class="hint">0 = 不限；付费中转站建议设为每日预算次数</p></div>'
    + '<div class="field"><label>总 Token 额度（生命周期）</label><input type="number" id="mf-token-quota" min="0" step="1000" value="' + (Number(m.token_quota || 0)) + '"><p class="hint">0 = 不限；按每个模型累计输入+输出 token，用尽后不再调度；不随每日 RPD 重置</p></div>'
    + '<div class="field"><label>优先级</label><input type="number" id="mf-priority" step="1" value="' + m.priority + '"><p class="hint">越高越优先；同时受实时占用与延迟影响</p></div>'
    + '<div class="field"><label>并发上限</label><input type="number" id="mf-inflight" min="1" step="1" value="' + m.max_inflight + '"><p class="hint">同时在途的最多请求数</p></div>'
    + '<div class="field"><label>初始延迟（秒）</label><input type="number" id="mf-latency" min="0" step="0.1" value="' + m.latency + '"><p class="hint">随成功调用动态更新（EWMA）</p></div>'
    + '<div class="field"><label>单独超时（秒）</label><input type="number" id="mf-timeout" min="0" step="1" value="' + m.timeout + '"><p class="hint">0 = 跟随全局自适应超时</p></div>'
    + '<div class="field"><label>备注</label><input type="text" id="mf-note" value="' + esc(m.note) + '" placeholder="例如：日常主力 / 高性价比 / 额度少请省用" autocomplete="off"></div>'
    + '<div class="span-2"><label>使用场景标签（可选，逗号分隔）</label><input type="text" id="mf-tags" value="' + esc((m.tags || []).join('，')) + '" placeholder="例如：日常主力，快速响应，高性价比" autocomplete="off"><p class="hint">用于筛选和选模型时快速识别：最多 8 个标签，每个不超过 20 字；会显示在模型路由、概览、调度策略和在线试聊下拉框中。</p></div>'
    + '<div class="span-2"><label class="check-line"><input type="checkbox" id="mf-enabled" ' + (m.enabled ? 'checked' : '') + '> 启用该模型（停用后不参与调度）</label></div>'
    + '<div class="span-2"><label class="check-line"><input type="checkbox" id="mf-tools" ' + (m.tools !== false ? 'checked' : '') + '> 支持工具调用 / Function Calling（取消后带 tools 的请求不会调度到该模型）</label></div>'
    + '</div>';
  const root = openModal({
    title: isEdit ? '编辑模型' : '新建模型',
    subtitle: isEdit ? '修改立即生效，无需重启服务' : '创建后立即加入调度链',
    body: body,
    size: 'wide',
    footer: '<button class="btn" type="button" data-close>取消</button><button class="btn primary" type="button" id="mf-save">' + (isEdit ? '保存修改' : '创建模型') + '</button>',
  });

  const q = (sel) => root.querySelector(sel);
  q('#mf-fetch').addEventListener('click', async () => {
    const btn = q('#mf-fetch');
    const pid = q('#mf-provider').value;
    btn.classList.add('loading'); btn.disabled = true;
    try {
      const data = await api('/api/providers/' + encodeURIComponent(pid) + '/remote-models');
      if (!data.models || !data.models.length) { toast(data.warning || '该服务商没有返回可用模型', 'warn'); return; }
      const sel = q('#mf-remote-list');
      sel.innerHTML = '<option value="">选择远端模型（共 ' + data.models.length + ' 个）…</option>' + data.models.map((x) => '<option value="' + esc(x) + '">' + esc(x) + '</option>').join('');
      sel.style.display = 'block';
      if (data.warning) toast(data.warning, 'warn');
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.classList.remove('loading'); btn.disabled = false; }
  });
  q('#mf-remote-list').addEventListener('change', (e) => {
    const v = e.target.value;
    if (!v) return;
    q('#mf-remote').value = v;
    const idEl = q('#mf-id');
    if (!isEdit && !idEl.value) { const s = slugify(v); if (s) idEl.value = s; }
    const disp = q('#mf-display');
    if (!disp.value) disp.value = v;
  });
  q('#mf-save').addEventListener('click', async () => {
    const numVal = (sel, def) => { const v = q(sel).value.trim(); const n = Number(v); return v !== '' && Number.isFinite(n) ? n : def; };
    const payload = {
      provider_id: q('#mf-provider').value,
      category: Number(q('#mf-category').value) || 1,
      remote_name: q('#mf-remote').value.trim(),
      rpm: numVal('#mf-rpm', 0),
      tpm: numVal('#mf-tpm', 0),
      rpd: numVal('#mf-rpd', 0),
      token_quota: numVal('#mf-token-quota', 0),
      priority: numVal('#mf-priority', 50),
      max_inflight: numVal('#mf-inflight', 4),
      latency: numVal('#mf-latency', 1),
      timeout: numVal('#mf-timeout', 0),
      tags: q('#mf-tags').value.trim(),
      note: q('#mf-note').value.trim(),
      enabled: q('#mf-enabled').checked,
      tools: q('#mf-tools').checked,
    };
    const display = q('#mf-display').value.trim();
    if (display) payload.display_name = display;
    if (!isEdit) {
      const idv = q('#mf-id').value.trim();
      if (idv) payload.id = idv;
    }
    if (!payload.remote_name) { toast('请填写上游模型名', 'warn'); q('#mf-remote').focus(); return; }
    const btn = q('#mf-save');
    btn.disabled = true; btn.classList.add('loading');
    try {
      if (isEdit) await api('/api/models/' + encodeURIComponent(existing.id), { method: 'PUT', body: payload });
      else await api('/api/models', { method: 'POST', body: payload });
      const createdId = payload.id || payload.remote_name;
      closeModal();
      toast(isEdit ? '模型已更新' : '模型已创建：' + createdId);
      await refreshModelsView();
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false; btn.classList.remove('loading');
    }
  });
}

/* ============================================================
 * 服务商
 * ============================================================ */
const PROVIDER_PRESETS = [
  { key: 'openai', name: 'OpenAI', type: 'openai', base_url: 'https://api.openai.com/v1', note: 'GPT 系列官方接口' },
  { key: 'anthropic', name: 'Anthropic Claude', type: 'anthropic', base_url: 'https://api.anthropic.com', note: 'Claude 原生协议' },
  { key: 'gemini', name: 'Google Gemini', type: 'openai', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', note: 'AI Studio 免费额度' },
  { key: 'deepseek', name: 'DeepSeek', type: 'openai', base_url: 'https://api.deepseek.com/v1', note: 'DeepSeek 系列' },
  { key: 'qwen', name: '通义千问', type: 'openai', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', note: '阿里云百炼兼容模式' },
  { key: 'zhipu', name: '智谱 GLM', type: 'openai', base_url: 'https://open.bigmodel.cn/api/paas/v4', note: 'GLM 系列' },
  { key: 'kimi', name: '月之暗面 Kimi', type: 'openai', base_url: 'https://api.moonshot.cn/v1', note: 'Moonshot 系列' },
  { key: 'siliconflow', name: '硅基流动', type: 'openai', base_url: 'https://api.siliconflow.cn/v1', note: '开源模型聚合' },
  { key: 'ark', name: '火山方舟', type: 'openai', base_url: 'https://ark.cn-beijing.volces.com/api/v3', note: '豆包 / 方舟模型' },
  { key: 'openrouter', name: 'OpenRouter', type: 'openai', base_url: 'https://openrouter.ai/api/v1', note: '海外模型聚合' },
  { key: 'groq', name: 'Groq', type: 'openai', base_url: 'https://api.groq.com/openai/v1', note: '超快推理' },
  { key: 'ollama', name: 'Ollama（本地）', type: 'openai', base_url: 'http://127.0.0.1:11434/v1', note: '本地模型，无需密钥', no_key: true, proxy: 'direct' },
  { key: 'custom', name: '自定义中转站', type: 'openai', base_url: '', note: '任意 OpenAI 兼容接口' },
];

function proxyLabel(p) {
  const map = { inherit: '跟随全局', auto: '自动探测', direct: '直连', url: '自定义' };
  const base = map[p.proxy] || p.proxy || '跟随全局';
  if (p.proxy === 'url' && p.proxy_url) return '自定义 · ' + p.proxy_url;
  return base;
}

function providerCard(p, models) {
  const letter = p.type === 'anthropic' ? 'A' : (p.type === 'gemini' ? 'G' : 'O');
  const keyText = p.no_key ? '无需密钥' : (p.has_key ? '已保存 · ' + p.api_key_masked : '未填写');
  const own = models.filter((m) => m.provider_id === p.id);
  const enabledCount = own.filter((m) => m.enabled).length;
  return '<article class="pcard" data-id="' + esc(p.id) + '">'
    + '<div class="pcard-head"><div class="pavatar type-' + esc(p.type) + '">' + letter + '</div>'
    + '<div class="pcard-title"><h3>' + esc(p.name) + '</h3><div class="pcard-chips">'
    + '<span class="pchip">' + esc(p.type_label) + '</span>'
    + (p.no_key ? '<span class="pchip">本地免密钥</span>' : '')
    + '<span class="badge ' + (p.enabled ? 'ok' : 'off') + '">' + (p.enabled ? '已启用' : '已停用') + '</span>'
    + '</div></div></div>'
    + '<div class="pcard-url" title="' + esc(p.base_url) + '">' + esc(p.base_url) + '</div>'
    + '<div class="pmeta">'
    + '<div class="pmeta-item"><span class="k">API Key</span><span class="v' + (p.has_key ? ' mono' : '') + '">' + esc(keyText) + '</span></div>'
    + '<div class="pmeta-item"><span class="k">模型</span><span class="v">' + own.length + ' 个（启用 ' + enabledCount + '）</span></div>'
    + '<div class="pmeta-item"><span class="k">出口代理</span><span class="v" title="' + esc(proxyLabel(p)) + '">' + esc(proxyLabel(p)) + '</span></div>'
    + '</div>'
    + (p.note ? '<p class="pcard-note" title="' + esc(p.note) + '">' + esc(p.note) + '</p>' : '')
    + '<div class="pcard-foot"><button class="btn sm" type="button" data-pact="test">测试连接</button><button class="btn sm ghost" type="button" data-pact="edit">编辑</button><span class="spacer"></span><button class="btn sm ghost danger-text" type="button" data-pact="del">删除</button></div>'
    + '</article>';
}

function paintProviders(view) {
  const providers = S.config.providers;
  const models = S.config.models;
  const html = providers.length
    ? '<div class="provider-grid">' + providers.map((p) => providerCard(p, models)).join('') + '</div>'
    : '<div class="empty-card"><h3>还没有服务商</h3><p>先接入一个 AI 平台或中转站，再从它的模型里挑选要调度的模型。</p><button class="btn primary" type="button" id="p-empty-add">＋ 添加服务商</button></div>';
  view.innerHTML = html + '<p class="hint" style="margin-top:14px">API Key 只保存在本机 config/router.json，界面与接口只显示末 4 位。修改后立即热生效，无需重启服务。</p>';
  const emptyBtn = $('#p-empty-add');
  if (emptyBtn) emptyBtn.onclick = () => openProviderModal(null);
}

async function refreshProvidersView(view) {
  S.config = await api('/api/config');
  if (S.page === 'providers') paintProviders(view);
}

async function renderProviders(view) {
  $('#topbar-actions').innerHTML = '<button class="btn primary sm" id="p-add">＋ 添加服务商</button>';
  S.config = await api('/api/config');
  paintProviders(view);
  $('#p-add').onclick = () => openProviderModal(null);

  view.onclick = async (e) => {
    const btn = e.target.closest('[data-pact]');
    if (!btn) return;
    const card = btn.closest('.pcard');
    const id = card && card.dataset.id;
    if (!id) return;
    const p = S.config.providers.find((x) => x.id === id);
    if (!p) return;
    const act = btn.dataset.pact;
    if (act === 'edit') { openProviderModal(p); return; }
    if (act === 'del') {
      const cnt = S.config.models.filter((m) => m.provider_id === id).length;
      const ok = await confirmDialog({
        title: '删除服务商', danger: true, confirmText: '删除',
        message: '确定删除服务商「' + p.name + '」？' + (cnt ? '它名下的 ' + cnt + ' 个模型会一并被删除，并且无法恢复。' : ''),
      });
      if (!ok) return;
      try {
        const res = await api('/api/providers/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('已删除服务商' + (res.deleted_models && res.deleted_models.length ? '，同时移除 ' + res.deleted_models.length + ' 个模型' : ''));
        await refreshProvidersView(view);
      } catch (err) { toast(err.message, 'err'); }
      return;
    }
    if (act === 'test') {
      btn.classList.add('loading'); btn.disabled = true;
      try {
        const res = await api('/api/providers/' + encodeURIComponent(id) + '/test', { method: 'POST', body: {} });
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
      + '<div class="kv-item"><span class="k">协议</span><span class="v">' + esc(p.type_label || p.type) + '</span></div></div>';
    if (res.warning) body += '<div class="pf-test-result show info" style="display:block">' + esc(res.warning) + '</div>';
    if (res.models && res.models.length) {
      body += '<div class="model-id-list" style="margin-top:12px">' + res.models.slice(0, 18).map((m) => '<span class="model-id-pill" style="cursor:default">' + esc(m) + '</span>').join('') + (res.models.length > 18 ? '<span class="model-id-pill" style="cursor:default">… 共 ' + res.models.length + ' 个</span>' : '') + '</div>';
    }
  } else {
    body += '<div class="pf-test-result show fail" style="display:block">' + esc(res.error || '未知错误') + '</div>';
  }
  openModal({ title: '服务商连接测试', size: 'slim', body: body, footer: '<button class="btn primary" type="button" data-close>关闭</button>' });
}

function openProviderModal(existing) {
  const isEdit = !!existing;
  const p = existing || {
    id: '', name: '', type: 'openai', base_url: '', has_key: false, api_key_masked: '',
    proxy: 'inherit', proxy_url: '', headers: {}, enabled: true, no_key: false, note: '',
  };
  const presetsHTML = !isEdit
    ? '<div class="preset-grid" id="pf-presets">' + PROVIDER_PRESETS.map((pr) => '<button type="button" class="preset" data-preset="' + pr.key + '"><span class="preset-name">' + esc(pr.name) + '</span><span class="preset-note">' + esc(pr.note) + '</span></button>').join('') + '</div>'
    : '';
  const headersText = p.headers && Object.keys(p.headers).length ? JSON.stringify(p.headers, null, 2) : '';
  const maskedKey = isEdit && p.has_key ? (p.api_key_masked || '••••••••') : '';
  const body = presetsHTML
    + '<div class="form-grid">'
    + '<div class="field"><label>名称</label><input type="text" id="pf-name" value="' + esc(p.name) + '" placeholder="例如 DeepSeek 官方 / 某某中转站" autocomplete="off"></div>'
    + '<div class="field"><label>协议类型</label><select id="pf-type">'
    + '<option value="openai">OpenAI 兼容（绝大多数平台 / 中转站）</option>'
    + '<option value="anthropic">Anthropic 原生（/v1/messages）</option>'
    + '<option value="gemini">Gemini 原生（generateContent）</option></select></div>'
    + '<div class="field span-2"><label>Base URL</label><input type="text" id="pf-base" value="' + esc(p.base_url) + '" placeholder="https://api.example.com/v1" autocomplete="off"><p class="hint" id="pf-base-hint"></p></div>'
    + '<div class="field span-2"><label>API Key</label>'
    + '<div class="key-row"><input type="' + (maskedKey ? 'text' : 'password') + '" id="pf-key" value="' + esc(maskedKey) + '" placeholder="' + (isEdit && p.has_key ? '留空保持当前密钥不变' : '粘贴平台或中转站提供的密钥') + '" autocomplete="new-password" spellcheck="false"><button class="btn" type="button" id="pf-eye">显示</button></div>'
    + '<p class="hint">' + (isEdit && p.has_key ? '已保存密钥（当前显示末 4 位掩码 ' + esc(maskedKey) + '）：保持掩码或留空直接保存 = 不变；粘贴新密钥 = 覆盖；点「显示」仅本机可查看完整密钥。' : '密钥只保存在本机 config/router.json 中，保存后界面只显示末 4 位。')
    + (isEdit && p.has_key ? ' <a href="#" class="link" id="pf-clear-key">清除密钥</a>' : '') + '</p></div>'
    + '<div class="field"><label>出口代理</label><select id="pf-proxy"><option value="inherit">跟随全局设置</option><option value="auto">自动探测（固定代理地址 ↔ 直连）</option><option value="direct">强制直连</option><option value="url">自定义代理地址</option></select></div>'
    + '<div class="field" id="pf-proxy-url-field"><label>代理地址</label><input type="text" id="pf-proxy-url" value="' + esc(p.proxy_url) + '" placeholder="http://127.0.0.1:10809" autocomplete="off"><p class="hint" id="pf-proxy-url-hint"></p></div>'
    + '<div class="span-2"><label class="check-line"><input type="checkbox" id="pf-no-key" ' + (p.no_key ? 'checked' : '') + '> 无需 API Key（本地 Ollama 等）</label></div>'
    + '<div class="span-2"><label class="check-line"><input type="checkbox" id="pf-enabled" ' + (p.enabled ? 'checked' : '') + '> 启用该服务商</label></div>'
    + '<div class="field span-2"><label>备注</label><input type="text" id="pf-note" value="' + esc(p.note) + '" placeholder="可选" autocomplete="off"></div>'
    + '<details class="span-2"><summary style="font-size:12px;color:var(--muted);cursor:pointer;user-select:none">高级：额外请求头（JSON 对象，可选）</summary>'
    + '<div class="field" style="margin-top:8px"><textarea id="pf-headers" rows="2" placeholder=\'{"HTTP-Referer": "https://your.site"}\'>' + esc(headersText) + '</textarea></div></details>'
    + '</div>'
    + '<div class="pf-test-result" id="pf-test-result"></div>';
  const root = openModal({
    title: isEdit ? '编辑服务商' : '添加服务商',
    subtitle: '支持 OpenAI 兼容、Anthropic 原生、Gemini 原生三种协议',
    body: body,
    size: 'wide',
    footer: '<button class="btn" type="button" id="pf-test">测试连接</button><span style="flex:1"></span><button class="btn" type="button" data-close>取消</button><button class="btn primary" type="button" id="pf-save">' + (isEdit ? '保存修改' : '添加服务商') + '</button>',
  });
  const q = (sel) => root.querySelector(sel);
  q('#pf-type').value = p.type;
  q('#pf-proxy').value = p.proxy;

  const HINTS = {
    openai: 'OpenAI 兼容协议：通常以 /v1 结尾（如 https://api.deepseek.com/v1）；只填域名会自动补 /v1。',
    anthropic: 'Anthropic 原生协议：填 https://api.anthropic.com 即可，自动补 /v1/messages；填到 /v1 也可以。',
    gemini: 'Gemini 原生协议：填 https://generativelanguage.googleapis.com/v1beta，调用 models/{模型}:generateContent。',
  };
  const updateBaseHint = () => { q('#pf-base-hint').textContent = HINTS[q('#pf-type').value] || ''; };
  const updateProxyField = () => {
    const field = q('#pf-proxy-url-field');
    const mode = q('#pf-proxy').value;
    const isUrl = mode === 'url';
    field.style.display = (isUrl || mode === 'auto') ? '' : 'none';
    const hint = q('#pf-proxy-url-hint');
    if (hint) hint.textContent = isUrl ? '必填：所有请求都走这个代理。' : '自动探测时与直连互为备份；留空则沿用全局设置里的固定代理地址。';
  };
  updateBaseHint();
  updateProxyField();
  q('#pf-type').addEventListener('change', updateBaseHint);
  q('#pf-proxy').addEventListener('change', updateProxyField);

  root.querySelectorAll('.preset').forEach((el) => {
    el.addEventListener('click', () => {
      const pr = PROVIDER_PRESETS.find((x) => x.key === el.dataset.preset);
      if (!pr) return;
      q('#pf-name').value = pr.name === '自定义中转站' ? '' : pr.name;
      q('#pf-type').value = pr.type;
      q('#pf-base').value = pr.base_url || '';
      q('#pf-proxy').value = pr.proxy || 'inherit';
      q('#pf-no-key').checked = !!pr.no_key;
      root.querySelectorAll('.preset').forEach((x) => x.classList.toggle('active', x === el));
      updateBaseHint();
      updateProxyField();
      if (!pr.base_url) q('#pf-base').focus();
    });
  });

  const keyInput = q('#pf-key');
  const eyeBtn = q('#pf-eye');
  const hasSavedKey = isEdit && !!maskedKey;
  let revealedKey = '';
  const syncEyeLabel = () => {
    if (hasSavedKey) {
      const cur = keyInput.value.trim();
      if (cur === maskedKey) eyeBtn.textContent = '显示';
      else if (revealedKey && cur === revealedKey) eyeBtn.textContent = '隐藏';
      else eyeBtn.textContent = keyInput.type === 'password' ? '显示' : '隐藏';
      return;
    }
    eyeBtn.textContent = keyInput.type === 'password' ? '显示' : '隐藏';
  };
  eyeBtn.addEventListener('click', async () => {
    if (hasSavedKey && keyInput.value.trim() === maskedKey) {
      if (!revealedKey) {
        eyeBtn.disabled = true;
        try {
          const res = await api('/api/providers/' + encodeURIComponent(p.id) + '/reveal-key');
          revealedKey = String(res.api_key || '');
        } catch (err) {
          toast(err.message, 'err');
          return;
        } finally {
          eyeBtn.disabled = false;
        }
        if (!revealedKey) { toast('该服务商尚未保存 API Key', 'warn'); return; }
      }
      keyInput.value = revealedKey;
      keyInput.type = 'text';
      eyeBtn.textContent = '隐藏';
      return;
    }
    if (hasSavedKey && revealedKey && keyInput.value.trim() === revealedKey) {
      keyInput.value = maskedKey;
      keyInput.type = 'text';
      eyeBtn.textContent = '显示';
      return;
    }
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    syncEyeLabel();
  });
  keyInput.addEventListener('input', syncEyeLabel);

  const clearKey = q('#pf-clear-key');
  if (clearKey) {
    clearKey.addEventListener('click', async (e) => {
      e.preventDefault();
      const ok = await confirmDialog({ title: '清除密钥', danger: true, confirmText: '清除', message: '确定清除服务商「' + p.name + '」已保存的 API Key？清除后需要重新填写才能调用。' });
      if (!ok) return;
      try {
        await api('/api/providers/' + encodeURIComponent(p.id), { method: 'PUT', body: { api_key: '__CLEAR__' } });
        closeModal();
        toast('API Key 已清除');
        await refreshProvidersView($('#view'));
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  const collect = () => {
    const headersRaw = q('#pf-headers').value.trim();
    let headers = {};
    if (headersRaw) {
      try { headers = JSON.parse(headersRaw); }
      catch (err) { throw new Error('额外请求头不是合法 JSON 对象'); }
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error('额外请求头必须是 JSON 对象');
    }
    const payload = {
      name: q('#pf-name').value.trim(),
      type: q('#pf-type').value,
      base_url: q('#pf-base').value.trim(),
      proxy: q('#pf-proxy').value,
      proxy_url: q('#pf-proxy-url').value.trim(),
      no_key: q('#pf-no-key').checked,
      enabled: q('#pf-enabled').checked,
      note: q('#pf-note').value.trim(),
      headers: headers,
    };
    if (isEdit) payload.id = p.id;
    const key = q('#pf-key').value.trim();
    if (isEdit && maskedKey && key === maskedKey) {
      // 保持已保存密钥不变，不发送 api_key
    } else if (key) {
      if (key.startsWith('••••')) throw new Error('请粘贴完整的新密钥，不要只修改掩码；保持不变直接保存即可');
      payload.api_key = key;
    }
    return payload;
  };

  q('#pf-test').addEventListener('click', async () => {
    const box = q('#pf-test-result');
    let payload;
    try { payload = collect(); } catch (err) { toast(err.message, 'err'); return; }
    if (!payload.base_url) { toast('请先填写 Base URL', 'warn'); q('#pf-base').focus(); return; }
    const btn = q('#pf-test');
    btn.classList.add('loading'); btn.disabled = true;
    box.className = 'pf-test-result show info';
    box.textContent = '正在连接并校验密钥…';
    try {
      const res = await api('/api/providers/test', { method: 'POST', body: payload });
      if (res.ok) {
        box.className = 'pf-test-result show ok';
        box.textContent = '连接正常 · ' + res.latency_ms + ' ms · ' + (res.warning ? res.warning : '获取到 ' + (res.count || 0) + ' 个模型');
      } else {
        box.className = 'pf-test-result show fail';
        box.textContent = res.error || '连接失败';
      }
    } catch (err) {
      box.className = 'pf-test-result show fail';
      box.textContent = err.message;
    } finally { btn.classList.remove('loading'); btn.disabled = false; }
  });

  q('#pf-save').addEventListener('click', async () => {
    let payload;
    try { payload = collect(); } catch (err) { toast(err.message, 'err'); return; }
    if (!payload.name) { toast('请填写服务商名称', 'warn'); q('#pf-name').focus(); return; }
    if (!payload.base_url) { toast('请填写 Base URL', 'warn'); q('#pf-base').focus(); return; }
    const btn = q('#pf-save');
    btn.disabled = true; btn.classList.add('loading');
    try {
      if (isEdit) await api('/api/providers/' + encodeURIComponent(p.id), { method: 'PUT', body: payload });
      else await api('/api/providers', { method: 'POST', body: payload });
      closeModal();
      toast(isEdit ? '服务商已更新' : '服务商已添加');
      await refreshProvidersView($('#view'));
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false; btn.classList.remove('loading');
    }
  });
}

/* ============================================================
 * 调度策略（选模型逻辑说明 + 实时预览 + 手动调参）
 * ============================================================ */
const ST_STATUS = {
  ready: ['可接单', 'ok'],
  cooling: ['冷却中', 'warn'],
  exhausted: ['RPD 用尽', 'err'],
  token_exhausted: ['Token 用尽', 'err'],
  rpm_limit: ['RPM 已满', 'warn'],
  tpm_limit: ['TPM 受限', 'warn'],
  too_large: ['超过 TPM', 'err'],
  inflight_limit: ['并发已满', 'warn'],
  disabled: ['已停用', 'off'],
  provider_off: ['服务商停用', 'off'],
  nokey: ['未配置密钥', 'off'],
};

const fmtWeight = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return String(Math.round(v * 100) / 100);
};

function strategyStatusHTML(m) {
  if (m.eligible) return '<span class="badge ok">可接单</span>';
  const meta = ST_STATUS[m.status] || [m.status || '不可用', 'off'];
  let label = meta[0];
  if (m.status === 'cooling' && m.cooling_sec) label += ' ' + m.cooling_sec + 's';
  else if ((m.status === 'rpm_limit' || m.status === 'tpm_limit' || m.status === 'inflight_limit') && m.wait_sec != null) label += ' · 约 ' + m.wait_sec + 's';
  let title = '';
  if (m.status === 'cooling') title = '冷却剩余 ' + (m.cooling_sec || 0) + ' 秒，冷却结束后自动恢复可接单';
  else if (m.status === 'exhausted') title = '今日 RPD 用量已达上限，配额日重置后恢复';
  else if (m.status === 'token_exhausted') title = '总 Token 额度已用完，不会自动调度；到「模型路由」页点「清 Token」重置（充值后使用）';
  else if (m.status === 'rpm_limit') title = 'RPM 已达有效上限（已预留安全余量），滑动窗口释放后可接单';
  else if (m.status === 'tpm_limit') title = '预估请求 tokens + 已用 TPM 超过该模型每分钟上限，等待旧请求过期';
  else if (m.status === 'too_large') title = '单次请求预估 tokens 超过该模型 TPM 上限，这个请求永远不会选它';
  else if (m.status === 'inflight_limit') title = '并发已满（max_inflight）';
  else if (m.status === 'disabled') title = '模型已在「模型路由」停用';
  else if (m.status === 'provider_off') title = '所属服务商已停用';
  else if (m.status === 'nokey') title = '所属服务商未配置 API Key';
  return '<span class="badge ' + meta[1] + '" title="' + esc(title || label) + '">' + esc(label) + '</span>';
}

function strategyDraftFromDom() {
  const num = (sel, dft) => {
    const el = $(sel);
    if (!el || String(el.value).trim() === '') return dft;
    const n = Number(el.value);
    return Number.isFinite(n) ? n : dft;
  };
  const saved = S.strategySaved || {};
  const catInfo = MODEL_CATEGORIES.find((c) => c.id === S.strategyCat) || MODEL_CATEGORIES[0];
  return {
    cat: catInfo.id, alias: catInfo.alias,
    sched_mode: ($('#st-mode') && $('#st-mode').value) || 'score',
    w_rpm: num('#st-w-rpm', 8), w_tpm: num('#st-w-tpm', 4), w_inflight: num('#st-w-inflight', 2),
    w_latency: num('#st-w-latency', 5), w_recent: num('#st-w-recent', 1),
    rpm_margin_pct: Math.round(num('#st-margin', 10)),
    max_queue_wait: num('#st-queue', saved.max_queue_wait != null ? saved.max_queue_wait : 15),
    ai_commander_models: $$('.st-ai-cmd-check').filter((cb) => cb.checked).map((cb) => cb.value),
    ai_goal: (($('#st-ai-goal') && $('#st-ai-goal').value) || '').trim().slice(0, 600),
    ai_timeout_s: Math.round(num('#st-ai-timeout', saved.ai_timeout_s != null ? saved.ai_timeout_s : 6)),
    est: Math.max(1, Math.round(num('#st-est', 1000))),
  };
}

function strategyQuery(d) {
  const q = ['cat=' + encodeURIComponent(d.cat || S.strategyCat || 1),
    'est=' + encodeURIComponent(d.est), 'sched_mode=' + encodeURIComponent(d.sched_mode)]
    .concat(['w_rpm', 'w_tpm', 'w_inflight', 'w_latency', 'w_recent'].map((k) => k + '=' + encodeURIComponent(d[k])))
    .concat(['rpm_margin_pct=' + encodeURIComponent(d.rpm_margin_pct),
             'max_queue_wait=' + encodeURIComponent(d.max_queue_wait)]);
  return '?' + q.join('&');
}

function updateStrategyFormula() {
  if (!$('#st-formula')) return;
  const d = strategyDraftFromDom();
  const catInfo = MODEL_CATEGORIES.find((c) => c.id === S.strategyCat) || MODEL_CATEGORIES[0];
  const aiMode = d.sched_mode === 'ai';
  const priorityMode = d.sched_mode === 'priority';
  const aiCount = Array.isArray(d.ai_commander_models) ? d.ai_commander_models.length : 0;
  $('#st-formula').textContent = 'model=' + catInfo.alias + '：' + (aiMode
    ? 'AI 智能调度（已选 ' + aiCount + ' 个指挥模型）→ 硬约束过滤可接单模型 → 指挥官读取请求与实时 RPD/RPM/TPM、并发、延迟 → 选出处理模型；下方得分仅作回退/参考排序'
    : (priorityMode
      ? '得分 = 优先级（严格优先级模式：不扣负载分，可接单模型中优先级最高者被选中）'
      : '得分 = 优先级 − ' + fmtWeight(d.w_rpm) + '×RPM占用率 − ' + fmtWeight(d.w_tpm) + '×TPM占用率 − '
        + fmtWeight(d.w_inflight) + '×并发占用率 − ' + fmtWeight(d.w_latency) + '×延迟(秒) − '
        + fmtWeight(d.w_recent) + '×(50ms 内刚用过)'));
  const note = $('#st-formula-note');
  if (note) note.textContent = aiMode
    ? (aiCount ? 'AI 智能调度模式：点击保存后对真实请求生效；指挥官全部不可用/超时会无缝回退按下方权重计算的综合评分'
      : 'AI 智能调度模式：还没有选择指挥模型，保存后请求会回退综合评分；请在上方勾选至少 1 个指挥模型')
    : (priorityMode
      ? '当前为严格优先级模式：5 项评分权重不参与计算（仍会保存），准入闸门与 RPM 安全余量继续生效'
      : '综合评分模式：可实时拖动权重预览排序，点「保存本类别策略」后对真实请求生效');
  const outMap = [['st-w-rpm-val', d.w_rpm, ''], ['st-w-tpm-val', d.w_tpm, ''], ['st-w-inflight-val', d.w_inflight, ''],
    ['st-w-latency-val', d.w_latency, ''], ['st-w-recent-val', d.w_recent, ''], ['st-margin-val', d.rpm_margin_pct, '%']];
  outMap.forEach(([id, val, unit]) => { const el = $('#' + id); if (el) el.textContent = fmtWeight(val) + unit; });
  const wSum = $('#st-weights-sum');
  if (wSum) {
    wSum.textContent = priorityMode
      ? '严格优先级模式：5 项权重不参与计算'
      : (aiMode ? 'AI 模式仍保留权重作回退评分：延迟 ' : '延迟 ') + fmtWeight(d.w_latency) + ' · 避让 ' + fmtWeight(d.w_recent)
        + ' · RPM ' + fmtWeight(d.w_rpm) + ' · TPM ' + fmtWeight(d.w_tpm) + ' · 并发 ' + fmtWeight(d.w_inflight);
  }
  const wBox = $('#st-weights');
  if (wBox) wBox.classList.toggle('st-weights-off', priorityMode);
  $$('#st-weights input[type="range"]').forEach((inp) => { inp.disabled = priorityMode; });
  const modeHint = $('#st-mode-hint');
  if (modeHint) modeHint.textContent = aiMode
    ? 'AI 智能调度：先硬过滤掉冷却 / RPD / RPM / TPM / 并发不满足的模型，再由你选择的指挥官模型根据请求内容、调度方向与实时额度选模；失败自动换指挥官，全部失败无缝回退综合评分。'
    : (priorityMode
      ? '严格优先级：只比优先级数值，忽略 RPM / TPM / 并发 / 延迟扣分；冷却、RPD、RPM、TPM、并发闸门照常生效。'
      : '综合评分（推荐）：优先级为基础分，按当前 RPM / TPM / 并发占用与延迟实时扣分，选得分最高者。');
}

function syncStrategyDirty() {
  const el = $('#st-dirty');
  if (!el) return;
  const saved = S.strategySaved;
  const d = strategyDraftFromDom();
  if (!saved) { el.textContent = ''; return; }
  const savedCmds = Array.isArray(saved.ai_commander_models) ? saved.ai_commander_models : [];
  const draftCmds = Array.isArray(d.ai_commander_models) ? d.ai_commander_models : [];
  const cmdsDirty = savedCmds.length !== draftCmds.length || savedCmds.some((id, i) => id !== draftCmds[i]);
  const dirty = d.sched_mode !== saved.sched_mode
    || Math.abs(d.w_rpm - saved.w_rpm) > 1e-9 || Math.abs(d.w_tpm - saved.w_tpm) > 1e-9
    || Math.abs(d.w_inflight - saved.w_inflight) > 1e-9 || Math.abs(d.w_latency - saved.w_latency) > 1e-9
    || Math.abs(d.w_recent - saved.w_recent) > 1e-9 || d.rpm_margin_pct !== saved.rpm_margin_pct
    || Math.abs(d.max_queue_wait - saved.max_queue_wait) > 1e-9
    || cmdsDirty || String(d.ai_goal || '') !== String(saved.ai_goal || '')
    || Math.abs(Number(d.ai_timeout_s) - Number(saved.ai_timeout_s)) > 1e-9;
  el.textContent = dirty ? '● 有未保存修改（当前为预览，点保存后生效）' : '✓ 当前参数已生效';
  el.classList.toggle('dirty', dirty);
}

const fmtBeijingTime = (ts) => {
  if (!ts) return '—';
  try {
    return new Date(ts * 1000).toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
  } catch (err) {
    return new Date(ts * 1000).toLocaleString('zh-CN');
  }
};

const fmtCountdown = (sec) => {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h > 0) return h + ' 小时 ' + m + ' 分';
  if (m > 0) return m + ' 分 ' + s + ' 秒';
  return s + ' 秒';
};

/* 汇总所有类别的模型行（固定模型状态下拉、固定状态行需要看到全部类别） */
function strategyAllModels(data) {
  const cats = (data && data.categories) || {};
  let out = [];
  MODEL_CATEGORIES.forEach((c) => {
    const b = cats[String(c.id)];
    if (b && Array.isArray(b.models)) out = out.concat(b.models);
  });
  return out.length ? out : ((data && data.models) || []);
}

/* 从策略快照里取出当前查看类别已生效的策略（供「是否有未保存修改」比对与预设高亮） */
function strategySavedFromData(data) {
  const b = ((data && data.categories) || {})[String((data && data.category) || S.strategyCat || 1)] || {};
  const w = b.weights || (data && data.weights) || {};
  const ai = b.ai || (data && data.ai) || {};
  return {
    sched_mode: b.mode || (data && data.mode) || 'score',
    w_rpm: Number(w.w_rpm != null ? w.w_rpm : 8), w_tpm: Number(w.w_tpm != null ? w.w_tpm : 4),
    w_inflight: Number(w.w_inflight != null ? w.w_inflight : 2),
    w_latency: Number(w.w_latency != null ? w.w_latency : 5),
    w_recent: Number(w.w_recent != null ? w.w_recent : 1),
    rpm_margin_pct: Number(b.rpm_margin_pct != null ? b.rpm_margin_pct : ((data && data.rpm_margin_pct) != null ? data.rpm_margin_pct : 10)),
    max_queue_wait: Number(b.max_queue_wait != null ? b.max_queue_wait : ((data && data.max_queue_wait) != null ? data.max_queue_wait : 15)),
    ai_commander_models: Array.isArray(ai.commanders) ? ai.commanders.slice() : [],
    ai_goal: String(ai.goal || ''),
    ai_timeout_s: Number(ai.timeout_s != null ? ai.timeout_s : 6),
  };
}

// 生成当前类别的「固定模型」下拉选项：只列本类别已启用模型（固定后该类别别名只调用它）；
// 状态与今日剩余次数取自最新策略快照，供初次渲染和每次自动刷新共用。
function strategyManualOptionsHTML(data, manualNow, catId) {
  const cat = MODEL_CATEGORIES.find((c) => c.id === Number(catId)) || MODEL_CATEGORIES[0];
  const all = strategyAllModels(data);
  const models = all.filter((m) => modelCategory(m) === cat.id && (m.enabled || m.id === manualNow))
    .slice().sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.id).localeCompare(String(b.id)));
  const optText = (m, extra) => esc(m.display_name || m.id) + ' · ' + esc(m.id)
    + (Array.isArray(m.tags) && m.tags.length ? ' [' + esc(m.tags.join(' / ')) + ']' : '')
    + ' · ' + esc(m.eligible ? '可接单' : ((ST_STATUS[m.status] || [m.status || '当前不可接单'])[0]))
    + (m.rpd_limit > 0 && m.rpd_remaining != null ? ' · 今日剩 ' + fmtNum(m.rpd_remaining) + ' 次' : '')
    + (tokenRemainText(m) ? ' · ' + tokenRemainText(m) : '')
    + (extra || '');
  let html = '<option value="">不固定 · 按策略自动选（默认）</option>';
  // 当前固定的模型不在本类别列表里（例如旧配置或模型已被改到别的类别）：仍列出来，保证下拉显示与真实状态一致
  const cur = manualNow ? all.find((m) => m.id === manualNow) : null;
  if (cur && modelCategory(cur) !== cat.id) {
    html += '<option value="' + esc(cur.id) + '" selected>' + optText(cur, '（当前固定 · 属于类别 ' + modelCategory(cur) + '）') + '</option>';
  }
  if (models.length) {
    html += '<optgroup label="固定为下面任意一个模型（model=' + esc(cat.alias) + ' 只调用它，失败不切换）">';
    models.forEach((m) => {
      html += '<option value="' + esc(m.id) + '"' + (m.id === manualNow ? ' selected' : '') + '>' + optText(m) + '</option>';
    });
    html += '</optgroup>';
  }
  return html;
}

function strategyAliasesHTML(data) {
  const aliases = Array.isArray(data.aliases) ? data.aliases : [];
  if (!aliases.length) return '';
  const activeCat = Number(data.category) || Number(S.strategyCat) || 1;
  return aliases.map((a) => {
    const cls = a.category === 2 ? 'warn' : (a.category === 3 ? 'info' : 'ok');
    const on = Number(a.category) === activeCat;
    let next;
    if (a.pinned) {
      next = '<span class="badge warn plain">已固定模型</span><span><code>' + esc(a.alias) + '</code> 固定只调用 <b>'
        + esc(a.selected_name || a.selected || '') + '</b> <code>' + esc(a.selected || '') + '</code></span>';
    } else if (a.selected) {
      next = '<span class="badge ok plain">' + (a.mode === 'ai' ? '评分参考' : '下一个命中') + '</span><span><b>'
        + esc(a.selected_name || a.selected) + '</b> <code>' + esc(a.selected) + '</code>'
        + (a.selected_score != null ? ' · 得分 ' + Number(a.selected_score).toFixed(2) : '') + '</span>';
    } else {
      next = '<span class="badge err plain">暂无可用模型</span><span>该类目下没有可接单的模型</span>';
    }
    const strat = (a.custom ? '单独设置' : '跟随全局') + ' · ' + strategyModeLabel(a.mode)
      + (a.mode === 'ai' ? '（' + fmtNum(a.ai_commanders || 0) + ' 个指挥）' : '')
      + ' · 余量 ' + (a.rpm_margin_pct != null ? a.rpm_margin_pct : '—') + '% · 排队 ' + fmtWeight(a.max_queue_wait) + 's';
    return '<div class="st-alias-tile st-alias-cat' + a.category + (on ? ' is-active' : '') + '" role="button" tabindex="0"'
      + ' data-st-cat="' + a.category + '" aria-pressed="' + (on ? 'true' : 'false') + '"'
      + ' title="点击切换：设置 model=' + esc(a.alias) + ' 的调度策略">'
      + '<div class="st-alias-head"><code class="st-alias-name">model=' + esc(a.alias) + '</code>'
      + '<span class="st-alias-flag">' + (on ? '正在设置' : '点击设置') + '</span></div>'
      + '<div class="st-alias-catline"><span class="badge ' + cls + ' plain">类别 ' + a.category + ' · ' + esc(a.name) + '</span></div>'
      + '<div class="st-alias-usage"><span>启用 <b>' + fmtNum(a.models_enabled) + '</b> / ' + fmtNum(a.models_total) + ' 个模型</span>'
      + '<span>可接单 <b>' + fmtNum(a.models_eligible) + '</b> 个</span></div>'
      + '<div class="st-alias-strat">' + esc(strat) + '</div>'
      + '<div class="st-alias-next">' + next + '</div>'
      + '</div>';
  }).join('');
}

/* 更新当前类别面板头部/折叠摘要里随数据变化的徽章与文案（不重建控件，不影响正在编辑的值） */
function paintStrategyCatMeta(data) {
  const cat = Number(data.category) || 1;
  const alias = data.alias || ((MODEL_CATEGORIES.find((c) => c.id === cat) || {}).alias || 'auto');
  const custom = !!data.custom;
  const badge = $('#st-cat-custom-badge');
  if (badge) {
    badge.textContent = custom ? '单独设置' : '跟随全局';
    badge.className = 'badge ' + (custom ? 'warn' : 'off') + ' plain';
  }
  const inh = $('#st-inherit');
  if (inh) inh.hidden = !custom;
  const nextEl = $('#st-cat-next');
  if (nextEl) {
    const b = (data.categories || {})[String(cat)] || {};
    let nextHtml;
    if (data.pinned) {
      nextHtml = '<span class="badge warn plain">已固定模型</span><span>当前 <code>model=' + esc(alias) + '</code> 只调用 <b>'
        + esc(b.selected_name || data.selected || '') + '</b> <code>' + esc(data.selected || '') + '</code> · 不参与评分，失败不切换</span>';
    } else if (data.selected) {
      const aiModeNow = data.mode === 'ai';
      nextHtml = '<span class="badge ok plain">' + (aiModeNow ? '评分参考首选' : '下一个请求命中') + '</span><span><b>'
        + esc(b.selected_name || data.selected) + '</b> <code>' + esc(data.selected) + '</code>'
        + (b.selected_score != null ? (aiModeNow ? ' · 综合评分 ' : ' · 实时得分 ') + Number(b.selected_score).toFixed(2) : '')
        + (aiModeNow ? '（实际由指挥官结合实时额度选模）' : '') + '</span>';
    } else {
      nextHtml = '<span class="badge err plain">暂无可用模型</span><span>类别 ' + cat
        + ' 下此刻没有可接单的模型：请求会按「最长排队等待」排队，超时返回 429；该类目为空则返回 503</span>';
    }
    nextEl.innerHTML = nextHtml;
  }
  const noteEl = $('#st-cat-note');
  if (noteEl) {
    noteEl.innerHTML = custom
      ? '已为本类别单独保存策略：只对 <code>model="' + esc(alias) + '"</code> 生效，其他两个类别不受影响。'
      : '当前<b>跟随全局设置</b>：修改并点击「保存本类别策略」后，将只为 <code>model="' + esc(alias) + '"</code> 单独生效，其他类别仍按各自设置运行。';
  }
  const tableCat = $('#st-table-cat');
  if (tableCat) tableCat.textContent = 'model=' + alias + ' · 类别 ' + cat + ' · ' + ((MODEL_CATEGORIES.find((c) => c.id === cat) || {}).name || '');
  const tableSum = $('#st-table-sum');
  if (tableSum && data.counts) {
    tableSum.textContent = '当前类别 ' + data.counts.models + ' 个模型 · 可接单 ' + data.counts.eligible + ' 个 · 每 2.5 秒自动刷新';
  }
}

function paintStrategyResult(data) {
  const sumEl = $('#st-summary');
  const bodyEl = $('#st-body');
  if (!sumEl || !bodyEl) return;
  const quota = data.quota || {};
  const quotaEl = $('#st-quota');
  if (quotaEl) {
    const resetAt = quota.next_reset_at ? fmtBeijingTime(quota.next_reset_at) : '';
    const resetIn = quota.reset_in_sec != null ? fmtCountdown(quota.reset_in_sec) : '';
    quotaEl.innerHTML = '<span class="st-quota-dot"></span><span>每日调用额度按配额日统计：当前配额日 <b>' + esc(quota.day || '—') + '</b>'
      + (resetAt ? ' · 下次刷新：北京时间 <b>' + esc(resetAt) + '</b>' : '')
      + (resetIn ? '（还有 <b>' + esc(resetIn) + '</b>）' : '')
      + ' · 下表「今日 RPD」实时显示每个模型的剩余可调用次数</span>';
  }
  const cat = Number(data.category) || 1;
  const alias = data.alias || ((MODEL_CATEGORIES.find((c) => c.id === cat) || {}).alias || 'auto');
  const catName = (MODEL_CATEGORIES.find((c) => c.id === cat) || {}).name || '';
  const allModels = strategyAllModels(data);
  const manualId = data.manual_model || '';
  const manualSel = $('#st-manual-select');
  const manualCard = $('#st-manual');
  const manualState = $('#st-manual-state');
  if (manualSel) {
    // 每次刷新重建选项，让每个模型后面的「状态 / 今日剩余次数」保持实时；
    // 保留用户当前的选择，若该模型已不在选项中（被停用/删除）则回退到真实固定模型。
    const current = manualSel.value;
    manualSel.innerHTML = strategyManualOptionsHTML(data, manualId, cat);
    const kept = current && Array.from(manualSel.options).some((o) => o.value === current);
    manualSel.value = kept ? current : manualId;
  }
  if (manualCard) manualCard.classList.toggle('manual-on', !!manualId);
  const manualSumEl = $('#st-manual-sum');
  if (manualSumEl) manualSumEl.textContent = manualId ? '已固定：' + manualId : '未固定 · 按策略自动选';
  const pinnedRow = manualId ? allModels.find((m) => m.id === manualId) : null;
  if (manualState) {
    if (manualId && pinnedRow) {
      const stMeta = pinnedRow.eligible ? ['可接单', 'ok'] : (ST_STATUS[pinnedRow.status] || [pinnedRow.status || '不可用', 'off']);
      const remTxt = pinnedRow.rpd_limit > 0 && pinnedRow.rpd_remaining != null
        ? ' · 今日剩 ' + fmtNum(pinnedRow.rpd_remaining) + ' 次' : '';
      const crossTxt = modelCategory(pinnedRow) !== cat
        ? ' · <b>注意：该模型当前属于类别 ' + modelCategory(pinnedRow) + '，不在类别 ' + cat + ' 的模型中</b>' : '';
      manualState.innerHTML = '<span class="badge warn">已固定</span><span><code>model=' + esc(alias) + '</code> 只调用 <b>'
        + esc(pinnedRow.display_name) + '</b> <code>' + esc(pinnedRow.id) + '</code> · 失败、冷却或额度用尽直接报错，不切换 · 状态：'
        + esc(stMeta[0]) + esc(remTxt) + crossTxt + '</span>';
    } else if (manualId) {
      manualState.innerHTML = '<span class="badge err">固定模型异常</span><span>已固定的模型 <code>' + esc(manualId)
        + '</code> 不存在或已停用，请重新选择，或选「不固定」后点「应用」</span>';
    } else {
      const top = data.models.find((m) => m.selected);
      manualState.innerHTML = '<span class="badge ok">未固定</span><span><code>model=' + esc(alias) + '</code> 按本类别策略自动选模型'
        + (top ? '，下一个请求将命中 <b>' + esc(top.display_name) + '</b>' : '')
        + '；要让它只用某一个模型，在上方选择后点「应用」</span>';
    }
  }

  const aliasEl = $('#st-aliases');
  if (aliasEl) {
    const html = strategyAliasesHTML(data) || '<p class="hint">暂无类别信息</p>';
    if (aliasEl.dataset.sig !== html) { aliasEl.innerHTML = html; aliasEl.dataset.sig = html; }
  }

  paintStrategyCatMeta(data);

  const picked = pinnedRow || data.models.find((m) => m.selected);
  const priorityMode = data.mode === 'priority';
  const aiMode = data.mode === 'ai';
  const focalPinned = !!data.pinned;
  let pickHtml = '';
  if (focalPinned && picked) {
    const pinnedRem = picked.rpd_remaining == null ? null : Math.max(0, Number(picked.rpd_remaining));
    const quotaLine = picked.rpd_limit > 0
      ? '今日 RPD 剩余 <b>' + fmtNum(pinnedRem) + '</b> / ' + fmtNum(picked.rpd_limit) + ' 次 <span>（已用 ' + fmtNum(picked.rpd_used) + ' 次）</span>'
      : '今日 RPD 不限 <span>（已用 ' + fmtNum(picked.rpd_used) + ' 次）</span>';
    const quotaCls = picked.rpd_limit > 0 && pinnedRem / picked.rpd_limit <= 0.2 ? (pinnedRem <= 0 ? ' out' : ' low') : '';
    const stMeta = picked.eligible ? ['可接单', 'ok'] : (ST_STATUS[picked.status] || [picked.status || '不可用', 'off']);
    pickHtml = '<div class="st-picked-card st-picked-manual">'
      + '<span class="st-picked-kicker">已固定模型 · <code>model=' + esc(alias) + '</code> 只调用它（不参与评分，失败不切换）</span>'
      + '<div class="st-picked-name">' + esc(picked.display_name) + ' <span class="badge info plain">已固定</span>'
      + ' <span class="badge ' + stMeta[1] + ' plain">' + esc(stMeta[0]) + '</span></div>'
      + '<div class="st-picked-meta"><code>' + esc(picked.id) + '</code> @ ' + esc(picked.provider_name)
      + ' · 跳过评分排序与失败自动切换；失败 / 冷却 / 额度用尽会直接报错</div>'
      + '<div class="st-picked-quota' + quotaCls + '">' + quotaLine + '</div>'
      + '</div>';
  } else if (picked) {
    const pickedRem = picked.rpd_remaining == null ? null : Math.max(0, Number(picked.rpd_remaining));
    const quotaLine = picked.rpd_limit > 0
      ? '今日 RPD 剩余 <b>' + fmtNum(pickedRem) + '</b> / ' + fmtNum(picked.rpd_limit) + ' 次 <span>（已用 ' + fmtNum(picked.rpd_used) + ' 次）</span>'
      : '今日 RPD 不限 <span>（已用 ' + fmtNum(picked.rpd_used) + ' 次）</span>';
    const quotaCls = picked.rpd_limit > 0 && pickedRem / picked.rpd_limit <= 0.2 ? (pickedRem <= 0 ? ' out' : ' low') : '';
    pickHtml = '<div class="st-picked-card">'
      + '<span class="st-picked-kicker">' + (aiMode
        ? 'model=' + esc(alias) + '（类别 ' + cat + ' · ' + esc(catName) + '）AI 智能调度 · 综合评分参考'
        : 'model=' + esc(alias) + '（类别 ' + cat + ' · ' + esc(catName) + '）下一个请求将选中') + '</span>'
      + '<div class="st-picked-name">' + esc(picked.display_name) + ' <span class="badge ok plain">' + (aiMode ? '参考得分 ' : '得分 ') + picked.score.toFixed(2) + '</span></div>'
      + '<div class="st-picked-meta"><code>' + esc(picked.id) + '</code> @ ' + esc(picked.provider_name)
      + ' · 优先级 ' + fmtWeight(picked.priority)
      + (priorityMode ? ' · 严格优先级模式不扣分' : ' · 负载/延迟扣分 −' + picked.penalty_total.toFixed(2))
      + (aiMode ? ' · 实际处理模型由指挥官按实时额度与调度目标选出' : '') + '</div>'
      + '<div class="st-picked-quota' + quotaCls + '">' + quotaLine + '</div>'
      + '<div class="st-picked-break"><span>RPM 扣 ' + picked.penalties.rpm.toFixed(2) + '</span><span>TPM 扣 ' + picked.penalties.tpm.toFixed(2) + '</span>'
      + '<span>并发扣 ' + picked.penalties.inflight.toFixed(2) + '</span><span>延迟扣 ' + picked.penalties.latency.toFixed(2) + '</span>'
      + '<span>刚用过扣 ' + picked.penalties.recent.toFixed(2) + '</span></div>'
      + '</div>';
  } else {
    pickHtml = '<div class="st-picked-card st-none"><span class="st-picked-kicker">model=' + esc(alias) + '（类别 ' + cat + '）下一个请求</span>'
      + '<div class="st-picked-name">当前没有可接单的模型</div>'
      + '<div class="st-picked-meta">类别 ' + cat + ' 下的模型正被冷却 / 额度用尽 / 限流 / 并发占满 / 停用，或预估 tokens 过大。请求会在「最长排队等待」'
      + fmtWeight(data.max_queue_wait) + ' 秒内等待最早可用的模型，超时返回 429。</div></div>';
  }
  const stats = '<div class="st-summary-stats">'
    + '<div class="st-stat"><b>' + data.counts.eligible + '</b><span>可接单</span></div>'
    + '<div class="st-stat"><b>' + data.counts.enabled + '</b><span>已启用模型</span></div>'
    + '<div class="st-stat"><b>' + data.counts.models + '</b><span>模型总数</span></div>'
    + '</div>';
  const modeNote = focalPinned
    ? '<div class="st-mode-note">已固定模型：<code>model="' + esc(alias) + '"</code> 只调用「' + esc(picked ? picked.display_name : (data.manual_model || '')) + '」，不按评分选模型，失败也不切换；其他别名不受影响。下方排序仅作为取消固定后的参考。</div>'
    : (aiMode
      ? '<div class="st-mode-note st-mode-note-ai">AI 智能调度模式：<code>model=' + esc(alias) + '</code> 的请求先由系统硬过滤冷却 / RPD / RPM / TPM / 并发与工具能力，再交给指挥官模型结合本次请求内容和实时额度选出处理模型；下方「参考得分」按综合评分计算，仅在指挥官不可用/超时回退时直接生效。若未配置指挥模型，也会自动回退综合评分。</div>'
      : (priorityMode
        ? '<div class="st-mode-note">严格优先级模式：<code>model=' + esc(alias) + '</code> 只看类别 ' + cat + ' 内“可接单”模型的优先级，最高者接单（同分按模型 ID 排序）。</div>'
        : '<div class="st-mode-note">综合评分模式：类别 ' + cat + ' 内所有“可接单”模型按得分从高到低排序，第 1 名接单；不可接单的排在下面。其他类别单独排名、互不影响。</div>'));
  sumEl.innerHTML = pickHtml + stats + modeNote;
  const upd = $('#st-updated');
  if (upd) upd.textContent = '每 2.5 秒自动刷新 · 最近更新 ' + nowTime() + ' · 预估 ' + fmtNum(data.est_tokens) + ' tokens';

  const bodyHtml = data.models.map((m) => {
    const active = !!m.selected;
    const cls = 'st-row' + (active ? ' st-selected' : '') + (m.pinned ? ' st-pinned' : '') + (m.eligible ? '' : ' st-ineligible');
    const scoreCls = active ? ' top' : (m.eligible ? '' : ' muted');
    const penaltyText = m.penalty_applied ? '−' + m.penalty_total.toFixed(2) : '不计';
    const penaltyTitle = 'RPM −' + m.penalties.rpm.toFixed(2) + ' · TPM −' + m.penalties.tpm.toFixed(2)
      + ' · 并发 −' + m.penalties.inflight.toFixed(2) + ' · 延迟 −' + m.penalties.latency.toFixed(2)
      + ' · 刚使用 −' + m.penalties.recent.toFixed(2);
    const rpmText = m.rpm_limit > 0
      ? fmtNum(m.rpm_used) + ' / ' + fmtNum(m.rpm_eff) + ' <span class="st-sub">上限 ' + fmtNum(m.rpm_limit) + '</span>'
      : fmtNum(m.rpm_used) + ' <span class="st-sub">不限</span>';
    const tpmText = m.tpm_limit > 0
      ? fmtCompact(m.tpm_used) + ' / ' + fmtCompact(m.tpm_limit)
      : fmtCompact(m.tpm_used) + ' <span class="st-sub">不限</span>';
    const rpdLimit = Number(m.rpd_limit || 0);
    const rpdUsed = Number(m.rpd_used || 0);
    let rpdHtml;
    if (rpdLimit > 0) {
      const rem = m.rpd_remaining == null ? Math.max(0, rpdLimit - rpdUsed) : Math.max(0, Number(m.rpd_remaining));
      const ratio = Math.min(100, (rpdUsed / rpdLimit) * 100);
      const lvl = rem <= 0 ? ' out' : (rem / rpdLimit <= 0.2 ? ' low' : '');
      rpdHtml = '<div class="st-rpd-cell' + lvl + '" title="今日 RPD 已用 ' + fmtNum(rpdUsed) + ' / ' + fmtNum(rpdLimit)
        + '，剩余 ' + fmtNum(rem) + ' 次；下次刷新 北京时间 ' + esc(fmtBeijingTime(quota.next_reset_at)) + '">'
        + '<div class="st-rpd-main"><span class="st-rpd-label">剩</span><b>' + fmtNum(rem) + '</b><span class="st-rpd-unit">次</span></div>'
        + '<div class="st-rpd-sub">已用 ' + fmtNum(rpdUsed) + ' / ' + fmtNum(rpdLimit) + '</div>'
        + '<div class="st-mini-bar st-rpd-bar"><i style="width:' + ratio.toFixed(1) + '%"></i></div></div>';
    } else {
      rpdHtml = '<div class="st-rpd-cell"><div class="st-rpd-main"><b>不限</b></div><div class="st-rpd-sub">已用 ' + fmtNum(rpdUsed) + ' 次</div></div>';
    }
    const tq = Number(m.token_quota || 0);
    let tokenHtml = '<div class="st-rpd-cell"><div class="st-rpd-main"><b>不限</b></div><div class="st-rpd-sub">生命周期累计</div></div>';
    if (tq > 0) {
      const tused = Number(m.token_used || 0);
      const trem = m.token_remaining == null ? Math.max(0, tq - tused) : Math.max(0, Number(m.token_remaining));
      const tratio = Math.min(100, (tused / tq) * 100);
      const tlvl = trem <= 0 ? ' out' : (trem / tq <= 0.2 ? ' low' : '');
      tokenHtml = '<div class="st-rpd-cell' + tlvl + '" title="总 Token 已用 ' + fmtNum(tused) + ' / ' + fmtNum(tq)
        + '，剩余 ' + fmtNum(trem) + '；用尽后不再接单，不随每日 RPD 重置">'
        + '<div class="st-rpd-main"><span class="st-rpd-label">剩</span><b>' + fmtNum(trem) + '</b><span class="st-rpd-unit">token</span></div>'
        + '<div class="st-rpd-sub">已用 ' + fmtNum(tused) + ' / ' + fmtNum(tq) + '</div>'
        + '<div class="st-mini-bar st-rpd-bar"><i style="width:' + tratio.toFixed(1) + '%"></i></div></div>';
    }
    return '<tr class="' + cls + '">'
      + '<td class="st-rank">' + (m.rank ? '<span class="st-rank-num">' + m.rank + '</span>' : '<span class="st-rank-none">—</span>') + '</td>'
      + '<td class="st-model"><strong>' + esc(m.display_name) + '</strong>'
      + (m.pinned ? ' <span class="badge info plain st-pick-badge">固定给 ' + esc(alias) + '</span>' : (m.selected ? ' <span class="badge ok plain st-pick-badge">下一个命中</span>' : (m.eligible && m.rank === 1 ? ' <span class="badge off plain st-pick-badge">类别' + m.category + ' 首选</span>' : '')))
      + modelTagsHTML(m, 2)
      + '<span class="sub-line"><code>' + esc(m.id) + '</code>'
      + (m.remote_name && m.remote_name !== m.id ? ' · 上游 ' + esc(m.remote_name) : '') + '</span></td>'
      + '<td><input type="number" class="st-prio-input" data-model="' + esc(m.id) + '" data-prio="' + esc(fmtWeight(m.priority)) + '" value="' + esc(fmtWeight(m.priority)) + '" min="0" max="100000" step="1" title="改完回车或失焦立即生效"></td>'
      + '<td>' + strategyStatusHTML(m) + '</td>'
      + '<td class="st-rpd-td">' + rpdHtml + '</td>'
      + '<td class="st-rpd-td">' + tokenHtml + '</td>'
      + '<td class="st-usage-cell"><span class="st-mono">' + rpmText + '</span></td>'
      + '<td class="st-usage-cell"><span class="st-mono">' + tpmText + '</span>'
      + (m.rpm_limit > 0 ? '<div class="st-mini-bar"><i style="width:' + Math.min(100, m.rpm_used / Math.max(1, m.rpm_eff) * 100).toFixed(0) + '%"></i></div>' : '') + '</td>'
      + '<td class="st-usage-cell"><span class="st-mono">' + m.inflight + '/' + m.max_inflight + '</span><span class="st-sub">延迟 ' + fmtLatency(m.latency_ms) + '</span></td>'
      + '<td class="num"><span class="st-penalty" title="' + esc(penaltyTitle) + '">' + penaltyText + '</span></td>'
      + '<td class="num"><strong class="st-score' + scoreCls + '">' + m.score.toFixed(2) + '</strong></td>'
      + '<td class="st-ops"><button class="btn sm" type="button" data-st-toggle="' + esc(m.id) + '" data-st-enabled="' + (m.enabled ? '1' : '0') + '">' + (m.enabled ? '停用' : '启用') + '</button></td>'
      + '</tr>';
  }).join('') || '<tr class="empty-row"><td colspan="12">类别 ' + cat + ' 下还没有模型，请先到「模型路由」添加或调整模型类别。</td></tr>';
  if (bodyEl.dataset.sig !== bodyHtml) { bodyEl.innerHTML = bodyHtml; bodyEl.dataset.sig = bodyHtml; }
  paintStrategyAiLive(data);
}

async function refreshStrategy(showErr, opts) {
  if (!$('#st-summary')) return null;
  const d = strategyDraftFromDom();
  const clean = !!(opts && opts.clean); // clean=true：忽略页面草稿，按已保存策略重新取数
  updateStrategyFormula();
  syncStrategyDirty();
  const seq = ++S.strategySeq;
  try {
    const url = clean
      ? ('/api/strategy?cat=' + encodeURIComponent(S.strategyCat || 1) + '&est=' + encodeURIComponent(d.est))
      : ('/api/strategy' + strategyQuery(d));
    const data = await api(url);
    if (seq !== S.strategySeq || !$('#st-summary')) return null;
    S.strategy = data;
    S.strategySaved = strategySavedFromData(data);
    paintStrategyResult(data);
    return data;
  } catch (err) {
    if (showErr) toast(err.message, 'err');
    return null;
  }
}

async function tickStrategy() {
  if (S.page !== 'strategy') return;
  if (S.strategyHover) return; // 鼠标停在类别卡片上时暂停，避免点击切换被刷新打断
  const ae = document.activeElement;
  const tag = ae && ae.tagName;
  const editing = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  if (editing && ae.closest && (ae.closest('#st-controls') || ae.closest('.st-prio-input') || ae.closest('#st-manual') || ae.closest('#st-est'))) return; // 正在编辑时才暂停（按钮聚焦不阻塞自动刷新）
  await refreshStrategy(false);
}

async function renderStrategy(view) {
  if (S.strategyTimer) { clearTimeout(S.strategyTimer); S.strategyTimer = null; }
  // 支持深链 #/strategy?cat=2；没有深链时沿用上次停留的类别（刷新页面也记得）
  let wantCat = 0;
  const hm = (location.hash || '').match(/[?&]cat=(\d+)/);
  if (hm) wantCat = Number(hm[1]);
  else if (S.strategyCat && MODEL_CATEGORIES.some((c) => c.id === S.strategyCat)) wantCat = S.strategyCat;
  else {
    try { wantCat = Number(localStorage.getItem('rd.strategyCat')) || 1; } catch (err) { wantCat = 1; }
  }
  const catId = MODEL_CATEGORIES.some((c) => c.id === wantCat) ? wantCat : 1;
  S.strategyCat = catId;
  try { localStorage.setItem('rd.strategyCat', String(catId)); } catch (err) { /* ignore */ }
  S.strategyHover = false;
  const catInfo = MODEL_CATEGORIES.find((c) => c.id === catId) || MODEL_CATEGORIES[0];
  $('#topbar-actions').innerHTML = '<button class="btn sm" id="st-refresh">刷新</button><button class="btn sm primary" id="st-save-top">保存本类别策略</button>';
  const data = await api('/api/strategy?cat=' + catId + '&est=1000');
  if (S.page !== 'strategy') return;
  S.strategy = data;
  S.strategySaved = strategySavedFromData(data);
  const saved = S.strategySaved;
  const modeName = strategyModeLabel(saved.sched_mode);
  const weightSumText = saved.sched_mode === 'priority' ? '严格优先级模式：5 项权重不参与计算'
    : (saved.sched_mode === 'ai' ? 'AI 模式（权重作回退）：' : '') + '延迟 ' + fmtWeight(saved.w_latency) + ' · 避让 ' + fmtWeight(saved.w_recent) + ' · RPM ' + fmtWeight(saved.w_rpm)
      + ' · TPM ' + fmtWeight(saved.w_tpm) + ' · 并发 ' + fmtWeight(saved.w_inflight);

  const rangeRow = (id, key, label, min, max, step, val, desc) => '<div class="st-range">'
    + '<div class="st-range-head"><label for="' + id + '">' + label + ' <code class="st-key">' + key + '</code></label>'
    + '<output id="' + id + '-val" for="' + id + '">' + fmtWeight(val) + '</output></div>'
    + '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + esc(val) + '">'
    + '<p class="hint">' + desc + '</p></div>';

  const manualNow = data.manual_model || '';
  const manualOptions = strategyManualOptionsHTML(data, manualNow, catId);
  const weightsOpen = stFoldOpen('weights', false);
  const explainOpen = stFoldOpen('explain', false);
  const tableOpen = stFoldOpen('table', false);
  const manualOpen = !!manualNow || stFoldOpen('manual', false);

  view.innerHTML = ''
    + '<div class="st-stack">'

    // ① 类别选择：三张卡片既是别名总览，也是切换当前设置类别的入口
    + '<div class="card st-alias-card" id="st-alias-card">'
    + '<div class="section-head"><div><h2>三个类别 · 各自独立的调度策略<span class="section-sub">先点选一个类别，再在下方设置它的调用策略；<code>model=auto</code> / <code>autof</code> / <code>autom</code> 各用各的，互不影响</span></h2></div><span class="badge info plain">点选卡片切换类别</span></div>'
    + '<div class="st-alias-grid" id="st-aliases" aria-label="选择要设置策略的类别"><div class="loading-block"><span class="spinner"></span>计算中…</div></div>'
    + '</div>'

    // ② 当前类别的一键场景预设（折叠）
    + strategyPresetsHTML(saved)

    // ③ 当前类别策略面板 + 实时预览
    + '<div class="st-adjust-grid">'
    + '<div class="card st-control-card st-panel-cat' + catId + '" id="st-controls">'
    + '<div class="st-panel-head"><div class="st-panel-title"><span class="st-cat-pill st-cat-pill' + catId + '">类别 ' + catId + '</span>'
    + '<h2>设置 <code>model=' + esc(catInfo.alias) + '</code> 的调度策略</h2><span class="badge off plain" id="st-cat-custom-badge">跟随全局</span></div>'
    + '<p class="hint">' + esc(catInfo.name) + '：这里的参数只影响 <code>model="' + esc(catInfo.alias) + '"</code> 的自动调度；另外两个类别各用各的策略。若下方「固定模型」已启用，取消固定后才按这里的策略选模型。</p></div>'
    + '<div class="st-cat-state"><div class="st-cat-next" id="st-cat-next"><span>正在读取…</span></div><p class="hint" id="st-cat-note"></p></div>'
    + '<div class="st-two">'
    + '<div class="field"><label for="st-mode">调度模式</label><select id="st-mode">'
    + '<option value="score"' + (saved.sched_mode === 'score' ? ' selected' : '') + '>综合评分（推荐 · 优先级 + 负载/延迟扣分）</option>'
    + '<option value="priority"' + (saved.sched_mode === 'priority' ? ' selected' : '') + '>严格优先级（只看优先级，谁高选谁）</option>'
    + '<option value="ai"' + (saved.sched_mode === 'ai' ? ' selected' : '') + '>AI 智能调度（指挥官模型按任务与实时额度智能选模）</option>'
    + '</select></div>'
    + '<div class="field"><label for="st-queue">最长排队等待（秒）</label><input type="number" id="st-queue" min="0" max="300" step="1" value="' + esc(saved.max_queue_wait) + '"></div>'
    + '</div>'
    + '<p class="hint" id="st-mode-hint"></p>'
    + strategyAiPanelHTML(data, saved, catId)
    + '<div class="st-range st-range-single st-margin-row">'
    + '<div class="st-range-head"><label for="st-margin">RPM 安全余量 <code class="st-key">rpm_margin_pct</code></label><output id="st-margin-val" for="st-margin">' + saved.rpm_margin_pct + '%</output></div>'
    + '<input type="range" id="st-margin" min="0" max="50" step="1" value="' + saved.rpm_margin_pct + '">'
    + '<p class="hint">实际可用 RPM = 上限预留该比例余量（至少 1 个），比如 15 RPM 预留 10% → 有效 14；0 表示不预留。全部模型不可接单时最多排队「最长排队等待」秒，超时返回 429。</p></div>'
    + '<details class="st-fold st-fold-inner" id="st-fold-weights" data-fold="weights"' + (weightsOpen ? ' open' : '') + '>'
    + stFoldHead('高级评分权重 <span class="section-sub">5 项滑块 · 不懂可先用上方场景预设</span>', 'st-weights-sum', weightSumText, 'weights', false)
    + '<div class="st-fold-body"><div class="st-weights" id="st-weights">'
    + rangeRow('st-w-rpm', 'w_rpm', 'RPM 占用惩罚权重', 0, 30, 0.5, saved.w_rpm, '扣分 = 权重 × 已用 RPM / 有效 RPM；数值越大，越不愿意继续压榨接近 RPM 上限的模型。')
    + rangeRow('st-w-tpm', 'w_tpm', 'TPM 占用惩罚权重', 0, 30, 0.5, saved.w_tpm, '扣分 = 权重 × 已用 TPM / TPM 上限；避免把大上下文请求继续压到高 TPM 占用的模型。')
    + rangeRow('st-w-inflight', 'w_inflight', '并发占用惩罚权重', 0, 20, 0.5, saved.w_inflight, '扣分 = 权重 × 当前并发 / 最大并发；并发越满扣分越多，分散压力。')
    + rangeRow('st-w-latency', 'w_latency', '延迟惩罚权重（每秒）', 0, 30, 0.5, saved.w_latency, '扣分 = 权重 × 延迟秒数（延迟为最近成功调用的 EWMA）；权重 5 时 1 秒扣 5 分。')
    + rangeRow('st-w-recent', 'w_recent', '刚使用避让权重', 0, 20, 0.5, saved.w_recent, '同一模型 50ms 内刚接过单时扣除该分数，避免连续命中间隔极短的同一模型。')
    + '</div></div></details>'
    + '<div class="st-actions"><span id="st-dirty" class="st-dirty"></span>'
    + '<button class="btn" type="button" id="st-inherit" hidden>恢复跟随全局</button>'
    + '<button class="btn" type="button" id="st-reset">填入默认参数</button>'
    + '<button class="btn primary" type="button" id="st-save">保存本类别策略</button></div>'
    + '</div>'

    + '<div class="card st-preview-card">'
    + '<div class="st-preview-head"><div><h2>实时预览 <span class="badge info plain">model=' + esc(catInfo.alias) + '</span><span class="section-sub">按左侧参数模拟下一个 ' + esc(catInfo.alias) + ' 请求会选谁</span></h2></div>'
    + '<label class="st-est-label">预估 tokens <input type="number" id="st-est" min="1" max="2000000" step="100" value="1000"></label></div>'
    + '<div id="st-summary"><div class="loading-block"><span class="spinner"></span>计算中…</div></div>'
    + '<div class="st-updated" id="st-updated"></div>'
    + '</div>'
    + '</div>'

    // ④ 固定模型（按当前类别别名，可折叠）
    + '<details class="card st-fold st-manual-card' + (manualNow ? ' manual-on' : '') + '" id="st-manual" data-fold="manual"' + (manualOpen ? ' open' : '') + '>'
    + '<summary class="st-fold-summary"><span class="st-fold-arrow" aria-hidden="true">' + I.chevron + '</span>'
    + '<span class="st-fold-title"><span class="st-manual-badge">固定模型</span> 让 <code>model=' + esc(catInfo.alias) + '</code> 只用指定的一个模型</span>'
    + '<span class="st-fold-sumbox" id="st-manual-sum">' + (manualNow ? '已固定：' + esc(manualNow) : '未固定 · 按策略自动选') + '</span></summary>'
    + '<div class="st-fold-body">'
    + '<p class="hint"><b>不固定（默认）</b>：<code>model=' + esc(catInfo.alias) + '</code> 按本类别策略自动选模型，失败自动换。<b>固定后</b>：<code>model=' + esc(catInfo.alias) + '</code> 只调用选定的这一个模型，失败、冷却或额度用尽直接报错，不切换。只影响 <code>model=' + esc(catInfo.alias) + '</code>，其他别名和指定具体模型 ID 的请求不受影响。</p>'
    + '<div class="st-manual-control"><select id="st-manual-select" aria-label="为 model=' + esc(catInfo.alias) + ' 选择固定模型">' + manualOptions + '</select><button class="btn primary" type="button" id="st-manual-apply">应用</button></div>'
    + '<div class="st-manual-state" id="st-manual-state"><span>正在读取当前固定状态…</span></div>'
    + '</div></details>'

    // ⑤ 规则说明 + 评分公式（折叠）
    + '<details class="card st-fold st-explain" id="st-fold-explain" data-fold="explain"' + (explainOpen ? ' open' : '') + '>'
    + stFoldHead('一次请求是怎么选出模型的？ <span class="section-sub">引擎实际执行的 4 步 + 当前类别评分公式</span>', 'st-explain-sum', '点开查看规则与公式', 'explain', false)
    + '<div class="st-fold-body">'
    + '<div class="st-steps">'
    + '<div class="st-step"><span class="st-step-no">01</span><div><h3>过 6 道准入闸门</h3><p>冷却中、今日 RPD 用尽、总 Token 额度用尽、RPM 达到有效上限、TPM 余量不足、并发已满 —— 任意一项不通过，该模型此刻不能接单。</p></div></div>'
    + '<div class="st-step"><span class="st-step-no">02</span><div><h3>算实时得分</h3><p>通过闸门的模型按所属类别的策略算分：综合评分看优先级并扣减 RPM / TPM / 并发 / 延迟 / 连续命中；严格优先级只看优先级。</p></div></div>'
    + '<div class="st-step"><span class="st-step-no">03</span><div><h3>最高分接单</h3><p>选类别内得分最高的模型；全部不可接单时，在「最长排队等待」内等待最早可用的模型，超时返回 429。若本页「固定模型」已给该别名指定了固定模型，该别名的请求会跳过本步，直接调用固定模型。</p></div></div>'
    + '<div class="st-step"><span class="st-step-no">04</span><div><h3>失败自动换</h3><p>429 / 503 / 5xx 冷却后换下一模型；400 / 422 换服务商；401 / 403 冷却整个服务商；网络失败先切出口重试。</p></div></div>'
    + '</div>'
    + '<div class="st-formula-box"><div class="st-formula-head"><span>当前类别评分公式</span><span class="hint" id="st-formula-note"></span></div><code class="st-formula" id="st-formula"></code>'
    + '<p class="hint">如果请求的 <code>model</code> 明确指定了某个模型，会优先尝试它；它不可接单时仍按上述规则自动切换（传 <code>strict_model: true</code> 或 <code>X-Strict-Model: 1</code> 可关闭自动切换，失败直接报错）。RPM 占用率 = 已用 RPM / 有效 RPM（有效 RPM = 上限预留安全余量）；TPM 占用率 = 已用 TPM / TPM 上限；并发占用率 = 当前并发 / 最大并发。</p></div>'
    + '</div></details>'

    // ⑥ 配额日提示 + 实时模型排序（折叠，只显示当前类别）
    + '<div class="st-quota-banner" id="st-quota"><span class="st-quota-dot"></span><span>正在读取配额日与刷新时间…</span></div>'
    + '<details class="card st-fold st-table-card" id="st-fold-table" data-fold="table"' + (tableOpen ? ' open' : '') + '>'
    + stFoldHead('实时模型排序 <span class="badge info plain" id="st-table-cat">model=' + esc(catInfo.alias) + ' · 类别 ' + catId + '</span>', 'st-table-sum', '点开查看当前类别的模型排名、状态与用量', 'table', false)
    + '<div class="st-fold-body"><div class="st-table-head"><div><h2 class="st-table-cap">当前类别模型明细<span class="hint">每 2.5 秒自动刷新；今日 RPD 按配额日统计（默认每天北京时间 16:00 刷新），总 Token 为生命周期累计、不随日切重置；优先级数字改完回车/失焦即生效，启停按钮也直接改真实配置</span></h2></div>'
    + '<a class="link" href="#/models">去模型路由改 RPM / TPM / RPD 上限 →</a></div>'
    + '<div class="table-scroll"><table class="data-table st-table"><thead><tr>'
    + '<th class="st-col-rank">类内排名</th><th>模型</th><th>优先级（可调）</th><th>准入状态</th><th>今日 RPD（剩余 / 上限）</th><th>总 Token（剩余 / 上限）</th><th>RPM 已用 / 有效</th><th>TPM 已用 / 上限</th><th>并发 / 延迟</th><th class="num">扣分</th><th class="num">实时得分</th><th>启停</th>'
    + '</tr></thead><tbody id="st-body"><tr class="empty-row"><td colspan="12">加载中…</td></tr></tbody></table></div></div></details>'
    + '</div>';

  const schedulePreview = () => {
    updateStrategyFormula();
    syncStrategyDirty();
    if (S.strategyTimer) clearTimeout(S.strategyTimer);
    S.strategyTimer = setTimeout(() => { if ($('#st-controls')) refreshStrategy(true); }, 160);
  };
  updateStrategyFormula();
  syncStrategyDirty();
  paintStrategyResult(data);
  paintStrategyPresets();
  syncStrategyAiUI();

  // AI 智能调度面板：勾选/取消指挥官、快捷目标、清空、移除已选标签
  $('#st-controls').addEventListener('change', (e) => {
    const cb = e.target.closest('.st-ai-cmd-check');
    if (!cb) {
      if (e.target && e.target.id === 'st-mode') syncStrategyAiUI();
      return;
    }
    if (cb.checked && $$('.st-ai-cmd-check').filter((x) => x.checked).length > 8) {
      cb.checked = false;
      toast('最多选择 8 个 AI 指挥模型，请先取消一个再选', 'warn');
    }
    syncStrategyAiUI();
  });
  $('#st-controls').addEventListener('click', (e) => {
    const goalChip = e.target.closest('[data-ai-goal]');
    if (goalChip) {
      const preset = AI_GOAL_PRESETS.find((g) => g.id === goalChip.dataset.aiGoal);
      const ta = $('#st-ai-goal');
      if (preset && ta) {
        ta.value = preset.text;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        toast('已填入「' + preset.name + '」调度方向，点击保存后生效');
      }
      return;
    }
    if (e.target.closest('#st-ai-clear')) {
      $$('.st-ai-cmd-check').forEach((cb) => { cb.checked = false; });
      syncStrategyAiUI();
      updateStrategyFormula();
      syncStrategyDirty();
      const fv = $('#st-formula-note');
      if (fv) { /* 预览在输入事件中刷新 */ }
      const first = $('#st-ai-cmd-list .st-ai-cmd-check');
      if (first) first.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const rm = e.target.closest('[data-ai-remove]');
    if (rm) {
      const mid = rm.dataset.aiRemove;
      const cb = $$('.st-ai-cmd-check').find((x) => x.value === mid);
      if (cb) {
        cb.checked = false;
        syncStrategyAiUI();
        updateStrategyFormula();
        syncStrategyDirty();
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  });
  $('#st-controls').addEventListener('input', schedulePreview);
  $('#st-controls').addEventListener('change', schedulePreview);
  $('#st-est').addEventListener('input', schedulePreview);
  $('#st-est').addEventListener('change', schedulePreview);

  // 折叠面板展开状态持久化
  $$('.st-fold', view).forEach((el) => el.addEventListener('toggle', () => {
    try { localStorage.setItem('rd.stFold.' + el.dataset.fold, el.open ? '1' : '0'); } catch (err) { /* ignore */ }
  }));

  // 类别卡片：点击或回车切换当前设置的类别
  const aliasesBox = $('#st-aliases');
  if (aliasesBox) {
    aliasesBox.addEventListener('mouseenter', () => { S.strategyHover = true; });
    aliasesBox.addEventListener('mouseleave', () => { S.strategyHover = false; });
    const switchCat = (el) => {
      const cat = Number(el && el.dataset && el.dataset.stCat);
      if (!cat || cat === S.strategyCat || !MODEL_CATEGORIES.some((c) => c.id === cat)) return;
      S.strategyCat = cat;
      try {
        localStorage.setItem('rd.strategyCat', String(cat));
        history.replaceState(null, '', '#/strategy?cat=' + cat);
      } catch (err) { /* ignore */ }
      renderStrategy($('#view'));
    };
    aliasesBox.addEventListener('click', (e) => switchCat(e.target.closest('[data-st-cat]')));
    aliasesBox.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const el = e.target.closest('[data-st-cat]');
      if (!el) return;
      e.preventDefault();
      switchCat(el);
    });
  }

  const doSave = async () => {
    const d = strategyDraftFromDom();
    const qRaw = $('#st-queue').value.trim();
    if (qRaw === '' || !Number.isFinite(Number(qRaw)) || Number(qRaw) < 0 || Number(qRaw) > 300) {
      toast('最长排队等待需在 0 ~ 300 秒之间', 'warn'); $('#st-queue').focus(); return false;
    }
    const tRaw = $('#st-ai-timeout') ? $('#st-ai-timeout').value.trim() : '6';
    const tNum = Number(tRaw);
    if (tRaw === '' || !Number.isFinite(tNum) || Math.round(tNum) < 2 || Math.round(tNum) > 15) {
      toast('指挥调用超时需在 2 ~ 15 秒之间', 'warn'); if ($('#st-ai-timeout')) $('#st-ai-timeout').focus(); return false;
    }
    if (d.sched_mode === 'ai' && (!Array.isArray(d.ai_commander_models) || !d.ai_commander_models.length)) {
      toast('已选 AI 智能调度，但还没有选择指挥模型：请至少勾选 1 个模型，或切回综合评分后再保存', 'warn');
      return false;
    }
    if (d.sched_mode === 'ai' && d.ai_commander_models.length > 8) {
      toast('最多选择 8 个 AI 指挥模型', 'warn'); return false;
    }
    const payload = {
      sched_mode: d.sched_mode, w_rpm: d.w_rpm, w_tpm: d.w_tpm, w_inflight: d.w_inflight,
      w_latency: d.w_latency, w_recent: d.w_recent, rpm_margin_pct: d.rpm_margin_pct,
      max_queue_wait: Math.max(0, Math.min(300, Number(qRaw))),
      ai_commander_models: d.ai_commander_models || [],
      ai_goal: d.ai_goal || '',
      ai_timeout_s: Math.max(2, Math.min(15, Math.round(tNum))),
    };
    const btns = [$('#st-save'), $('#st-save-top'), $('#st-refresh'), $('#st-inherit')].filter(Boolean);
    btns.forEach((b) => { b.disabled = true; });
    const saveBtn = $('#st-save');
    if (saveBtn) saveBtn.classList.add('loading');
    try {
      await api('/api/settings', { method: 'PUT', body: { category_strategies: { [String(catId)]: payload } } });
      S.strategySaved = {
        sched_mode: payload.sched_mode, w_rpm: payload.w_rpm, w_tpm: payload.w_tpm,
        w_inflight: payload.w_inflight, w_latency: payload.w_latency, w_recent: payload.w_recent,
        rpm_margin_pct: payload.rpm_margin_pct, max_queue_wait: payload.max_queue_wait,
        ai_commander_models: payload.ai_commander_models.slice(), ai_goal: payload.ai_goal,
        ai_timeout_s: payload.ai_timeout_s,
      };
      toast('已保存 model=' + catInfo.alias + '（类别 ' + catId + ' · ' + catInfo.name + '）的策略，立即生效');
      await refreshStrategy(true);
      paintStrategyPresets();
      return true;
    } catch (err) {
      toast(err.message, 'err');
      return false;
    } finally {
      btns.forEach((b) => { b.disabled = false; });
      if (saveBtn) saveBtn.classList.remove('loading');
    }
  };
  $('#st-save').onclick = doSave;
  $('#st-save-top').onclick = doSave;

  // 恢复跟随全局：删除本类别单独保存的策略
  $('#st-inherit').onclick = async () => {
    const btn = $('#st-inherit');
    btn.disabled = true; btn.classList.add('loading');
    try {
      await api('/api/settings', { method: 'PUT', body: { category_strategies: { [String(catId)]: 'inherit' } } });
      toast('model=' + catInfo.alias + ' 已恢复跟随全局设置');
      const d = await refreshStrategy(true, { clean: true });
      if (d) fillStrategyControls(S.strategySaved);
      paintStrategyPresets();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false; btn.classList.remove('loading');
    }
  };

  // 场景预设：点击即填入当前类别参数 → 保存当前类别 → 刷新预览；高亮状态由已保存参数决定。
  const presetsWrap = $('#st-presets');
  if (presetsWrap) {
    presetsWrap.addEventListener('click', async (e) => {
      const card = e.target.closest('.st-preset');
      if (!card || card.classList.contains('busy')) return;
      const p = STRATEGY_PRESETS.find((x) => x.id === card.dataset.preset);
      if (!p) return;
      $$('.st-preset', presetsWrap).forEach((el) => { el.classList.add('busy'); });
      try {
        applyStrategyPreset(p);
        const ok = await doSave();
        if (ok) toast('已为 model=' + catInfo.alias + ' 切换到「' + p.name + '」：' + p.for + '，后续请求立即生效');
      } finally {
        $$('.st-preset', presetsWrap).forEach((el) => { el.classList.remove('busy'); });
      }
    });
  }

  $('#st-reset').onclick = () => {
    const dft = data.defaults;
    fillStrategyControls({
      sched_mode: dft.sched_mode, w_rpm: dft.weights.w_rpm, w_tpm: dft.weights.w_tpm,
      w_inflight: dft.weights.w_inflight, w_latency: dft.weights.w_latency, w_recent: dft.weights.w_recent,
      rpm_margin_pct: dft.rpm_margin_pct, max_queue_wait: dft.max_queue_wait,
    });
    refreshStrategy(true);
    toast('已填入默认参数（尚未保存），确认后点「保存本类别策略」', 'warn');
  };

  $('#st-refresh').onclick = async () => { await refreshStrategy(true); };

  $('#st-manual-apply').onclick = async () => {
    const sel = $('#st-manual-select');
    if (!sel) return;
    const val = sel.value;
    const alias = catInfo.alias;
    const was = (S.strategy && S.strategy.manual_model) || '';
    const btn = $('#st-manual-apply');
    btn.disabled = true; btn.classList.add('loading');
    try {
      const body = { manual_models: {} };
      body.manual_models[alias] = val;
      await api('/api/settings', { method: 'PUT', body: body });
      const msg = val === was
        ? (val ? 'model=' + alias + ' 仍然固定使用 ' + val : 'model=' + alias + ' 保持不固定（按策略自动选）')
        : (val ? '已固定：model=' + alias + ' 只调用 ' + val + '（失败不切换）' : '已取消固定：model=' + alias + ' 恢复按策略自动选');
      toast(msg);
      await refreshStrategy(true);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false; btn.classList.remove('loading');
    }
  };

  $('#st-body').addEventListener('change', async (e) => {
    const inp = e.target.closest('.st-prio-input');
    if (!inp) return;
    const id = inp.dataset.model;
    const raw = inp.value.trim();
    const val = Number(raw);
    if (raw === '' || !Number.isFinite(val) || val < 0 || val > 100000) {
      toast('优先级需为 0 ~ 100000 的数字', 'warn');
      inp.value = inp.dataset.prio || '0';
      return;
    }
    inp.disabled = true;
    try {
      await api('/api/models/' + encodeURIComponent(id), { method: 'PUT', body: { priority: val } });
      toast('已将「' + id + '」优先级调整为 ' + fmtWeight(val) + '，立即生效');
      await refreshStrategy(true);
    } catch (err) {
      toast(err.message, 'err');
      inp.disabled = false;
      inp.value = inp.dataset.prio || '0';
    }
  });
  $('#st-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-st-toggle]');
    if (!btn) return;
    const id = btn.dataset.stToggle;
    const enabled = btn.dataset.stEnabled === '1';
    btn.disabled = true;
    try {
      await api('/api/models/' + encodeURIComponent(id), { method: 'PUT', body: { enabled: !enabled } });
      toast((enabled ? '已停用模型：' : '已启用模型：') + id);
      await refreshStrategy(true);
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
    }
  });
}

/* 局域网访问控制卡片：数据来自服务端 /api/config 的 security 字段（仅本机可读取） */
function securityCardHTML(sec, s) {
  sec = sec || {};
  const lan = !!sec.lan_mode;
  const hasKey = !!sec.gateway_key_set;
  // 优先用服务端返回的实际监听端口（--port 可与设置里的 port 不同）
  const port = Number(sec.port) || Number(s.port) || 8010;
  const clock = (ts) => {
    const d = new Date((Number(ts) || 0) * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  };
  const paths = (sec.lan_allowed_paths || []).map((p) => '<code>' + esc(p) + '</code>').join('');
  const ips = sec.local_ips || [];
  const apiBases = lan && ips.length
    ? ips.map((ip) => '<div class="path-row"><span class="k">API Base</span><code>http://' + esc(ip) + ':' + port + '/v1</code></div>').join('')
    : '';
  const recent = sec.blocked_recent || [];
  const rows = recent.length
    ? '<ul class="sec-blocked-list">' + recent.map((r) => '<li><span class="t">' + esc(clock(r.time)) + '</span><span class="ip">' + esc(r.ip || '-') + '</span><span>' + esc(r.method || '') + '</span><span class="p" title="' + esc(r.path || '') + '">' + esc(r.path || '') + '</span></li>').join('') + '</ul>'
    : '<div class="sec-empty">暂无被拦截的局域网请求。</div>';
  return ''
    + '<div class="card set-card" id="set-security-card"><div class="set-head"><h2>局域网访问控制 '
    + (lan ? '<span class="badge info">局域网开放模式</span>' : '<span class="badge ok">仅本机模式</span>')
    + ' ' + (hasKey ? '<span class="badge ok">网关密钥已启用</span>' : '<span class="badge warn">未设网关密钥</span>')
    + '</h2><p>无论是否开放局域网，管理功能都只允许运行服务的这台电脑通过本机地址（127.0.0.1 / localhost）访问，规则由服务端强制执行。</p></div>'
    + '<div class="kv-grid">'
    + '<div class="kv-item"><span class="k">当前监听地址</span><span class="v">' + esc(sec.bind_host || s.host) + ':' + esc(port) + '</span></div>'
    + '<div class="kv-item"><span class="k">管理界面 / 管理 API</span><span class="v">仅本机回环可用</span></div>'
    + '<div class="kv-item"><span class="k">已拦截的局域网请求</span><span class="v">' + esc(Number(sec.blocked_total || 0)) + ' 次</span></div>'
    + '</div>'
    + '<ul class="sec-rules">'
    + '<li><strong>局域网开放时：</strong>其他设备只能精确调用以下 AI 接口，其余任何路径（管理页面、/api/*、在线试聊、静态资源、/health 等）与方法一律返回与未知路径相同的 404，无法探测或绕过。</li>'
    + '<li><strong>管理功能仅本机：</strong>管理页面、配置、试聊、日志与 API Key 明文仅本机（127.0.0.1 / localhost）可访问，并校验 Host 与 Origin，防止 DNS Rebinding 与跨站请求。</li>'
    + '<li><strong>网关密钥：</strong>设置后调用 /v1/* 须携带 <code>Authorization: Bearer &lt;密钥&gt;</code> 或 <code>X-API-Key</code>；同一 IP 60 秒内失败 20 次会被封禁 60 秒（返回 429）。</li>'
    + '</ul>'
    + '<div class="sec-paths"><span class="sec-paths-label">局域网可调用接口：</span>' + paths + '</div>'
    + '<div class="path-list sec-bases" id="set-sec-bases">' + apiBases + '</div>'
    + '<div class="sec-blocked"><div class="sec-blocked-head"><span>最近拦截记录（仅本机可见）</span><span class="spacer"></span><button class="btn sm" type="button" id="set-sec-refresh">刷新</button></div>' + rows + '</div>'
    + '</div>';
}

/* ============================================================
 * 全局设置
 * ============================================================ */
async function renderSettings(view) {
  S.config = await api('/api/config');
  const s = S.config.settings;
  const sec = S.config.security || {};
  $('#topbar-actions').innerHTML = '<button class="btn primary sm" id="set-save-top">保存设置</button>';
  const base = location.origin;
  const numField = (id, key, label, hint, attrs) => '<div class="field"><label>' + label + '</label><input type="number" id="' + id + '" data-setting="' + key + '" value="' + esc(s[key]) + '" ' + (attrs || '') + '><p class="hint">' + hint + '</p></div>';
  view.innerHTML = ''
    + '<div class="settings-stack">'
    + '<div class="card set-card"><div class="set-head"><h2>服务与接入</h2><p>客户端把请求发到这里。修改端口后需要重启服务进程才会监听新端口。</p></div>'
    + '<div class="form-grid">'
    + '<div class="field span-2"><label>接入地址（Base URL）</label><div class="endpoint-row"><code class="endpoint-url" id="set-endpoint-text">' + esc(base) + '/v1</code><button class="btn sm" type="button" id="set-copy-endpoint">复制</button></div><p class="hint">OpenAI SDK 的 base_url 填这个地址；对话请求路径为 /v1/chat/completions。</p></div>'
    + numField('s-port', 'port', '服务端口', '修改后需重启服务（python server.py）才会生效', 'min="1" max="65535" step="1"')
    + '<div class="field"><label>监听地址</label><input type="text" value="' + esc(s.host) + '" disabled><p class="hint">默认仅监听本机回环地址（127.0.0.1），管理界面只对本机开放；用「启动代理调度中心-局域网.bat」或 --lan 启动后绑定 0.0.0.0，局域网设备只能调用 /v1/* AI 接口。</p></div>'
    + '<div class="field span-2"><label>网关密钥（可选）</label><div class="key-row"><input type="password" id="s-gateway" placeholder="' + (s.has_gateway_key ? '留空保持不变（当前 ' + esc(s.gateway_key_masked) + '）' : '不设置则任何能访问本机端口的设备都可以调用 /v1/*') + '" autocomplete="new-password"><button class="btn" type="button" id="s-gateway-eye">显示</button>' + (s.has_gateway_key ? '<button class="btn danger" type="button" id="s-gateway-clear">清除</button>' : '') + '</div><p class="hint">设置后，调用 /v1/*（包括局域网设备的调用）需要在请求头带 Authorization: Bearer &lt;网关密钥&gt; 或 X-API-Key。</p></div>'
    + '</div></div>'
    + securityCardHTML(sec, s)
    + '<div class="card set-card"><div class="set-head"><h2>调度与限流</h2><p>这些参数改动后立即生效，不需要重启服务。</p></div><div class="form-grid">'
    + numField('s-max_queue_wait', 'max_queue_wait', '最长排队等待（秒）', '全部模型限流或冷却时，单次请求最多排队多久；超时返回 429。', 'min="0" max="300" step="1"')
    + numField('s-call_timeout', 'call_timeout', '短请求超时（秒）', 'max_tokens ≤ 300 的上游调用超时。', 'min="3" max="600" step="1"')
    + numField('s-max_call_timeout', 'max_call_timeout', '长文本最大超时（秒）', '长文本按 max_tokens 自适应放宽的上限。', 'min="5" max="900" step="5"')
    + numField('s-cooldown', 'cooldown', '常规冷却（秒）', '密钥 / 权限异常（401/403）时整个服务商冷却时长。', 'min="5" max="7200" step="10"')
    + numField('s-rate_cooldown_max', 'rate_cooldown_max', '429 冷却上限（秒）', '429 优先按响应里的 retry-in / 重置时间冷却，不超过此上限。', 'min="5" max="1800" step="5"')
    + numField('s-overload_cooldown', 'overload_cooldown', '过载冷却（秒）', '503 多表示免费模型临时过载，冷却这么久后重试。', 'min="1" max="1800" step="1"')
    + numField('s-net_cooldown', 'net_cooldown', '网络失败冷却（秒）', '网络层失败、切换出口仍失败后的短冷却。', 'min="1" max="1800" step="1"')
    + numField('s-max_net_tries', 'max_net_tries', '网络失败最多重试次数', '一次请求内最多容忍多少个模型的网络层失败。', 'min="1" max="20" step="1"')
    + numField('s-probe_ttl', 'probe_ttl', '出口可达性缓存（秒）', '服务商可用性探测结果的缓存时长；0 表示每次都探测。', 'min="0" max="3600" step="1"')
    + numField('s-day_offset_hours', 'day_offset_hours', '配额日偏移（小时，相对 UTC）', 'RPD 每日额度何时重置。Gemini 按 UTC-8（北京时间 16:00 换日）填 -8；按北京时间零点重置填 8；按 UTC 填 0。', 'min="-12" max="14" step="1"')
    + '</div></div>'
    + '<div class="card set-card"><div class="set-head"><h2>出口代理</h2><p>Google 官方等海外接口通常需要本机代理；国内平台与中转站一般直连即可。单个服务商可在「服务商」页覆盖这里的选择。</p></div>'
    + '<div class="form-grid"><div class="field"><label>默认代理模式</label><select id="s-proxy-mode"><option value="auto">自动探测（上次成功方式优先，在固定代理地址与直连之间自动切换）</option><option value="direct">强制直连</option><option value="url">使用固定代理地址</option></select></div>'
    + '<div class="field" id="s-proxy-url-field"><label>固定代理地址</label><input type="text" id="s-proxy-url" value="' + esc(s.proxy_url) + '" placeholder="http://127.0.0.1:10809" autocomplete="off"><p class="hint">自动探测与「使用固定代理地址」都会使用此地址；自动探测时留空则只走直连。</p></div></div></div>'
    + '<div class="card set-card"><div class="set-head"><h2>数据与维护</h2><p>配置、文档与工作台数据都保存在本机；这里可以查看存储占用、一键下载备份，以及清理过期缓存。</p></div>'
    + '<div class="path-list"><div class="path-row"><span class="k">配置文件</span><code>' + esc(S.config.paths.config) + '</code></div>'
    + '<div class="path-row"><span class="k">用量持久化</span><code>' + esc(S.config.paths.usage) + '</code></div>'
    + '<div class="path-row"><span class="k">数据目录</span><code id="set-storage-dir">正在读取…</code></div></div>'
    + '<div id="set-storage-panel" class="storage-panel"><div class="storage-loading">正在统计本机存储占用…</div></div>'
    + '<div class="data-actions">'
    + '<button class="btn primary" type="button" id="set-backup-core">下载核心备份 (.zip)</button>'
    + '<button class="btn" type="button" id="set-backup-full">下载完整备份（含工作区）</button>'
    + '<button class="btn" type="button" id="set-storage-clean">清理旧日志备份与过期缓存</button>'
    + '<button class="btn" type="button" id="set-storage-refresh">刷新存储统计</button>'
    + '<button class="btn" type="button" id="set-reset-usage">重置今日用量与冷却</button>'
    + '<button class="btn" type="button" id="set-clear-logs">清空请求日志</button></div>'
    + '<p class="hint" style="margin:10px 0 0">备份会打包配置（含 API 密钥，请妥善保管）。恢复时先关闭服务，再把压缩包内容按目录覆盖回项目根目录即可。</p></div>'
    + '<div class="save-bar"><span class="note">修改后点击保存；端口变更需要重启进程才会生效。</span><button class="btn" type="button" id="set-reload">还原</button><button class="btn primary" type="button" id="set-save">保存设置</button></div>'
    + '</div>';

  const modeSel = $('#s-proxy-mode');
  modeSel.value = s.proxy_mode || 'auto';
  const updateProxyField = () => { $('#s-proxy-url-field').style.display = modeSel.value === 'direct' ? 'none' : ''; };
  updateProxyField();
  modeSel.addEventListener('change', updateProxyField);

  $('#set-copy-endpoint').onclick = () => copyText(base + '/v1', '已复制接入地址');
  const secRefresh = $('#set-sec-refresh');
  if (secRefresh) secRefresh.onclick = async () => { try { await renderSettings(view); toast('拦截记录已刷新'); } catch (err) { toast(err.message, 'err'); } };
  $('#s-gateway-eye').onclick = () => {
    const inp = $('#s-gateway');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    $('#s-gateway-eye').textContent = show ? '隐藏' : '显示';
  };
  const clearGw = $('#s-gateway-clear');
  if (clearGw) {
    clearGw.onclick = async () => {
      const ok = await confirmDialog({ title: '清除网关密钥', danger: true, confirmText: '清除', message: '清除后任何能访问本机端口的人都可以直接调用 /v1 接口，确定继续？' });
      if (!ok) return;
      try { await api('/api/settings', { method: 'PUT', body: { gateway_key: '__CLEAR__' } }); toast('网关密钥已清除'); await renderSettings(view); }
      catch (err) { toast(err.message, 'err'); }
    };
  }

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
    payload.proxy_mode = modeSel.value;
    payload.proxy_url = $('#s-proxy-url').value.trim();
    const gw = $('#s-gateway').value.trim();
    if (gw) payload.gateway_key = gw;
    const btns = [$('#set-save-top'), $('#set-save')].filter(Boolean);
    btns.forEach((b) => { b.disabled = true; b.classList.add('loading'); });
    try {
      const res = await api('/api/settings', { method: 'PUT', body: payload });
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
  $('#set-reload').onclick = async () => { try { await renderSettings(view); toast('已还原为当前生效的设置'); } catch (err) { toast(err.message, 'err'); } };

  $('#set-reset-usage').onclick = async () => {
    const ok = await confirmDialog({ title: '重置今日用量', confirmText: '重置', message: '会把所有模型的当日 RPD 用量清零，并清除冷却状态（不会清空最近 60 秒的 RPM 统计，避免立刻触发 429）。确定继续？' });
    if (!ok) return;
    try { await api('/api/usage/reset', { method: 'POST', body: {} }); toast('已重置今日用量与冷却'); await renderSettings(view); }
    catch (err) { toast(err.message, 'err'); }
  };
  $('#set-clear-logs').onclick = async () => {
    const ok = await confirmDialog({ title: '清空请求日志', confirmText: '清空', message: '会清空本机保存的全部请求日志（data/logs.jsonl，含请求与返回内容），不影响用量统计与配置。' });
    if (!ok) return;
    try { await api('/api/logs/clear', { method: 'POST', body: {} }); toast('请求日志已清空'); await refreshStorage(); }
    catch (err) { toast(err.message, 'err'); }
  };

  /* ---------- 存储统计 / 统一备份 / 安全清理 ---------- */
  const storagePanel = $('#set-storage-panel');
  const paintStorage = (st) => {
    if (!storagePanel || !st) return;
    const dirEl = $('#set-storage-dir');
    if (dirEl) dirEl.textContent = st.data_dir || st.home || '-';
    const items = (st.items || []).filter((i) => i.bytes > 0 || !i.cleanable);
    const rows = items.map((i) => '<div class="storage-row' + (i.cleanable ? ' cleanable' : '') + '"><span class="k">' + esc(i.label) + '</span><span class="v">' + fmtBytes(i.bytes) + ' <em>' + fmtNum(i.files) + ' 个文件</em></span></div>').join('');
    const other = st.other_bytes ? '<div class="storage-row"><span class="k">其它临时文件（日志 / pid 等）</span><span class="v">' + fmtBytes(st.other_bytes) + '</span></div>' : '';
    const disk = st.disk && st.disk.total ? '<div class="storage-disk">磁盘剩余 <strong>' + fmtBytes(st.disk.free) + '</strong> / 共 ' + fmtBytes(st.disk.total) + '</div>' : '';
    storagePanel.innerHTML = '<div class="storage-head"><span>本机数据占用合计 <strong>' + fmtBytes(st.total_bytes) + '</strong></span>' + disk + '</div>'
      + '<div class="storage-rows">' + rows + other + '</div>';
  };
  const refreshStorage = async () => {
    try { const st = await api('/api/storage'); paintStorage(st); }
    catch (err) { if (storagePanel) storagePanel.innerHTML = '<div class="storage-loading">存储统计加载失败：' + esc(err.message || '请稍后重试') + '</div>'; }
  };
  refreshStorage();
  if ($('#set-storage-refresh')) $('#set-storage-refresh').onclick = async () => { await refreshStorage(); toast('存储统计已刷新'); };
  const downloadBackup = (full) => {
    const a = document.createElement('a');
    a.href = base + '/api/backup/download?full=' + (full ? '1' : '0');
    a.download = '';
    document.body.appendChild(a); a.click(); a.remove();
    toast(full ? '正在生成完整备份，文件较大请耐心等待下载…' : '正在生成核心备份，马上开始下载…');
  };
  $('#set-backup-core').onclick = async () => {
    const ok = await confirmDialog({ title: '下载核心备份', confirmText: '下载备份', message: '将把配置文件（含 API 密钥）打包成一个 .zip 下载到本机。请妥善保管备份文件，不要公开分享。' });
    if (ok) downloadBackup(false);
  };
  $('#set-backup-full').onclick = async () => {
    const ok = await confirmDialog({ title: '下载完整备份', confirmText: '下载完整备份', message: '除核心数据外，还会打包数据目录下的其他文件，压缩可能需要一些时间。确定继续？' });
    if (ok) downloadBackup(true);
  };
  $('#set-storage-clean').onclick = async () => {
    const ok = await confirmDialog({ title: '清理旧日志备份', confirmText: '立即清理', message: '会删除 data/logs.jsonl.bak-* 旧日志轮转备份。不会影响当前配置与请求日志。' });
    if (!ok) return;
    try {
      const res = await api('/api/storage/cleanup', { method: 'POST', body: { target: 'all_safe' } });
      toast('清理完成，释放 ' + fmtBytes(res.freed_bytes || 0) + '：' + (res.details || []).join('；'));
      await refreshStorage();
    } catch (err) { toast(err.message, 'err'); }
  };
}

/* ============================================================
 * 请求日志
 * ============================================================ */
function kindLabel(kind) {
  return { chat: '对话', playground: '试聊', test: '测试' }[kind] || (kind || '对话');
}

async function fetchLogs() {
  const data = await api('/api/logs?limit=200');
  S.logs = data.logs || [];
}

function paintLogs() {
  const tbody = $('#lg-body');
  if (!tbody) return;
  const rows = S.logs.filter((l) => S.logFilter === 'all' ? true : (S.logFilter === 'ok' ? l.code === 200 : l.code !== 200));
  const meta = $('#lg-meta');
  if (meta) meta.textContent = '最近 ' + S.logs.length + ' 条（本地保存） · 当前显示 ' + rows.length + ' 条';
  if (!rows.length) { tbody.innerHTML = '<tr class="empty-row"><td colspan="10">暂无日志</td></tr>'; return; }
  tbody.innerHTML = rows.map((l) => '<tr' + (l.lid ? ' class="log-row" data-lid="' + esc(l.lid) + '"' : '') + '>'
    + '<td class="mono-cell">' + esc(l.time) + '</td>'
    + '<td>' + esc(kindLabel(l.kind)) + '</td>'
    + '<td class="rid-cell">' + esc(l.rid) + '</td>'
    + '<td>' + (l.model && l.model !== '-' ? '<code class="chip-id">' + esc(l.model) + '</code>' : '<span class="sub-line">—</span>') + '</td>'
    + '<td>' + esc(l.provider_name || '—') + '</td>'
    + '<td>' + codeBadge(l.code) + '</td>'
    + '<td class="num">' + l.ms + 'ms</td>'
    + '<td class="num">' + fmtLogTokens(l) + '</td>'
    + '<td class="note-cell">' + esc(l.note || '') + (l.stream ? ' <span class="kind-tag">流式</span>' : '') + '</td>'
    + '<td>' + (l.lid && l.has_detail !== false ? '<button class="btn sm" type="button" data-log-detail="' + esc(l.lid) + '">查看</button>' : '<span class="sub-line">—</span>') + '</td></tr>').join('');
}

function prettyLogJson(text) {
  const raw = String(text || '');
  if (!raw) return '';
  try { return JSON.stringify(JSON.parse(raw), null, 2); } catch (err) { return raw; }
}

function summarizeLogSSE(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  let content = '', reasoning = '', finish = '', usage = null, model = '', id = '', chunks = 0, parsed = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const payload = t.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const obj = JSON.parse(payload);
      parsed += 1;
      chunks += 1;
      if (obj.model && !model) model = obj.model;
      if (obj.id && !id) id = obj.id;
      if (obj.usage) usage = obj.usage;
      const choice = obj.choices && obj.choices[0];
      if (choice) {
        const d = choice.delta || choice.message || {};
        if (typeof d.content === 'string') content += d.content;
        if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content;
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    } catch (err) { /* 忽略无法解析的分片 */ }
  }
  if (!parsed) return null;
  const out = { id: id || undefined, model: model || undefined, stream: true, chunks, finish_reason: finish || null, content };
  if (reasoning) out.reasoning_content = reasoning;
  if (usage) out.usage = usage;
  return out;
}

function logResponseView(log) {
  const raw = String(log.resp || '');
  if (!raw) return { text: '（没有记录到返回内容）', raw: '', sse: false };
  if (log.stream) {
    const summary = summarizeLogSSE(raw);
    if (summary) return { text: JSON.stringify(summary, null, 2), raw, sse: true };
  }
  return { text: prettyLogJson(raw), raw: '', sse: false };
}

async function openLogDetail(lid) {
  let log;
  try {
    const data = await api('/api/logs/' + encodeURIComponent(lid));
    log = data.log || {};
  } catch (err) {
    toast(err.message, 'err');
    return;
  }
  const reqText = prettyLogJson(log.req) || '（没有记录到请求内容）';
  const resp = logResponseView(log);
  const when = log.ts ? new Date(log.ts * 1000).toLocaleString('zh-CN') : (log.time || '—');
  const metaRows = [
    ['时间', when],
    ['请求 ID', log.rid || '—', true],
    ['类型', kindLabel(log.kind)],
    ['状态', codeBadge(log.code), true],
    ['模型', log.model || '—'],
    ['服务商', log.provider_name || '—'],
    ['耗时', (log.ms || 0) + ' ms'],
    ['Tokens', fmtLogTokens(log) + (log.tokens_estimated ? '（上游未返回 usage，按文本估算）' : '')],
    ...(log.usage ? [['输入 / 输出', fmtNum(log.usage.prompt_tokens) + ' / ' + fmtNum(log.usage.completion_tokens), true]] : []),
    ['流式', log.stream ? '是' : '否'],
    ['说明', log.note || '—'],
  ];
  const metaHtml = '<div class="log-detail-meta">' + metaRows.map((r) => '<div class="lm-item"><span class="lm-k">' + esc(r[0]) + '</span><span class="lm-v' + (r[2] ? ' lm-rich' : '') + '">' + (r[2] ? r[1] : esc(r[1])) + '</span></div>').join('') + '</div>';
  const reqNote = log.req_trunc ? '内容过长，仅保存前 ' + MAX_LOG_REQ_CHARS_HINT + ' 字符' : '';
  const respNote = log.resp_trunc ? '内容过长，已截断保存' + (log.resp_chars ? '（原始约 ' + fmtNum(log.resp_chars) + ' 字节）' : '') : '';
  const body = metaHtml
    + '<section class="log-block"><div class="log-block-head"><h3>请求信息</h3>' + (reqNote ? '<span class="log-block-sub">' + esc(reqNote) + '</span>' : '') + '<span class="spacer"></span><button class="btn sm" type="button" data-copy="req">复制请求</button></div>'
    + '<pre class="log-pre" id="log-req-pre">' + esc(reqText) + '</pre></section>'
    + '<section class="log-block"><div class="log-block-head"><h3>返回信息</h3>' + (respNote ? '<span class="log-block-sub">' + esc(respNote) + '</span>' : '') + '<span class="spacer"></span><button class="btn sm" type="button" data-copy="resp">复制返回</button></div>'
    + '<pre class="log-pre" id="log-resp-pre">' + esc(resp.text) + '</pre>'
    + (resp.sse ? '<details class="log-raw"><summary>查看原始流式响应（SSE 原文）</summary><pre class="log-pre log-pre-raw">' + esc(resp.raw) + '</pre></details>' : '')
    + '</section>';
  const root = openModal({
    title: '请求与返回详情',
    subtitle: '请求 ID ' + (log.rid || '—') + ' · ' + when,
    size: 'xwide',
    body,
    footer: '<button class="btn" type="button" data-close>关闭</button>',
  });
  const reqBtn = root.querySelector('[data-copy="req"]');
  if (reqBtn) reqBtn.onclick = () => copyText(reqText, '请求内容已复制');
  const respBtn = root.querySelector('[data-copy="resp"]');
  if (respBtn) respBtn.onclick = () => copyText(resp.text, '返回内容已复制');
}

const MAX_LOG_REQ_CHARS_HINT = 32768;

async function renderLogs(view) {
  $('#topbar-actions').innerHTML = '<button class="btn sm" id="lg-refresh">刷新</button><button class="btn sm danger" id="lg-clear-top">清空日志</button>';
  view.innerHTML = ''
    + '<div class="toolbar">'
    + '<div class="chip-group" id="lg-chips"><button type="button" data-f="all" class="' + (S.logFilter === 'all' ? 'active' : '') + '">全部</button><button type="button" data-f="ok" class="' + (S.logFilter === 'ok' ? 'active' : '') + '">成功 200</button><button type="button" data-f="fail" class="' + (S.logFilter === 'fail' ? 'active' : '') + '">失败 / 切换</button></div>'
    + '<span class="count logs-meta" id="lg-meta">加载中…</span><span class="spacer"></span>'
    + '<label class="auto-refresh">自动刷新<span class="switch"><input type="checkbox" id="lg-auto" ' + (S.logAuto ? 'checked' : '') + '><span></span></span></label>'
    + '</div>'
    + '<div class="card table-card"><div class="table-scroll"><table class="data-table"><thead><tr><th>时间</th><th>类型</th><th>请求</th><th>模型</th><th>服务商</th><th>状态</th><th class="num">耗时</th><th class="num">Tokens</th><th>说明</th><th>详情</th></tr></thead><tbody id="lg-body"><tr class="empty-row"><td colspan="10">加载中…</td></tr></tbody></table></div></div>';
  await fetchLogs();
  paintLogs();

  $('#lg-body').onclick = (e) => {
    const btn = e.target.closest('[data-log-detail]');
    const tr = e.target.closest('tr[data-lid]');
    const lid = (btn && btn.dataset.logDetail) || (tr && tr.dataset.lid);
    if (lid) openLogDetail(lid);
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
    const btn = $('#lg-refresh'); btn.classList.add('loading');
    try { await fetchLogs(); paintLogs(); } catch (err) { toast(err.message, 'err'); }
    finally { btn.classList.remove('loading'); }
  };
  const doClear = async () => {
    const ok = await confirmDialog({ title: '清空请求日志', confirmText: '清空', danger: true, message: '会清空本机保存的全部请求日志（data/logs.jsonl，含已保存的请求与返回内容），不影响用量统计与配置。确定继续？' });
    if (!ok) return;
    try { await api('/api/logs/clear', { method: 'POST', body: {} }); S.logs = []; paintLogs(); toast('日志已清空'); }
    catch (err) { toast(err.message, 'err'); }
  };
  $('#lg-clear-top').onclick = doClear;
}

async function tickLogs() {
  if (!S.logAuto || S.page !== 'logs') return;
  await fetchLogs();
  if (S.page === 'logs') paintLogs();
}

/* ============================================================
 * 在线试聊
 * ============================================================ */
/* 在线试聊已升级为独立模块（web/js/pg-markdown.js / pg-media.js / playground.js）：
 * 这里只负责把页面挂载交给 PG.mount，保持路由与页面标题体系不变。 */
async function renderPlayground(view) {
  if (window.PG && typeof window.PG.mount === 'function') {
    await window.PG.mount(view);
    return;
  }
  view.innerHTML = '<div class="empty-card"><h3>试聊模块未加载</h3><p>请刷新页面重试；若仍失败，请检查 /js/playground.js 是否可访问。</p></div>';
}

/* ============================================================
 * 免费 AI 调用接口额度
 * ============================================================ */
/* 独立模块（web/free-quota.css + web/js/free-quota.js）：聚合凌零集额度清单、
 * klymentiev 夜间实测与 OpenRouter 实时免费模型，支持自动刷新与领取状态记录。 */
async function renderFreeQuota(view) {
  if (window.FQ && typeof window.FQ.mount === 'function') {
    await window.FQ.mount(view);
    return;
  }
  view.innerHTML = '<div class="empty-card"><h3>免费额度模块未加载</h3><p>请刷新页面重试；若仍失败，请检查 /js/free-quota.js 是否可访问。</p></div>';
}

/* ============================================================
 * 接入说明
 * ============================================================ */
async function renderDocs(view) {
  $('#topbar-actions').innerHTML = '';
  S.config = await api('/api/config');
  const baseV1 = location.origin + '/v1';
  const endpoint = baseV1 + '/chat/completions';
  const gw = S.config.settings.has_gateway_key;
  const enabledIds = S.config.models.filter((m) => m.enabled).map((m) => m.id);
  const sec = S.config.security || {};
  const lanPort = Number(sec.port) || Number(S.config.settings.port) || 8010;
  const lanBase = (sec.lan_mode && (sec.local_ips || []).length) ? 'http://' + sec.local_ips[0] + ':' + lanPort + '/v1' : '';
  const lanNote = lanBase
    ? '当前为局域网开放模式：局域网内其他设备请把 Base URL 换成 <code style="font-family:var(--mono)">' + esc(lanBase) + '</code>；局域网来源只能调用 /v1/* AI 接口（含 /v1/models），管理页面与管理接口仅本机 127.0.0.1 / localhost 可访问。'
    : '当前为仅本机模式。需要让局域网内其他项目调用时，请用「启动代理调度中心-局域网.bat」或 --lan 启动：届时局域网设备只能调用 /v1/* AI 接口，管理界面仍仅本机可用。';

  const curlCode = 'curl ' + endpoint + ' \\\n'
    + '  -H "Content-Type: application/json" \\\n'
    + '  -H "Authorization: Bearer <API_KEY>" \\\n'
    + "  -d '{\"model\":\"auto\",\"messages\":[{\"role\":\"user\",\"content\":\"你好\"}],\"max_tokens\":200}'";
  const pyCode = 'import requests\n\n'
    + 'resp = requests.post(\n'
    + '    "' + endpoint + '",\n'
    + '    headers={"Authorization": "Bearer <API_KEY>"},\n'
    + '    json={"model": "auto", "messages": [{"role": "user", "content": "你好"}], "max_tokens": 200},\n'
    + '    timeout=60,\n'
    + ')\n'
    + 'print(resp.json()["choices"][0]["message"]["content"])\n'
    + 'print("used model:", resp.headers.get("X-Used-Model"))';
  const sdkCode = 'from openai import OpenAI\n\n'
    + 'client = OpenAI(\n'
    + '    base_url="' + baseV1 + '",\n'
    + '    api_key="<API_KEY>",\n'
    + ')\n'
    + 'resp = client.chat.completions.create(\n'
    + '    model="auto",\n'
    + '    messages=[{"role": "user", "content": "你好"}],\n'
    + ')\n'
    + 'print(resp.choices[0].message.content)\n'
    + 'print("used model:", resp.model)';

  view.innerHTML = ''
    + '<div class="docs-stack">'
    + '<div class="card doc-card"><h2>接口地址</h2><p>把现有应用的 Base URL 换成下面的地址即可。接口兼容 OpenAI，支持流式（stream: true），业务代码不用改。</p>'
    + '<div class="endpoint-row" style="margin-bottom:12px"><code class="endpoint-url" id="doc-base">' + esc(baseV1) + '</code><button class="btn sm" type="button" data-copy="doc-base">复制</button></div>'
    + '<div class="doc-facts">'
    + '<div class="doc-fact"><span class="doc-fact-k">对话端点</span><div class="doc-fact-v"><code>' + esc(endpoint) + '</code></div></div>'
    + '<div class="doc-fact"><span class="doc-fact-k">模型列表</span><div class="doc-fact-v"><code>' + esc(baseV1) + '/models</code></div></div>'
    + '<div class="doc-fact"><span class="doc-fact-k">网关密钥</span><div class="doc-fact-v">' + (gw ? '已开启：<code>Authorization</code> / <code>api_key</code> 填实际密钥' : '未开启（可选）：<code>Authorization</code> / <code>api_key</code> 随便填一个非空字符串') + '</div></div>'
    + '<div class="doc-fact"><span class="doc-fact-k">model 填什么</span><div class="doc-fact-v"><code>auto</code> 免费谷歌 / Gemma 自动调度 · <code>autof</code> 付费模型自动调度 · <code>autom</code> 硅基免费小模型自动调度 · 具体模型 ID 则优先调用该模型（失败自动换别的）</div></div>'
    + '<div class="doc-fact"><span class="doc-fact-k">只用指定模型</span><div class="doc-fact-v">加 <code>"strict_model": true</code> 或请求头 <code>X-Strict-Model: 1</code>：只调用该模型，失败 / 冷却直接报错；也可在「调度策略」页把该类别设为「固定模型」。</div></div>'
    + '</div>'
    + '<p class="doc-inline-note" id="doc-lan-note">' + lanNote + '</p>'
    + '<h3 style="font-size:13px;margin:18px 0 8px;font-weight:600">当前可用的公开模型 ID <span class="hint">点击即可复制</span></h3>'
    + (enabledIds.length
      ? '<div class="model-id-list">'
        + MODEL_CATEGORIES.map((c) => '<button type="button" class="model-id-pill" data-pill="' + c.alias + '" title="类别 ' + c.id + '：' + esc(c.name) + '（自动调度别名）">' + c.alias + ' · 类别' + c.id + '</button>').join('')
        + enabledIds.map((id) => '<button type="button" class="model-id-pill" data-pill="' + esc(id) + '">' + esc(id) + '</button>').join('') + '</div>'
      : '<p class="hint">还没有启用中的模型，请先到「模型路由」创建。</p>')
    + '</div>'

    + '<div class="card doc-card"><h2>curl 示例</h2><p>返回 200 即成功；响应头 <code>X-Used-Model</code> 显示实际接单的模型。</p>'
    + '<div class="code-block"><div class="code-head"><span>bash</span><button class="btn sm" type="button" data-copy="code-curl">复制</button></div><pre id="code-curl">' + esc(curlCode) + '</pre></div></div>'

    + '<div class="card doc-card"><h2>Python（requests）</h2><p>把现有请求的地址和参数换成调度中心的即可。</p>'
    + '<div class="code-block"><div class="code-head"><span>python</span><button class="btn sm" type="button" data-copy="code-py">复制</button></div><pre id="code-py">' + esc(pyCode) + '</pre></div></div>'

    + '<div class="card doc-card"><h2>OpenAI SDK</h2><p>只改 <code>base_url</code>，其余写法保持不变。</p>'
    + '<div class="code-block"><div class="code-head"><span>python</span><button class="btn sm" type="button" data-copy="code-sdk">复制</button></div><pre id="code-sdk">' + esc(sdkCode) + '</pre></div></div>'

    + '<div class="card doc-card"><h2>与 csp-gesp（原 gemini_router）的关系</h2>'
    + '<p>csp-gesp 的 AI 请求<strong>已经默认切到本调度中心</strong>（<code style="font-family:var(--mono)">' + esc(baseV1) + '/chat/completions</code>），只做客户端调用；它内置的 8009 代理默认已停用，旧密钥文件仅作回退备份。两个项目各自独立目录、独立配置与用量，日常管理只在本界面操作。</p>'
    + '<div class="doc-table-wrap"><table class="doc-table"><thead><tr><th>环节</th><th>现状</th></tr></thead><tbody>'
    + '<tr><td>csp-gesp 端点</td><td><code>' + esc(baseV1) + '/chat/completions</code>（环境变量 <code>CSPGESP_ROUTER_BASE</code> 可改）</td></tr>'
    + '<tr><td>csp-gesp 旧代理</td><td>已废弃归档到 <code>csp-gesp/other_test2026/legacy_gemini_router/</code>（不参与运行）；回退时按归档 README 复制回原位置并设 <code>CSPGESP_GEMINI_ROUTER=1</code></td></tr>'
    + '<tr><td>使用顺序</td><td>先启动本调度中心（8010），再启动 csp-gesp；本中心未启动时 csp-gesp 的 AI 自动降级本地规则，主服务不受影响</td></tr>'
    + '<tr><td>密钥管理</td><td>只在「服务商」页维护；csp-gesp 的旧密钥/旧代理已归档到 <code>other_test2026/legacy_gemini_router/</code>，不再读取</td></tr>'
    + '</tbody></table></div>'
    + '<p class="doc-inline-note">两者共用同一把 Gemini Key：免费额度按 Key 在 Google 侧统计，两边各自计数，不要同时跑大批量任务，以免提前 429。</p>'
    + '</div>'

    + '<div class="card doc-card"><h2>响应头与错误码</h2>'
    + '<div class="doc-table-wrap"><table class="doc-table"><thead><tr><th>名称</th><th>说明</th></tr></thead><tbody>'
    + '<tr><td><code>X-Used-Model</code></td><td>实际接单的公开模型 ID（自动切换后是最终成功的那一个）</td></tr>'
    + '<tr><td><code>X-Used-Provider</code></td><td>实际命中的服务商 ID</td></tr>'
    + '<tr><td><code>X-Router-Attempts</code></td><td>本次请求尝试上游的总次数，大于 1 说明发生过自动切换</td></tr>'
    + '<tr><td><code>X-Requested-Model</code></td><td>本次请求指定的模型（具体模型 ID 或 auto / autof / autom）</td></tr>'
    + '<tr><td><code>X-Strict-Model</code></td><td>只用所选模型且生效时为 <code>1</code></td></tr>'
    + '<tr><td><code>X-Request-Id</code></td><td>请求追踪 ID，可在「请求日志」里对照</td></tr>'
    + '<tr><td><code>400</code></td><td>请求格式问题（messages 为空、JSON 非法等）</td></tr>'
    + '<tr><td><code>401</code></td><td>网关密钥错误（仅在开启网关密钥时）；同一 IP 60 秒内失败 20 次会被临时封禁</td></tr>'
    + '<tr><td><code>429</code></td><td>全部模型冷却中 / 排队超时 / 今日额度用尽 / 网关密钥连续失败被限速（封禁 60 秒）</td></tr>'
    + '<tr><td><code>502</code></td><td>上游网络不可达（出口代理未启动或网络不通）</td></tr>'
    + '<tr><td><code>503</code></td><td>没有启用的模型，或服务商尚未填写 API Key</td></tr>'
    + '</tbody></table></div></div>'
    + '</div>';

  view.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.onclick = () => {
      const target = document.getElementById(btn.dataset.copy);
      if (target) copyText(target.textContent, '已复制');
    };
  });
  view.querySelectorAll('[data-pill]').forEach((btn) => {
    btn.onclick = () => copyText(btn.dataset.pill, '已复制模型 ID：' + btn.dataset.pill);
  });
}

/* ============================================================
 * 启动
 * ============================================================ */
function init() {
  const ep = $('#side-endpoint');
  if (ep) ep.textContent = location.host;
  initSidebarToggle();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeModal(); const cp = $('#cmd-root'); if (cp) cp.remove(); }
    if ((e.ctrlKey || e.metaKey) && (e.key || '').toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    }
  });
  window.addEventListener('hashchange', route);
  if (!location.hash) history.replaceState(null, '', '#/overview');
  route();
}

function openCommandPalette() {
  const old = $('#cmd-root');
  if (old) old.remove();
  const root = document.createElement('div');
  root.id = 'cmd-root';
  root.className = 'cmd-overlay';
  const items = PAGES.map((p) => ({
    title: p.title, desc: '切换到「' + p.title + '」页面',
    run: () => { location.hash = '#/' + p.id; },
  })).concat([
    { title: '重新体检', desc: '刷新智能体检与模型状态', run: () => { location.hash = '#/overview'; setTimeout(() => { route(); }, 60); } },
    { title: '复制当前地址', desc: '把当前页面链接复制到剪贴板', run: () => copyText(location.href, '已复制当前地址') },
  ]);
  let shown = items.slice();
  let active = 0;
  root.innerHTML = '<div class="cmd-panel"><input class="cmd-input" id="cmd-input" placeholder="输入页面名或操作，按 Enter 跳转（Esc 关闭）" autocomplete="off">'
    + '<div class="cmd-list" id="cmd-list"></div><div class="cmd-foot">↑↓ 选择 · Enter 执行 · Esc 关闭</div></div>';
  document.body.appendChild(root);
  const input = $('#cmd-input');
  const list = $('#cmd-list');
  const paint = () => {
    list.innerHTML = shown.length
      ? shown.map((it, i) => '<button class="cmd-item' + (i === active ? ' active' : '') + '" data-i="' + i + '"><strong>' + esc(it.title) + '</strong><span>' + esc(it.desc) + '</span></button>').join('')
      : '<div class="cmd-none">没有匹配的页面或操作</div>';
    list.querySelectorAll('[data-i]').forEach((b) => {
      b.onclick = () => { const it = shown[Number(b.dataset.i)]; root.remove(); if (it) it.run(); };
    });
  };
  input.oninput = () => {
    const q = (input.value || '').trim().toLowerCase();
    shown = q ? items.filter((it) => (it.title + ' ' + it.desc).toLowerCase().includes(q)) : items.slice();
    active = 0;
    paint();
  };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(shown.length - 1, active + 1); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); paint(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const it = shown[active];
      root.remove();
      if (it) it.run();
    }
  };
  root.onclick = (e) => { if (e.target === root) root.remove(); };
  paint();
  input.focus();
}

function initSidebarToggle() {
  const side = $('#sidebar');
  const btn = $('#side-toggle');
  if (!side || !btn) return;
  const apply = (collapsed) => {
    side.classList.toggle('is-collapsed', collapsed);
    btn.setAttribute('aria-label', collapsed ? '展开侧栏' : '收起侧栏');
    btn.title = collapsed ? '展开侧栏' : '收起侧栏';
  };
  let saved = false;
  try { saved = localStorage.getItem('route-deck-side-collapsed') === '1'; } catch (e) {}
  apply(saved);
  btn.onclick = () => {
    const next = !side.classList.contains('is-collapsed');
    apply(next);
    try { localStorage.setItem('route-deck-side-collapsed', next ? '1' : '0'); } catch (e) {}
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
