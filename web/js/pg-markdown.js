/* ============================================================
 * 在线试聊 · Markdown 渲染引擎
 *  - markdown-it 解析（html:false 防注入）+ highlight.js 代码高亮 + KaTeX 数学公式
 *  - StreamView：按「顶层块」缓存渲染结果，流式输出时只重绘最后一个未完成块，
 *    已完成块保持原 DOM 不动 —— 不闪烁、不重复排版公式、不打断划选
 * ============================================================ */
(function () {
  'use strict';

  function escHtml(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var hasMd = typeof window.markdownit === 'function';
  var md = null;

  /* ---------------- KaTeX ---------------- */
  function renderKatex(tex, display) {
    if (!window.katex) return '<code class="pg-math-fallback">' + escHtml(tex) + '</code>';
    try {
      return window.katex.renderToString(String(tex), {
        displayMode: !!display,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
      });
    } catch (err) {
      return '<code class="pg-math-fallback">' + escHtml(tex) + '</code>';
    }
  }

  /* ---------------- 代码高亮 ---------------- */
  function highlightCode(code, lang) {
    var hljs = window.hljs;
    if (!hljs) return escHtml(code);
    var name = String(lang || '').toLowerCase();
    try {
      if (name && hljs.getLanguage(name)) {
        return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
      }
      if (!name && code.length <= 3000) {
        return hljs.highlightAuto(code).value;
      }
    } catch (err) { /* 高亮失败回退为纯文本 */ }
    return escHtml(code);
  }

  var COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.4"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';

  function renderCodeBlock(code, lang) {
    var raw = String(code === null || code === undefined ? '' : code).replace(/\n$/, '');
    var langName = String(lang || '').trim().split(/\s+/)[0].slice(0, 24);
    var safeLang = langName.replace(/[^\w#+.\-]/g, '');
    var lines = raw.split('\n');
    var gutter = [];
    for (var i = 1; i <= lines.length; i++) gutter.push(i);
    var langLabel = langName || 'text';
    var cls = 'hljs' + (safeLang ? ' language-' + safeLang : '');
    return '<div class="pg-code">'
      + '<div class="pg-code-head">'
      + '<span class="pg-code-dots" aria-hidden="true"><i></i><i></i><i></i></span>'
      + '<span class="pg-code-lang">' + escHtml(langLabel) + '</span>'
      + '<button class="pg-code-copy" type="button" data-pg-copy-code title="复制代码" aria-label="复制代码">' + COPY_ICON + '<span>复制</span></button>'
      + '</div>'
      + '<div class="pg-code-body">'
      + '<div class="pg-code-gutter" aria-hidden="true">' + gutter.join('\n') + '</div>'
      + '<pre class="pg-code-pre"><code class="' + cls + '">' + highlightCode(raw, safeLang) + '</code></pre>'
      + '</div></div>';
  }

  /* ---------------- markdown-it 实例与插件 ---------------- */
  function build() {
    if (!hasMd) return null;
    var inst = window.markdownit({
      html: false,
      linkify: true,
      breaks: true,
      typographer: false,
    });

    // ---- 块级公式 $$ ... $$（可跨行；未闭合时不成块，流式过程中先按普通文本显示）----
    inst.block.ruler.before('fence', 'math_block', function (state, startLine, endLine, silent) {
      var pos = state.bMarks[startLine] + state.tShift[startLine];
      var first = state.src.slice(pos, state.eMarks[startLine]);
      if (first.slice(0, 2) !== '$$') return false;
      if (state.sCount[startLine] - state.blkIndent >= 4) return false;
      var afterOpen = first.slice(2);
      var content = '';
      var lastLine = startLine;
      var found = false;
      var sameIdx = afterOpen.indexOf('$$');
      if (sameIdx >= 0 && afterOpen.slice(sameIdx + 2).trim() === '') {
        content = afterOpen.slice(0, sameIdx);
        found = true;
      } else {
        var buf = [afterOpen];
        for (var line = startLine + 1; line < endLine; line++) {
          var p = state.bMarks[line] + state.tShift[line];
          var text = state.src.slice(p, state.eMarks[line]);
          var ci = text.indexOf('$$');
          if (ci >= 0 && text.slice(ci + 2).trim() === '') {
            buf.push(text.slice(0, ci));
            lastLine = line;
            found = true;
            break;
          }
          buf.push(text);
        }
        if (!found) return false;
        content = buf.join('\n');
      }
      if (!content.trim()) return false;
      if (silent) return true;
      state.line = lastLine + 1;
      var token = state.push('math_block', 'div', 0);
      token.block = true;
      token.content = content.trim();
      token.map = [startLine, state.line];
      token.markup = '$$';
      return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

    // ---- 行内公式 $...$（同一行内闭合；规避 $5 与 $10 这类货币写法）----
    inst.inline.ruler.before('escape', 'math_inline', function (state, silent) {
      var src = state.src;
      var pos = state.pos;
      if (src.charCodeAt(pos) !== 0x24) return false;
      var max = state.posMax;
      // 行内 $$...$$：直接按行内公式渲染
      if (src.charCodeAt(pos + 1) === 0x24) {
        var endD = src.indexOf('$$', pos + 2);
        if (endD < 0 || endD + 2 > max) return false;
        var bodyD = src.slice(pos + 2, endD);
        if (!bodyD.trim() || bodyD.indexOf('\n') >= 0) return false;
        if (!silent) {
          var tkD = state.push('math_inline', 'math', 0);
          tkD.content = bodyD;
          tkD.markup = '$$';
        }
        state.pos = endD + 2;
        return true;
      }
      var start = pos + 1;
      if (start >= max) return false;
      var firstCode = src.charCodeAt(start);
      if (firstCode === 0x20 || firstCode === 0x09 || firstCode === 0x0a) return false;
      var i = start;
      while (i < max) {
        var ch = src.charCodeAt(i);
        if (ch === 0x0a) return false;
        if (ch === 0x5c) { i += 2; continue; }
        if (ch === 0x24) {
          var prev = src.charCodeAt(i - 1);
          if (prev === 0x20 || prev === 0x09) return false;
          var next = i + 1 < max ? src.charCodeAt(i + 1) : 0;
          if (next >= 0x30 && next <= 0x39) { i++; continue; } // 后面紧跟数字，视为货币符号
          var content = src.slice(start, i);
          if (!content.trim()) return false;
          if (!silent) {
            var token = state.push('math_inline', 'math', 0);
            token.content = content;
            token.markup = '$';
          }
          state.pos = i + 1;
          return true;
        }
        i++;
      }
      return false;
    });

    inst.renderer.rules.math_inline = function (tokens, idx) {
      return '<span class="pg-math-inline">' + renderKatex(tokens[idx].content, false) + '</span>';
    };
    inst.renderer.rules.math_block = function (tokens, idx) {
      return '<div class="pg-math-block">' + renderKatex(tokens[idx].content, true) + '</div>\n';
    };

    // ---- 代码块：高亮 + 行号 + 复制按钮 ----
    inst.renderer.rules.fence = function (tokens, idx) {
      var token = tokens[idx];
      var info = (token.info || '').trim();
      return renderCodeBlock(token.content, info);
    };
    inst.renderer.rules.code_block = function (tokens, idx) {
      return renderCodeBlock(tokens[idx].content, '');
    };
    inst.renderer.rules.code_inline = function (tokens, idx) {
      return '<code class="pg-inline-code">' + escHtml(tokens[idx].content) + '</code>';
    };

    // ---- 表格包一层横向滚动容器 ----
    inst.renderer.rules.table_open = function () { return '<div class="pg-table-wrap"><table>\n'; };
    inst.renderer.rules.table_close = function () { return '</table></div>\n'; };

    // ---- 链接新窗口打开 ----
    var defaultLinkOpen = inst.renderer.rules.link_open || function (tokens, idx, options, env, self) {
      return self.renderToken(tokens, idx, options);
    };
    inst.renderer.rules.link_open = function (tokens, idx, options, env, self) {
      var t = tokens[idx];
      t.attrSet('target', '_blank');
      t.attrSet('rel', 'noopener noreferrer nofollow');
      t.attrJoin('class', 'pg-link');
      return defaultLinkOpen(tokens, idx, options, env, self);
    };

    // ---- 图片：懒加载 + 可点击放大 ----
    var defaultImage = inst.renderer.rules.image;
    inst.renderer.rules.image = function (tokens, idx, options, env, self) {
      var t = tokens[idx];
      t.attrSet('loading', 'lazy');
      t.attrJoin('class', 'pg-md-img');
      return defaultImage(tokens, idx, options, env, self);
    };

    return inst;
  }

  md = build();

  /* ---------------- 块级切分（供流式增量渲染复用） ---------------- */
  function splitBlocks(src) {
    var lines = String(src === null || src === undefined ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var cur = [];
    var fence = null; // { ch, len }
    var inMath = false;
    var curIsList = false;
    var LIST_RE = /^[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/;
    var FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
    var isBlank = function (l) { return /^[ \t]*$/.test(l); };
    var flush = function () {
      if (cur.length) {
        var raw = cur.join('\n');
        if (raw.trim()) out.push(raw);
        cur = [];
      }
      curIsList = false;
    };

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (fence) {
        cur.push(line);
        var cm = line.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
        if (cm && cm[1][0] === fence.ch && cm[1].length >= fence.len) fence = null;
        continue;
      }
      if (inMath) {
        cur.push(line);
        var di = line.indexOf('$$');
        if (di >= 0 && line.slice(di + 2).trim() === '') inMath = false;
        continue;
      }
      var fm = line.match(FENCE_RE);
      if (fm && !(fm[1][0] === '`' && fm[2].indexOf('`') >= 0)) {
        if (cur.length) flush();
        fence = { ch: fm[1][0], len: fm[1].length };
        cur.push(line);
        continue;
      }
      if (/^[ ]{0,3}\$\$/.test(line)) {
        if (cur.length) flush();
        cur.push(line);
        var rest = line.trim().slice(2);
        var closeAt = rest.indexOf('$$');
        if (!(closeAt >= 0 && rest.slice(closeAt + 2).trim() === '')) inMath = true;
        continue;
      }
      if (isBlank(line)) {
        if (curIsList && cur.length) {
          // 列表项之间的空行：下一个非空行仍是列表项或缩进续行时，继续留在同一个块里
          var j = i + 1;
          while (j < lines.length && isBlank(lines[j])) j++;
          var nxt = j < lines.length ? lines[j] : null;
          if (nxt !== null && (LIST_RE.test(nxt) || /^[ \t]{2,}\S/.test(nxt))) {
            cur.push(line);
            continue;
          }
        }
        flush();
        continue;
      }
      if (!cur.length) {
        curIsList = LIST_RE.test(line);
        cur.push(line);
        continue;
      }
      if (curIsList && !LIST_RE.test(line) && /^[ ]{0,3}(?:#{1,6}[ \t]|>)/.test(line)) {
        flush();
        cur.push(line);
        continue;
      }
      cur.push(line);
    }
    flush();
    return out;
  }

  function render(text) {
    var s = String(text === null || text === undefined ? '' : text);
    if (!md) {
      // 极端兜底：第三方库未加载时退化为纯文本
      return '<p>' + escHtml(s).replace(/\n/g, '<br>') + '</p>';
    }
    try {
      return md.render(s);
    } catch (err) {
      return '<p>' + escHtml(s).replace(/\n/g, '<br>') + '</p>';
    }
  }

  /* ---------------- 流式增量视图 ---------------- */
  function StreamView(container) {
    this.el = container;
    this.blocks = []; // [{ raw, el }]
    this.pending = null;
    this.raf = 0;
  }

  StreamView.prototype.update = function (text) {
    this.pending = text;
    if (this.raf) return;
    var self = this;
    this.raf = requestAnimationFrame(function () {
      self.raf = 0;
      if (self.pending !== null) {
        var t = self.pending;
        self.pending = null;
        self._render(t);
      }
    });
  };

  // 由打字机逐帧调用：同步渲染，避免双 rAF 叠加延迟
  StreamView.prototype.updateNow = function (text) {
    this.pending = null;
    this._render(text);
  };

  StreamView.prototype.finalize = function (text) {
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    this.pending = null;
    this._render(text);
  };

  StreamView.prototype._render = function (text) {
    var raws = splitBlocks(text);
    while (this.blocks.length > raws.length) {
      var last = this.blocks.pop();
      if (last.el.parentNode) last.el.parentNode.removeChild(last.el);
    }
    for (var i = 0; i < raws.length; i++) {
      var raw = raws[i];
      var cached = this.blocks[i];
      if (cached && cached.raw === raw) continue;
      var el = document.createElement('div');
      el.className = 'pg-md-block';
      el.innerHTML = render(raw);
      if (cached) {
        cached.el.parentNode.replaceChild(el, cached.el);
        this.blocks[i] = { raw: raw, el: el };
      } else {
        this.el.appendChild(el);
        this.blocks.push({ raw: raw, el: el });
      }
    }
  };

  StreamView.prototype.destroy = function () {
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    this.blocks = [];
    this.el.innerHTML = '';
  };

  window.PGMarkdown = {
    render: render,
    splitBlocks: splitBlocks,
    StreamView: StreamView,
    escape: escHtml,
    available: !!md,
  };
})();