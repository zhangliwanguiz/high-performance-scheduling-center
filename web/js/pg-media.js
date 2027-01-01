/* ============================================================
 * 在线试聊 · 多媒体处理
 *  - 图片：读取 / 压缩（canvas 降采样到 ≤1600px，WebP 优先）/ 转 dataURL
 *  - 文档：txt/md/csv/json/代码等直接读取；DOCX 解压 word/document.xml；
 *          PDF 交给本地 pdf.js 抽取文字，扫描件则渲染前几页为图片走多模态
 *  - 校验：格式白名单、单文件大小、数量上限；进度回调驱动界面进度条
 * ============================================================ */
(function () {
  'use strict';

  var MAX_IMAGE_BYTES = 10 * 1024 * 1024;
  var MAX_FILE_BYTES = 20 * 1024 * 1024;
  var MAX_DOC_CHARS = 30000;
  var MAX_PDF_SCAN_PAGES = 4;
  var MAX_PDF_PAGES = 60;

  var IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
  var TEXT_EXT = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'html', 'htm',
    'css', 'js', 'mjs', 'ts', 'jsx', 'tsx', 'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php',
    'sh', 'bat', 'ps1', 'sql', 'log', 'ini', 'toml', 'conf', 'tex', 'vue', 'svelte'];
  var DOC_EXT = ['pdf', 'docx'].concat(TEXT_EXT);

  var LANG_BY_EXT = {
    js: 'javascript', mjs: 'javascript', ts: 'typescript', jsx: 'jsx', tsx: 'tsx', py: 'python', md: 'markdown',
    markdown: 'markdown', json: 'json', jsonl: 'json', html: 'html', htm: 'html', css: 'css', xml: 'xml',
    yaml: 'yaml', yml: 'yaml', sh: 'bash', bat: 'bat', ps1: 'powershell', sql: 'sql', java: 'java', c: 'c',
    h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', go: 'go', rs: 'rust', rb: 'ruby', php: 'php', csv: 'csv',
    tsv: 'tsv', txt: 'text', log: 'log', ini: 'ini', toml: 'toml', vue: 'html', tex: 'latex',
  };

  function extOf(name) {
    var m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  }

  function baseName(name) {
    return String(name || '').replace(/\.[^.]+$/, '');
  }

  function fmtSize(bytes) {
    var n = Number(bytes || 0);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0).replace(/\.0$/, '') + ' KB';
    return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 1).replace(/\.0$/, '') + ' MB';
  }

  var uidSeq = 0;
  function uid(prefix) {
    uidSeq += 1;
    return (prefix || 'a') + '_' + Date.now().toString(36) + '_' + uidSeq.toString(36);
  }

  /* 判定文件类型：返回 { kind:'image'|'file'|'unsupported', ext, reason? } */
  function classify(file) {
    var name = file && file.name ? file.name : '';
    var ext = extOf(name);
    var type = String((file && file.type) || '').toLowerCase();
    if (type.indexOf('image/') === 0 || IMG_EXT.indexOf(ext) >= 0) {
      if (type === 'image/svg+xml' || ext === 'svg') return { kind: 'unsupported', ext: ext, reason: 'SVG 图片暂不支持，请转为 PNG/JPG/WebP 后上传' };
      if (IMG_EXT.indexOf(ext) >= 0 || /^image\/(png|jpeg|webp|gif|bmp)$/.test(type)) return { kind: 'image', ext: ext || 'png' };
      return { kind: 'unsupported', ext: ext, reason: '不支持的图片格式' };
    }
    if (ext === 'pdf' || type === 'application/pdf') return { kind: 'file', ext: 'pdf', docType: 'pdf' };
    if (ext === 'docx' || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      return { kind: 'file', ext: 'docx', docType: 'docx' };
    }
    if (ext === 'doc') return { kind: 'unsupported', ext: ext, reason: '旧版 .doc 暂不支持，请另存为 .docx 或 PDF 后上传' };
    if (TEXT_EXT.indexOf(ext) >= 0 || type.indexOf('text/') === 0 || type === 'application/json') {
      return { kind: 'file', ext: ext || 'txt', docType: 'text' };
    }
    return { kind: 'unsupported', ext: ext, reason: '不支持的文件类型' + (ext ? '（.' + ext + '）' : '') };
  }

  function validate(file) {
    var c = classify(file);
    if (c.kind === 'unsupported') return { ok: false, error: c.reason || '不支持的文件类型' };
    if (c.kind === 'image' && file.size > MAX_IMAGE_BYTES) {
      return { ok: false, error: '图片过大（' + fmtSize(file.size) + '），单张不能超过 ' + fmtSize(MAX_IMAGE_BYTES) };
    }
    if (c.kind === 'file' && file.size > MAX_FILE_BYTES) {
      return { ok: false, error: '文件过大（' + fmtSize(file.size) + '），单个文件不能超过 ' + fmtSize(MAX_FILE_BYTES) };
    }
    if (file.size === 0) return { ok: false, error: '文件是空的' };
    c.ok = true;
    return c;
  }

  /* ---------------- 读取工具 ---------------- */
  function readAsDataURL(file, onProgress) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onprogress = function (e) { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(new Error('读取文件失败')); };
      fr.readAsDataURL(file);
    });
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片解析失败')); };
      img.src = src;
    });
  }

  /* 图片压缩：长边超过 1600px 或体积较大时，用 canvas 重新编码为 WebP（保留透明通道） */
  async function optimizeImage(file, onProgress) {
    var dataUrl = await readAsDataURL(file, function (p) { if (onProgress) onProgress(p * 0.55); });
    var img = await loadImage(dataUrl);
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;
    var maxDim = 1600;
    var isGif = /gif/i.test(file.type || '') || /\.gif$/i.test(file.name || '');
    var keepRaw = isGif ? file.size <= 6 * 1024 * 1024 : (Math.max(w, h) <= maxDim && file.size <= 1.2 * 1024 * 1024);
    if (keepRaw) {
      if (onProgress) onProgress(1);
      return { dataUrl: dataUrl, width: w, height: h, bytes: file.size };
    }
    var scale = Math.min(1, maxDim / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));
    var canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cw, ch);
    var out = canvas.toDataURL('image/webp', 0.86);
    if (out.indexOf('data:image/webp') !== 0) out = canvas.toDataURL('image/jpeg', 0.86);
    var bytes = Math.round((out.length - out.indexOf(',') - 1) * 0.75);
    if (onProgress) onProgress(1);
    return { dataUrl: out, width: cw, height: ch, bytes: bytes };
  }

  /* ---------------- DOCX：最小 ZIP 读取 + 解压 word/document.xml ---------------- */
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持解压 DOCX');
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([bytes]).stream().pipeThrough(ds);
    var buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  function decodeXmlEntities(s) {
    return String(s)
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return ''; } })
      .replace(/&#(\d+);/g, function (_, d) { try { return String.fromCodePoint(parseInt(d, 10)); } catch (e) { return ''; } })
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }

  async function extractDocx(arrayBuffer) {
    var bytes = new Uint8Array(arrayBuffer);
    var dv = new DataView(arrayBuffer);
    var eocd = -1;
    var minPos = Math.max(0, bytes.length - 65557);
    for (var i = bytes.length - 22; i >= minPos; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('DOCX 文件结构损坏（找不到 ZIP 目录）');
    var total = dv.getUint16(eocd + 10, true);
    var cdOffset = dv.getUint32(eocd + 16, true);
    var dec = new TextDecoder('utf-8');
    var p = cdOffset;
    var target = null;
    for (var n = 0; n < total && p + 46 <= bytes.length; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      var method = dv.getUint16(p + 10, true);
      var compSize = dv.getUint32(p + 20, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var commentLen = dv.getUint16(p + 32, true);
      var localOffset = dv.getUint32(p + 42, true);
      var name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      if (name === 'word/document.xml') { target = { method: method, compSize: compSize, localOffset: localOffset }; break; }
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (!target) throw new Error('DOCX 中缺少正文内容（word/document.xml）');
    var lh = target.localOffset;
    if (dv.getUint32(lh, true) !== 0x04034b50) throw new Error('DOCX 文件结构损坏（本地文件头无效）');
    var lNameLen = dv.getUint16(lh + 26, true);
    var lExtraLen = dv.getUint16(lh + 28, true);
    var dataStart = lh + 30 + lNameLen + lExtraLen;
    var comp = bytes.subarray(dataStart, dataStart + target.compSize);
    var xmlBytes;
    if (target.method === 0) xmlBytes = comp;
    else if (target.method === 8) xmlBytes = await inflateRaw(comp);
    else throw new Error('DOCX 使用了不支持的压缩方式');
    var xml = new TextDecoder('utf-8').decode(xmlBytes);
    var body = xml
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<[^>]+>/g, '');
    body = decodeXmlEntities(body).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return body;
  }

  /* ---------------- PDF：本地 pdf.js 抽取文字；扫描件渲染成图片 ---------------- */
  var pdfjsPromise = null;
  function loadPdfJs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import('/vendor/pdfjs/pdf.min.mjs').then(function (lib) {
        lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
        return lib;
      }).catch(function (err) {
        pdfjsPromise = null;
        throw new Error('PDF 解析组件加载失败：' + (err && err.message ? err.message : err));
      });
    }
    return pdfjsPromise;
  }

  async function extractPdf(arrayBuffer, onProgress) {
    var lib = await loadPdfJs();
    // pdf.js 会接管传入的缓冲区，复制一份避免原 buffer 被置空
    var data = new Uint8Array(arrayBuffer.slice(0));
    var doc = await lib.getDocument({ data: data, isEvalSupported: false, useSystemFonts: true }).promise;
    var numPages = doc.numPages || 0;
    var pagesToRead = Math.min(numPages, MAX_PDF_PAGES);
    var chunks = [];
    var totalChars = 0;
    try {
      for (var i = 1; i <= pagesToRead; i++) {
        var page = await doc.getPage(i);
        var tc = await page.getTextContent();
        var line = '';
        var items = tc.items || [];
        for (var k = 0; k < items.length; k++) {
          var it = items[k];
          line += it.str || '';
          if (it.hasEOL) line += '\n';
        }
        var part = line.replace(/[ \t]+\n/g, '\n').trim();
        if (part) {
          if (totalChars + part.length > MAX_DOC_CHARS) {
            chunks.push(part.slice(0, Math.max(0, MAX_DOC_CHARS - totalChars)));
            totalChars = MAX_DOC_CHARS;
            break;
          }
          chunks.push(part);
          totalChars += part.length;
        }
        if (onProgress) onProgress(i / pagesToRead);
        page.cleanup && page.cleanup();
      }
      var text = chunks.join('\n\n').trim();
      var images = [];
      // 几乎没有文字：按扫描件处理，渲染前几页作为图片交给多模态模型
      if (text.replace(/\s+/g, '').length < 20 && numPages > 0) {
        var n = Math.min(numPages, MAX_PDF_SCAN_PAGES);
        for (var j = 1; j <= n; j++) {
          var pg = await doc.getPage(j);
          var viewport = pg.getViewport({ scale: 1.5 });
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.floor(viewport.width));
          canvas.height = Math.max(1, Math.floor(viewport.height));
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await pg.render({ canvasContext: ctx, viewport: viewport }).promise;
          images.push(canvas.toDataURL('image/jpeg', 0.82));
        }
        text = '';
      }
      return { text: text, images: images, numPages: numPages };
    } finally {
      try { doc.destroy(); } catch (e) { /* ignore */ }
    }
  }

  /* ---------------- 统一处理入口 ---------------- */
  function createItem(file) {
    var c = classify(file);
    return {
      id: uid(c.kind === 'image' ? 'img' : 'file'),
      kind: c.kind === 'image' ? 'image' : 'file',
      name: file.name || (c.kind === 'image' ? '粘贴的图片.png' : '未命名文件'),
      size: file.size || 0,
      ext: c.ext || '',
      docType: c.docType || '',
      status: 'processing',
      progress: 0,
      error: '',
      dataUrl: '',
      width: 0,
      height: 0,
      bytes: file.size || 0,
      text: '',
      images: [],
      chars: 0,
      truncated: false,
      pages: 0,
    };
  }

  /* 异步处理一个附件：过程中不断回调 onUpdate(item)，完成后 item.status = 'ready' | 'error' */
  async function processItem(item, file, onUpdate) {
    var tick = function (p, status) {
      item.progress = Math.max(0, Math.min(100, Math.round(p)));
      if (status) item.status = status;
      if (onUpdate) onUpdate(item);
    };
    try {
      if (item.kind === 'image') {
        tick(2);
        var img = await optimizeImage(file, function (p) { tick(4 + p * 88); });
        item.dataUrl = img.dataUrl;
        item.width = img.width;
        item.height = img.height;
        item.bytes = img.bytes;
        item.size = img.bytes;
        item.status = 'ready';
        item.progress = 100;
        if (onUpdate) onUpdate(item);
        return item;
      }
      tick(2);
      if (item.docType === 'text') {
        var raw = await file.text();
        var truncated = raw.length > MAX_DOC_CHARS;
        item.text = truncated ? raw.slice(0, MAX_DOC_CHARS) : raw;
        item.chars = raw.length;
        item.truncated = truncated;
        tick(100, 'ready');
        if (onUpdate) onUpdate(item);
        return item;
      }
      var ab = await file.arrayBuffer();
      tick(30);
      if (item.docType === 'docx') {
        var text = await extractDocx(ab);
        if (!text) throw new Error('DOCX 里没有读取到文字内容');
        var cut = text.length > MAX_DOC_CHARS;
        item.text = cut ? text.slice(0, MAX_DOC_CHARS) : text;
        item.chars = text.length;
        item.truncated = cut;
        item.pages = 0;
        tick(100, 'ready');
        if (onUpdate) onUpdate(item);
        return item;
      }
      // PDF
      tick(40);
      var res = await extractPdf(ab, function (p) { tick(40 + p * 50); });
      item.pages = res.numPages || 0;
      if (res.text) {
        item.text = res.text;
        item.chars = res.text.length;
        item.truncated = res.text.length >= MAX_DOC_CHARS;
        tick(100, 'ready');
      } else if (res.images && res.images.length) {
        // 扫描件：转成图片附件形式发送
        item.images = res.images;
        item.text = '';
        item.scan = true;
        tick(100, 'ready');
      } else {
        throw new Error('未能从 PDF 中提取到文字（可能是加密或纯图片 PDF）');
      }
      if (onUpdate) onUpdate(item);
      return item;
    } catch (err) {
      item.status = 'error';
      item.error = (err && err.message) ? err.message : '处理失败';
      if (onUpdate) onUpdate(item);
      return item;
    }
  }

  /* 把一条用户消息（文字 + 附件）转成发给 /v1/chat/completions 的 content 字段。
     纯文本场景返回 string（兼容性最好）；含图片时返回 OpenAI 多模态数组（image_url）。 */
  function buildApiContent(text, attachments) {
    var ready = (attachments || []).filter(function (a) { return a && a.status === 'ready'; });
    var images = [];
    var docs = [];
    ready.forEach(function (a) {
      if (a.kind === 'image' && a.dataUrl) images.push({ dataUrl: a.dataUrl });
      else if (a.kind === 'file') {
        if (a.text) docs.push(a);
        if (a.images && a.images.length) a.images.forEach(function (u) { images.push({ dataUrl: u }); });
      }
    });
    var full = String(text || '');
    docs.forEach(function (d) {
      var label = '【附件：' + d.name + (d.truncated ? '（内容较长，已截断）' : '') + '】';
      full += (full ? '\n\n' : '') + label + '\n' + d.text + '\n【附件结束】';
    });
    if (!images.length) return full;
    var parts = [];
    if (full.trim()) parts.push({ type: 'text', text: full });
    else parts.push({ type: 'text', text: '请查看我发送的图片内容。' });
    images.forEach(function (im) {
      parts.push({ type: 'image_url', image_url: { url: im.dataUrl } });
    });
    return parts;
  }

  window.PGMedia = {
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    MAX_FILE_BYTES: MAX_FILE_BYTES,
    MAX_DOC_CHARS: MAX_DOC_CHARS,
    extOf: extOf,
    baseName: baseName,
    fmtSize: fmtSize,
    uid: uid,
    classify: classify,
    validate: validate,
    createItem: createItem,
    processItem: processItem,
    buildApiContent: buildApiContent,
    readAsDataURL: readAsDataURL,
    extractDocx: extractDocx,
    extractPdf: extractPdf,
    langByExt: function (ext) { return LANG_BY_EXT[String(ext || '').toLowerCase()] || ''; },
    isDocExt: function (ext) { return DOC_EXT.indexOf(String(ext || '').toLowerCase()) >= 0; },
  };
})();