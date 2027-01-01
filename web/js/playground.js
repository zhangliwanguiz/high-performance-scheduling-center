/* ============================================================
 * 在线试聊 · 主控制器（Route Deck Playground）
 *  - 多轮上下文（system / user / assistant），SSE 流式 + 打字机呈现，可随时停止
 *  - 媒体输入：粘贴 / 拖拽 / 选择图片与文档，按住或点击语音输入（Web Speech + 录音播放）
 *  - 调度结果面板：命中模型、服务商、耗时 / 首字耗时、token、切换次数
 *  - 对话与配置写入 localStorage，刷新后不丢
 *  - 多对话管理：可新建 / 切换 / 删除历史对话，全部保存在浏览器本地
 * ============================================================ */
(function () {
  'use strict';

  var LS_KEY = 'route-deck-playground-v2';            // 当前对话快照 + 配置（向后兼容）
  var LS_CONV_KEY = 'route-deck-playground-convs-v1'; // 全部历史对话列表
  var MAX_CONVS = 50;                                 // 最多保留的历史对话数量
  var IMG_IN = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'];
  var MAX_IMAGES = 6;
  var MAX_PENDING = 10;
  var MAX_HISTORY_MSGS = 200;
  var MAX_STREAM_CHARS = 64000;

  /* ---------------- 图标 ---------------- */
  var ICON = {
    bot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v3M8 6h8"/><rect x="4" y="6" width="16" height="12" rx="4"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><path d="M9.5 15.2c1.5 1 3.5 1 5 0M2.5 11v3M21.5 11v3"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/></svg>',
    spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.5l-1.9-5.7L4.5 10.9 10.1 9 12 3.5Z"/><path d="M19 3v3M20.5 4.5h-3M5 17v3M6.5 18.5h-3"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2.4"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.3-4.6L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.6L20 16"/><path d="M20 20v-4h-4"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10.5v10H4.2v-10H7Zm0 0 4.2-7.3a1.9 1.9 0 0 1 3.6.9l-.6 4.6h4.7a2 2 0 0 1 2 2.4l-1.2 7a2 2 0 0 1-2 1.6H7"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 13.5v-10h2.8v10H17Zm0 0-4.2 7.3a1.9 1.9 0 0 1-3.6-.9l.6-4.6H5.1a2 2 0 0 1-2-2.4l1.2-7a2 2 0 0 1 2-1.6H17"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4.8h5V7M6.5 7l.9 12.2a2 2 0 0 0 2 1.8h5.2a2 2 0 0 0 2-1.8L17.5 7M10 11v6M14 11v6"/></svg>',
    panel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.6"/><path d="M15 4v16"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-4.6 4 3.6 2.6-2.4L20 17"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6.5" y="6.5" width="11" height="11" rx="2.2"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg>',
    arrowDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>',
    route: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="2.1"/><circle cx="19" cy="5.5" r="2.1"/><circle cx="19" cy="18.5" r="2.1"/><path d="M7.1 12h4.2c2.1 0 2.6-6.5 5.6-6.5M11.3 12c3 0 3.5 6.5 5.6 6.5"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/></svg>',
    volume: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.2 6.6a7.8 7.8 0 0 1 0 10.8"/></svg>',
    clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m20.5 11.5-8.2 8.2a5.2 5.2 0 0 1-7.4-7.4l8.5-8.5a3.5 3.5 0 0 1 5 5l-8.5 8.4a1.8 1.8 0 0 1-2.5-2.5l7.7-7.7"/></svg>',
    code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/></svg>',
    sigma: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 5H6l6 7-6 7h12"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>',
    history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  };

  /* ---------------- 状态 ---------------- */
  var state = {
    messages: [],
    pending: [],
    busy: false,
    abort: null,
    abortReason: '',
    settings: { model: 'auto', maxTokens: 2048, temperature: 0.3, stream: true, strictModel: true },
    sysPrompt: '',
    sideCollapsed: false,
    convCollapsed: false,
    metaView: null,
    lastUserSuggest: '',
  };
  var refs = {};
  var live = null;           // 当前正在流式输出的助手消息 live 对象
  var metaTimer = null;
  var leaveHandler = null;
  var listeners = null;
  var pendingPaintRaf = 0;
  var scrollRaf = 0;
  var pendingScrollForce = false;
  var voice = null;
  var lastScroll = { pinned: true };
  // 历史对话仓库：{ activeId, items: [{ id, title, createdAt, updatedAt, messages, _sig }] }
  // 每个元素保存的是「可序列化形态」的消息（与 localStorage 中一致），切换时再规范化为运行时消息
  var convStore = { activeId: '', items: [] };
  var streamSeq = 0;          // 流式会话序号：切走 / 新建对话时递增，使旧流回调失效
  var convQuotaWarned = false;

  /* ---------------- 小工具 ---------------- */
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtTime(ts) {
    var d = new Date(ts || Date.now());
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmtMs(ms) {
    ms = Number(ms || 0);
    if (!ms) return '—';
    if (ms < 1000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(ms < 10000 ? 2 : 1).replace(/\.0+$/, '') + ' s';
  }
  function newId(prefix) {
    return (prefix || 'm') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }
  function isMounted() {
    return !!(refs.chat && document.body.contains(refs.chat) && S.page === 'playground');
  }
  function scrollEl() { return refs.chat; }

  /* ---------------- 持久化 ---------------- */
  // 把任意来源（localStorage / 仓库）的消息规范化为运行时形态
  function normalizeMessages(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant'); }).map(function (m) {
      var out = {
        id: String(m.id || newId(m.role === 'user' ? 'u' : 'a')),
        role: m.role,
        content: String(m.content || ''),
        ts: Number(m.ts) || Date.now(),
      };
      if (m.role === 'user') {
        out.attachments = Array.isArray(m.attachments) ? m.attachments.filter(function (a) { return a && a.kind; }) : [];
      } else {
        out.reasoning = String(m.reasoning || '');
        out.status = m.status === 'streaming' ? 'stopped' : (m.status || 'done');
        out.error = m.error || '';
        out.code = m.code || 0;
        out.meta = m.meta || null;
        out.usage = m.usage || null;
        out.feedback = Number(m.feedback) || 0;
      }
      return out;
    });
  }

  // 把运行时消息转成可落盘的轻量形态
  function serializeMessages(list) {
    return (list || []).map(function (m) {
      if (m.role === 'assistant') {
        return { id: m.id, role: m.role, content: m.content || '', reasoning: m.reasoning || '', status: m.status, error: m.error || '', code: m.code || 0, meta: m.meta || null, usage: m.usage || null, feedback: m.feedback || 0, ts: m.ts };
      }
      return { id: m.id, role: 'user', content: m.content || '', attachments: m.attachments || [], ts: m.ts };
    });
  }

  function stripHeavyMessages(messages) {
    return messages.map(function (m) {
      var copy = JSON.parse(JSON.stringify(m));
      if (copy.attachments) {
        copy.attachments.forEach(function (a) {
          if (a.dataUrl && String(a.dataUrl).length > 2048) a.dataUrl = '';
          if (a.images) a.images = [];
          if (a.text && a.text.length > 2000) a.text = a.text.slice(0, 2000) + '\n…（已省略）';
        });
      }
      return copy;
    });
  }

  // 消息指纹：用于判断对话内容是否变化（决定是否刷新标题 / 更新时间 / 列表）
  function msgsSig(list) {
    if (!list || !list.length) return '0';
    var last = list[list.length - 1];
    return list.length + '|' + (last.id || '') + '|' + String(last.content || '').length + '|' + (last.status || '');
  }

  // 用首条用户消息生成对话标题；没有文字时按附件类型兜底
  function deriveConvTitle(serialized) {
    var list = serialized || [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.role !== 'user') continue;
      var text = String(m.content || '').replace(/[#>*`~\[\]()!]/g, '').replace(/\s+/g, ' ').trim();
      if (text) return text.length > 24 ? text.slice(0, 24) + '…' : text;
      var atts = m.attachments || [];
      if (atts.length) {
        if (atts.some(function (a) { return a.kind === 'image'; })) return '图片对话';
        if (atts.some(function (a) { return a.kind === 'voice'; })) return '语音对话';
        return '文档对话 · ' + (atts[0].name || '附件');
      }
    }
    return '新对话';
  }

  function makeConv(serialized) {
    var now = Date.now();
    var msgs = serialized || [];
    return { id: newId('c'), title: deriveConvTitle(msgs), createdAt: now, updatedAt: msgs.length ? now : 0, messages: msgs, _sig: msgsSig(msgs) };
  }

  // 读取历史对话仓库；旧版本只有单会话缓存时，自动迁移成第一条对话
  function loadConversations() {
    convStore = { activeId: '', items: [] };
    var data = null;
    try {
      var raw = localStorage.getItem(LS_CONV_KEY);
      if (raw) data = JSON.parse(raw);
    } catch (err) { data = null; }
    if (data && Array.isArray(data.items)) {
      data.items.forEach(function (c) {
        if (!c || !c.id) return;
        var msgs = serializeMessages(normalizeMessages(c.messages));
        var created = Number(c.createdAt) || Date.now();
        convStore.items.push({
          id: String(c.id),
          title: String(c.title || '') || deriveConvTitle(msgs),
          createdAt: created,
          updatedAt: Number(c.updatedAt) || created,
          messages: msgs,
          _sig: msgsSig(msgs),
        });
      });
    }
    if (!convStore.items.length) {
      // 首次使用多对话：把 v2 里已有的消息变成第一条对话
      var migrated = serializeMessages(state.messages);
      var first = makeConv(migrated);
      if (migrated.length) first.updatedAt = Math.max(Number(first.createdAt) || 0, Number(migrated[migrated.length - 1].ts) || 0);
      convStore.items.push(first);
      convStore.activeId = first.id;
      state.messages = normalizeMessages(migrated);
      persistConversations();
    } else {
      var active = convStore.items.filter(function (c) { return c.id === data.activeId; })[0] || convStore.items[0];
      convStore.activeId = active.id;
      state.messages = normalizeMessages(active.messages);
    }
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) {
        var data = JSON.parse(raw);
        if (data && typeof data === 'object') {
          if (data.settings && typeof data.settings === 'object') {
            state.settings.model = String(data.settings.model || 'auto');
            state.settings.maxTokens = Math.max(16, Math.min(16384, Number(data.settings.maxTokens) || 2048));
            state.settings.temperature = Math.max(0, Math.min(2, Number(data.settings.temperature) || 0));
            state.settings.stream = data.settings.stream !== false;
            state.settings.strictModel = data.settings.strictModel !== false;
          }
          state.sysPrompt = String(data.sysPrompt || '');
          state.sideCollapsed = !!data.sideCollapsed;
          state.convCollapsed = !!data.convCollapsed;
          if (Array.isArray(data.messages)) state.messages = normalizeMessages(data.messages);
        }
      }
    } catch (err) { /* 本地缓存损坏则忽略 */ }
    loadConversations();
  }

  function buildConvsPayload() {
    return {
      activeId: convStore.activeId,
      items: convStore.items.map(function (c) {
        return { id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, messages: c.messages };
      }),
    };
  }

  // 写入历史对话仓库：体积过大先瘦身，配额不足则精简 / 淘汰最旧的非当前对话
  function persistConversations() {
    var payload = buildConvsPayload();
    var text = JSON.stringify(payload);
    if (text.length > 2400000) {
      payload.items.forEach(function (c) { c.messages = stripHeavyMessages(c.messages || []); });
      text = JSON.stringify(payload);
    }
    var guard = 80;
    while (guard-- > 0) {
      try {
        localStorage.setItem(LS_CONV_KEY, text);
        convQuotaWarned = false;
        return true;
      } catch (err) {
        var oversize = payload.items.filter(function (c) { return c.id !== convStore.activeId && JSON.stringify(c.messages || []).length > 20000; });
        if (oversize.length) {
          oversize.forEach(function (c) { c.messages = stripHeavyMessages(c.messages || []); });
          text = JSON.stringify(payload);
          continue;
        }
        var victims = payload.items.filter(function (c) { return c.id !== convStore.activeId; });
        if (!victims.length) break;
        victims.sort(function (a, b) { return (a.updatedAt || a.createdAt || 0) - (b.updatedAt || b.createdAt || 0); });
        var victim = victims[0];
        convStore.items = convStore.items.filter(function (c) { return c.id !== victim.id; });
        payload.items = payload.items.filter(function (c) { return c.id !== victim.id; });
        text = JSON.stringify(payload);
      }
    }
    if (!convQuotaWarned) {
      convQuotaWarned = true;
      toast('浏览器本地存储空间不足，历史对话可能未完整保存（可删除部分旧对话释放空间）', 'warn');
    }
    return false;
  }

  // 把当前 state.messages 同步进激活对话；返回是否有变化（标题 / 消息 / 更新时间变化）
  function syncActiveConv(serialized) {
    var item = convStore.items.filter(function (c) { return c.id === convStore.activeId; })[0];
    if (!item) {
      item = makeConv([]);
      convStore.items.push(item);
      convStore.activeId = item.id;
    }
    var sig = msgsSig(serialized);
    if (item._sig === sig) return false;
    item.messages = serialized;
    item._sig = sig;
    item.title = deriveConvTitle(serialized);
    if (serialized.length) item.updatedAt = Date.now();
    return true;
  }

  function saveState() {
    var serialized = serializeMessages(state.messages);
    try {
      var payload = {
        settings: state.settings,
        sysPrompt: state.sysPrompt,
        sideCollapsed: state.sideCollapsed,
        convCollapsed: state.convCollapsed,
        messages: serialized,
      };
      var text = JSON.stringify(payload);
      if (text.length > 2500000) {
        payload.messages = stripHeavyMessages(payload.messages);
        text = JSON.stringify(payload);
      }
      localStorage.setItem(LS_KEY, text);
    } catch (err) { /* 超出配额时静默失败，不影响当前会话 */ }
    try {
      var changed = syncActiveConv(serialized);
      persistConversations();
      if (changed) paintConvList();
    } catch (err) { /* 忽略本地缓存异常 */ }
  }

  /* ---------------- 布局 ---------------- */
  function modelOptionsHTML() {
    var models = ((S.config && S.config.models) || []).filter(function (m) { return m.enabled; });
    var ids = { auto: true, autof: true, autom: true };
    var aliases = [
      ['auto', 'auto · 类别1 自动调度（免费谷歌等好用模型 · 推荐）'],
      ['autof', 'autof · 类别2 自动调度（付费模型）'],
      ['autom', 'autom · 类别3 自动调度（硅基流动免费小模型）']
    ];
    var html = aliases.map(function (a) {
      return '<option value="' + a[0] + '">' + esc(a[1]) + '</option>';
    }).join('');
    models.forEach(function (m) {
      ids[m.id] = true;
      var catId = Number(m.category) === 2 ? 2 : (Number(m.category) === 3 ? 3 : 1);
      var catName = catId === 2 ? '付费' : (catId === 3 ? '免费小模型' : '免费谷歌');
      var tags = Array.isArray(m.tags) && m.tags.length ? ' [' + m.tags.join(' / ') + ']' : '';
      html += '<option value="' + esc(m.id) + '">' + esc(m.display_name || m.id) + ' · ' + esc(m.id) + ' · 类别' + catId + ' ' + catName + esc(tags) + '</option>';
    });
    if (!ids[state.settings.model]) state.settings.model = 'auto';
    return html;
  }

  function buildLayout(view) {
    var s = state.settings;
    view.innerHTML = ''
      + '<div class="pg-shell' + (state.sideCollapsed ? ' side-collapsed' : '') + (state.convCollapsed ? ' conv-collapsed' : '') + '" id="pg-shell">'
      // 左侧：历史对话栏（宽屏常驻，窄屏变抽屉）
      + '  <aside class="pg-conv" id="pg-conv" aria-label="历史对话">'
      + '    <div class="pg-conv-head">'
      + '      <button class="pg-conv-new" type="button" id="pg-conv-new" title="新建对话">' + ICON.plus + '<span>新建对话</span></button>'
      + '      <div class="pg-conv-label"><span>历史对话</span><span class="pg-conv-count" id="pg-conv-count"></span></div>'
      + '    </div>'
      + '    <div class="pg-conv-list" id="pg-conv-list" role="list" aria-label="历史对话列表"></div>'
      + '    <div class="pg-conv-foot" id="pg-conv-foot">对话仅保存在本机浏览器</div>'
      + '  </aside>'
      + '  <div class="pg-conv-mask" id="pg-conv-mask" hidden></div>'
      + '  <section class="pg-chat" id="pg-chat" aria-label="在线试聊">'
      + '    <header class="pg-chat-head">'
      + '      <div class="pg-head-left">'
      + '        <span class="pg-head-signal" aria-hidden="true"></span>'
      + '        <span class="pg-head-title">调度链路</span>'
      + '        <span class="pg-head-sub">与 /v1/chat/completions 完全一致</span>'
      + '        <span class="pg-head-chip" id="pg-model-tag" title="当前请求模型">auto · 自动调度</span>'
      + '      </div>'
      + '      <div class="pg-head-right">'
      + '        <button class="pg-head-btn pg-conv-toggle icon" type="button" id="pg-conv-toggle" title="' + (state.convCollapsed ? '展开历史对话' : '收起历史对话') + '" aria-label="历史对话" aria-expanded="' + (state.convCollapsed ? 'false' : 'true') + '" aria-controls="pg-conv">' + ICON.history + '</button>'
      + '        <button class="pg-head-btn pg-new-btn icon" type="button" id="pg-new-chat" title="新建对话（当前对话保留在历史记录）" aria-label="新建对话">' + ICON.plus + '</button>'
      + '        <button class="pg-head-btn" type="button" id="pg-clear" title="清空当前对话">' + ICON.trash + '<span>清空对话</span></button>'
      + '        <button class="pg-head-btn icon" type="button" id="pg-side-toggle" title="折叠右侧配置栏" aria-label="折叠右侧配置栏" aria-expanded="' + (state.sideCollapsed ? 'false' : 'true') + '">' + ICON.panel + '</button>'
      + '      </div>'
      + '    </header>'
      + '    <div class="pg-messages" id="chat-body" role="log" aria-live="polite" aria-label="对话消息"></div>'
      + '    <button class="pg-scroll-down" type="button" id="pg-scroll-down" hidden>' + ICON.arrowDown + '<span>回到底部</span></button>'
      + '    <div class="pg-composer-wrap">'
      + '      <div class="pg-composer" id="pg-composer">'
      + '        <div class="pg-attach-bar" id="pg-attachments" hidden></div>'
      + '        <div class="pg-rec-bar" id="pg-rec-bar" hidden>'
      + '          <span class="pg-rec-dot" aria-hidden="true"></span>'
      + '          <span class="pg-rec-time" id="pg-rec-time">0:00</span>'
      + '          <span class="pg-rec-text" id="pg-rec-text">正在聆听，请说话…</span>'
      + '          <span class="pg-rec-actions"><button type="button" class="pg-rec-btn ghost" id="pg-rec-cancel">取消</button><button type="button" class="pg-rec-btn primary" id="pg-rec-done">完成</button></span>'
      + '        </div>'
      + '        <textarea id="chat-input" rows="1" placeholder="输入消息，Enter 发送，Shift+Enter 换行；可直接粘贴或拖拽图片 / 文件" aria-label="消息输入框"></textarea>'
      + '        <div class="pg-composer-bar">'
      + '          <div class="pg-composer-tools">'
      + '            <button class="pg-tool" type="button" id="pg-upload-img" title="上传图片（也可粘贴 / 拖拽）" aria-label="上传图片">' + ICON.image + '</button>'
      + '            <button class="pg-tool" type="button" id="pg-upload-file" title="上传文档（PDF / DOCX / TXT / MD 等）" aria-label="上传文件">' + ICON.clip + '</button>'
      + '            <button class="pg-tool" type="button" id="pg-mic" title="点击开始 / 再点结束，或按住说话" aria-label="语音输入">' + ICON.mic + '</button>'
      + '            <span class="pg-tools-hint" id="pg-tools-hint">支持粘贴、拖拽 · 按住麦克风说话</span>'
      + '          </div>'
      + '          <div class="pg-composer-right">'
      + '            <span class="pg-char-count" id="pg-char-count"></span>'
      + '            <button class="pg-stop" type="button" id="chat-stop" hidden>' + ICON.stop + '<span>停止生成</span></button>'
      + '            <button class="pg-send" type="button" id="chat-send" title="发送 (Enter)" aria-label="发送">' + ICON.send + '</button>'
      + '          </div>'
      + '        </div>'
      + '      </div>'
      + '      <div class="pg-composer-foot"><span>消息会发往本地 /v1/chat/completions，按真实限额与优先级选出模型</span><span class="pg-foot-kbd"><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行</span></div>'
      + '    </div>'
      + '    <div class="pg-drop-mask" id="pg-drop-mask" aria-hidden="true" hidden><div class="pg-drop-inner">' + ICON.image + '<strong>松开以添加图片 / 文件</strong><span>支持 PNG · JPG · WebP · PDF · DOCX · TXT · MD 等</span></div></div>'
      + '  </section>'
      + '  <aside class="pg-side" id="pg-side" aria-label="请求配置与调度结果">'
      + '    <div class="pg-card pg-config-card">'
      + '      <h3>' + ICON.sliders + '<span>本次请求配置</span></h3>'
      + '      <div class="pg-field"><label for="pg-model">模型</label><select id="pg-model">' + modelOptionsHTML() + '</select></div>'
      + '      <div class="pg-switch-row pg-strict-row" id="pg-strict-row"><span><strong>只用所选模型</strong><small>失败、过载或额度用尽时直接报错，不自动切换</small></span><label class="pg-switch"><input type="checkbox" id="pg-strict"' + (s.strictModel !== false ? ' checked' : '') + '><i></i></label></div>'
      + '      <div class="pg-two-col">'
      + '        <div class="pg-field"><label for="pg-max">max_tokens</label><input type="number" id="pg-max" value="' + esc(s.maxTokens) + '" min="16" max="16384" step="1"></div>'
      + '        <div class="pg-field"><label for="pg-temp">temperature</label><input type="number" id="pg-temp" value="' + esc(s.temperature) + '" min="0" max="2" step="0.1"></div>'
      + '      </div>'
      + '      <div class="pg-field"><label for="pg-sys">系统提示词 <span class="pg-opt">可选</span></label><textarea id="pg-sys" rows="2" placeholder="例如：你是一位简洁、专业的中文技术助手">' + esc(state.sysPrompt) + '</textarea></div>'
      + '      <div class="pg-switch-row"><span><strong>流式输出</strong><small>SSE 逐字返回，可中途停止</small></span><label class="pg-switch"><input type="checkbox" id="pg-stream"' + (s.stream ? ' checked' : '') + '><i></i></label></div>'
      + '      <p class="pg-hint" id="pg-model-hint"></p>'
      + '    </div>'
      + '    <div class="pg-card pg-meta-card">'
      + '      <h3>' + ICON.route + '<span>调度结果</span><span class="pg-meta-live" id="pg-meta-live"></span></h3>'
      + '      <div id="pg-meta"></div>'
      + '      <a class="pg-meta-link" href="#/logs">在请求日志中查看全部记录 →</a>'
      + '    </div>'
      + '  </aside>'
      + '  <input type="file" id="pg-file-img" accept="' + IMG_IN.join(',') + '" multiple hidden>'
      + '  <input type="file" id="pg-file-doc" accept=".pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.xml,.yaml,.yml,.html,.htm,.css,.js,.mjs,.ts,.jsx,.tsx,.py,.java,.c,.h,.cpp,.hpp,.cs,.go,.rs,.rb,.php,.sh,.bat,.ps1,.sql,.log,.ini,.toml,.conf,.tex,.vue,.svelte" multiple hidden>'
      + '</div>'
      + '<div class="pg-lightbox" id="pg-lightbox" hidden><button type="button" class="pg-lightbox-x" id="pg-lightbox-x" aria-label="关闭预览">' + ICON.x + '</button><img id="pg-lightbox-img" alt="图片预览"></div>';

    refs = {
      shell: $('#pg-shell'),
      chat: $('#chat-body'),
      input: $('#chat-input'),
      send: $('#chat-send'),
      stop: $('#chat-stop'),
      clear: $('#pg-clear'),
      sideToggle: $('#pg-side-toggle'),
      convList: $('#pg-conv-list'),
      convCount: $('#pg-conv-count'),
      convFoot: $('#pg-conv-foot'),
      convNew: $('#pg-conv-new'),
      newChat: $('#pg-new-chat'),
      convToggle: $('#pg-conv-toggle'),
      convMask: $('#pg-conv-mask'),
      meta: $('#pg-meta'),
      metaLive: $('#pg-meta-live'),
      modelSel: $('#pg-model'),
      strictChk: $('#pg-strict'),
      strictRow: $('#pg-strict-row'),
      modelHint: $('#pg-model-hint'),
      maxInput: $('#pg-max'),
      tempInput: $('#pg-temp'),
      sysInput: $('#pg-sys'),
      streamChk: $('#pg-stream'),
      modelTag: $('#pg-model-tag'),
      attachBar: $('#pg-attachments'),
      recBar: $('#pg-rec-bar'),
      recTime: $('#pg-rec-time'),
      recText: $('#pg-rec-text'),
      toolImg: $('#pg-upload-img'),
      toolFile: $('#pg-upload-file'),
      toolMic: $('#pg-mic'),
      toolsHint: $('#pg-tools-hint'),
      charCount: $('#pg-char-count'),
      scrollDown: $('#pg-scroll-down'),
      dropMask: $('#pg-drop-mask'),
      fileImg: $('#pg-file-img'),
      fileDoc: $('#pg-file-doc'),
      lightbox: $('#pg-lightbox'),
      lightboxImg: $('#pg-lightbox-img'),
      lightboxX: $('#pg-lightbox-x'),
    };
    refs.modelSel.value = state.settings.model;
    refs.streamChk.checked = !!state.settings.stream;
    if (refs.strictChk) refs.strictChk.checked = state.settings.strictModel !== false;
  }

  /* ---------------- 空状态 ---------------- */
  function emptyStateHTML() {
    var suggs = [
      { label: '用一句话介绍一下你自己', icon: ICON.spark },
      { label: '翻译一句话', icon: ICON.chat, prompt: '把「今天天气不错」翻译成英文' },
      { label: '生成 JSON 示例', icon: ICON.code, prompt: '输出一个包含 name、age 的 JSON 对象示例' },
      { label: 'Markdown 表格 + 公式 + 代码', icon: ICON.sigma, prompt: '请用 Markdown 输出：一个二级标题、一个 3 行表格、一段含行内公式 $a^2+b^2=c^2$ 的文字，以及一个带注释的 Python 代码块。尽量简短。' },
    ];
    return '<div class="pg-empty">'
      + '<div class="pg-empty-mark">' + ICON.chat + '</div>'
      + '<h3>试一试调度链路</h3>'
      + '<p>消息会发往本地 /v1/chat/completions，按真实限额与优先级选出模型，并在「调度结果」里告诉你实际命中了谁。</p>'
      + '<div class="sugg-list pg-sugg-list">' + suggs.map(function (s) {
        return '<button type="button" class="sugg pg-sugg" data-sugg="' + esc(s.prompt || s.label) + '">' + s.icon + '<span>' + esc(s.label) + '</span></button>';
      }).join('') + '</div>'
      + '<div class="pg-empty-feats"><span>' + ICON.spark + '流式输出</span><span>' + ICON.code + 'Markdown / 公式 / 代码高亮</span><span>' + ICON.image + '图片 · 文件 · 语音</span></div>'
      + '</div>';
  }

  /* ---------------- 附件与消息 DOM ---------------- */
  function attachmentsHTML(list) {
    var items = (list || []).filter(function (a) { return a && a.kind; });
    if (!items.length) return '';
    var images = items.filter(function (a) { return a.kind === 'image' && a.dataUrl; });
    var files = items.filter(function (a) { return a.kind === 'file'; });
    var voices = items.filter(function (a) { return a.kind === 'voice' && a.dataUrl; });
    var html = '';
    if (images.length) {
      html += '<div class="pg-bubble-imgs' + (images.length === 1 ? ' single' : '') + '">' + images.map(function (a) {
        return '<button type="button" class="pg-bubble-img" data-pg-preview="' + esc(a.dataUrl) + '" title="' + esc(a.name) + '（点击放大）"><img src="' + esc(a.dataUrl) + '" alt="' + esc(a.name || '图片') + '"></button>';
      }).join('') + '</div>';
    }
    if (files.length || voices.length) {
      html += '<div class="pg-bubble-files">' + files.map(function (a) {
        var meta = PGMedia.fmtSize(a.size);
        if (a.scan) meta += ' · 扫描件 ' + (a.images ? a.images.length : 0) + ' 页已转图片';
        else if (a.text) meta += ' · 已读取 ' + fmtNum(a.chars || a.text.length) + ' 字' + (a.truncated ? '（截断）' : '');
        if (a.pages) meta += ' · ' + a.pages + ' 页';
        return '<div class="pg-file-chip"><span class="pg-file-ico">' + ICON.file + '</span><span class="pg-file-info"><b>' + esc(a.name) + '</b><small>' + esc(meta) + '</small></span></div>';
      }).join('') + voices.map(function (a) {
        return '<div class="pg-voice-chip"><span class="pg-voice-ico">' + ICON.volume + '</span><span class="pg-file-info"><b>语音消息 · ' + esc(fmtDuration(a.duration)) + '</b><audio controls preload="metadata" src="' + esc(a.dataUrl) + '"></audio></span></div>';
      }).join('') + '</div>';
    }
    return html;
  }

  function fmtDuration(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    return Math.floor(sec / 60) + ':' + pad2(sec % 60);
  }

  function userMsgHTML(msg) {
    var att = attachmentsHTML(msg.attachments);
    var text = msg.content ? '<div class="pg-user-text">' + esc(msg.content) + '</div>' : '';
    return '<div class="pg-msg" data-role="user" data-id="' + esc(msg.id) + '">'
      + '<div class="pg-avatar pg-avatar-user" aria-hidden="true">' + ICON.user + '</div>'
      + '<div class="pg-msg-main">'
      + '<div class="pg-msg-head"><span class="pg-msg-name">你</span><time class="pg-msg-time">' + esc(fmtTime(msg.ts)) + '</time></div>'
      + '<div class="pg-bubble pg-bubble-user">' + att + text + '</div>'
      + '<div class="pg-msg-actions"><button type="button" class="pg-act" data-act="copy" title="复制这条消息">' + ICON.copy + '<span>复制</span></button></div>'
      + '</div></div>';
  }

  function assistantActionsHTML(msg) {
    var fb = msg.feedback || 0;
    return '<button type="button" class="pg-act" data-act="copy" title="复制回复">' + ICON.copy + '<span>复制</span></button>'
      + '<button type="button" class="pg-act" data-act="regenerate" title="重新生成这条回复">' + ICON.refresh + '<span>重新生成</span></button>'
      + '<span class="pg-act-sep" aria-hidden="true"></span>'
      + '<button type="button" class="pg-act icon' + (fb === 1 ? ' is-on good' : '') + '" data-act="like" title="回答不错" aria-pressed="' + (fb === 1 ? 'true' : 'false') + '">' + ICON.up + '</button>'
      + '<button type="button" class="pg-act icon' + (fb === -1 ? ' is-on bad' : '') + '" data-act="dislike" title="回答需要改进" aria-pressed="' + (fb === -1 ? 'true' : 'false') + '">' + ICON.down + '</button>';
  }

  function buildSwitchInfo(meta) {
    if (!meta) return null;
    var req = String(meta.requested || '');
    var used = meta.model && meta.model !== 'none' ? String(meta.model) : '';
    if (!req || !used || req === used || isAliasModel(req)) return null;
    var trace = Array.isArray(meta.trace) ? meta.trace : [];
    var failed = null;
    for (var i = 0; i < trace.length; i++) {
      if (!trace[i].ok && trace[i].model === req) { failed = trace[i]; break; }
    }
    if (!failed) {
      for (var j = 0; j < trace.length; j++) {
        if (!trace[j].ok) { failed = trace[j]; break; }
      }
    }
    var detail = failed && failed.detail ? String(failed.detail).replace(/\s+/g, ' ').trim() : '';
    if (detail.length > 110) detail = detail.slice(0, 107) + '…';
    return {
      req: req,
      reqLabel: modelDisplay(req),
      used: used,
      usedLabel: modelDisplay(used),
      reason: failed ? (failed.reason || ('HTTP ' + failed.code)) : '调用失败',
      detail: detail,
    };
  }

  function assistantMsgHTML(msg) {
    return '<div class="pg-msg" data-role="assistant" data-id="' + esc(msg.id) + '">'
      + '<div class="pg-avatar pg-avatar-ai" aria-hidden="true">' + ICON.spark + '</div>'
      + '<div class="pg-msg-main">'
      + '<div class="pg-msg-head"><span class="pg-msg-name">调度助手</span><span class="pg-model-pill" hidden></span><time class="pg-msg-time">' + esc(fmtTime(msg.ts)) + '</time></div>'
      + '<div class="pg-switch-note" hidden></div>'
      + '<div class="pg-bubble pg-bubble-ai">'
      + '<details class="pg-reason" hidden><summary><span class="pg-reason-title">深度思考</span><span class="pg-reason-count"></span></summary><div class="pg-reason-body"></div></details>'
      + '<div class="pg-md"></div>'
      + '<div class="pg-error" hidden></div>'
      + '<div class="pg-note" hidden></div>'
      + '</div>'
      + '<div class="pg-msg-meta" hidden></div>'
      + '<div class="pg-msg-actions" hidden>' + assistantActionsHTML(msg) + '</div>'
      + '</div></div>';
  }

  /* 把「已自动切换模型」提示条刷到消息上（流式 meta 到达时也会调用） */
  function paintSwitchNote(el, meta) {
    if (!el) return;
    var switchEl = el.querySelector('.pg-switch-note');
    if (!switchEl) return;
    var sw = buildSwitchInfo(meta);
    if (sw) {
      switchEl.hidden = false;
      switchEl.innerHTML = '<span class="pg-switch-ico" aria-hidden="true">' + ICON.refresh + '</span>'
        + '<div class="pg-switch-body"><strong>已自动切换模型</strong>'
        + '<span>首选 ' + esc(sw.reqLabel) + ' <code>' + esc(sw.req) + '</code> ' + esc(sw.reason)
        + (sw.detail ? ' <em>（' + esc(sw.detail) + '）</em>' : '')
        + '，实际由 ' + esc(sw.usedLabel) + ' <code>' + esc(sw.used) + '</code> 响应</span></div>'
        + '<button type="button" class="pg-switch-fix" data-act="regen-strict" title="开启「只用所选模型」并用所选模型重新生成">严格重试</button>';
    } else {
      switchEl.hidden = true;
      switchEl.innerHTML = '';
    }
  }

  /* 把消息的静态状态（Markdown / 推理 / 错误 / 元信息 / 操作栏）刷到 DOM 上 */
  function applyAssistantStatic(msg, el) {
    var bubble = el.querySelector('.pg-bubble-ai');
    var mdEl = el.querySelector('.pg-md');
    var reason = el.querySelector('.pg-reason');
    var reasonBody = el.querySelector('.pg-reason-body');
    var reasonCount = el.querySelector('.pg-reason-count');
    var errEl = el.querySelector('.pg-error');
    var noteEl = el.querySelector('.pg-note');
    var metaEl = el.querySelector('.pg-msg-meta');
    var actionsEl = el.querySelector('.pg-msg-actions');
    var modelPill = el.querySelector('.pg-model-pill');

    if (msg.reasoning) {
      reason.hidden = false;
      reasonBody.textContent = msg.reasoning;
      var rc = msg.reasoning.length;
      reasonCount.textContent = fmtNum(rc) + ' 字';
      if (msg.status !== 'streaming') reason.open = false;
    } else {
      reason.hidden = true;
    }

    if (!mdEl.dataset.filled) {
      if (msg.content) mdEl.innerHTML = PGMarkdown.render(msg.content);
      mdEl.dataset.filled = '1';
    }

    // 错误
    if (msg.error) {
      errEl.hidden = false;
      errEl.innerHTML = '<span class="pg-error-ico">' + ICON.alert + '</span><div class="pg-error-body"><strong>请求失败' + (msg.code ? '（HTTP ' + esc(msg.code) + '）' : '') + '</strong><p>' + esc(msg.error) + '</p></div>'
        + '<button type="button" class="pg-error-retry" data-act="regenerate">' + ICON.refresh + '重试</button>';
    } else {
      errEl.hidden = true;
      errEl.innerHTML = '';
    }

    // 备注（停止 / 空回复）
    var note = '';
    if (msg.status === 'stopped') note = '已停止生成' + (msg.content ? '，以上为已输出的内容' : '');
    else if (msg.status === 'done' && !msg.content && !msg.reasoning) note = '模型没有返回内容，可尝试重新生成';
    if (note) { noteEl.hidden = false; noteEl.innerHTML = '<span>' + esc(note) + '</span>' + (msg.status === 'stopped' ? '' : ''); }
    else { noteEl.hidden = true; noteEl.textContent = ''; }

    // 模型小标 + 元信息
    var meta = msg.meta || {};
    var sw = buildSwitchInfo(meta);
    var hasMeta = meta.model && meta.model !== 'none';
    if (hasMeta) {
      modelPill.hidden = false;
      modelPill.textContent = meta.model;
      modelPill.title = '实际命中的模型' + (meta.manual ? '（固定模型）' : '');
    } else {
      modelPill.hidden = true;
    }
    // 明确选了具体模型却发生切换：在气泡上方显眼说明「所选 → 实际」与失败原因
    paintSwitchNote(el, meta);
    if (msg.status === 'streaming') {
      metaEl.hidden = true;
      actionsEl.hidden = true;
    } else {
      var parts = [];
      if (hasMeta) parts.push('<span class="pg-meta-model">' + esc(meta.model) + '</span>');
      if (meta.elapsed_ms) parts.push('<span>' + esc(fmtMs(meta.elapsed_ms)) + '</span>');
      if (meta.ttft_ms) parts.push('<span>首字 ' + esc(fmtMs(meta.ttft_ms)) + '</span>');
      if (msg.usage && msg.usage.total_tokens) parts.push('<span>' + fmtNum(msg.usage.total_tokens) + ' tokens</span>');
      if (meta.attempts > 1) parts.push('<span class="pg-meta-switch">' + (sw ? '自动切换 ' : '切换 ') + (meta.attempts - 1) + ' 次</span>');
      if (msg.status === 'stopped') parts.push('<span class="pg-meta-stop">已停止</span>');
      if (parts.length) {
        metaEl.hidden = false;
        metaEl.innerHTML = parts.join('<i aria-hidden="true">·</i>');
      } else {
        metaEl.hidden = true;
      }
      actionsEl.hidden = false;
      var fb = msg.feedback || 0;
      var likeBtn = actionsEl.querySelector('[data-act="like"]');
      var dislikeBtn = actionsEl.querySelector('[data-act="dislike"]');
      if (likeBtn) { likeBtn.classList.toggle('is-on', fb === 1); likeBtn.classList.toggle('good', fb === 1); likeBtn.setAttribute('aria-pressed', fb === 1 ? 'true' : 'false'); }
      if (dislikeBtn) { dislikeBtn.classList.toggle('is-on', fb === -1); dislikeBtn.classList.toggle('bad', fb === -1); dislikeBtn.setAttribute('aria-pressed', fb === -1 ? 'true' : 'false'); }
      var copyBtn = actionsEl.querySelector('[data-act="copy"]');
      if (copyBtn) copyBtn.disabled = !msg.content;
    }
    el.classList.toggle('is-streaming', msg.status === 'streaming');
  }

  function markLastAssistant() {
    if (!refs.chat) return;
    $$('.pg-msg.is-last', refs.chat).forEach(function (n) { n.classList.remove('is-last'); });
    var all = $$('.pg-msg[data-role="assistant"]', refs.chat);
    if (all.length) all[all.length - 1].classList.add('is-last');
  }

  function paintAllMessages() {
    if (!refs.chat) return;
    if (!state.messages.length) {
      refs.chat.innerHTML = emptyStateHTML();
      lastScroll.pinned = true;
      if (refs.scrollDown) refs.scrollDown.hidden = true;
      return;
    }
    refs.chat.innerHTML = state.messages.map(function (m) {
      return m.role === 'user' ? userMsgHTML(m) : assistantMsgHTML(m);
    }).join('');
    state.messages.forEach(function (m) {
      if (m.role !== 'assistant') return;
      var el = refs.chat.querySelector('.pg-msg[data-id="' + cssEsc(m.id) + '"]');
      if (!el) return;
      applyAssistantStatic(m, el);
    });
    markLastAssistant();
    lastScroll.pinned = true;
    scrollToBottom(true);
  }

  function cssEsc(v) {
    if (window.CSS && CSS.escape) return CSS.escape(String(v));
    return String(v).replace(/["\\]/g, '\\$&');
  }

  function appendUserMsgEl(msg) {
    var empty = refs.chat.querySelector('.pg-empty');
    if (empty) empty.remove();
    refs.chat.insertAdjacentHTML('beforeend', userMsgHTML(msg));
  }

  function createAssistantEl(msg) {
    var wrap = document.createElement('div');
    wrap.innerHTML = assistantMsgHTML(msg);
    var el = wrap.firstElementChild;
    refs.chat.appendChild(el);
    return el;
  }

  /* ---------------- 滚动 ---------------- */
  function updateScrollState() {
    var el = scrollEl();
    if (!el) return;
    var dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    lastScroll.pinned = dist < 72;
    if (refs.scrollDown) {
      var show = dist >= 120 && state.messages.length > 0;
      refs.scrollDown.hidden = !show;
    }
  }

  function scrollToBottom(force) {
    var el = scrollEl();
    if (!el) return;
    if (force) lastScroll.pinned = true;
    el.scrollTop = el.scrollHeight;
    if (refs.scrollDown) refs.scrollDown.hidden = true;
  }

  function scheduleScroll(force) {
    if (force) lastScroll.pinned = true;
    if (pendingScrollForce || force) pendingScrollForce = true;
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(function () {
      scrollRaf = 0;
      var f = pendingScrollForce;
      pendingScrollForce = false;
      if (!isMounted()) return;
      if (f || lastScroll.pinned) scrollToBottom(true);
      else updateScrollState();
    });
  }

  /* ---------------- 调度结果面板 ---------------- */
  function setMetaView(view) {
    state.metaView = view;
    paintMeta();
    ensureMetaTimer();
  }

  function buildMetaViewFromMsg(msg) {
    return { id: msg.id, status: msg.status, meta: msg.meta || {}, usage: msg.usage || {}, error: msg.error || '', code: msg.code || 0, startedAt: Date.now() - Number((msg.meta && msg.meta.elapsed_ms) || 0) };
  }

  // 按当前对话的最后一条助手消息恢复「调度结果」面板
  function restoreMetaView() {
    if (state.metaView) return;
    for (var i = state.messages.length - 1; i >= 0; i--) {
      var m = state.messages[i];
      if (m.role === 'assistant' && (m.meta || m.status === 'error')) {
        state.metaView = buildMetaViewFromMsg(m);
        return;
      }
    }
  }

  function ensureMetaTimer() {
    var need = !!(state.metaView && (state.metaView.status === 'streaming' || state.metaView.status === 'routing'));
    if (need && !metaTimer) {
      metaTimer = setInterval(function () {
        if (!state.metaView || (state.metaView.status !== 'streaming' && state.metaView.status !== 'routing')) { ensureMetaTimer(); return; }
        paintMeta();
      }, 250);
    } else if (!need && metaTimer) {
      clearInterval(metaTimer);
      metaTimer = null;
    }
  }

  function paintMeta() {
    if (!refs.meta || !refs.meta.isConnected) return;
    var mv = state.metaView;
    if (!mv) {
      refs.meta.innerHTML = '<div class="meta-empty">发送一条消息后，这里会显示实际命中的模型、耗时、token 与切换次数。</div>';
      if (refs.metaLive) refs.metaLive.innerHTML = '';
      return;
    }
    var meta = mv.meta || {};
    var usage = mv.usage || {};
    var providers = (S.config && S.config.providers) || [];
    var prov = providers.filter(function (p) { return p.id === meta.provider; })[0];
    var provName = prov ? prov.name : ((meta.provider && meta.provider !== 'none') ? meta.provider : '—');
    var modelName = (meta.model && meta.model !== 'none') ? meta.model : '—';
    var attempts = Number(meta.attempts || 0);
    var switched = Math.max(0, attempts - 1);
    var sw = buildSwitchInfo(meta);
    var streaming = mv.status === 'streaming' || mv.status === 'routing';
    var elapsed = streaming ? (Date.now() - mv.startedAt) : Number(meta.elapsed_ms || 0);

    var badge;
    if (mv.status === 'routing') badge = '<span class="pg-badge info"><span class="spinner xs"></span>调度中</span>';
    else if (mv.status === 'streaming') badge = '<span class="pg-badge info"><span class="spinner xs"></span>生成中</span>';
    else if (mv.status === 'stopped') badge = '<span class="pg-badge warn">已停止</span>';
    else if (mv.status === 'done') badge = '<span class="pg-badge ok">成功' + (mv.code && mv.code !== 200 ? ' ' + esc(mv.code) : '') + '</span>';
    else badge = '<span class="pg-badge err">失败' + (mv.code ? ' ' + esc(mv.code) : '') + '</span>';

    var total = usage.total_tokens ? Number(usage.total_tokens) : Number(meta.tokens || 0);
    var tokText = '—';
    var tokSub = '';
    if (streaming) tokText = '<span class="pg-meta-wait">生成中…</span>';
    else if (total) {
      tokText = fmtNum(total);
      if (usage.prompt_tokens || usage.completion_tokens) {
        tokSub = '输入 ' + fmtNum(usage.prompt_tokens || 0) + ' · 输出 ' + fmtNum(usage.completion_tokens || 0) + (usage.estimated ? ' · 估算' : '');
      } else if (usage.estimated) tokSub = '按文本估算';
    }

    var rows = '';
    var reqModel = String(meta.requested || '');
    var explicitReq = reqModel && !isAliasModel(reqModel) && reqModel !== 'none';
    var switchedFromReq = explicitReq && modelName !== '—' && modelName !== reqModel;
    rows += metaRow('结果', badge, true);
    if (explicitReq && switchedFromReq) {
      rows += metaRow('所选模型', '<span class="mono">' + esc(reqModel) + '</span> <span class="pg-tag warn">已自动切换</span>', true, true);
    }
    rows += metaRow('实际模型', '<span class="mono">' + esc(modelName) + '</span>' + (meta.manual ? ' <span class="pg-tag">固定模型</span>' : '') + (meta.strict ? ' <span class="pg-tag">严格不切换</span>' : ''), true, true);
    if (explicitReq && switchedFromReq) {
      var failInfo = null;
      (meta.trace || []).forEach(function (t) { if (!failInfo && !t.ok && t.model === reqModel) failInfo = t; });
      if (!failInfo) (meta.trace || []).forEach(function (t) { if (!failInfo && !t.ok) failInfo = t; });
      if (failInfo) {
        rows += metaRow('切换原因', esc(failInfo.reason || ('HTTP ' + failInfo.code))
          + (failInfo.detail ? '<small class="pg-meta-sub">' + esc(failInfo.detail) + '</small>' : ''), true, true);
      }
    }
    rows += metaRow('服务商', esc(provName));
    rows += metaRow('上游尝试', streaming && !attempts ? '<span class="pg-meta-wait">—</span>'
      : (attempts ? attempts + ' 次' + (switched ? '<span class="pg-switch">（' + (switchedFromReq ? '自动切换 ' : '切换 ') + switched + ' 次）</span>' : '') : '—'), true);
    if (!streaming && explicitReq && meta.strict && mv.error) {
      rows += metaRow('严格模式', '仅调用所选模型，失败不切换（关闭「只用所选模型」可自动回退）', true, true);
    }
    rows += metaRow('端到端耗时', streaming ? '<span class="pg-meta-wait">已用 ' + esc(fmtMs(elapsed)) + '</span>' : esc(fmtMs(elapsed)), true);
    rows += metaRow('首字耗时', meta.ttft_ms ? esc(fmtMs(meta.ttft_ms)) : (streaming ? '<span class="pg-meta-wait">—</span>' : '—'));
    rows += metaRow('Tokens', tokText + (tokSub ? '<small class="pg-meta-sub">' + esc(tokSub) + '</small>' : ''), true);
    rows += metaRow('请求 ID', '<span class="mono">' + esc(meta.request_id || '—') + '</span>');
    if (mv.error) rows += metaRow('错误信息', '<span class="pg-meta-err">' + esc(mv.error) + '</span>', true, true);

    refs.meta.innerHTML = '<div class="meta-list pg-meta-list">' + rows + '</div>';
    if (refs.metaLive) refs.metaLive.innerHTML = streaming ? '<span class="pg-live-dot"></span>实时更新' : '';
  }

  function metaRow(k, v, rich, block) {
    return '<div class="meta-row' + (block ? ' is-block' : '') + '"><span class="k">' + esc(k) + '</span><span class="v' + (rich ? ' rich' : '') + '">' + v + '</span></div>';
  }

  /* ---------------- 输入框与待发送附件 ---------------- */
  function autoResizeInput() {
    var ta = refs.input;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(168, Math.max(26, ta.scrollHeight)) + 'px';
  }

  function updateComposerState() {
    if (!refs.send || !refs.send.isConnected) return;
    var hasText = !!(refs.input && refs.input.value.trim());
    var hasReady = state.pending.some(function (a) { return a.status === 'ready'; });
    var hasProcessing = state.pending.some(function (a) { return a.status === 'processing'; });
    refs.send.disabled = state.busy || (!hasText && !hasReady) || hasProcessing;
    refs.send.hidden = state.busy;
    refs.stop.hidden = !state.busy;
    if (refs.charCount) {
      var n = refs.input ? refs.input.value.length : 0;
      refs.charCount.textContent = n > 600 ? fmtNum(n) + ' 字' : '';
    }
  }

  function schedulePaintPending() {
    if (pendingPaintRaf) return;
    pendingPaintRaf = requestAnimationFrame(function () {
      pendingPaintRaf = 0;
      paintPending();
    });
  }

  function pendingItemHTML(a) {
    var statusCls = a.status === 'error' ? ' is-error' : (a.status === 'ready' ? ' is-ready' : ' is-processing');
    var remove = '<button type="button" class="pg-att-x" data-remove-att="' + esc(a.id) + '" title="移除" aria-label="移除">' + ICON.x + '</button>';
    if (a.kind === 'image') {
      var thumb = a.status === 'ready' && a.dataUrl
        ? '<img src="' + esc(a.dataUrl) + '" alt="' + esc(a.name) + '">'
        : '<span class="pg-att-ph">' + ICON.image + '</span>';
      var ring = a.status === 'processing'
        ? '<span class="pg-att-ring" style="--p:' + (Number(a.progress) || 0) + '"><em>' + (Number(a.progress) || 0) + '%</em></span>'
        : '';
      var err = a.status === 'error' ? '<span class="pg-att-err" title="' + esc(a.error) + '">' + ICON.alert + '</span>' : '';
      return '<div class="pg-att pg-att-img' + statusCls + '" data-att-id="' + esc(a.id) + '" title="' + esc(a.name) + (a.status === 'error' ? '：' + esc(a.error) : '') + '">'
        + thumb + ring + err + remove + '</div>';
    }
    if (a.kind === 'voice') {
      return '<div class="pg-att pg-att-file pg-att-voice is-ready" data-att-id="' + esc(a.id) + '">'
        + '<span class="pg-att-ico voice">' + ICON.volume + '</span>'
        + '<span class="pg-att-info"><b>语音 ' + esc(fmtDuration(a.duration)) + '</b><small>已转文字并填入输入框</small></span>' + remove + '</div>';
    }
    var ext = (a.ext || PGMedia.extOf(a.name) || 'file').toUpperCase().slice(0, 4);
    var sub;
    if (a.status === 'processing') sub = '处理中 ' + (Number(a.progress) || 0) + '%';
    else if (a.status === 'error') sub = a.error || '处理失败';
    else if (a.text) sub = PGMedia.fmtSize(a.size) + ' · ' + fmtNum(a.chars || a.text.length) + ' 字' + (a.truncated ? '（已截断）' : '');
    else if (a.scan) sub = PGMedia.fmtSize(a.size) + ' · 扫描件已转 ' + (a.images ? a.images.length : 0) + ' 页图片';
    else sub = PGMedia.fmtSize(a.size) + ' · 就绪';
    var bar = a.status === 'processing' ? '<span class="pg-att-bar"><i style="width:' + (Number(a.progress) || 0) + '%"></i></span>' : '';
    return '<div class="pg-att pg-att-file' + statusCls + '" data-att-id="' + esc(a.id) + '" title="' + esc(a.status === 'error' ? a.error : a.name) + '">'
      + '<span class="pg-att-ico">' + esc(ext) + '</span>'
      + '<span class="pg-att-info"><b>' + esc(a.name) + '</b><small>' + esc(sub) + '</small></span>' + bar + remove + '</div>';
  }

  function paintPending() {
    if (!refs.attachBar) return;
    if (!state.pending.length) {
      refs.attachBar.hidden = true;
      refs.attachBar.innerHTML = '';
      return;
    }
    refs.attachBar.hidden = false;
    refs.attachBar.innerHTML = state.pending.map(pendingItemHTML).join('');
  }

  function removePending(id) {
    var idx = state.pending.findIndex(function (a) { return a.id === id; });
    if (idx < 0) return;
    state.pending.splice(idx, 1);
    paintPending();
    updateComposerState();
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var added = 0;
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      if (state.pending.length >= MAX_PENDING) { toast('单条消息最多添加 ' + MAX_PENDING + ' 个附件', 'warn'); break; }
      var v = PGMedia.validate(file);
      if (!v.ok) { toast('「' + (file.name || '文件') + '」' + v.error, 'err'); continue; }
      if (v.kind === 'image' && state.pending.filter(function (a) { return a.kind === 'image'; }).length >= MAX_IMAGES) {
        toast('单条消息最多添加 ' + MAX_IMAGES + ' 张图片', 'warn');
        continue;
      }
      var item = PGMedia.createItem(file);
      state.pending.push(item);
      added += 1;
      (function (it, f) {
        PGMedia.processItem(it, f, function () { schedulePaintPending(); }).then(function (done) {
          if (done.status === 'error') toast('「' + done.name + '」处理失败：' + done.error, 'err');
          else if (done.scan) toast('「' + done.name + '」没有可提取文字，已转为图片发给模型', 'ok');
          schedulePaintPending();
          if (isMounted()) updateComposerState();
        });
      })(item, file);
    }
    if (added) {
      paintPending();
      updateComposerState();
    }
  }

  /* ---------------- 历史对话管理 ---------------- */
  function fmtConvTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var now = new Date();
    if (d.toDateString() === now.toDateString()) return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    if (new Date(now.getTime() - 86400000).toDateString() === d.toDateString()) return '昨天';
    if (d.getFullYear() === now.getFullYear()) return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function sortedConvs() {
    return convStore.items.slice().sort(function (a, b) {
      return ((b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    });
  }

  // 重绘左侧对话列表（新的在上；标题 / 消息数 / 相对时间）
  function paintConvList() {
    if (!refs.convList || !refs.convList.isConnected) return;
    var items = sortedConvs();
    refs.convList.innerHTML = items.map(function (c) {
      var active = c.id === convStore.activeId;
      var n = (c.messages || []).length;
      var when = fmtConvTime(c.updatedAt || c.createdAt);
      var sub = n ? (n + ' 条消息' + (when ? ' · ' + when : '')) : ('空对话' + (when ? ' · ' + when : ''));
      return '<div class="pg-conv-item' + (active ? ' is-active' : '') + '" data-conv-id="' + esc(c.id) + '" role="button" tabindex="0" aria-current="' + (active ? 'true' : 'false') + '" title="' + esc(c.title || '新对话') + '">'
        + '<span class="pg-conv-ic" aria-hidden="true">' + ICON.chat + '</span>'
        + '<span class="pg-conv-info"><b class="pg-conv-name">' + esc(c.title || '新对话') + '</b><small>' + esc(sub) + '</small></span>'
        + '<button type="button" class="pg-conv-del" data-conv-del="' + esc(c.id) + '" title="删除对话" aria-label="删除对话">' + ICON.trash + '</button>'
        + '</div>';
    }).join('');
    if (refs.convCount) refs.convCount.textContent = String(items.length);
    if (refs.convFoot) refs.convFoot.textContent = '共 ' + items.length + ' 个对话 · 仅保存在本机浏览器';
  }

  function isNarrowConv() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 1200px)').matches);
  }

  // 窄屏：历史对话栏以抽屉形式滑出 / 收起；宽屏：常驻栏折叠 / 展开（状态会记住）
  function setConvDrawer(open) {
    if (!refs.shell) return;
    refs.shell.classList.toggle('conv-open', !!open);
    if (refs.convToggle) {
      refs.convToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      refs.convToggle.title = open ? '收起历史对话' : '打开历史对话';
    }
    if (refs.convMask) refs.convMask.hidden = !open;
  }
  function closeConvDrawer() { setConvDrawer(false); }

  function clearPending() {
    if (!state.pending.length) return;
    state.pending = [];
    if (isMounted()) { paintPending(); updateComposerState(); }
  }

  // 切换 / 新建 / 删除对话前，把正在生成的回复安全收尾（标记为已停止并落盘）
  function settleActiveStream() {
    if (!state.busy) { live = null; return; }
    streamSeq += 1; // 使旧流的后续回调全部失效
    state.abortReason = 'switch';
    if (state.abort) { try { state.abort.abort(); } catch (e) { /* ignore */ } }
    state.abort = null;
    var lv = live;
    if (lv && !lv.finished) {
      if (lv.raf) { cancelAnimationFrame(lv.raf); lv.raf = 0; }
      lv.target = lv.target || '';
      lv.shown = lv.target.length;
      lv.done = true;
      lv.doneOutcome = 'stopped';
      lv.doneInfo = { meta: lv.msg && lv.msg.meta, usage: lv.msg && lv.msg.usage };
      finishLive(lv, 'stopped', lv.doneInfo);
    }
    live = null;
    state.busy = false;
    state.abortReason = '';
  }

  // 超出上限时丢弃最旧的非当前对话
  function trimConversations() {
    while (convStore.items.length > MAX_CONVS) {
      var candidates = convStore.items.filter(function (c) { return c.id !== convStore.activeId; });
      if (!candidates.length) break;
      candidates.sort(function (a, b) { return (a.updatedAt || a.createdAt || 0) - (b.updatedAt || b.createdAt || 0); });
      var victim = candidates[0];
      convStore.items = convStore.items.filter(function (c) { return c.id !== victim.id; });
    }
  }

  // 新建对话：当前对话保留在历史里，开启一个空白会话
  function newConversation(opts) {
    opts = opts || {};
    closeConvDrawer();
    if (state.busy) settleActiveStream();
    var cur = convStore.items.filter(function (c) { return c.id === convStore.activeId; })[0];
    if (cur && !state.messages.length) {
      // 当前本身就是空对话，不重复堆积空记录
      saveState();
      if (isMounted() && refs.input) refs.input.focus();
      if (!opts.silent) toast('当前已是新对话，直接开始提问吧', 'ok');
      return false;
    }
    saveState(); // 先把当前对话写回仓库
    clearPending();
    var conv = makeConv([]);
    convStore.items.unshift(conv);
    trimConversations();
    convStore.activeId = conv.id;
    state.messages = [];
    state.metaView = null;
    live = null;
    state.busy = false;
    ensureMetaTimer();
    paintAllMessages();
    paintMeta();
    paintConvList();
    updateComposerState();
    saveState(); // 持久化 activeId
    if (isMounted() && refs.input) refs.input.focus();
    if (!opts.silent) toast('已创建新对话');
    return true;
  }

  // 切换对话：保存当前对话后加载目标对话的消息与调度结果
  function switchConversation(id) {
    if (!id) return false;
    if (id === convStore.activeId) { closeConvDrawer(); return false; }
    var target = convStore.items.filter(function (c) { return c.id === id; })[0];
    if (!target) return false;
    if (state.busy) settleActiveStream();
    saveState();
    clearPending();
    convStore.activeId = id;
    state.messages = normalizeMessages(target.messages || []);
    live = null;
    state.busy = false;
    state.abort = null;
    state.abortReason = '';
    state.metaView = null;
    restoreMetaView();
    ensureMetaTimer();
    paintAllMessages();
    paintMeta();
    paintConvList();
    updateComposerState();
    closeConvDrawer();
    saveState();
    if (isMounted() && refs.input) refs.input.focus();
    return true;
  }

  // 删除历史对话（带确认弹窗）；删的是当前对话时自动切到最近一条，没有则新建空对话
  async function deleteConversation(id) {
    var target = convStore.items.filter(function (c) { return c.id === id; })[0];
    if (!target) return false;
    var isActive = id === convStore.activeId;
    if (isActive && state.busy) settleActiveStream();
    var n = (target.messages || []).length;
    var ok = await confirmDialog({
      title: '删除历史对话',
      confirmText: '删除',
      danger: true,
      message: '将删除对话「' + (target.title || '新对话') + '」' + (n ? '的全部 ' + n + ' 条消息' : '') + '，删除后不可恢复。确定继续？',
    });
    if (!ok) return false;
    convStore.items = convStore.items.filter(function (c) { return c.id !== id; });
    if (isActive) {
      clearPending();
      var next = sortedConvs()[0];
      if (!next) {
        next = makeConv([]);
        convStore.items.push(next);
      }
      convStore.activeId = next.id;
      state.messages = normalizeMessages(next.messages || []);
      live = null;
      state.busy = false;
      state.abort = null;
      state.abortReason = '';
      state.metaView = null;
      restoreMetaView();
      ensureMetaTimer();
      paintAllMessages();
      paintMeta();
      updateComposerState();
    }
    paintConvList();
    saveState();
    toast('对话已删除');
    return true;
  }

  /* ---------------- 对话请求 ---------------- */
  function buildHistory(untilId) {
    var history = [];
    if (state.sysPrompt.trim()) history.push({ role: 'system', content: state.sysPrompt.trim() });
    for (var i = 0; i < state.messages.length; i++) {
      var m = state.messages[i];
      if (m.id === untilId) break;
      if (m.role === 'user') {
        var content = PGMedia.buildApiContent(m.content, m.attachments);
        if (typeof content === 'string' && !content.trim()) continue;
        history.push({ role: 'user', content: content });
      } else if (m.role === 'assistant') {
        if (m.content && !(m.error && m.status === 'error' && !m.content)) history.push({ role: 'assistant', content: m.content });
      }
    }
    // 只保留最近 200 条，避免超出服务端限制
    if (history.length > MAX_HISTORY_MSGS) {
      var sys = history[0] && history[0].role === 'system' ? [history[0]] : [];
      history = sys.concat(history.slice(history.length - (MAX_HISTORY_MSGS - sys.length)));
    }
    return history;
  }

  function isAliasModel(id) {
    return id === 'auto' || id === 'autof' || id === 'autom';
  }

  function modelDisplay(id) {
    if (!id) return '';
    var list = (S.config && S.config.models) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i].display_name || list[i].id;
    }
    return id;
  }

  function updateModelHint() {
    if (!refs.modelHint) return;
    var model = refs.modelSel ? refs.modelSel.value : 'auto';
    var alias = isAliasModel(model);
    if (refs.strictChk) refs.strictChk.disabled = alias;
    if (refs.strictRow) refs.strictRow.classList.toggle('is-disabled', alias);
    if (alias) {
      var catName = model === 'autof' ? '类别 2（付费模型）'
        : (model === 'autom' ? '类别 3（硅基流动免费小模型）' : '类别 1（免费谷歌等好用模型）');
      refs.modelHint.textContent = '当前为 ' + model + ' 类别自动调度：只在' + catName + '内按评分选模型，失败时自动切换同类别的其它模型。';
      return;
    }
    var dn = modelDisplay(model);
    if (refs.strictChk && refs.strictChk.checked) {
      refs.modelHint.textContent = '只会调用所选模型「' + dn + '」：遇到过载、限流或额度用尽会直接报错并说明原因，不会切换到其他模型。';
    } else {
      refs.modelHint.textContent = '所选模型「' + dn + '」只是优先尝试：失败或额度用尽会自动切换到其他模型，实际模型见回复与调度结果。';
    }
  }

  function readRequestSettings() {
    var model = refs.modelSel ? refs.modelSel.value : 'auto';
    var maxTokens = Math.max(16, Math.min(16384, Math.round(Number(refs.maxInput && refs.maxInput.value) || state.settings.maxTokens || 2048)));
    var temperature = Math.max(0, Math.min(2, Number(refs.tempInput && refs.tempInput.value)));
    if (!isFinite(temperature)) temperature = 0.3;
    var stream = refs.streamChk ? !!refs.streamChk.checked : true;
    var strictModel = refs.strictChk ? !!refs.strictChk.checked : state.settings.strictModel !== false;
    state.settings.model = model;
    state.settings.maxTokens = maxTokens;
    state.settings.temperature = temperature;
    state.settings.stream = stream;
    state.settings.strictModel = strictModel;
    return { model: model, max_tokens: maxTokens, temperature: temperature, stream: stream, strict_model: strictModel };
  }

  function updateModelTag() {
    if (!refs.modelTag) return;
    var sel = refs.modelSel;
    if (!sel) return;
    var opt = sel.options[sel.selectedIndex];
    var label = opt ? opt.textContent : 'auto · 自动调度';
    // 去掉标签后缀，保持芯片简洁
    label = label.replace(/\s*\[[^\]]*\]\s*$/, '');
    var firstDot = label.indexOf(' · ');
    var secondDot = label.indexOf(' · ', firstDot + 3);
    if (secondDot > 0) label = label.slice(0, secondDot);
    refs.modelTag.textContent = label;
    refs.modelTag.title = opt ? opt.textContent : '';
    refs.modelTag.classList.remove('is-switched');
    updateModelHint();
  }

  // 请求结束后把顶部「调度链路」芯片更新为真实命中的模型，避免所选模型与实际响应不一致
  function paintModelTagForMeta(meta) {
    if (!refs.modelTag || !meta) return;
    var used = meta.model && meta.model !== 'none' ? String(meta.model) : '';
    if (!used) return;
    var req = String(meta.requested || '');
    var alias = isAliasModel(req);
    if (!alias && req && used !== req) {
      var trace = Array.isArray(meta.trace) ? meta.trace : [];
      var failed = null;
      for (var i = 0; i < trace.length; i++) {
        if (!trace[i].ok && trace[i].model === req) { failed = trace[i]; break; }
      }
      if (!failed) {
        for (var j = 0; j < trace.length; j++) {
          if (!trace[j].ok) { failed = trace[j]; break; }
        }
      }
      refs.modelTag.textContent = '已切换 → ' + used;
      refs.modelTag.title = '所选「' + modelDisplay(req) + '」（' + req + '）' + (failed && failed.reason ? ' ' + failed.reason : '调用失败')
        + '，实际由「' + used + '」响应';
      refs.modelTag.classList.add('is-switched');
      return;
    }
    if (alias) {
      refs.modelTag.textContent = '实际 ' + used;
      refs.modelTag.title = 'model=' + req + ' 自动调度命中「' + used + '」';
      refs.modelTag.classList.remove('is-switched');
    }
  }

  function sendCurrent(opts) {
    opts = opts || {};
    if (state.busy) { toast('上一条回复还在生成中，请先停止或等待完成', 'warn'); return; }
    var text = opts.text !== undefined ? String(opts.text) : (refs.input ? refs.input.value : '').replace(/\s+$/, '');
    var processing = state.pending.some(function (a) { return a.status === 'processing'; });
    if (processing) { toast('附件还在处理中，请稍候', 'warn'); return; }
    var ready = state.pending.filter(function (a) { return a.status === 'ready'; });
    if (!text.trim() && !ready.length) return;

    var userMsg = {
      id: newId('u'),
      role: 'user',
      content: text.trim(),
      attachments: ready.map(function (a) { return JSON.parse(JSON.stringify(a)); }),
      ts: Date.now(),
    };
    state.messages.push(userMsg);
    state.pending = [];
    if (refs.input) { refs.input.value = ''; autoResizeInput(); }
    paintPending();
    appendUserMsgEl(userMsg);
    updateComposerState();
    saveState();
    runAssistant();
  }

  function regenerateMessage(msgId) {
    if (state.busy) { toast('当前正在生成回复，请先停止', 'warn'); return; }
    var idx = -1;
    for (var i = 0; i < state.messages.length; i++) if (state.messages[i].id === msgId) { idx = i; break; }
    if (idx < 0 || state.messages[idx].role !== 'assistant') return;
    // 重新生成会丢弃这条回复之后的所有消息（分支重来）
    state.messages.splice(idx);
    if (isMounted()) paintAllMessages();
    saveState();
    runAssistant();
  }

  /* 核心：发送请求并消费响应 */
  async function runAssistant() {
    if (state.busy) return;
    if (!state.messages.length || state.messages[state.messages.length - 1].role !== 'user') return;
    // 会话序号：切换 / 新建 / 删除对话时递增，旧流的所有回调都会因序号不匹配而被忽略
    var mySeq = ++streamSeq;
    var settings = readRequestSettings();
    updateModelTag();
    var assistantMsg = { id: newId('a'), role: 'assistant', content: '', reasoning: '', status: 'streaming', error: '', code: 0, meta: null, usage: null, feedback: 0, ts: Date.now() };
    state.messages.push(assistantMsg);
    var history = buildHistory(assistantMsg.id);
    state.busy = true;
    state.abortReason = '';
    var abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    state.abort = abortCtrl;
    var startedAt = Date.now();

    var el = isMounted() ? createAssistantEl(assistantMsg) : null;
    var lv;
    if (el) {
      var mdEl = el.querySelector('.pg-md');
      var typing = document.createElement('div');
      typing.className = 'pg-typing';
      typing.innerHTML = '<span class="pg-typing-dots"><i></i><i></i><i></i></span><span class="pg-typing-text">正在调度模型…</span>';
      el.querySelector('.pg-bubble-ai').insertBefore(typing, mdEl);
      el.classList.add('is-streaming');
      lv = {
        msg: assistantMsg, el: el, md: new PGMarkdown.StreamView(mdEl), typing: typing,
        target: '', shown: 0, done: false, finished: false, raf: 0, doneOutcome: '', doneInfo: null, tick: null,
      };
    } else {
      // 页面已切走但仍在收尾：只更新状态，不操作 DOM
      lv = { msg: assistantMsg, el: null, md: null, typing: null, target: '', shown: 0, done: false, finished: false, raf: 0, doneOutcome: '', doneInfo: null, tick: null };
    }
    live = lv;
    setMetaView({ id: assistantMsg.id, status: 'routing', meta: {}, usage: {}, error: '', code: 0, startedAt: startedAt });
    updateComposerState();
    if (el) markLastAssistant();
    scheduleScroll(true);

    // 打字机：把已收到的目标文本按帧平滑吐出，再交给块级 Markdown 增量渲染。
    // 闭包持有 lv，避免旧消息还没吐完时被新消息的 live 顶掉。
    lv.tick = function () {
      lv.raf = 0;
      if (lv.finished) return;
      var backlog = lv.target.length - lv.shown;
      if (backlog > 0) {
        var step = Math.max(1, Math.min(42, Math.ceil(backlog / 16)));
        lv.shown = Math.min(lv.target.length, lv.shown + step);
        lv.msg.content = lv.target.slice(0, lv.shown);
        if (lv.md) lv.md.updateNow(lv.msg.content);
        scheduleScroll();
      }
      if (lv.shown < lv.target.length) {
        lv.raf = requestAnimationFrame(lv.tick);
      } else if (lv.done && !lv.finished) {
        finishLive(lv, lv.doneOutcome, lv.doneInfo);
      }
    };

    function scheduleTick() {
      if (!lv.raf) lv.raf = requestAnimationFrame(lv.tick);
    }

    function markDone(outcome, info) {
      if (lv.done || lv.finished) return;
      lv.done = true;
      lv.doneOutcome = outcome;
      lv.doneInfo = info || {};
      if (outcome === 'stopped') {
        lv.shown = lv.target.length;
        if (lv.md) { lv.md.updateNow(lv.target); }
        lv.msg.content = lv.target;
      }
      scheduleTick();
    }

    function onMeta(d) {
      if (!d || !d.meta || lv.finished || mySeq !== streamSeq) return;
      assistantMsg.meta = d.meta;
      setMetaView({ id: assistantMsg.id, status: 'streaming', meta: d.meta, usage: {}, error: '', code: 0, startedAt: startedAt });
      if (lv.typing) {
        var t = lv.typing.querySelector('.pg-typing-text');
        if (t) t.textContent = d.meta.model && d.meta.model !== 'none' ? ('已命中 ' + d.meta.model + '，正在生成…') : '正在生成…';
      }
      if (lv.el) {
        var pill = lv.el.querySelector('.pg-model-pill');
        if (pill && d.meta.model && d.meta.model !== 'none') { pill.hidden = false; pill.textContent = d.meta.model; }
        paintSwitchNote(lv.el, d.meta);
      }
      paintModelTagForMeta(d.meta);
    }

    function onDelta(d) {
      if (!d || !d.content || lv.finished || mySeq !== streamSeq) return;
      if (lv.typing) { lv.typing.remove(); lv.typing = null; if (lv.el) lv.el.querySelector('.pg-md').classList.add('is-streaming'); }
      lv.target += d.content;
      if (lv.target.length > MAX_STREAM_CHARS) lv.target = lv.target.slice(0, MAX_STREAM_CHARS);
      scheduleTick();
    }

    function onReasoning(d) {
      if (!d || !d.content || lv.finished || mySeq !== streamSeq) return;
      assistantMsg.reasoning = (assistantMsg.reasoning || '') + d.content;
      if (!lv.el) return;
      var reason = lv.el.querySelector('.pg-reason');
      reason.hidden = false;
      reason.open = true;
      reason.querySelector('.pg-reason-body').textContent = assistantMsg.reasoning;
      reason.querySelector('.pg-reason-count').textContent = fmtNum(assistantMsg.reasoning.length) + ' 字';
      scheduleScroll();
    }

    function onDone(d) {
      if (lv.finished || mySeq !== streamSeq) return;
      assistantMsg.status = 'done';
      if (d.meta) assistantMsg.meta = d.meta;
      if (d.usage) assistantMsg.usage = d.usage;
      setMetaView({ id: assistantMsg.id, status: 'done', meta: assistantMsg.meta || {}, usage: assistantMsg.usage || {}, error: '', code: 200, startedAt: startedAt });
      markDone('done', { meta: assistantMsg.meta, usage: assistantMsg.usage });
    }

    function onStreamError(errText, code, meta) {
      if (lv.finished || lv.done || mySeq !== streamSeq) return;
      assistantMsg.status = 'error';
      assistantMsg.error = errText || '请求失败';
      assistantMsg.code = code || 0;
      if (meta) assistantMsg.meta = meta;
      setMetaView({ id: assistantMsg.id, status: 'error', meta: assistantMsg.meta || {}, usage: {}, error: assistantMsg.error, code: assistantMsg.code, startedAt: startedAt });
      markDone('error', { meta: assistantMsg.meta, error: assistantMsg.error, code: assistantMsg.code });
    }

    function finishNonStream(res) {
      if (lv.finished || lv.done || mySeq !== streamSeq) return;
      if (!res || !res.ok) {
        onStreamError((res && res.error) || '请求失败', (res && res.code) || 0, res && res.meta);
        return;
      }
      assistantMsg.meta = res.meta || null;
      assistantMsg.usage = res.usage || null;
      paintModelTagForMeta(assistantMsg.meta);
      lv.target = String(res.content || '');
      lv.msg.content = lv.target;
      lv.shown = lv.target.length;
      if (lv.typing) { lv.typing.remove(); lv.typing = null; }
      setMetaView({ id: assistantMsg.id, status: 'done', meta: assistantMsg.meta || {}, usage: assistantMsg.usage || {}, error: '', code: 200, startedAt: startedAt });
      markDone('done', { meta: assistantMsg.meta, usage: assistantMsg.usage });
    }

    appState_setBusy(true);
    try {
      var payload = { model: settings.model, messages: history, max_tokens: settings.max_tokens, temperature: settings.temperature };
      if (!isAliasModel(settings.model)) payload.strict_model = settings.strict_model !== false;
      if (!settings.stream) {
        var res = await api('/api/playground', { method: 'POST', body: payload });
        if (state.abortReason === 'stop' || state.abortReason === 'leave') { markDone('stopped', {}); return; }
        finishNonStream(res);
        return;
      }

      var resp;
      try {
        resp = await fetch('/api/playground/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: abortCtrl ? abortCtrl.signal : undefined,
        });
      } catch (err) {
        if (err && err.name === 'AbortError') { markDone('stopped', {}); return; }
        throw new Error('无法连接调度中心服务：' + (err && err.message ? err.message : err));
      }
      var ctype = (resp.headers.get('Content-Type') || '').toLowerCase();
      if (ctype.indexOf('text/event-stream') < 0) {
        // 调度失败（429 / 503 等）或服务端以 JSON 返回
        var data = null;
        try { data = await resp.json(); } catch (e2) { data = null; }
        if (data && typeof data === 'object' && typeof data.error === 'object' && data.error) {
          var emsg0 = data.error.message || JSON.stringify(data.error);
          data = { ok: false, code: data.code || resp.status, error: emsg0, meta: data.meta };
        }
        if (resp.ok && data && data.ok) { finishNonStream(data); return; }
        var emsg = (data && data.error) || ('请求失败（HTTP ' + resp.status + '）');
        onStreamError(typeof emsg === 'string' ? emsg : JSON.stringify(emsg), (data && data.code) || resp.status, data && data.meta);
        return;
      }

      // 解析 SSE：event / data 行，空行分发
      var reader = resp.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buf = '';
      var evName = '';
      var dataBuf = '';
      var dispatch = function (name, raw) {
        if (lv.finished || mySeq !== streamSeq) return;
        var d = null;
        try { d = raw ? JSON.parse(raw) : null; } catch (e3) { return; }
        if (!d) return;
        if (name === 'meta') onMeta(d);
        else if (name === 'delta') onDelta(d);
        else if (name === 'reasoning') onReasoning(d);
        else if (name === 'done') onDone(d);
        else if (name === 'error') onStreamError(d.error || '生成过程中发生错误', d.code || 502, d.meta);
      };
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        var nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          var line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
          if (line === '') {
            if (evName || dataBuf) dispatch(evName || 'message', dataBuf);
            evName = ''; dataBuf = '';
            continue;
          }
          if (line.charAt(0) === ':') continue;
          var ci = line.indexOf(':');
          var field = ci < 0 ? line : line.slice(0, ci);
          var val = ci < 0 ? '' : line.slice(ci + 1);
          if (val.charAt(0) === ' ') val = val.slice(1);
          if (field === 'event') evName = val;
          else if (field === 'data') dataBuf += (dataBuf ? '\n' : '') + val;
        }
      }
      if (evName || dataBuf) dispatch(evName || 'message', dataBuf);
      if (!lv.done) {
        if (state.abortReason === 'stop' || state.abortReason === 'leave') markDone('stopped', {});
        else onStreamError('连接意外中断，未收到完整回复', 0, assistantMsg.meta);
      }
    } catch (err) {
      if (state.abortReason === 'stop' || state.abortReason === 'leave' || (err && err.name === 'AbortError')) markDone('stopped', {});
      else onStreamError((err && err.message) ? err.message : '请求失败', 0, assistantMsg.meta);
    } finally {
      // 仅当仍是当前流时才能清理共享状态，避免旧流收尾误伤切换后的新对话 / 新流
      if (state.abort === abortCtrl) state.abort = null;
      // 网络层结束后，若打字机已收尾则释放忙碌态；否则等 finishLive 收尾时再释放
      if (lv.finished && mySeq === streamSeq) {
        state.busy = false;
        if (isMounted()) { updateComposerState(); ensureMetaTimer(); }
      }
    }
  }

  function appState_setBusy(v) {
    state.busy = !!v;
    if (isMounted()) updateComposerState();
  }

  function finishLive(lv, outcome, info) {
    if (lv.finished) return;
    lv.finished = true;
    if (lv.raf) { cancelAnimationFrame(lv.raf); lv.raf = 0; }
    var msg = lv.msg;
    info = info || {};
    msg.content = lv.target;
    msg.status = outcome || 'done';
    if (info.meta) msg.meta = info.meta;
    if (info.usage) msg.usage = info.usage;
    if (info.error) { msg.error = info.error; msg.code = info.code || 0; }
    if (lv.typing && lv.typing.parentNode) lv.typing.remove();
    lv.typing = null;
    if (lv.el) {
      lv.el.querySelector('.pg-md').classList.remove('is-streaming');
      if (lv.md) {
        lv.md.finalize(msg.content || '');
        var mdEl = lv.el.querySelector('.pg-md');
        mdEl.dataset.filled = '1';
      }
      applyAssistantStatic(msg, lv.el);
    }
    if (state.metaView && state.metaView.id === msg.id) {
      setMetaView({ id: msg.id, status: msg.status, meta: msg.meta || {}, usage: msg.usage || {}, error: msg.error || '', code: msg.code || 0, startedAt: Date.now() - Number((msg.meta && msg.meta.elapsed_ms) || 0) });
    }
    if (live === lv) live = null;
    state.busy = false;
    if (isMounted()) {
      markLastAssistant();
      updateComposerState();
      scheduleScroll();
      ensureMetaTimer();
    } else {
      ensureMetaTimer();
    }
    saveState();
  }

  function stopGeneration() {
    if (!state.busy) return;
    state.abortReason = 'stop';
    if (live && live.done && !live.finished) {
      // 已收到 done，只是打字机还在收尾：直接冲刷完并标记为已停止
      live.shown = live.target.length;
      if (live.raf) { cancelAnimationFrame(live.raf); live.raf = 0; }
      if (live.msg) live.msg.content = live.target;
      if (live.md) live.md.updateNow(live.target);
      finishLive(live, 'stopped', { meta: live.msg.meta, usage: live.msg.usage });
      return;
    }
    if (state.abort) {
      try { state.abort.abort(); } catch (e) { /* ignore */ }
    }
    if (live && !live.done) {
      live.done = true;
      live.doneOutcome = 'stopped';
      live.doneInfo = {};
      live.shown = live.target.length;
      if (live.md) live.md.updateNow(live.target);
      if (!live.raf) live.raf = requestAnimationFrame(live.tick);
    }
    toast('已停止生成', 'warn');
  }

  /* ---------------- 清空 / 重新生成 / 反馈 ---------------- */
  async function clearConversation() {
    if (!state.messages.length) { toast('当前没有对话可清空', 'warn'); return; }
    if (state.busy) stopGeneration();
    var ok = await confirmDialog({
      title: '清空当前对话',
      confirmText: '清空',
      danger: true,
      message: '会清空当前会话的全部消息记录（本地缓存一并清除），其他历史对话不受影响；模型配置与系统提示词保留。确定继续？',
    });
    if (!ok) return;
    if (state.busy) settleActiveStream();
    // 清空 = 移除当前会话并新建一个空对话，避免历史列表里堆积空记录
    var curId = convStore.activeId;
    convStore.items = convStore.items.filter(function (c) { return c.id !== curId; });
    var fresh = makeConv([]);
    convStore.items.unshift(fresh);
    trimConversations();
    convStore.activeId = fresh.id;
    state.messages = [];
    state.metaView = null;
    live = null;
    ensureMetaTimer();
    paintAllMessages();
    paintMeta();
    paintConvList();
    saveState();
    updateComposerState();
    toast('对话已清空');
  }

  function handleAction(act, msgEl) {
    if (!msgEl) return;
    var id = msgEl.dataset.id;
    var msg = state.messages.filter(function (m) { return m.id === id; })[0];
    if (!msg) return;
    if (act === 'copy') {
      if (msg.content) copyText(msg.content, '回复已复制');
      else toast('没有可复制的内容', 'warn');
    } else if (act === 'regenerate') {
      regenerateMessage(id);
    } else if (act === 'regen-strict') {
      if (state.busy) { toast('当前正在生成回复，请先停止', 'warn'); return; }
      if (refs.strictChk) refs.strictChk.checked = true;
      state.settings.strictModel = true;
      updateModelHint();
      saveState();
      toast('已开启「只用所选模型」，将用所选模型严格重试（失败不切换）', 'ok');
      regenerateMessage(id);
    } else if (act === 'like' || act === 'dislike') {
      var want = act === 'like' ? 1 : -1;
      msg.feedback = msg.feedback === want ? 0 : want;
      applyAssistantStatic(msg, msgEl);
      saveState();
      if (msg.feedback) toast(msg.feedback === 1 ? '感谢反馈，已标记为有帮助' : '已记录反馈，我们会持续改进');
    }
  }

  /* ---------------- 语音输入 ---------------- */
  function voiceSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function updateRecBar() {
    if (!refs.recBar) return;
    if (voice && voice.active) {
      var sec = Math.max(0, (Date.now() - voice.startTs) / 1000);
      refs.recTime.textContent = fmtDuration(sec);
      var interim = (voice.finalText || '') + (voice.interimText || '');
      refs.recText.textContent = interim.trim() ? interim.trim() : (voice.srError === 'network' ? '语音识别服务暂不可用，录音仍会保留' : '正在聆听，请说话…');
    }
  }

  async function startVoice(holdMode) {
    if (voice && voice.active) return;
    if (voice && voice.starting) return;
    if (!voiceSupported()) { toast('当前浏览器不支持麦克风录音', 'err'); return; }
    if (!window.isSecureContext && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') {
      toast('语音输入需要 HTTPS 或 localhost 环境', 'err');
      return;
    }
    voice = { active: false, starting: true, holdMode: !!holdMode, stream: null, rec: null, chunks: [], recognition: null, finalText: '', interimText: '', srError: '', srFailed: false, stopping: false, cancel: false, startTs: Date.now(), timer: null, audioBlob: null, audioDataUrl: '', audioPromise: null };
    var v = voice;
    var stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      v.starting = false;
      voice = null;
      var reason = err && err.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在浏览器地址栏允许后再试' : ('无法打开麦克风：' + (err && err.message ? err.message : err));
      toast(reason, 'err');
      return;
    }
    if (voice !== v) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
    v.stream = stream;
    v.starting = false;
    v.active = true;
    v.startTs = Date.now();
    v.chunks = [];

    // 1) MediaRecorder：保留录音，发送后可回放语音消息
    if (typeof MediaRecorder !== 'undefined') {
      try {
        var rec = new MediaRecorder(stream);
        rec.ondataavailable = function (e) { if (e.data && e.data.size) v.chunks.push(e.data); };
        rec.onstop = function () {
          var blob = null;
          try { blob = new Blob(v.chunks, { type: rec.mimeType || 'audio/webm' }); } catch (e) { blob = null; }
          if (!blob || !blob.size) { v.audioPromise = Promise.resolve(); return; }
          v.audioBlob = blob;
          v.audioPromise = PGMedia.readAsDataURL(blob).then(function (url) { v.audioDataUrl = url; }).catch(function () { v.audioPromise = Promise.resolve(); });
        };
        rec.start(200);
        v.rec = rec;
      } catch (e) { v.rec = null; }
    }

    // 2) Web Speech API：实时转文字
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      try {
        var srec = new SR();
        srec.lang = 'zh-CN';
        srec.continuous = true;
        srec.interimResults = true;
        srec.maxAlternatives = 1;
        srec.onresult = function (ev) {
          var finals = '';
          var interim = '';
          for (var i = ev.resultIndex; i < ev.results.length; i++) {
            var r = ev.results[i];
            if (r.isFinal) finals += r[0].transcript; else interim += r[0].transcript;
          }
          if (finals) v.finalText += finals;
          v.interimText = interim;
          if (refs.recBar) updateRecBar();
        };
        srec.onerror = function (ev) {
          v.srFailed = true;
          v.srError = (ev && ev.error) || 'error';
          if (v.srError === 'not-allowed' || v.srError === 'service-not-allowed') toast('语音识别不可用：未授予麦克风 / 语音服务权限', 'err');
          else if (v.srError === 'network') toast('语音识别服务连不上（Chrome 语音服务需要可用的网络环境）', 'warn');
          if (refs.recBar) updateRecBar();
        };
        srec.onend = function () {
          if (v.active && !v.stopping && !v.srFailed) { try { srec.start(); } catch (e) { /* ignore */ } }
        };
        srec.start();
        v.recognition = srec;
      } catch (e) { v.srError = 'init'; v.recognition = null; }
    } else {
      v.srError = 'unsupported';
      toast('当前浏览器不支持语音识别（推荐 Chrome / Edge）；录音仍会保留', 'warn');
    }

    if (refs.recBar) {
      refs.recBar.hidden = false;
      refs.toolMic.classList.add('is-recording');
      updateRecBar();
    }
    v.timer = setInterval(updateRecBar, 200);
    if (v.stopWhenReady) { v.stopWhenReady = false; stopVoice(false); }
  }

  function stopVoice(cancel) {
    var v = voice;
    if (!v || !v.active || v.stopping) return;
    v.stopping = true;
    v.cancel = !!cancel;
    // 用 stop() 而不是 abort()，让识别器把最后一段结果以 final 形式吐出来
    try { if (v.recognition) v.recognition.stop(); } catch (e) { /* ignore */ }
    try { if (v.rec && v.rec.state !== 'inactive') v.rec.stop(); } catch (e) { /* ignore */ }
    var wait = new Promise(function (resolve) { setTimeout(resolve, 420); });
    var audioReady = v.audioPromise || Promise.resolve();
    Promise.all([wait, audioReady]).then(function () {
      var transcript = ((v.finalText || '') + (v.interimText || '')).replace(/\s+/g, ' ').trim();
      var duration = Math.max(1, Math.round((Date.now() - v.startTs) / 1000));
      cleanupVoice(v);
      if (v.cancel) { toast('已取消录音', 'warn'); return; }
      if (!transcript) {
        var why = v.srError === 'network' ? '语音识别服务连接失败（Chrome 语音服务需要可用的网络），没有转出文字'
          : (v.srError === 'unsupported' ? '当前浏览器不支持语音转文字'
            : (v.srError === 'not-allowed' || v.srError === 'service-not-allowed' ? '没有语音识别权限' : '没有识别到语音内容，请靠近麦克风再试一次'));
        toast(why, 'err');
        return;
      }
      insertTextAtCursor(transcript);
      if (v.audioDataUrl) {
        state.pending.push({
          id: PGMedia.uid('voice'), kind: 'voice', name: '语音消息', duration: duration,
          dataUrl: v.audioDataUrl, size: v.audioBlob ? v.audioBlob.size : 0, status: 'ready', progress: 100,
        });
        paintPending();
        updateComposerState();
      }
      toast('语音已转成文字，确认后按 Enter 发送', 'ok');
      if (refs.input) refs.input.focus();
    });
  }

  function cleanupVoice(v) {
    if (v.timer) clearInterval(v.timer);
    try { if (v.recognition) { v.recognition.onresult = null; v.recognition.onend = null; v.recognition.onerror = null; v.recognition.stop(); } } catch (e) { /* ignore */ }
    try { if (v.rec && v.rec.state !== 'inactive') v.rec.stop(); } catch (e) { /* ignore */ }
    try { if (v.stream) v.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
    v.active = false;
    v.stopping = false;
    if (refs.recBar) refs.recBar.hidden = true;
    if (refs.toolMic) refs.toolMic.classList.remove('is-recording');
    if (voice === v) voice = null;
  }

  function insertTextAtCursor(text) {
    var ta = refs.input;
    if (!ta) return;
    var start = ta.selectionStart === null || ta.selectionStart === undefined ? ta.value.length : ta.selectionStart;
    var end = ta.selectionEnd === null || ta.selectionEnd === undefined ? ta.value.length : ta.selectionEnd;
    var before = ta.value.slice(0, start);
    var after = ta.value.slice(end);
    var needSpace = before && !/\s$/.test(before) && /^[A-Za-z0-9]/.test(text) ? ' ' : '';
    ta.value = before + needSpace + text + after;
    var pos = (before + needSpace + text).length;
    try { ta.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
    autoResizeInput();
    updateComposerState();
  }

  /* ---------------- 图片放大预览 ---------------- */
  function openLightbox(src) {
    if (!refs.lightbox || !src) return;
    refs.lightboxImg.src = src;
    refs.lightbox.hidden = false;
  }
  function closeLightbox() {
    if (!refs.lightbox) return;
    refs.lightbox.hidden = true;
    refs.lightboxImg.removeAttribute('src');
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    listeners = new AbortController();
    var sig = listeners.signal;
    var on = function (el, type, fn, opts) {
      if (!el) return;
      var o = typeof opts === 'boolean' ? { capture: opts } : Object.assign({}, opts || {});
      o.signal = sig;
      el.addEventListener(type, fn, o);
    };

    // 输入框
    on(refs.input, 'input', function () { autoResizeInput(); updateComposerState(); });
    on(refs.input, 'keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (state.busy) { toast('上一条回复还在生成中，请先停止或等待完成', 'warn'); return; }
        sendCurrent();
      }
    });
    on(refs.input, 'paste', function (e) {
      var files = clipboardFiles(e);
      if (files.length) { e.preventDefault(); addFiles(files); }
    });
    on(refs.send, 'click', function () { sendCurrent(); });
    on(refs.stop, 'click', stopGeneration);
    on(refs.clear, 'click', clearConversation);

    // 历史对话：新建 / 切换 / 删除 / 抽屉开关
    on(refs.newChat, 'click', function () { newConversation(); });
    on(refs.convNew, 'click', function () { newConversation(); });
    on(refs.convToggle, 'click', function () {
      if (isNarrowConv()) {
        setConvDrawer(!(refs.shell && refs.shell.classList.contains('conv-open')));
        return;
      }
      state.convCollapsed = !state.convCollapsed;
      refs.shell.classList.toggle('conv-collapsed', state.convCollapsed);
      refs.convToggle.setAttribute('aria-expanded', state.convCollapsed ? 'false' : 'true');
      refs.convToggle.title = state.convCollapsed ? '展开历史对话' : '收起历史对话';
      saveState();
    });
    on(window, 'resize', function () {
      if (!isNarrowConv() && refs.shell && refs.shell.classList.contains('conv-open')) closeConvDrawer();
    });
    on(refs.convMask, 'click', closeConvDrawer);
    on(refs.convList, 'click', function (e) {
      var del = e.target.closest('[data-conv-del]');
      if (del) {
        e.stopPropagation();
        deleteConversation(del.getAttribute('data-conv-del'));
        return;
      }
      var item = e.target.closest('.pg-conv-item');
      if (item) switchConversation(item.getAttribute('data-conv-id'));
    });
    on(refs.convList, 'keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('[data-conv-del]')) return;
      var item = e.target.closest('.pg-conv-item');
      if (item) { e.preventDefault(); switchConversation(item.getAttribute('data-conv-id')); }
    });

    // 配置栏
    on(refs.modelSel, 'change', function () { state.settings.model = refs.modelSel.value; updateModelTag(); saveState(); });
    on(refs.strictChk, 'change', function () { state.settings.strictModel = !!refs.strictChk.checked; updateModelHint(); saveState(); });
    on(refs.maxInput, 'change', function () {
      var v = Math.max(16, Math.min(16384, Math.round(Number(refs.maxInput.value) || 2048)));
      refs.maxInput.value = v;
      state.settings.maxTokens = v;
      saveState();
    });
    on(refs.tempInput, 'change', function () {
      var v = Math.max(0, Math.min(2, Number(refs.tempInput.value)));
      if (!isFinite(v)) v = 0.3;
      refs.tempInput.value = v;
      state.settings.temperature = v;
      saveState();
    });
    on(refs.sysInput, 'input', function () { state.sysPrompt = refs.sysInput.value; saveState(); });
    on(refs.streamChk, 'change', function () { state.settings.stream = refs.streamChk.checked; saveState(); });
    on(refs.sideToggle, 'click', function () {
      state.sideCollapsed = !state.sideCollapsed;
      refs.shell.classList.toggle('side-collapsed', state.sideCollapsed);
      refs.sideToggle.setAttribute('aria-expanded', state.sideCollapsed ? 'false' : 'true');
      refs.sideToggle.title = state.sideCollapsed ? '展开右侧配置栏' : '折叠右侧配置栏';
      saveState();
    });

    // 上传按钮
    on(refs.toolImg, 'click', function () { refs.fileImg.value = ''; refs.fileImg.click(); });
    on(refs.toolFile, 'click', function () { refs.fileDoc.value = ''; refs.fileDoc.click(); });
    on(refs.fileImg, 'change', function () { addFiles(refs.fileImg.files); refs.fileImg.value = ''; });
    on(refs.fileDoc, 'change', function () { addFiles(refs.fileDoc.files); refs.fileDoc.value = ''; });

    // 附件移除（事件委托）
    on(refs.attachBar, 'click', function (e) {
      var btn = e.target.closest('[data-remove-att]');
      if (btn) removePending(btn.dataset.removeAtt);
    });

    // 消息区点击（代码复制、预览、操作按钮、快捷示例、重试）
    on(refs.chat, 'click', function (e) {
      var copyCode = e.target.closest('[data-pg-copy-code]');
      if (copyCode) {
        var codeEl = copyCode.closest('.pg-code').querySelector('.pg-code-pre code');
        var text = codeEl ? codeEl.textContent : '';
        copyText(text, '代码已复制').then(function (ok) {
          if (!ok || !copyCode.isConnected) return;
          copyCode.classList.add('is-copied');
          var label = copyCode.querySelector('span');
          if (label) label.textContent = '已复制';
          setTimeout(function () {
            if (!copyCode.isConnected) return;
            copyCode.classList.remove('is-copied');
            if (label) label.textContent = '复制';
          }, 1500);
        });
        return;
      }
      var prev = e.target.closest('[data-pg-preview]');
      if (prev) { openLightbox(prev.dataset.pgPreview); return; }
      var mdImg = e.target.closest('.pg-md-img');
      if (mdImg && mdImg.src) { openLightbox(mdImg.src); return; }
      var actBtn = e.target.closest('[data-act]');
      if (actBtn) {
        var msgEl = actBtn.closest('.pg-msg');
        handleAction(actBtn.dataset.act, msgEl);
        return;
      }
      var sugg = e.target.closest('[data-sugg]');
      if (sugg) {
        if (state.busy) { toast('上一条回复还在生成中，请先停止或等待完成', 'warn'); return; }
        sendCurrent({ text: sugg.dataset.sugg });
      }
    });

    // 滚动
    on(refs.chat, 'scroll', function () { updateScrollState(); }, { passive: true });
    on(refs.scrollDown, 'click', function () { scrollToBottom(true); });

    // 拖拽上传（整个聊天卡片）
    var dragDepth = 0;
    var hasFiles = function (e) {
      var dt = e.dataTransfer;
      if (!dt) return false;
      var types = dt.types ? Array.prototype.slice.call(dt.types) : [];
      return types.indexOf('Files') >= 0;
    };
    on(refs.chat.closest('.pg-chat'), 'dragenter', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      refs.dropMask.hidden = false;
    });
    on(refs.chat.closest('.pg-chat'), 'dragover', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    on(refs.chat.closest('.pg-chat'), 'dragleave', function (e) {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) refs.dropMask.hidden = true;
    });
    on(refs.chat.closest('.pg-chat'), 'drop', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      refs.dropMask.hidden = true;
      addFiles(e.dataTransfer.files);
    });

    // 全局粘贴：焦点不在输入框时也能粘贴图片 / 文件
    on(document, 'paste', function (e) {
      if (!isMounted()) return;
      if (e.target === refs.input || (e.target.closest && e.target.closest('.pg-composer'))) return; // 输入框内已有处理
      var files = clipboardFiles(e);
      if (files.length) { e.preventDefault(); addFiles(files); }
    });

    // 麦克风：点击开始 / 再点结束；按住超过 320ms 说话、松开结束
    var micDown = false;
    var holdTimer = null;
    var resetMicGesture = function () {
      micDown = false;
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    };
    on(refs.toolMic, 'pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      micDown = true;
      holdTimer = setTimeout(function () {
        holdTimer = null;
        // 长按进入「按住说话」
        if (!voice || (!voice.active && !voice.starting)) {
          startVoice(true);
          if (voice) voice.holdMode = true;
        }
      }, 320);
    });
    on(window, 'pointerup', function () {
      if (!micDown) return;
      micDown = false;
      if (holdTimer) {
        // 短按：点击切换录音
        clearTimeout(holdTimer);
        holdTimer = null;
        if (voice && voice.active) stopVoice(false);
        else if (voice && voice.starting) { /* 忽略，等启动完成后再次点击停止 */ }
        else startVoice(false);
        return;
      }
      // 长按结束：松开即停止（若麦克风还在启动中，标记启动完成后立即停止）
      if (voice && voice.active) stopVoice(false);
      else if (voice && voice.starting) voice.stopWhenReady = true;
    }, true);
    on(window, 'pointercancel', function () { resetMicGesture(); if (voice && voice.active) stopVoice(true); }, true);
    on(refs.toolMic, 'keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (voice && voice.active) stopVoice(false); else startVoice(false);
      }
    });
    on($('#pg-rec-cancel'), 'click', function () { stopVoice(true); });
    on($('#pg-rec-done'), 'click', function () { stopVoice(false); });

    // 图片预览
    on(refs.lightbox, 'click', function (e) { if (e.target === refs.lightbox) closeLightbox(); });
    on(refs.lightboxX, 'click', closeLightbox);
    on(document, 'keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (refs.lightbox && !refs.lightbox.hidden) { e.stopPropagation(); closeLightbox(); return; }
      if (refs.shell && refs.shell.classList.contains('conv-open')) closeConvDrawer();
    }, true);

    // 离开页面时中止在途流（避免后台悬挂），回来时状态已落盘
    if (leaveHandler) window.removeEventListener('hashchange', leaveHandler);
    leaveHandler = function () {
      var leaving = (location.hash || '').replace(/^#\/?/, '').split('?')[0] !== 'playground';
      if (!leaving) return;
      if (state.busy) {
        state.abortReason = 'leave';
        if (state.abort) { try { state.abort.abort(); } catch (e) { /* ignore */ } }
      }
      if (voice && voice.active) stopVoice(true);
      ensureMetaTimer();
    };
    window.addEventListener('hashchange', leaveHandler);
  }

  function clipboardFiles(e) {
    var dt = e.clipboardData || window.clipboardData;
    if (!dt) return [];
    var out = [];
    if (dt.items && dt.items.length) {
      for (var i = 0; i < dt.items.length; i++) {
        var it = dt.items[i];
        if (it.kind === 'file') {
          var f = it.getAsFile();
          if (f) out.push(f);
        }
      }
    } else if (dt.files && dt.files.length) {
      out = Array.prototype.slice.call(dt.files);
    }
    return out;
  }

  /* ---------------- 挂载入口 ---------------- */
  async function mount(view) {
    // 上一次挂载残留
    if (live && live.raf) { /* 不打断后台流，仅解绑旧监听 */ }
    if (listeners) { try { listeners.abort(); } catch (e) { /* ignore */ } listeners = null; }
    document.body.classList.add('page-pg');
    S.config = await api('/api/config');
    buildLayout(view);
    bindEvents();
    // 若上次离开时流被中止，把 streaming 状态收尾
    if (!state.busy) {
      state.messages.forEach(function (m) { if (m.role === 'assistant' && m.status === 'streaming') m.status = 'stopped'; });
    }
    paintAllMessages();
    paintPending();
    updateModelTag();
    autoResizeInput();
    updateComposerState();
    paintMeta();
    ensureMetaTimer();
    // 恢复最近一次调度结果
    restoreMetaView();
    paintMeta();
    ensureMetaTimer();
    // 历史对话列表 & 窄屏抽屉默认收起
    paintConvList();
    if (isNarrowConv()) {
      setConvDrawer(false);
    } else {
      refs.shell.classList.remove('conv-open');
      if (refs.convMask) refs.convMask.hidden = true;
      if (refs.convToggle) {
        refs.convToggle.setAttribute('aria-expanded', state.convCollapsed ? 'false' : 'true');
        refs.convToggle.title = state.convCollapsed ? '展开历史对话' : '收起历史对话';
      }
    }
    if (refs.input) refs.input.focus();
  }

  loadState();
  window.PG = {
    mount: mount,
    _state: state,
    _stop: stopGeneration,
    _conv: convStore,
    newConversation: newConversation,
    switchConversation: switchConversation,
    deleteConversation: deleteConversation,
  };
})();