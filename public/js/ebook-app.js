/**
 * 电子书管理系统前端主模块
 * 沿用题库系统框架：课本导入（PDF 上传与封面解析）、页面截取（整页选取 / 缩略图选页 / 批量页码 / SVG 框选裁剪）、
 * 新书库管理（检索筛选 / 在线预览 / 合并导出 / 二次编辑）、合成导出（排序分页 / 方案存档 / 无损新 PDF 生成导出）。
 */
(function (global) {
  const { el, txt, iconMarkup } = global.SVGKit;

  const SUBJECTS = ['技术', '信息技术', '通用技术'];
  const GRADES = ['必修1', '必修2', '选择性必修1', '选择性必修2', '选择性必修3', '高一', '高二', '高三', '七年级', '八年级', '九年级', '其他'];

  let pdfjsLibCache = null;
  async function getPdfJs() {
    if (pdfjsLibCache) return pdfjsLibCache;
    const mod = await import('/vendor/pdfjs/pdf.min.mjs');
    mod.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
    pdfjsLibCache = mod;
    return mod;
  }

  function pdfDocParams(src) {
    const base = typeof src === 'string' ? { url: src } : { data: src };
    return {
      ...base,
      wasmUrl: '/vendor/pdfjs-wasm/',
      cMapUrl: '/vendor/pdfjs-cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs-fonts/',
      iccUrl: '/vendor/pdfjs-iccs/'
    };
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtSize(bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(String(ts).includes('T') ? ts : String(ts).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return String(ts).slice(0, 16);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
  }

  function uid() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  /** 解析页码范围字符串（如 "1-5, 8, 12-15"） */
  function parsePageRanges(input, maxPage) {
    const text = String(input || '')
      .replace(/[，、;；\s]+/g, ',')
      .replace(/[—–~至到]+/g, '-')
      .trim();
    if (!text) return [];
    const result = [];
    const tokens = text.split(',').filter(Boolean);
    for (const tok of tokens) {
      if (tok.includes('-')) {
        const parts = tok.split('-').map(x => parseInt(x.trim(), 10));
        if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
          const step = parts[0] <= parts[1] ? 1 : -1;
          for (let p = parts[0]; step > 0 ? p <= parts[1] : p >= parts[1]; p += step) {
            if (p >= 1 && p <= maxPage) result.push(p);
          }
        }
      } else {
        const p = parseInt(tok.trim(), 10);
        if (Number.isFinite(p) && p >= 1 && p <= maxPage) {
          result.push(p);
        }
      }
    }
    return result;
  }

  /** 将中文页眉文字绘制为高清晰透明 PNG DataURL 供后端 pdf-lib 无乱码嵌入 */
  function renderHeaderTextToPng(text) {
    const clean = String(text || '').trim();
    if (!clean) return '';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const fontSize = 28;
    const font = `600 ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.font = font;
    const metrics = ctx.measureText(clean);
    const w = Math.ceil(metrics.width) + 28;
    const h = 44;
    canvas.width = w;
    canvas.height = h;
    ctx.font = font;
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(clean, w / 2, h / 2);
    return canvas.toDataURL('image/png');
  }

  /** 用 PDF.js 渲染指定页（或裁剪区域）的缩略图 DataURL */
  async function renderPdfPageThumb(pdfDoc, pageNum, maxWidth = 170, crop = null) {
    try {
      const page = await pdfDoc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.max(0.25, Math.min(1.2, (crop ? maxWidth / Math.max(40, baseVp.width * crop.w) : maxWidth / Math.max(100, baseVp.width))));
      const vp = page.getViewport({ scale });
      const fullC = document.createElement('canvas');
      fullC.width = Math.max(1, Math.floor(vp.width));
      fullC.height = Math.max(1, Math.floor(vp.height));
      const ctx = fullC.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, fullC.width, fullC.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      if (!crop) {
        return fullC.toDataURL('image/jpeg', 0.78);
      }
      const sx = Math.max(0, Math.round(crop.x * fullC.width));
      const sy = Math.max(0, Math.round(crop.y * fullC.height));
      const sw = Math.max(1, Math.min(fullC.width - sx, Math.round(crop.w * fullC.width)));
      const sh = Math.max(1, Math.min(fullC.height - sy, Math.round(crop.h * fullC.height)));
      const outC = document.createElement('canvas');
      outC.width = sw;
      outC.height = sh;
      const octx = outC.getContext('2d');
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, sw, sh);
      octx.drawImage(fullC, sx, sy, sw, sh, 0, 0, sw, sh);
      return outC.toDataURL('image/jpeg', 0.8);
    } catch (_) {
      return '';
    }
  }

  const DEFAULT_EXPORT_OPTS = {
    fileName: '电子课本截取汇编',
    subject: '技术',
    pageSize: 'original', // 'original' | 'a4' | 'b5' | 'a5'
    marginMm: 10,
    showPageNumber: true,
    headerText: ''
  };

  const eb = {
    tab: 'import', // 'import' | 'extract' | 'library' | 'export'
    books: [],
    generated: [],
    presets: [],
    stats: null,
    // 当前待合成页面队列（持久化至 SQLite）
    queue: [],
    activePresetId: null,
    exportOpts: { ...DEFAULT_EXPORT_OPTS },
    exportCheckedUids: [],
    exportPage: 1,
    exportPageSize: 10,
    // 课本导入列表筛选
    bookFilterQ: '',
    bookFilterSubj: '全部',
    // 页面截取工作台状态
    extractBookId: null,
    extractPage: 1,
    extractTotalPages: 1,
    extractZoom: 1.0,
    extractMode: 'full', // 'full' | 'crop' | 'grid'
    extractRotate: 0,
    extractGridPage: 1,
    extractPdfDoc: null,
    extractPdfDocBookId: null,
    extractCanvasW: 0,
    extractCanvasH: 0,
    // 新书库筛选与批量勾选
    libFilters: { q: '', subject: '全部', book_id: '全部' },
    libPage: 1,
    libPageSize: 6,
    libCheckedIds: [],
    // 百度网盘同步状态
    syncConfig: null,
    syncDetectedDirs: [],
    syncLastLog: ''
  };

  let hostContainer = null;
  let toastFn = (m) => console.log(m);
  let queueSaveTimer = null;
  const pdfDocCache = new Map();

  async function api(url, opts = {}) {
    const isForm = opts.body instanceof FormData;
    const headers = isForm ? {} : { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  async function downloadPostBlob(url, bodyObj, fallbackName) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj)
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `导出失败 (${res.status})`);
    }
    const blob = await res.blob();
    const a = document.createElement('a');
    const objUrl = URL.createObjectURL(blob);
    a.href = objUrl;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
  }

  function saveQueueToDb(immediate = true) {
    const doSave = () => {
      api('/api/ebooks/queue', {
        method: 'PUT',
        body: JSON.stringify({
          items: eb.queue,
          exportOpts: eb.exportOpts,
          activePresetId: eb.activePresetId
        })
      }).catch(() => {});
    };
    clearTimeout(queueSaveTimer);
    if (immediate) doSave();
    else queueSaveTimer = setTimeout(doSave, 350);
  }

  function invalidateBookPdfCache(bookId) {
    const existing = pdfDocCache.get(bookId);
    if (existing) {
      try { existing.doc.destroy(); } catch (_) {}
      pdfDocCache.delete(bookId);
    }
  }

  async function loadBookPdfDoc(bookId) {
    const book = eb.books.find(b => b.id === Number(bookId));
    const versionKey = book ? `${book.file_path || ''}|${book.updated_at || ''}` : '';
    const cached = pdfDocCache.get(bookId);
    if (cached && cached.versionKey === versionKey) return cached.doc;
    if (cached) {
      try { cached.doc.destroy(); } catch (_) {}
      pdfDocCache.delete(bookId);
    }
    const pdfjs = await getPdfJs();
    const url = `/api/ebooks/books/${bookId}/file?v=${encodeURIComponent(versionKey)}`;
    const doc = await pdfjs.getDocument(pdfDocParams(url)).promise;
    pdfDocCache.set(bookId, { doc, versionKey });
    return doc;
  }

  async function refreshGenerated() {
    const qs = new URLSearchParams();
    if (eb.libFilters.q) qs.set('q', eb.libFilters.q);
    if (eb.libFilters.subject !== '全部') qs.set('subject', eb.libFilters.subject);
    if (eb.libFilters.book_id !== '全部') qs.set('book_id', eb.libFilters.book_id);
    const res = await api(`/api/ebooks/generated?${qs.toString()}`);
    eb.generated = res.items || [];
  }

  async function refreshPresets() {
    const res = await api('/api/ebooks/presets');
    eb.presets = res.presets || [];
    if (eb.activePresetId && !eb.presets.some(p => p.id === eb.activePresetId)) {
      eb.activePresetId = null;
    }
  }

  async function refreshCoreData() {
    const [bRes, gRes, pRes, qRes, sRes, syncRes] = await Promise.all([
      api('/api/ebooks/books'),
      api('/api/ebooks/generated'),
      api('/api/ebooks/presets'),
      api('/api/ebooks/queue'),
      api('/api/ebooks/stats'),
      api('/api/ebooks/sync/config').catch(() => ({ config: null, detectedDirs: [] }))
    ]);
    eb.books = bRes.books || [];
    eb.generated = gRes.items || [];
    eb.presets = pRes.presets || [];
    eb.stats = sRes || null;
    eb.syncConfig = syncRes.config || null;
    eb.syncDetectedDirs = syncRes.detectedDirs || [];
    if (Array.isArray(qRes.items)) eb.queue = qRes.items;
    if (qRes.exportOpts && typeof qRes.exportOpts === 'object') {
      eb.exportOpts = { ...DEFAULT_EXPORT_OPTS, ...eb.exportOpts, ...qRes.exportOpts };
    }
    eb.activePresetId = qRes.activePresetId && eb.presets.some(p => p.id === Number(qRes.activePresetId))
      ? Number(qRes.activePresetId)
      : null;

    if (!eb.extractBookId && eb.books.length > 0) {
      eb.extractBookId = eb.books[0].id;
    } else if (eb.extractBookId && !eb.books.some(b => b.id === eb.extractBookId)) {
      eb.extractBookId = eb.books.length ? eb.books[0].id : null;
    }
  }

  // ==================== 主框架外壳 ====================
  function renderShell() {
    if (!hostContainer) return;
    const tabs = [
      { id: 'import', label: '课本导入', icon: 'upload', badge: eb.books.length },
      { id: 'extract', label: '页面截取', icon: 'scissors', badge: eb.queue.length || '' },
      { id: 'library', label: '新书库', icon: 'book', badge: eb.generated.length },
      { id: 'export', label: '合成导出', icon: 'export', badge: eb.queue.length },
      { id: 'sync', label: '网盘同步', icon: 'cloud', badge: '' }
    ];

    hostContainer.innerHTML = `
      <div class="eb-shell">
        <div class="eb-header-bar">
          <div class="eb-subtabs">
            ${tabs.map(t => `
              <button class="eb-subtab ${eb.tab === t.id ? 'active' : ''}" data-eb-tab="${t.id}">
                ${iconMarkup(t.icon)}
                <span>${t.label}</span>
                ${t.badge !== '' ? `<span class="eb-badge-count">${t.badge}</span>` : ''}
              </button>
            `).join('')}
          </div>
          <div class="eb-header-stats">
            <span class="badge badge-neutral">原课本 ${eb.books.length} 册</span>
            <span class="badge badge-eb">已生成 PDF ${eb.generated.length} 份</span>
            <span class="badge badge-it">待合成 ${eb.queue.length} 页</span>
          </div>
        </div>
        <div id="eb-tab-content"></div>
      </div>
    `;

    hostContainer.querySelectorAll('[data-eb-tab]').forEach(btn => {
      btn.addEventListener('click', async () => {
        eb.tab = btn.dataset.ebTab;
        window.history.replaceState({}, '', `/books/${eb.tab}`);
        if (eb.tab === 'library') await refreshGenerated();
        renderShell();
      });
    });

    const content = document.getElementById('eb-tab-content');
    if (eb.tab === 'import') renderImportView(content);
    else if (eb.tab === 'extract') renderExtractView(content);
    else if (eb.tab === 'library') renderLibraryView(content);
    else if (eb.tab === 'export') renderExportView(content);
    else if (eb.tab === 'sync') renderSyncView(content);
  }

  // ==================== 1. 课本导入视图 ====================
  function renderImportView(elRoot) {
    let pendingFile = null;
    let detectedPages = 1;
    let detectedCover = '';

    const filteredBooks = eb.books.filter(b => {
      if (eb.bookFilterSubj !== '全部' && b.subject !== eb.bookFilterSubj) return false;
      if (eb.bookFilterQ) {
        const kw = eb.bookFilterQ.toLowerCase();
        const hay = `${b.title} ${b.subject} ${b.grade} ${b.publisher} ${b.notes}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    elRoot.innerHTML = `
      <div class="eb-import-grid">
        <div class="eb-card">
          <h3 style="font-size:16px;font-weight:800;margin-bottom:12px;">导入 PDF 电子课本</h3>
          <div class="eb-dropzone" id="eb-dropzone">
            <input type="file" id="eb-file-input" accept=".pdf,application/pdf" style="display:none;" />
            <div id="eb-drop-preview" style="display:none;margin-bottom:10px;">
              <img id="eb-cover-preview-img" style="max-height:140px;border-radius:8px;border:1px solid var(--border-subtle);box-shadow:var(--shadow-sm);" alt="封面预览" />
            </div>
            <div style="font-size:15px;font-weight:800;color:var(--eb-primary);margin-bottom:6px;">
              点击选择或拖拽 PDF 电子课本至此
            </div>
            <div id="eb-file-hint" style="font-size:12.5px;color:var(--text-muted);">
              支持 .pdf 格式电子教材（支持超大高清全彩版，最大 2GB），自动识别页数与封面缩略图，存储于本地 data/books/
            </div>
          </div>

          <div class="eb-form-grid">
            <div class="eb-field full">
              <label>电子课本名称 *</label>
              <input id="eb-b-title" type="text" placeholder="例如：普通高中信息技术 必修1 数据与计算" />
            </div>
            <div class="eb-field">
              <label>学科分类 *</label>
              <select id="eb-b-subject">
                ${SUBJECTS.map(s => `<option value="${s}">${s}</option>`).join('')}
              </select>
            </div>
            <div class="eb-field">
              <label>册别 / 年级</label>
              <select id="eb-b-grade">
                ${GRADES.map(g => `<option value="${g}">${g}</option>`).join('')}
              </select>
            </div>
            <div class="eb-field">
              <label>版本 / 出版社</label>
              <input id="eb-b-pub" type="text" placeholder="如：浙教版 / 人教版" />
            </div>
            <div class="eb-field">
              <label>年份</label>
              <input id="eb-b-year" type="number" value="${new Date().getFullYear()}" />
            </div>
            <div class="eb-field">
              <label>总页数（自动解析）</label>
              <input id="eb-b-pages" type="number" min="1" value="1" />
            </div>
            <div class="eb-field">
              <label>备注</label>
              <input id="eb-b-notes" type="text" placeholder="可选，如教材版次说明" />
            </div>
          </div>

          <button class="btn btn-eb" id="eb-upload-btn" style="width:100%;justify-content:center;padding:11px;">
            ${iconMarkup('upload', '#fff')} 上传并保存到电子书库
          </button>
        </div>

        <div class="eb-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
            <h3 style="font-size:16px;font-weight:800;">已导入电子课本（${filteredBooks.length} / ${eb.books.length} 册）</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <input id="eb-book-q" type="text" value="${esc(eb.bookFilterQ)}" placeholder="搜索书名 / 版本..." style="padding:6px 10px;border-radius:9px;border:1px solid var(--border-strong);font-size:12.5px;width:170px;" />
              <select id="eb-book-subj" style="padding:6px 10px;border-radius:9px;border:1px solid var(--border-strong);font-size:12.5px;">
                <option value="全部">全部学科</option>
                ${SUBJECTS.map(s => `<option value="${s}" ${eb.bookFilterSubj === s ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </div>
          </div>

          ${filteredBooks.length === 0 ? `
            <div style="padding:48px 16px;text-align:center;color:#94a3b8;border:1px dashed var(--border-strong);border-radius:14px;">
              ${eb.books.length === 0
                ? '暂无已导入的 PDF 电子课本，请先在左侧选择或拖拽 PDF 文件上传。'
                : '没有符合筛选条件的电子课本。'}
            </div>
          ` : filteredBooks.map(b => `
            <div class="eb-book-item">
              <div class="eb-book-left">
                ${b.cover_data
                  ? `<img class="eb-book-cover" src="${b.cover_data}" alt="封面" data-preview-book="${b.id}" style="cursor:pointer;" title="点击预览整本 PDF" />`
                  : `<div class="eb-book-cover-placeholder" data-preview-book="${b.id}" style="cursor:pointer;"><span>PDF</span><span style="font-size:10px;margin-top:3px;">${b.page_count}页</span></div>`}
                <div style="min-width:0;flex:1;">
                  <div style="font-size:15px;font-weight:800;color:var(--text-primary);word-break:break-all;">
                    ${esc(b.title)}
                  </div>
                  <div class="eb-book-meta">
                    <span class="badge ${b.subject === '通用技术' ? 'badge-gt' : 'badge-it'}">${esc(b.subject)}</span>
                    ${b.grade ? `<span class="badge badge-neutral">${esc(b.grade)}</span>` : ''}
                    ${b.publisher ? `<span class="badge badge-neutral">${esc(b.publisher)}</span>` : ''}
                    <span class="badge badge-eb">共 ${b.page_count} 页</span>
                    <span>${fmtSize(b.file_size)}</span>
                    <span>${esc(fmtTime(b.created_at))}</span>
                  </div>
                  ${b.notes ? `<div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">${esc(b.notes)}</div>` : ''}
                </div>
              </div>
              <div class="eb-book-actions">
                <button class="btn btn-primary-it" data-edit-pages="${b.id}" style="padding:6px 12px;font-size:12.5px;" title="可视化浏览并删除该电子课本中的部分页面">
                  ✎ 编辑课本
                </button>
                <button class="btn btn-eb" data-go-extract="${b.id}" style="padding:6px 12px;font-size:12.5px;">
                  ${iconMarkup('scissors', '#fff')} 截取页面
                </button>
                <button class="btn" data-preview-book="${b.id}" style="padding:6px 10px;font-size:12px;">预览</button>
                <button class="btn" data-enhance-book="${b.id}" style="padding:6px 10px;font-size:12px;" title="一键高清增强或大模型识图转矢量写回 PDF">✨ 提高清晰度</button>
                <button class="btn" data-edit-book="${b.id}" style="padding:6px 10px;font-size:12px;">改信息</button>
                <a class="btn" href="/api/ebooks/books/${b.id}/file?download=1" style="padding:6px 10px;font-size:12px;">下载</a>
                <button class="btn btn-danger-soft" data-del-book="${b.id}" style="padding:6px 10px;font-size:12px;">删除</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    const dropzone = document.getElementById('eb-dropzone');
    const fileInput = document.getElementById('eb-file-input');
    const hintEl = document.getElementById('eb-file-hint');
    const titleEl = document.getElementById('eb-b-title');
    const pagesEl = document.getElementById('eb-b-pages');
    const dropPrev = document.getElementById('eb-drop-preview');
    const coverImg = document.getElementById('eb-cover-preview-img');

    async function handlePickedFile(file) {
      if (!file) return;
      if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
        toastFn('请选择 PDF 格式（.pdf）的电子课本文件');
        return;
      }
      pendingFile = file;
      detectedPages = 1;
      detectedCover = '';
      if (!titleEl.value.trim()) {
        titleEl.value = file.name.replace(/\.pdf$/i, '');
      }
      hintEl.textContent = `已选：${file.name}（${fmtSize(file.size)}），正在解析 PDF 页数与封面...`;

      try {
        const buf = await file.arrayBuffer();
        const pdfjs = await getPdfJs();
        const doc = await pdfjs.getDocument(pdfDocParams(new Uint8Array(buf))).promise;
        detectedPages = doc.numPages || 1;
        pagesEl.value = detectedPages;
        detectedCover = await renderPdfPageThumb(doc, 1, 200);
        if (detectedCover) {
          coverImg.src = detectedCover;
          dropPrev.style.display = 'block';
        }
        hintEl.textContent = `已解析：${file.name} · 共 ${detectedPages} 页 · ${fmtSize(file.size)}`;
        doc.destroy();
      } catch (_) {
        hintEl.textContent = `已选：${file.name}（${fmtSize(file.size)}），上传时后端将自动读取准确页数`;
      }
    }

    dropzone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => handlePickedFile(e.target.files?.[0]));
    dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragging'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragging');
      handlePickedFile(e.dataTransfer.files?.[0]);
    });

    const uploadBtn = document.getElementById('eb-upload-btn');
    uploadBtn.addEventListener('click', async () => {
      if (!pendingFile) {
        toastFn('请先选择要导入的 PDF 电子课本文件');
        return;
      }
      const fd = new FormData();
      fd.append('file', pendingFile);
      fd.append('title', titleEl.value.trim() || pendingFile.name.replace(/\.pdf$/i, ''));
      fd.append('subject', document.getElementById('eb-b-subject').value);
      fd.append('grade', document.getElementById('eb-b-grade').value);
      fd.append('publisher', document.getElementById('eb-b-pub').value.trim());
      fd.append('year', document.getElementById('eb-b-year').value || new Date().getFullYear());
      fd.append('page_count', pagesEl.value || detectedPages || 1);
      fd.append('notes', document.getElementById('eb-b-notes').value.trim());
      if (detectedCover) fd.append('cover_data', detectedCover);

      uploadBtn.disabled = true;
      uploadBtn.innerHTML = `<span class="eb-spinner"></span> 正在上传导入...`;
      try {
        const { book } = await api('/api/ebooks/books', { method: 'POST', body: fd });
        eb.extractBookId = book.id;
        eb.extractPage = 1;
        await refreshCoreData();
        toastFn(`✓ 已成功导入《${book.title}》（共 ${book.page_count} 页）`);
        renderShell();
      } catch (err) {
        toastFn(err.message || '导入失败');
        uploadBtn.disabled = false;
        uploadBtn.innerHTML = `${iconMarkup('upload', '#fff')} 上传并保存到电子书库`;
      }
    });

    // 右侧列表搜索与筛选
    const qInput = document.getElementById('eb-book-q');
    qInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        eb.bookFilterQ = qInput.value.trim();
        renderShell();
      }
    });
    qInput.addEventListener('blur', () => {
      if (qInput.value.trim() !== eb.bookFilterQ) {
        eb.bookFilterQ = qInput.value.trim();
        renderShell();
      }
    });
    document.getElementById('eb-book-subj').addEventListener('change', (e) => {
      eb.bookFilterSubj = e.target.value;
      renderShell();
    });

    elRoot.querySelectorAll('[data-edit-pages]').forEach(btn => {
      btn.addEventListener('click', () => {
        const book = eb.books.find(b => b.id === Number(btn.dataset.editPages));
        if (book) openEditBookPagesModal(book);
      });
    });

    elRoot.querySelectorAll('[data-go-extract]').forEach(btn => {
      btn.addEventListener('click', () => {
        eb.extractBookId = Number(btn.dataset.goExtract);
        eb.extractPage = 1;
        eb.extractGridPage = 1;
        eb.tab = 'extract';
        window.history.replaceState({}, '', '/books/extract');
        renderShell();
      });
    });

    elRoot.querySelectorAll('[data-preview-book]').forEach(elNode => {
      elNode.addEventListener('click', () => {
        const book = eb.books.find(b => b.id === Number(elNode.dataset.previewBook));
        if (book) {
          const ver = encodeURIComponent(book.file_path || book.updated_at || '');
          openPdfPreviewModal(
            `/api/ebooks/books/${book.id}/file?v=${ver}`,
            book.title,
            `/api/ebooks/books/${book.id}/file?download=1&v=${ver}`,
            { kind: 'book', item: book }
          );
        }
      });
    });

    elRoot.querySelectorAll('[data-enhance-book]').forEach(btn => {
      btn.addEventListener('click', () => {
        const book = eb.books.find(b => b.id === Number(btn.dataset.enhanceBook));
        if (book) openPdfEnhanceModal({ kind: 'book', item: book }, 1);
      });
    });

    elRoot.querySelectorAll('[data-edit-book]').forEach(btn => {
      btn.addEventListener('click', () => {
        const book = eb.books.find(b => b.id === Number(btn.dataset.editBook));
        if (book) openEditBookModal(book);
      });
    });

    elRoot.querySelectorAll('[data-del-book]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.delBook);
        const book = eb.books.find(b => b.id === id);
        if (!book) return;
        if (!confirm(`确认删除电子课本《${book.title}》及其本地 PDF 文件？（已生成存入「新书库」的新 PDF 不会受影响）`)) return;
        try {
          await api(`/api/ebooks/books/${id}`, { method: 'DELETE' });
          invalidateBookPdfCache(id);
          await refreshCoreData();
          toastFn(`已删除《${book.title}》`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      });
    });
  }

  // ==================== 2. 页面截取工作台 ====================
  async function renderExtractView(elRoot) {
    if (!eb.books.length) {
      elRoot.innerHTML = `
        <div class="eb-card" style="text-align:center;padding:56px 24px;">
          <div style="font-size:17px;font-weight:800;margin-bottom:8px;">尚未导入任何 PDF 电子课本</div>
          <div style="font-size:13.5px;color:var(--text-muted);margin-bottom:18px;">
            请先前往「课本导入」上传你的 PDF 电子教材，即可开始整页选取、缩略图批量选页或框选裁剪。
          </div>
          <button class="btn btn-eb" id="eb-empty-go-import">前往课本导入 →</button>
        </div>
      `;
      document.getElementById('eb-empty-go-import').addEventListener('click', () => {
        eb.tab = 'import';
        window.history.replaceState({}, '', '/books/import');
        renderShell();
      });
      return;
    }

    const activeBook = eb.books.find(b => b.id === eb.extractBookId) || eb.books[0];
    eb.extractBookId = activeBook.id;
    eb.extractTotalPages = Math.max(1, activeBook.page_count || 1);
    eb.extractPage = Math.max(1, Math.min(eb.extractTotalPages, eb.extractPage || 1));

    const currentPageInQueue = eb.queue.some(q => q.bookId === activeBook.id && q.page === eb.extractPage && q.mode === 'full');
    const suggestedNewTitle = `《${activeBook.title}》截取_${new Date().toISOString().slice(5, 10)}`;

    elRoot.innerHTML = `
      <div class="eb-cut-layout">
        <div>
          <div class="eb-cut-toolbar">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <select id="eb-cut-book-sel" style="background:#1e293b;color:#fff;border:1px solid #475569;border-radius:8px;padding:6px 10px;font-size:13px;max-width:260px;">
                ${eb.books.map(b => `<option value="${b.id}" ${b.id === activeBook.id ? 'selected' : ''}>${esc(b.title)}（${b.page_count}页）</option>`).join('')}
              </select>
              <button class="btn btn-ghost-dark ${eb.extractMode === 'full' ? 'active' : ''}" id="eb-mode-full" style="padding:5px 11px;font-size:12px;">📄 整页浏览</button>
              <button class="btn btn-ghost-dark ${eb.extractMode === 'crop' ? 'active' : ''}" id="eb-mode-crop" style="padding:5px 11px;font-size:12px;">✂️ 框选裁剪</button>
              <button class="btn btn-ghost-dark ${eb.extractMode === 'grid' ? 'active' : ''}" id="eb-mode-grid" style="padding:5px 11px;font-size:12px;">▦ 缩略图选页</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${eb.extractMode !== 'grid' ? `
                <button class="btn btn-ghost-dark" id="eb-zoom-out" style="padding:5px 9px;font-size:12px;">－</button>
                <span style="font-family:var(--font-mono);font-size:12px;min-width:42px;text-align:center;">${Math.round(eb.extractZoom * 100)}%</span>
                <button class="btn btn-ghost-dark" id="eb-zoom-in" style="padding:5px 9px;font-size:12px;">＋</button>
                <button class="btn btn-ghost-dark" id="eb-prev-pg" style="padding:5px 10px;font-size:12px;">上一页</button>
                <span id="eb-pg-ind" style="font-family:var(--font-mono);font-size:12px;">${eb.extractPage} / ${eb.extractTotalPages}</span>
                <button class="btn btn-ghost-dark" id="eb-next-pg" style="padding:5px 10px;font-size:12px;">下一页</button>
              ` : `
                <span style="font-size:12px;color:#cbd5e1;">点击任意缩略图即可加入 / 移出待合成队列</span>
              `}
            </div>
          </div>

          <div class="eb-cut-viewport" id="eb-cut-viewport">
            ${eb.extractMode === 'grid'
              ? `<div id="eb-thumb-grid-wrap" style="width:100%;"><div style="color:#94a3b8;padding:40px;text-align:center;">正在渲染课本缩略图...</div></div>`
              : `<div class="eb-canvas-stage" id="eb-canvas-stage">
                  <div style="padding:120px 80px;color:#64748b;font-size:13.5px;">正在加载第 ${eb.extractPage} 页...</div>
                </div>`}
          </div>

          <div class="eb-cut-bottombar">
            ${eb.extractMode !== 'grid' ? `
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button class="btn btn-ghost-dark" id="eb-first-pg-b" style="padding:5px 9px;font-size:12px;">首页</button>
                <button class="btn btn-ghost-dark" id="eb-prev-pg-b" style="padding:5px 10px;font-size:12px;">◀ 上一页</button>
                <input id="eb-pg-jump" class="eb-page-jump-input" type="number" min="1" max="${eb.extractTotalPages}" value="${eb.extractPage}" />
                <span style="font-size:12px;color:#94a3b8;">/ ${eb.extractTotalPages} 页</span>
                <button class="btn btn-ghost-dark" id="eb-jump-btn" style="padding:5px 9px;font-size:12px;">跳转</button>
                <button class="btn btn-ghost-dark" id="eb-next-pg-b" style="padding:5px 10px;font-size:12px;">下一页 ▶</button>
                <button class="btn btn-ghost-dark" id="eb-last-pg-b" style="padding:5px 9px;font-size:12px;">末页</button>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                ${eb.extractMode === 'crop'
                  ? `<span style="font-size:12px;color:#fdba74;">提示：在页面上按住鼠标左键拖拽，松开即自动无损裁剪加入右侧队列</span>`
                  : `<button class="btn btn-eb" id="eb-add-cur-bar" style="padding:6px 14px;font-size:12.5px;">
                      ${currentPageInQueue ? '＋ 再次加入当前页' : `＋ 截取第 ${eb.extractPage} 页加入队列`}
                    </button>`}
              </div>
            ` : `
              <div id="eb-grid-pager-bar" style="display:flex;align-items:center;justify-content:space-between;width:100%;flex-wrap:wrap;gap:8px;"></div>
            `}
          </div>
        </div>

        <aside class="eb-card" style="padding:18px 20px;">
          <h3 style="font-size:15.5px;font-weight:800;margin-bottom:10px;">截取与快速合成</h3>

          <div style="background:var(--bg-surface-soft);border:1px solid var(--border-subtle);border-radius:12px;padding:12px;margin-bottom:12px;">
            <div style="font-size:12.5px;font-weight:800;color:var(--text-primary);margin-bottom:7px;">
              按页码范围批量截取（无损整页）
            </div>
            <div style="display:flex;gap:6px;margin-bottom:7px;">
              <input id="eb-range-input" type="text" placeholder="如：1-5, 8, 12-16" style="flex:1;min-width:0;padding:7px 10px;border-radius:9px;border:1.5px solid var(--border-subtle);font-size:12.5px;" />
              <button class="btn btn-eb" id="eb-range-add" style="padding:7px 12px;font-size:12px;flex-shrink:0;">批量加入</button>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <label style="font-size:12px;color:var(--text-muted);display:flex;align-items:center;gap:5px;">
                旋转角度：
                <select id="eb-cut-rot" style="padding:3px 6px;border-radius:6px;border:1px solid var(--border-strong);font-size:12px;">
                  ${[0, 90, 180, 270].map(deg => `<option value="${deg}" ${eb.extractRotate === deg ? 'selected' : ''}>${deg}°</option>`).join('')}
                </select>
              </label>
              <button class="btn" id="eb-add-cur-side" style="padding:5px 10px;font-size:12px;">＋ 加入当前第 ${eb.extractPage} 页</button>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            <strong style="font-size:13.5px;">待合成页面（${eb.queue.length} 页）</strong>
            ${eb.queue.length ? `<button class="btn btn-danger-soft" id="eb-clear-queue" style="padding:3px 9px;font-size:11.5px;">清空</button>` : ''}
          </div>

          <div class="eb-queue-list">
            ${eb.queue.length === 0 ? `
              <div style="padding:22px 12px;text-align:center;color:#94a3b8;font-size:12.5px;border:1px dashed #cbd5e1;border-radius:10px;">
                暂未截取页面。<br/>支持跨多本课本自由组合整页或框选区域。
              </div>
            ` : eb.queue.map((item, idx) => `
              <div class="eb-queue-chip">
                <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
                  ${item.thumb ? `<img class="eb-queue-thumb" src="${item.thumb}" alt="缩略图" />` : ''}
                  <div style="min-width:0;">
                    <div style="font-weight:800;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                      ${idx + 1}. ${esc(item.bookTitle || `课本#${item.bookId}`)}
                    </div>
                    <div style="color:var(--text-muted);font-size:11.5px;">
                      原第 ${item.page} 页 · ${item.mode === 'crop' ? '✂️ 框选裁剪' : '📄 整页无损'}${item.rotate ? ` · ↻${item.rotate}°` : ''}
                    </div>
                  </div>
                </div>
                <div style="display:flex;gap:3px;flex-shrink:0;">
                  <button class="btn" data-q-up="${idx}" ${idx === 0 ? 'disabled' : ''} style="padding:2px 6px;font-size:11px;">↑</button>
                  <button class="btn" data-q-dn="${idx}" ${idx === eb.queue.length - 1 ? 'disabled' : ''} style="padding:2px 6px;font-size:11px;">↓</button>
                  <button class="btn btn-danger-soft" data-q-rm="${idx}" style="padding:2px 6px;font-size:11px;">×</button>
                </div>
              </div>
            `).join('')}
          </div>

          <div class="eb-field" style="margin-bottom:10px;">
            <label>新 PDF 名称（快捷生成）</label>
            <input id="eb-quick-title" type="text" value="${esc(eb.exportOpts.fileName || suggestedNewTitle)}" placeholder="输入新 PDF 名称" />
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            <button class="btn btn-eb" id="eb-quick-save-lib" style="justify-content:center;" ${eb.queue.length === 0 ? 'disabled' : ''}>
              💾 生成新 PDF 并存入「新书库」
            </button>
            <button class="btn btn-primary-it" id="eb-quick-dl-pdf" style="justify-content:center;" ${eb.queue.length === 0 ? 'disabled' : ''}>
              ⬇ 直接合成并下载新 PDF
            </button>
            <button class="btn" id="eb-go-export-tab" style="justify-content:center;">
              前往「合成导出」精调版式与分页 →
            </button>
          </div>
        </aside>
      </div>
    `;

    // 工具栏事件绑定
    document.getElementById('eb-cut-book-sel').addEventListener('change', (e) => {
      eb.extractBookId = Number(e.target.value);
      eb.extractPage = 1;
      eb.extractGridPage = 1;
      renderShell();
    });
    document.getElementById('eb-mode-full').addEventListener('click', () => { eb.extractMode = 'full'; renderShell(); });
    document.getElementById('eb-mode-crop').addEventListener('click', () => { eb.extractMode = 'crop'; renderShell(); });
    document.getElementById('eb-mode-grid').addEventListener('click', () => { eb.extractMode = 'grid'; renderShell(); });
    document.getElementById('eb-cut-rot').addEventListener('change', (e) => { eb.extractRotate = Number(e.target.value) || 0; });

    const goToPage = (target) => {
      const next = Math.max(1, Math.min(eb.extractTotalPages, Math.floor(Number(target) || 1)));
      if (next !== eb.extractPage) {
        eb.extractPage = next;
        renderShell();
      }
    };

    if (eb.extractMode !== 'grid') {
      document.getElementById('eb-zoom-in').addEventListener('click', () => { eb.extractZoom = Math.min(2.2, +(eb.extractZoom + 0.15).toFixed(2)); renderShell(); });
      document.getElementById('eb-zoom-out').addEventListener('click', () => { eb.extractZoom = Math.max(0.5, +(eb.extractZoom - 0.15).toFixed(2)); renderShell(); });
      document.getElementById('eb-prev-pg').addEventListener('click', () => goToPage(eb.extractPage - 1));
      document.getElementById('eb-next-pg').addEventListener('click', () => goToPage(eb.extractPage + 1));
      document.getElementById('eb-first-pg-b').addEventListener('click', () => goToPage(1));
      document.getElementById('eb-prev-pg-b').addEventListener('click', () => goToPage(eb.extractPage - 1));
      document.getElementById('eb-next-pg-b').addEventListener('click', () => goToPage(eb.extractPage + 1));
      document.getElementById('eb-last-pg-b').addEventListener('click', () => goToPage(eb.extractTotalPages));
      const jumpIn = document.getElementById('eb-pg-jump');
      document.getElementById('eb-jump-btn').addEventListener('click', () => goToPage(jumpIn.value));
      jumpIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') goToPage(jumpIn.value); });
    }

    async function addFullPageToQueue(pageNum, silent = false) {
      let thumb = '';
      try {
        const doc = await loadBookPdfDoc(activeBook.id);
        thumb = await renderPdfPageThumb(doc, pageNum, 150);
      } catch (_) {}
      eb.queue.push({
        uid: uid(),
        bookId: activeBook.id,
        bookTitle: activeBook.title,
        page: pageNum,
        mode: 'full',
        crop: null,
        rotate: eb.extractRotate || 0,
        thumb
      });
      saveQueueToDb(true);
      if (!silent) {
        toastFn(`✓ 已将《${activeBook.title}》第 ${pageNum} 页加入待合成列表`);
        renderShell();
      }
    }

    const addCurBar = document.getElementById('eb-add-cur-bar');
    if (addCurBar) addCurBar.addEventListener('click', () => addFullPageToQueue(eb.extractPage));
    document.getElementById('eb-add-cur-side').addEventListener('click', () => addFullPageToQueue(eb.extractPage));

    // 批量页码范围添加
    const rangeBtn = document.getElementById('eb-range-add');
    const rangeInput = document.getElementById('eb-range-input');
    const doBatchAdd = async () => {
      const pages = parsePageRanges(rangeInput.value, eb.extractTotalPages);
      if (!pages.length) {
        toastFn(`请输入有效页码范围（1 ~ ${eb.extractTotalPages}），如 1-5, 8, 12-15`);
        return;
      }
      rangeBtn.disabled = true;
      rangeBtn.textContent = '添加中...';
      try {
        const doc = await loadBookPdfDoc(activeBook.id);
        // 仅对前 12 页生成缩略图以避免超大范围卡顿，其余保留轻量记录
        for (let i = 0; i < pages.length; i++) {
          const p = pages[i];
          const thumb = i < 12 ? await renderPdfPageThumb(doc, p, 120) : '';
          eb.queue.push({
            uid: uid(),
            bookId: activeBook.id,
            bookTitle: activeBook.title,
            page: p,
            mode: 'full',
            crop: null,
            rotate: eb.extractRotate || 0,
            thumb
          });
        }
        saveQueueToDb(true);
        toastFn(`✓ 已批量加入 ${pages.length} 页（共 ${eb.queue.length} 页待合成）`);
        renderShell();
      } catch (err) {
        toastFn(err.message || '批量添加失败');
        rangeBtn.disabled = false;
        rangeBtn.textContent = '批量加入';
      }
    };
    rangeBtn.addEventListener('click', doBatchAdd);
    rangeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doBatchAdd(); });

    // 队列操作
    const clearQBtn = document.getElementById('eb-clear-queue');
    if (clearQBtn) {
      clearQBtn.addEventListener('click', () => {
        eb.queue = [];
        saveQueueToDb(true);
        renderShell();
      });
    }
    elRoot.querySelectorAll('[data-q-up]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.qUp);
        if (i > 0) {
          [eb.queue[i - 1], eb.queue[i]] = [eb.queue[i], eb.queue[i - 1]];
          saveQueueToDb(true);
          renderShell();
        }
      });
    });
    elRoot.querySelectorAll('[data-q-dn]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.qDn);
        if (i < eb.queue.length - 1) {
          [eb.queue[i + 1], eb.queue[i]] = [eb.queue[i], eb.queue[i + 1]];
          saveQueueToDb(true);
          renderShell();
        }
      });
    });
    elRoot.querySelectorAll('[data-q-rm]').forEach(b => {
      b.addEventListener('click', () => {
        eb.queue.splice(Number(b.dataset.qRm), 1);
        saveQueueToDb(true);
        renderShell();
      });
    });

    // 快捷生成新 PDF 入库
    const quickSaveBtn = document.getElementById('eb-quick-save-lib');
    quickSaveBtn.addEventListener('click', async () => {
      const title = document.getElementById('eb-quick-title').value.trim() || suggestedNewTitle;
      eb.exportOpts.fileName = title;
      saveQueueToDb(true);
      quickSaveBtn.disabled = true;
      quickSaveBtn.innerHTML = `<span class="eb-spinner"></span> 正在无损合成新 PDF...`;
      try {
        const headerImageDataUrl = renderHeaderTextToPng(eb.exportOpts.headerText);
        const { item } = await api('/api/ebooks/generated', {
          method: 'POST',
          body: JSON.stringify({
            title,
            subject: activeBook.subject || eb.exportOpts.subject || '信息技术',
            grade: activeBook.grade || '',
            items: eb.queue,
            cover_data: eb.queue[0]?.thumb || '',
            export_opts: { ...eb.exportOpts, headerImageDataUrl }
          })
        });
        await refreshCoreData();
        toastFn(`✓ 已生成新 PDF《${item.title}》（${item.page_count} 页）并存入「新书库」`);
        eb.tab = 'library';
        window.history.replaceState({}, '', '/books/library');
        renderShell();
      } catch (err) {
        toastFn(err.message || '合成失败');
        quickSaveBtn.disabled = false;
        quickSaveBtn.textContent = '💾 生成新 PDF 并存入「新书库」';
      }
    });

    // 快捷直接下载新 PDF
    const quickDlBtn = document.getElementById('eb-quick-dl-pdf');
    quickDlBtn.addEventListener('click', async () => {
      const title = document.getElementById('eb-quick-title').value.trim() || suggestedNewTitle;
      eb.exportOpts.fileName = title;
      saveQueueToDb(true);
      quickDlBtn.disabled = true;
      quickDlBtn.innerHTML = `<span class="eb-spinner"></span> 正在合成下载...`;
      try {
        const headerImageDataUrl = renderHeaderTextToPng(eb.exportOpts.headerText);
        await downloadPostBlob('/api/ebooks/export/pdf', {
          fileName: title,
          items: eb.queue,
          export_opts: { ...eb.exportOpts, headerImageDataUrl }
        }, `${title.replace(/\.pdf$/i, '')}.pdf`);
        toastFn(`✓ 已导出《${title}.pdf》（共 ${eb.queue.length} 页）`);
      } catch (err) {
        toastFn(err.message || '导出失败');
      } finally {
        quickDlBtn.disabled = false;
        quickDlBtn.textContent = '⬇ 直接合成并下载新 PDF';
      }
    });

    document.getElementById('eb-go-export-tab').addEventListener('click', () => {
      eb.tab = 'export';
      window.history.replaceState({}, '', '/books/export');
      renderShell();
    });

    // 渲染画布或缩略图网格
    if (eb.extractMode === 'grid') {
      await mountThumbnailGrid(activeBook);
    } else {
      await mountExtractPageCanvas(activeBook);
    }
  }

  async function mountThumbnailGrid(book) {
    const wrap = document.getElementById('eb-thumb-grid-wrap');
    const pagerBar = document.getElementById('eb-grid-pager-bar');
    if (!wrap) return;
    try {
      const doc = await loadBookPdfDoc(book.id);
      const total = doc.numPages || book.page_count || 1;
      eb.extractTotalPages = total;
      const perGroup = 12;
      const totalGroups = Math.max(1, Math.ceil(total / perGroup));
      eb.extractGridPage = Math.max(1, Math.min(totalGroups, eb.extractGridPage || 1));
      const startP = (eb.extractGridPage - 1) * perGroup + 1;
      const endP = Math.min(total, startP + perGroup - 1);

      if (pagerBar) {
        pagerBar.innerHTML = `
          <div style="display:flex;align-items:center;gap:6px;">
            <button class="btn btn-ghost-dark" id="eb-grid-prev" ${eb.extractGridPage <= 1 ? 'disabled' : ''} style="padding:5px 10px;font-size:12px;">◀ 上一组</button>
            <span style="font-size:12.5px;color:#cbd5e1;">第 ${startP} ~ ${endP} 页（共 ${total} 页）</span>
            <button class="btn btn-ghost-dark" id="eb-grid-next" ${eb.extractGridPage >= totalGroups ? 'disabled' : ''} style="padding:5px 10px;font-size:12px;">下一组 ▶</button>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button class="btn btn-eb" id="eb-grid-add-group" style="padding:5px 12px;font-size:12px;">＋ 将本组 ${endP - startP + 1} 页全部加入队列</button>
          </div>
        `;
        document.getElementById('eb-grid-prev')?.addEventListener('click', () => { eb.extractGridPage--; renderShell(); });
        document.getElementById('eb-grid-next')?.addEventListener('click', () => { eb.extractGridPage++; renderShell(); });
        document.getElementById('eb-grid-add-group')?.addEventListener('click', async () => {
          for (let p = startP; p <= endP; p++) {
            const thumb = await renderPdfPageThumb(doc, p, 140);
            eb.queue.push({
              uid: uid(),
              bookId: book.id,
              bookTitle: book.title,
              page: p,
              mode: 'full',
              crop: null,
              rotate: eb.extractRotate || 0,
              thumb
            });
          }
          saveQueueToDb(true);
          toastFn(`✓ 已将第 ${startP}-${endP} 页加入待合成列表`);
          renderShell();
        });
      }

      wrap.innerHTML = `<div class="eb-thumb-strip" id="eb-thumb-strip"></div>`;
      const strip = document.getElementById('eb-thumb-strip');

      for (let p = startP; p <= endP; p++) {
        const inQ = eb.queue.some(q => q.bookId === book.id && q.page === p && q.mode === 'full');
        const tile = document.createElement('div');
        tile.className = `eb-thumb-tile ${inQ ? 'in-queue' : ''}`;
        tile.innerHTML = `
          <div style="height:132px;display:flex;align-items:center;justify-content:center;background:#fff;border-radius:6px;overflow:hidden;">
            <span style="font-size:11px;color:#94a3b8;">P${p}...</span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;">
            <strong>第 ${p} 页</strong>
            <span style="font-size:11px;color:${inQ ? '#fb923c' : '#94a3b8'};">${inQ ? '✓ 已选' : '点击选页'}</span>
          </div>
        `;
        strip.appendChild(tile);

        renderPdfPageThumb(doc, p, 160).then(url => {
          const box = tile.firstElementChild;
          if (box && url) {
            box.innerHTML = `<img src="${url}" alt="第${p}页" />`;
          }
          tile.dataset.thumbUrl = url;
        });

        tile.addEventListener('click', () => {
          const existIdx = eb.queue.findIndex(q => q.bookId === book.id && q.page === p && q.mode === 'full');
          if (existIdx >= 0) {
            eb.queue.splice(existIdx, 1);
            toastFn(`已从队列移出第 ${p} 页`);
          } else {
            eb.queue.push({
              uid: uid(),
              bookId: book.id,
              bookTitle: book.title,
              page: p,
              mode: 'full',
              crop: null,
              rotate: eb.extractRotate || 0,
              thumb: tile.dataset.thumbUrl || ''
            });
            toastFn(`✓ 已加入第 ${p} 页`);
          }
          saveQueueToDb(true);
          renderShell();
        });
      }
    } catch (err) {
      wrap.innerHTML = `<div style="color:#fca5a5;padding:30px;text-align:center;">加载 PDF 缩略图失败：${esc(err.message)}</div>`;
    }
  }

  async function mountExtractPageCanvas(book) {
    const stage = document.getElementById('eb-canvas-stage');
    if (!stage) return;
    try {
      const doc = await loadBookPdfDoc(book.id);
      eb.extractTotalPages = doc.numPages || book.page_count || 1;
      eb.extractPage = Math.max(1, Math.min(eb.extractTotalPages, eb.extractPage));
      const ind = document.getElementById('eb-pg-ind');
      if (ind) ind.textContent = `${eb.extractPage} / ${eb.extractTotalPages}`;

      const page = await doc.getPage(eb.extractPage);
      const baseVp = page.getViewport({ scale: 1 });
      const targetDisplayW = Math.round(760 * eb.extractZoom);
      const displayScale = targetDisplayW / Math.max(1, baseVp.width);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const renderVp = page.getViewport({ scale: displayScale * dpr });

      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(renderVp.width);
      canvas.height = Math.floor(renderVp.height);
      canvas.style.width = `${Math.floor(baseVp.width * displayScale)}px`;
      canvas.style.height = `${Math.floor(baseVp.height * displayScale)}px`;

      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: renderVp }).promise;

      const cssW = Math.floor(baseVp.width * displayScale);
      const cssH = Math.floor(baseVp.height * displayScale);
      eb.extractCanvasW = cssW;
      eb.extractCanvasH = cssH;

      stage.innerHTML = '';
      stage.appendChild(canvas);

      if (eb.extractMode === 'crop') {
        attachCropSvgOverlay(stage, canvas, cssW, cssH, book);
      }
    } catch (err) {
      stage.innerHTML = `<div style="padding:60px 30px;color:#ef4444;font-size:13.5px;">加载第 ${eb.extractPage} 页失败：${esc(err.message)}</div>`;
    }
  }

  function attachCropSvgOverlay(stage, canvas, cssW, cssH, book) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'eb-crop-svg');
    svg.setAttribute('viewBox', `0 0 ${cssW} ${cssH}`);
    stage.appendChild(svg);

    function drawExistingCrops() {
      svg.innerHTML = '';
      const samePageCrops = eb.queue.filter(q => q.bookId === book.id && q.page === eb.extractPage && q.mode === 'crop' && q.crop);
      samePageCrops.forEach((item, i) => {
        const rx = item.crop.x * cssW;
        const ry = item.crop.y * cssH;
        const rw = item.crop.w * cssW;
        const rh = item.crop.h * cssH;
        el('rect', {
          x: rx, y: ry, width: rw, height: rh,
          fill: 'rgba(16, 185, 129, 0.14)',
          stroke: '#10b981',
          'stroke-width': 2,
          'stroke-dasharray': '6 4'
        }, svg);
        el('rect', { x: rx, y: Math.max(0, ry - 20), width: 72, height: 20, rx: 4, fill: '#10b981' }, svg);
        txt(`裁剪 #${i + 1}`, {
          x: rx + 6, y: Math.max(14, ry - 6),
          fill: '#fff', 'font-size': 11, 'font-weight': 700
        }, svg);
      });
    }

    drawExistingCrops();

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let liveRect = null;
    let liveLabel = null;

    function getPt(evt) {
      const r = svg.getBoundingClientRect();
      const x = Math.max(0, Math.min(cssW, (evt.clientX - r.left) * (cssW / Math.max(1, r.width))));
      const y = Math.max(0, Math.min(cssH, (evt.clientY - r.top) * (cssH / Math.max(1, r.height))));
      return { x, y };
    }

    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      svg.setPointerCapture(e.pointerId);
      dragging = true;
      const p = getPt(e);
      startX = p.x;
      startY = p.y;
      liveRect = el('rect', {
        x: startX, y: startY, width: 0, height: 0,
        fill: 'rgba(234, 88, 12, 0.16)',
        stroke: '#ea580c',
        'stroke-width': 2.2,
        'stroke-dasharray': '6 3'
      }, svg);
      liveLabel = txt('', {
        x: startX + 4, y: Math.max(16, startY - 6),
        fill: '#ea580c', 'font-size': 12, 'font-weight': 800
      }, svg);
    });

    svg.addEventListener('pointermove', (e) => {
      if (!dragging || !liveRect) return;
      const p = getPt(e);
      const rx = Math.min(startX, p.x);
      const ry = Math.min(startY, p.y);
      const rw = Math.abs(p.x - startX);
      const rh = Math.abs(p.y - startY);
      liveRect.setAttribute('x', rx);
      liveRect.setAttribute('y', ry);
      liveRect.setAttribute('width', rw);
      liveRect.setAttribute('height', rh);
      if (liveLabel) {
        liveLabel.setAttribute('x', rx + 4);
        liveLabel.setAttribute('y', Math.max(16, ry - 6));
        liveLabel.textContent = `${Math.round(rw)} × ${Math.round(rh)}`;
      }
    });

    svg.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      const p = getPt(e);
      const rx = Math.min(startX, p.x);
      const ry = Math.min(startY, p.y);
      const rw = Math.abs(p.x - startX);
      const rh = Math.abs(p.y - startY);
      if (liveRect) liveRect.remove();
      if (liveLabel) liveLabel.remove();
      liveRect = null;
      liveLabel = null;

      if (rw < 14 || rh < 14) {
        toastFn('框选区域过小，请拖拽更大的范围');
        return;
      }

      const crop = {
        x: +(rx / cssW).toFixed(5),
        y: +(ry / cssH).toFixed(5),
        w: +(rw / cssW).toFixed(5),
        h: +(rh / cssH).toFixed(5)
      };

      // 从当前高清 canvas 截取一份缩略图用于队列展示
      const sx = Math.round(crop.x * canvas.width);
      const sy = Math.round(crop.y * canvas.height);
      const sw = Math.max(1, Math.round(crop.w * canvas.width));
      const sh = Math.max(1, Math.round(crop.h * canvas.height));
      const maxTw = 200;
      const ratio = Math.min(1, maxTw / sw);
      const tc = document.createElement('canvas');
      tc.width = Math.max(1, Math.round(sw * ratio));
      tc.height = Math.max(1, Math.round(sh * ratio));
      const tctx = tc.getContext('2d');
      tctx.fillStyle = '#ffffff';
      tctx.fillRect(0, 0, tc.width, tc.height);
      tctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, tc.width, tc.height);
      const thumb = tc.toDataURL('image/jpeg', 0.8);

      eb.queue.push({
        uid: uid(),
        bookId: book.id,
        bookTitle: book.title,
        page: eb.extractPage,
        mode: 'crop',
        crop,
        rotate: eb.extractRotate || 0,
        thumb
      });
      saveQueueToDb(true);
      toastFn(`✓ 已无损框选《${book.title}》第 ${eb.extractPage} 页局部区域加入队列`);
      renderShell();
    });
  }

  // ==================== 3. 新书库管理视图 ====================
  function renderLibraryView(elRoot) {
    const totalCount = eb.generated.length;
    const pageSize = eb.libPageSize || 6;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    eb.libPage = Math.max(1, Math.min(totalPages, eb.libPage || 1));
    const startIdx = (eb.libPage - 1) * pageSize;
    const pageItems = eb.generated.slice(startIdx, startIdx + pageSize);

    const validIds = new Set(eb.generated.map(x => x.id));
    eb.libCheckedIds = eb.libCheckedIds.filter(id => validIds.has(id));

    const buildPager = (pos) => {
      if (totalCount <= pageSize) return '';
      const nums = [];
      for (let p = 1; p <= totalPages; p++) {
        if (p === 1 || p === totalPages || Math.abs(p - eb.libPage) <= 2) nums.push(p);
        else if (nums[nums.length - 1] !== '...') nums.push('...');
      }
      return `
        <div class="eb-pager ${pos}">
          <span style="font-size:12.5px;color:var(--text-muted);">
            第 ${startIdx + 1} ~ ${startIdx + pageItems.length} 份 · 共 ${totalCount} 份新 PDF
          </span>
          <div class="eb-pager-btns">
            <button class="btn eb-pager-btn" data-lib-pg="${eb.libPage - 1}" ${eb.libPage <= 1 ? 'disabled' : ''}>上一页</button>
            ${nums.map(p => p === '...'
              ? `<span style="padding:0 4px;color:var(--text-muted);">...</span>`
              : `<button class="btn eb-pager-btn ${p === eb.libPage ? 'active' : ''}" data-lib-pg="${p}">${p}</button>`
            ).join('')}
            <button class="btn eb-pager-btn" data-lib-pg="${eb.libPage + 1}" ${eb.libPage >= totalPages ? 'disabled' : ''}>下一页</button>
          </div>
        </div>
      `;
    };

    elRoot.innerHTML = `
      <div class="eb-card" id="eb-lib-card">
        <div class="eb-filter-bar">
          <input id="eb-lib-q" type="text" value="${esc(eb.libFilters.q)}" placeholder="搜索新 PDF 名称 / 出处 / 备注..." style="flex:1;min-width:210px;" />
          <select id="eb-lib-subj">
            <option value="全部">全部学科</option>
            ${SUBJECTS.map(s => `<option value="${s}" ${eb.libFilters.subject === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
          <select id="eb-lib-book">
            <option value="全部">全部来源课本</option>
            ${eb.books.map(b => `<option value="${b.id}" ${String(eb.libFilters.book_id) === String(b.id) ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}
          </select>
          <button class="btn btn-eb" id="eb-lib-search">筛选</button>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span style="font-size:13.5px;font-weight:700;">共 <strong>${totalCount}</strong> 份已生成新 PDF</span>
            ${totalCount > 0 ? `<button class="btn" id="eb-lib-sel-all" style="padding:6px 12px;font-size:12.5px;">${eb.libCheckedIds.length === totalCount ? '取消全选' : '全选本列表'} (${eb.libCheckedIds.length})</button>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${eb.libCheckedIds.length > 0 ? `
              <button class="btn btn-eb" id="eb-lib-merge-dl" style="padding:6px 13px;font-size:12.5px;">📄 合并所选为总 PDF 下载 (${eb.libCheckedIds.length})</button>
              <button class="btn btn-primary-it" id="eb-lib-zip-dl" style="padding:6px 13px;font-size:12.5px;">📦 打包所选为 ZIP 下载 (${eb.libCheckedIds.length})</button>
            ` : ''}
            <button class="btn" id="eb-lib-go-extract" style="padding:6px 12px;font-size:12.5px;">＋ 去截取新 PDF</button>
          </div>
        </div>

        ${buildPager('top')}

        <div class="eb-lib-grid">
          ${pageItems.length === 0 ? `
            <div style="grid-column:1 / -1;padding:48px;text-align:center;color:#94a3b8;border:1px dashed var(--border-strong);border-radius:14px;">
              暂无已生成的新 PDF 文档。<br/>请在「页面截取」或「合成导出」中选取课本页面并生成新 PDF。
            </div>
          ` : pageItems.map(item => {
            const isSel = eb.libCheckedIds.includes(item.id);
            return `
              <article class="eb-gen-card ${isSel ? 'selected' : ''}">
                <div class="eb-gen-top">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:800;font-size:13.5px;">
                      <input type="checkbox" class="eb-lib-chk" data-gid="${item.id}" ${isSel ? 'checked' : ''} />
                      #${item.id}
                    </label>
                    <select class="badge eb-badge-select ${item.subject === '通用技术' ? 'badge-gt' : 'badge-it'}" data-quick-subj="${item.id}" title="点击快速修改分类">
                      ${(SUBJECTS.includes(item.subject) ? SUBJECTS : [item.subject, ...SUBJECTS]).map(s => `<option value="${esc(s)}" ${item.subject === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                    </select>
                    <span class="badge badge-eb">共 ${item.page_count} 页</span>
                    <span class="badge badge-neutral">${fmtSize(item.file_size)}</span>
                  </div>
                  <span style="font-size:11.5px;color:var(--text-muted);flex-shrink:0;">${esc(fmtTime(item.updated_at || item.created_at))}</span>
                </div>

                <div class="eb-gen-body">
                  ${item.cover_data
                    ? `<img class="eb-gen-cover" src="${item.cover_data}" alt="首页预览" data-prev-gen="${item.id}" title="点击在线预览 PDF" />`
                    : `<div class="eb-book-cover-placeholder" style="width:84px;height:114px;cursor:pointer;" data-prev-gen="${item.id}"><span>PDF</span><span>${item.page_count}页</span></div>`}
                  <div style="min-width:0;flex:1;">
                    <div style="font-size:15.5px;font-weight:800;color:var(--text-primary);margin-bottom:6px;word-break:break-all;">
                      ${esc(item.title)}
                    </div>
                    ${item.source_summary ? `<div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:6px;line-height:1.5;">出处：${esc(item.source_summary)}</div>` : ''}
                    ${item.notes ? `<div style="font-size:12px;color:var(--text-muted);background:var(--bg-surface-soft);padding:6px 9px;border-radius:8px;">备注：${esc(item.notes)}</div>` : ''}
                  </div>
                </div>

                <div class="eb-gen-actions">
                  <button class="btn btn-eb" data-prev-gen="${item.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('eye', '#fff')} 在线预览</button>
                  <a class="btn btn-primary-it" href="/api/ebooks/generated/${item.id}/file?download=1&v=${encodeURIComponent(item.file_path || '')}" style="padding:5px 11px;font-size:12px;">${iconMarkup('export', '#fff')} 导出 PDF</a>
                  <button class="btn" data-reload-gen="${item.id}" style="padding:5px 11px;font-size:12px;">♻️ 载入工作台再编辑</button>
                  <button class="btn" data-edit-gen="${item.id}" style="padding:5px 11px;font-size:12px;">✎ 编辑信息</button>
                  <button class="btn btn-danger-soft" data-del-gen="${item.id}" style="padding:5px 11px;font-size:12px;">删除</button>
                  <button class="btn btn-eb" data-erase-gen="${item.id}" style="padding:5px 11px;font-size:12px;" title="打开交互式画布，框选或涂抹擦除 PDF 页面中的图标、水印或多余文字">🧹 编辑擦除</button>
                  <button class="btn btn-primary-it" data-enhance-gen="${item.id}" style="padding:5px 11px;font-size:12px;" title="识别模糊扫描文字并转为高清矢量文字写回 PDF（支持整页/框选识别与校对）">✨ 提高清晰度</button>
                  <button class="btn" data-delpages-gen="${item.id}" style="padding:5px 11px;font-size:12px;" title="可视化浏览缩略图并批量删除该 PDF 中的部分页面">✂️ 删减页面</button>
                </div>
              </article>
            `;
          }).join('')}
        </div>

        ${buildPager('bottom')}
      </div>
    `;

    // 筛选事件
    const applyFilter = async () => {
      eb.libFilters.q = document.getElementById('eb-lib-q').value.trim();
      eb.libFilters.subject = document.getElementById('eb-lib-subj').value;
      eb.libFilters.book_id = document.getElementById('eb-lib-book').value;
      eb.libPage = 1;
      await refreshGenerated();
      renderShell();
    };
    document.getElementById('eb-lib-search').addEventListener('click', applyFilter);
    document.getElementById('eb-lib-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') applyFilter(); });
    document.getElementById('eb-lib-subj').addEventListener('change', applyFilter);
    document.getElementById('eb-lib-book').addEventListener('change', applyFilter);

    elRoot.querySelectorAll('[data-lib-pg]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = Number(btn.dataset.libPg);
        if (p >= 1 && p <= totalPages) {
          eb.libPage = p;
          renderShell();
        }
      });
    });

    elRoot.querySelectorAll('.eb-lib-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const id = Number(chk.dataset.gid);
        if (chk.checked) {
          if (!eb.libCheckedIds.includes(id)) eb.libCheckedIds.push(id);
        } else {
          eb.libCheckedIds = eb.libCheckedIds.filter(x => x !== id);
        }
        renderShell();
      });
    });

    document.getElementById('eb-lib-sel-all')?.addEventListener('click', () => {
      if (eb.libCheckedIds.length === totalCount) eb.libCheckedIds = [];
      else eb.libCheckedIds = eb.generated.map(x => x.id);
      renderShell();
    });

    document.getElementById('eb-lib-go-extract').addEventListener('click', () => {
      eb.tab = 'extract';
      window.history.replaceState({}, '', '/books/extract');
      renderShell();
    });

    document.getElementById('eb-lib-merge-dl')?.addEventListener('click', async () => {
      const name = prompt('请输入合并后总 PDF 的文件名：', `电子课本合集_${new Date().toISOString().slice(0, 10)}`);
      if (name === null) return;
      try {
        await downloadPostBlob('/api/ebooks/generated/batch-export', {
          ids: eb.libCheckedIds,
          format: 'merge',
          fileName: name.trim() || '电子课本合集'
        }, `${(name.trim() || '电子课本合集').replace(/\.pdf$/i, '')}.pdf`);
        toastFn(`✓ 已合并导出 ${eb.libCheckedIds.length} 份 PDF`);
      } catch (err) {
        toastFn(err.message);
      }
    });

    document.getElementById('eb-lib-zip-dl')?.addEventListener('click', async () => {
      const name = prompt('请输入 ZIP 压缩包文件名：', `电子课本打包_${new Date().toISOString().slice(0, 10)}`);
      if (name === null) return;
      try {
        await downloadPostBlob('/api/ebooks/generated/batch-export', {
          ids: eb.libCheckedIds,
          format: 'zip',
          fileName: name.trim() || '电子课本打包'
        }, `${(name.trim() || '电子课本打包').replace(/\.zip$/i, '')}.zip`);
        toastFn(`✓ 已打包导出 ${eb.libCheckedIds.length} 份 PDF`);
      } catch (err) {
        toastFn(err.message);
      }
    });

    elRoot.querySelectorAll('[data-quick-subj]').forEach(sel => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.quickSubj);
        try {
          await api(`/api/ebooks/generated/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ subject: sel.value })
          });
          await refreshGenerated();
          toastFn(`✓ 已修改分类为「${sel.value}」`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      });
    });

    elRoot.querySelectorAll('[data-prev-gen]').forEach(node => {
      node.addEventListener('click', () => {
        const item = eb.generated.find(x => x.id === Number(node.dataset.prevGen));
        if (item) {
          const ver = encodeURIComponent(item.file_path || item.updated_at || '');
          openPdfPreviewModal(
            `/api/ebooks/generated/${item.id}/file?v=${ver}`,
            item.title,
            `/api/ebooks/generated/${item.id}/file?download=1&v=${ver}`,
            { kind: 'generated', item }
          );
        }
      });
    });

    elRoot.querySelectorAll('[data-erase-gen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = eb.generated.find(x => x.id === Number(btn.dataset.eraseGen));
        if (item) openPdfEraseModal(item);
      });
    });

    elRoot.querySelectorAll('[data-enhance-gen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = eb.generated.find(x => x.id === Number(btn.dataset.enhanceGen));
        if (item) openPdfEnhanceModal({ kind: 'generated', item }, 1);
      });
    });

    elRoot.querySelectorAll('[data-delpages-gen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = eb.generated.find(x => x.id === Number(btn.dataset.delpagesGen));
        if (item) openEditBookPagesModal(item, 'generated');
      });
    });

    elRoot.querySelectorAll('[data-reload-gen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = eb.generated.find(x => x.id === Number(btn.dataset.reloadGen));
        if (!item) return;
        const srcItems = Array.isArray(item.source_items) ? item.source_items : [];
        if (!srcItems.length) {
          toastFn('该 PDF 没有记录原始页码明细');
          return;
        }
        eb.queue = srcItems.map(it => ({ ...it, uid: uid() }));
        eb.exportOpts = { ...DEFAULT_EXPORT_OPTS, ...(item.export_opts || {}), fileName: item.title, subject: item.subject || '信息技术' };
        eb.exportPage = 1;
        saveQueueToDb(true);
        eb.tab = 'export';
        window.history.replaceState({}, '', '/books/export');
        toastFn(`✓ 已将《${item.title}》的 ${eb.queue.length} 页载入「合成导出」工作台`);
        renderShell();
      });
    });

    elRoot.querySelectorAll('[data-edit-gen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = eb.generated.find(x => x.id === Number(btn.dataset.editGen));
        if (item) openEditGeneratedModal(item);
      });
    });

    elRoot.querySelectorAll('[data-del-gen]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.delGen);
        const item = eb.generated.find(x => x.id === id);
        if (!item) return;
        if (!confirm(`确认从新书库删除《${item.title}》及其 PDF 文件？`)) return;
        try {
          await api(`/api/ebooks/generated/${id}`, { method: 'DELETE' });
          eb.libCheckedIds = eb.libCheckedIds.filter(x => x !== id);
          await refreshCoreData();
          toastFn(`已删除《${item.title}》`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      });
    });
  }

  // ==================== 4. 合成导出视图 ====================
  function renderExportView(elRoot) {
    const o = eb.exportOpts;
    const activePreset = eb.activePresetId ? eb.presets.find(p => p.id === eb.activePresetId) || null : null;

    const validUids = new Set(eb.queue.map(it => it.uid));
    eb.exportCheckedUids = eb.exportCheckedUids.filter(u => validUids.has(u));
    const allChecked = eb.queue.length > 0 && eb.exportCheckedUids.length === eb.queue.length;

    const exPageSize = eb.exportPageSize || 10;
    const exTotal = eb.queue.length;
    const exTotalPages = Math.max(1, Math.ceil(exTotal / exPageSize));
    eb.exportPage = Math.max(1, Math.min(exTotalPages, eb.exportPage || 1));
    const exStartIdx = (eb.exportPage - 1) * exPageSize;
    const pageItems = eb.queue.slice(exStartIdx, exStartIdx + exPageSize);

    const buildExPager = (pos) => {
      if (exTotal === 0) return '';
      const nums = [];
      for (let p = 1; p <= exTotalPages; p++) {
        if (p === 1 || p === exTotalPages || Math.abs(p - eb.exportPage) <= 2) nums.push(p);
        else if (nums[nums.length - 1] !== '...') nums.push('...');
      }
      if (pos === 'inline') {
        return `
          <div class="eb-pager-btns" style="display:inline-flex;">
            <button type="button" class="btn eb-pager-btn" data-ex-pg="${eb.exportPage - 1}" ${eb.exportPage <= 1 ? 'disabled' : ''}>◀</button>
            ${nums.map(p => p === '...'
              ? `<span style="padding:0 3px;color:var(--text-muted);">...</span>`
              : `<button type="button" class="btn eb-pager-btn ${p === eb.exportPage ? 'active' : ''}" data-ex-pg="${p}">${p}</button>`
            ).join('')}
            <button type="button" class="btn eb-pager-btn" data-ex-pg="${eb.exportPage + 1}" ${eb.exportPage >= exTotalPages ? 'disabled' : ''}>▶</button>
            <span style="font-size:12px;color:var(--text-muted);margin-left:2px;">第 ${eb.exportPage}/${exTotalPages} 页</span>
          </div>
        `;
      }
      if (exTotalPages <= 1) return '';
      return `
        <div class="eb-pager bottom">
          <span style="font-size:12.5px;color:var(--text-muted);">当前显示第 ${exStartIdx + 1} ~ ${exStartIdx + pageItems.length} 页（共 ${exTotal} 页，每页 ${exPageSize} 项）</span>
          <div class="eb-pager-btns">
            <button type="button" class="btn eb-pager-btn" data-ex-pg="1" ${eb.exportPage <= 1 ? 'disabled' : ''}>首页</button>
            <button type="button" class="btn eb-pager-btn" data-ex-pg="${eb.exportPage - 1}" ${eb.exportPage <= 1 ? 'disabled' : ''}>上一页</button>
            ${nums.map(p => p === '...'
              ? `<span style="padding:0 3px;color:var(--text-muted);">...</span>`
              : `<button type="button" class="btn eb-pager-btn ${p === eb.exportPage ? 'active' : ''}" data-ex-pg="${p}">${p}</button>`
            ).join('')}
            <button type="button" class="btn eb-pager-btn" data-ex-pg="${eb.exportPage + 1}" ${eb.exportPage >= exTotalPages ? 'disabled' : ''}>下一页</button>
            <button type="button" class="btn eb-pager-btn" data-ex-pg="${exTotalPages}" ${eb.exportPage >= exTotalPages ? 'disabled' : ''}>末页</button>
          </div>
        </div>
      `;
    };

    elRoot.innerHTML = `
      <div class="eb-export-grid">
        <div class="eb-export-sidebar">
          <div class="eb-card">
            <h3 style="font-size:16px;font-weight:800;margin-bottom:10px;">新 PDF 合成与导出参数</h3>

            <div class="eb-set-status ${activePreset ? 'is-loaded' : ''}">
              <div style="font-size:12px;color:var(--text-secondary);">
                ${activePreset
                  ? `当前方案：<strong style="color:var(--eb-primary);">${esc(activePreset.name)}</strong>`
                  : `当前处于 <strong>未存档编辑态</strong>（刷新自动保留）`}
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                <button class="btn btn-eb" id="ex-save-preset" style="padding:5px 10px;font-size:12px;">
                  ${activePreset ? '💾 更新当前方案' : '💾 保存方案到数据库'}
                </button>
                ${activePreset ? `<button class="btn" id="ex-save-preset-as" style="padding:5px 10px;font-size:12px;">另存为新方案</button>` : ''}
                <button class="btn" id="ex-new-preset" style="padding:5px 10px;font-size:12px;">＋ 新建空方案</button>
              </div>
            </div>

            <div class="eb-field" style="margin-bottom:10px;">
              <label>新 PDF 文件名 / 书名 *</label>
              <input id="ex-file" type="text" value="${esc(o.fileName)}" placeholder="如：必修1_第二章算法与程序设计" />
            </div>

            <div class="eb-form-grid" style="margin-bottom:10px;">
              <div class="eb-field">
                <label>学科归属</label>
                <select id="ex-subject">
                  ${SUBJECTS.map(s => `<option value="${s}" ${o.subject === s ? 'selected' : ''}>${s}</option>`).join('')}
                </select>
              </div>
              <div class="eb-field">
                <label>页面尺寸模式</label>
                <select id="ex-size">
                  <option value="original" ${o.pageSize === 'original' ? 'selected' : ''}>保留原书尺寸（推荐）</option>
                  <option value="a4" ${o.pageSize === 'a4' ? 'selected' : ''}>统一适配 A4</option>
                  <option value="b5" ${o.pageSize === 'b5' ? 'selected' : ''}>统一适配 B5</option>
                  <option value="a5" ${o.pageSize === 'a5' ? 'selected' : ''}>统一适配 A5</option>
                </select>
              </div>
            </div>

            <div class="eb-form-grid" style="margin-bottom:10px;">
              <div class="eb-field">
                <label>统一版式留白 (mm)</label>
                <input id="ex-margin" type="number" min="0" max="30" value="${Number(o.marginMm) || 10}" />
              </div>
              <div class="eb-field">
                <label>可选页眉文字（支持中文）</label>
                <input id="ex-header" type="text" value="${esc(o.headerText || '')}" placeholder="留空不加页眉" />
              </div>
            </div>

            <label style="display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;margin-bottom:14px;">
              <input type="checkbox" id="ex-pagenum" ${o.showPageNumber ? 'checked' : ''} />
              在每页底部居中印制新页码（如 1 / N）
            </label>

            <div style="display:flex;flex-direction:column;gap:9px;">
              <button class="btn btn-eb" id="ex-do-download" style="justify-content:center;padding:10px;" ${exTotal === 0 ? 'disabled' : ''}>
                ${iconMarkup('export', '#fff')} 合成并直接下载新 PDF（${exTotal} 页）
              </button>
              <button class="btn btn-primary-it" id="ex-do-save-lib" style="justify-content:center;padding:10px;" ${exTotal === 0 ? 'disabled' : ''}>
                💾 生成新 PDF 并存入「新书库」
              </button>
            </div>
          </div>

          <div class="eb-card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <h3 style="font-size:15px;font-weight:800;">已保存合成方案（${eb.presets.length} 份）</h3>
              <span style="font-size:11.5px;color:var(--text-muted);">随时读取复现</span>
            </div>
            ${eb.presets.length === 0 ? `
              <div style="padding:18px 12px;text-align:center;color:#94a3b8;font-size:12.5px;border:1px dashed var(--border-subtle);border-radius:10px;">
                暂无已保存方案。<br/>选好课本页面后点击上方「保存方案到数据库」即可存档。
              </div>
            ` : `
              <div class="eb-saved-sets-list">
                ${eb.presets.map(p => {
                  const isCur = activePreset && activePreset.id === p.id;
                  return `
                    <div class="eb-saved-set-item ${isCur ? 'active' : ''}">
                      <div>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <strong style="font-size:13px;word-break:break-all;">${esc(p.name)}</strong>
                          ${isCur ? `<span class="badge" style="background:var(--eb-primary);color:#fff;font-size:10.5px;">当前</span>` : ''}
                        </div>
                        <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
                          共 ${p.pageCount} 页 · ${esc(fmtTime(p.updated_at || p.created_at))}
                        </div>
                      </div>
                      <div class="eb-saved-set-actions">
                        <button class="btn ${isCur ? '' : 'btn-eb'}" data-load-preset="${p.id}" style="padding:3px 9px;font-size:11.5px;">读取</button>
                        <button class="btn" data-copy-preset="${p.id}" style="padding:3px 9px;font-size:11.5px;">复制</button>
                        <button class="btn" data-rename-preset="${p.id}" style="padding:3px 8px;font-size:11.5px;">改名</button>
                        <button class="btn btn-danger-soft" data-del-preset="${p.id}" style="padding:3px 8px;font-size:11.5px;">删除</button>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          </div>
        </div>

        <div class="eb-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              ${exTotal > 0 ? `
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;font-weight:700;color:var(--text-secondary);">
                  <input type="checkbox" id="ex-chk-all" ${allChecked ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--eb-primary);" />
                  全选
                </label>
              ` : ''}
              <h3 style="font-size:16px;font-weight:800;">待合成页面清单（共 ${exTotal} 页，支持调整顺序与旋转）</h3>
              ${buildExPager('inline')}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-eb" id="ex-batch-append" style="padding:5px 12px;font-size:12px;">＋ 从课本追加页码</button>
              ${eb.exportCheckedUids.length > 0 ? `<button class="btn btn-danger-soft" id="ex-batch-rm" style="padding:5px 12px;font-size:12px;">批量移出 (${eb.exportCheckedUids.length})</button>` : ''}
              ${exTotal > 0 ? `<button class="btn btn-danger-soft" id="ex-clear" style="padding:5px 12px;font-size:12px;">清空列表</button>` : ''}
            </div>
          </div>

          ${exTotal === 0 ? `
            <div style="padding:56px 20px;text-align:center;color:#94a3b8;border:1px dashed var(--border-strong);border-radius:14px;">
              待合成列表为空。<br/>你可以点击上方「＋ 从课本追加页码」，或前往「页面截取」逐页/框选添加。
            </div>
          ` : pageItems.map((item, localIdx) => {
            const idx = exStartIdx + localIdx;
            const checked = eb.exportCheckedUids.includes(item.uid);
            return `
              <div class="eb-export-item">
                <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1;">
                  <input type="checkbox" class="ex-item-chk" data-uid="${esc(item.uid)}" ${checked ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--eb-primary);cursor:pointer;flex-shrink:0;" />
                  ${item.thumb
                    ? `<img src="${item.thumb}" alt="预览" style="width:46px;height:60px;object-fit:contain;background:#fff;border:1px solid var(--border-subtle);border-radius:6px;flex-shrink:0;" />`
                    : `<div style="width:46px;height:60px;background:#fff;border:1px solid var(--border-subtle);border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:11px;color:#94a3b8;flex-shrink:0;">P${item.page}</div>`}
                  <div style="min-width:0;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
                      <span class="badge badge-eb">新第 ${idx + 1} 页</span>
                      <span class="badge badge-it">原第 ${item.page} 页</span>
                      <span class="badge ${item.mode === 'crop' ? 'badge-gt' : 'badge-success'}">${item.mode === 'crop' ? '✂️ 框选无损裁剪' : '📄 整页无损提取'}</span>
                      ${item.rotate ? `<span class="badge badge-neutral">↻ 顺时针 ${item.rotate}°</span>` : ''}
                    </div>
                    <div style="font-size:13.5px;font-weight:700;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                      来源：《${esc(item.bookTitle || `课本 #${item.bookId}`)}》
                    </div>
                  </div>
                </div>
                <div style="display:flex;gap:5px;flex-shrink:0;">
                  <button class="btn" data-ex-rot="${idx}" title="顺时针旋转90°" style="padding:4px 8px;font-size:12px;">↻ 90°</button>
                  <button class="btn" data-ex-up="${idx}" ${idx === 0 ? 'disabled' : ''} style="padding:4px 8px;font-size:12px;">↑</button>
                  <button class="btn" data-ex-dn="${idx}" ${idx === exTotal - 1 ? 'disabled' : ''} style="padding:4px 8px;font-size:12px;">↓</button>
                  <button class="btn btn-danger-soft" data-ex-rm="${idx}" style="padding:4px 8px;font-size:12px;">移出</button>
                </div>
              </div>
            `;
          }).join('')}

          ${buildExPager('bottom')}
        </div>
      </div>
    `;

    function syncOpts(persist = false) {
      eb.exportOpts.fileName = document.getElementById('ex-file').value;
      eb.exportOpts.subject = document.getElementById('ex-subject').value;
      eb.exportOpts.pageSize = document.getElementById('ex-size').value;
      eb.exportOpts.marginMm = Number(document.getElementById('ex-margin').value) || 0;
      eb.exportOpts.headerText = document.getElementById('ex-header').value;
      eb.exportOpts.showPageNumber = document.getElementById('ex-pagenum').checked;
      if (persist) saveQueueToDb(false);
    }

    ['ex-file', 'ex-header', 'ex-margin'].forEach(id => {
      document.getElementById(id).addEventListener('input', () => syncOpts(true));
    });
    ['ex-subject', 'ex-size', 'ex-pagenum'].forEach(id => {
      document.getElementById(id).addEventListener('change', () => syncOpts(true));
    });

    // 合成直接下载
    const dlBtn = document.getElementById('ex-do-download');
    dlBtn.addEventListener('click', async () => {
      syncOpts(true);
      const fname = (eb.exportOpts.fileName || '电子课本导出').trim();
      dlBtn.disabled = true;
      dlBtn.innerHTML = `<span class="eb-spinner"></span> 正在无损合成 PDF...`;
      try {
        const headerImageDataUrl = renderHeaderTextToPng(eb.exportOpts.headerText);
        await downloadPostBlob('/api/ebooks/export/pdf', {
          fileName: fname,
          items: eb.queue,
          export_opts: { ...eb.exportOpts, headerImageDataUrl }
        }, `${fname.replace(/\.pdf$/i, '')}.pdf`);
        toastFn(`✓ 已导出《${fname}.pdf》（共 ${eb.queue.length} 页）`);
      } catch (err) {
        toastFn(err.message);
      } finally {
        dlBtn.disabled = false;
        dlBtn.innerHTML = `${iconMarkup('export', '#fff')} 合成并直接下载新 PDF（${eb.queue.length} 页）`;
      }
    });

    // 合成并存入新书库
    const saveLibBtn = document.getElementById('ex-do-save-lib');
    saveLibBtn.addEventListener('click', async () => {
      syncOpts(true);
      const title = (eb.exportOpts.fileName || '').trim() || `电子课本截取_${new Date().toISOString().slice(0, 10)}`;
      saveLibBtn.disabled = true;
      saveLibBtn.innerHTML = `<span class="eb-spinner"></span> 正在生成并存入书库...`;
      try {
        const headerImageDataUrl = renderHeaderTextToPng(eb.exportOpts.headerText);
        const { item } = await api('/api/ebooks/generated', {
          method: 'POST',
          body: JSON.stringify({
            title,
            subject: eb.exportOpts.subject || '信息技术',
            items: eb.queue,
            cover_data: eb.queue[0]?.thumb || '',
            export_opts: { ...eb.exportOpts, headerImageDataUrl }
          })
        });
        await refreshCoreData();
        toastFn(`✓ 已生成《${item.title}》（${item.page_count} 页）并存入「新书库」`);
        eb.tab = 'library';
        window.history.replaceState({}, '', '/books/library');
        renderShell();
      } catch (err) {
        toastFn(err.message);
        saveLibBtn.disabled = false;
        saveLibBtn.textContent = '💾 生成新 PDF 并存入「新书库」';
      }
    });

    // 方案保存 / 另存 / 新建
    document.getElementById('ex-save-preset').addEventListener('click', async () => {
      syncOpts(false);
      if (activePreset) {
        try {
          await api(`/api/ebooks/presets/${activePreset.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ items: eb.queue, export_opts: eb.exportOpts })
          });
          await refreshPresets();
          saveQueueToDb(true);
          toastFn(`✓ 已更新方案「${activePreset.name}」`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      } else {
        const name = prompt('请输入合成方案名称：', eb.exportOpts.fileName || '新合成方案');
        if (!name || !name.trim()) return;
        try {
          const { preset } = await api('/api/ebooks/presets', {
            method: 'POST',
            body: JSON.stringify({ name: name.trim(), items: eb.queue, export_opts: eb.exportOpts })
          });
          eb.activePresetId = preset.id;
          await refreshPresets();
          saveQueueToDb(true);
          toastFn(`✓ 已保存方案「${preset.name}」`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      }
    });

    document.getElementById('ex-save-preset-as')?.addEventListener('click', async () => {
      syncOpts(false);
      const name = prompt('另存为新方案名称：', `${activePreset.name} - 副本`);
      if (!name || !name.trim()) return;
      try {
        const { preset } = await api('/api/ebooks/presets', {
          method: 'POST',
          body: JSON.stringify({ name: name.trim(), items: eb.queue, export_opts: eb.exportOpts })
        });
        eb.activePresetId = preset.id;
        await refreshPresets();
        saveQueueToDb(true);
        toastFn(`✓ 已另存为方案「${preset.name}」`);
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });

    document.getElementById('ex-new-preset').addEventListener('click', () => {
      eb.activePresetId = null;
      eb.queue = [];
      eb.exportCheckedUids = [];
      eb.exportPage = 1;
      eb.exportOpts = { ...DEFAULT_EXPORT_OPTS };
      saveQueueToDb(true);
      toastFn('已新建空白合成方案');
      renderShell();
    });

    // 已保存方案按钮
    elRoot.querySelectorAll('[data-load-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = eb.presets.find(x => x.id === Number(btn.dataset.loadPreset));
        if (!p) return;
        eb.activePresetId = p.id;
        eb.queue = (p.items || []).map(it => ({ ...it, uid: it.uid || uid() }));
        eb.exportOpts = { ...DEFAULT_EXPORT_OPTS, ...(p.export_opts || {}) };
        eb.exportCheckedUids = [];
        eb.exportPage = 1;
        saveQueueToDb(true);
        toastFn(`✓ 已读取方案「${p.name}」（共 ${eb.queue.length} 页）`);
        renderShell();
      });
    });

    elRoot.querySelectorAll('[data-copy-preset]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const p = eb.presets.find(x => x.id === Number(btn.dataset.copyPreset));
        if (!p) return;
        const nextName = prompt('请输入复制后的新方案名称：', `${p.name} - 副本`);
        if (!nextName || !nextName.trim()) return;
        try {
          const { preset } = await api('/api/ebooks/presets', {
            method: 'POST',
            body: JSON.stringify({
              name: nextName.trim(),
              items: p.items || [],
              export_opts: { ...(p.export_opts || {}), fileName: nextName.trim() }
            })
          });
          eb.activePresetId = preset.id;
          eb.queue = (preset.items || []).map(it => ({ ...it, uid: uid() }));
          eb.exportOpts = { ...DEFAULT_EXPORT_OPTS, ...(preset.export_opts || {}) };
          await refreshPresets();
          saveQueueToDb(true);
          toastFn(`✓ 已复制生成方案「${preset.name}」`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      });
    });

    elRoot.querySelectorAll('[data-rename-preset]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const p = eb.presets.find(x => x.id === Number(btn.dataset.renamePreset));
        if (!p) return;
        const nextName = prompt('请输入新方案名称：', p.name);
        if (!nextName || !nextName.trim() || nextName.trim() === p.name) return;
        try {
          await api(`/api/ebooks/presets/${p.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: nextName.trim() })
          });
          await refreshPresets();
          toastFn(`✓ 已重命名为「${nextName.trim()}」`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      });
    });

    elRoot.querySelectorAll('[data-del-preset]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const p = eb.presets.find(x => x.id === Number(btn.dataset.delPreset));
        if (!p) return;
        if (!confirm(`确认删除已保存方案「${p.name}」？`)) return;
        try {
          await api(`/api/ebooks/presets/${p.id}`, { method: 'DELETE' });
          if (eb.activePresetId === p.id) {
            eb.activePresetId = null;
            saveQueueToDb(true);
          }
          await refreshPresets();
          toastFn(`已删除方案「${p.name}」`);
          renderShell();
        } catch (err) {
          toastFn(err.message);
        }
      });
    });

    // 右侧清单分页、勾选、追加、排序、旋转
    elRoot.querySelectorAll('[data-ex-pg]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = Number(btn.dataset.exPg);
        if (p >= 1 && p <= exTotalPages) {
          eb.exportPage = p;
          renderShell();
        }
      });
    });

    document.getElementById('ex-chk-all')?.addEventListener('change', (e) => {
      eb.exportCheckedUids = e.target.checked ? eb.queue.map(it => it.uid) : [];
      renderShell();
    });

    elRoot.querySelectorAll('.ex-item-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const u = chk.dataset.uid;
        if (chk.checked) {
          if (!eb.exportCheckedUids.includes(u)) eb.exportCheckedUids.push(u);
        } else {
          eb.exportCheckedUids = eb.exportCheckedUids.filter(x => x !== u);
        }
        renderShell();
      });
    });

    document.getElementById('ex-batch-rm')?.addEventListener('click', () => {
      const rmSet = new Set(eb.exportCheckedUids);
      eb.queue = eb.queue.filter(it => !rmSet.has(it.uid));
      eb.exportCheckedUids = [];
      saveQueueToDb(true);
      toastFn(`已批量移出 ${rmSet.size} 页`);
      renderShell();
    });

    document.getElementById('ex-clear')?.addEventListener('click', () => {
      eb.queue = [];
      eb.exportCheckedUids = [];
      eb.exportPage = 1;
      saveQueueToDb(true);
      renderShell();
    });

    document.getElementById('ex-batch-append').addEventListener('click', () => openAppendPagesModal());

    elRoot.querySelectorAll('[data-ex-rot]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.exRot);
        if (eb.queue[i]) {
          eb.queue[i].rotate = ((Number(eb.queue[i].rotate) || 0) + 90) % 360;
          saveQueueToDb(true);
          renderShell();
        }
      });
    });

    elRoot.querySelectorAll('[data-ex-up]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.exUp);
        if (i > 0) {
          [eb.queue[i - 1], eb.queue[i]] = [eb.queue[i], eb.queue[i - 1]];
          eb.exportPage = Math.floor((i - 1) / exPageSize) + 1;
          saveQueueToDb(true);
          renderShell();
        }
      });
    });

    elRoot.querySelectorAll('[data-ex-dn]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.exDn);
        if (i < eb.queue.length - 1) {
          [eb.queue[i + 1], eb.queue[i]] = [eb.queue[i], eb.queue[i + 1]];
          eb.exportPage = Math.floor((i + 1) / exPageSize) + 1;
          saveQueueToDb(true);
          renderShell();
        }
      });
    });

    elRoot.querySelectorAll('[data-ex-rm]').forEach(b => {
      b.addEventListener('click', () => {
        eb.queue.splice(Number(b.dataset.exRm), 1);
        saveQueueToDb(true);
        renderShell();
      });
    });
  }

  // ==================== 5. 百度网盘跨电脑同步视图 ====================
  function renderSyncView(elRoot) {
    const cfg = eb.syncConfig || {
      mode: 'local',
      localDir: '',
      includeGenerated: true,
      includeBooks: true,
      autoPushOnChange: false,
      autoPullOnStartup: false,
      appKey: '',
      secretKey: '',
      accessToken: '',
      remoteDir: '/apps/dianzikeben'
    };

    elRoot.innerHTML = `
      <div class="eb-import-grid" style="grid-template-columns:minmax(0,1.15fr) minmax(0,0.85fr);">
        <div class="eb-card">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:14px;">
            <div>
              <h3 style="font-size:16px;font-weight:800;">☁️ 百度网盘跨电脑同步设置</h3>
              <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
                GitHub 仅保存轻量代码；电子课本与新书库 PDF 通过百度网盘在多台电脑间增量同步（配置仅保存在本机 SQLite，不上传 GitHub）
              </div>
            </div>
          </div>

          <div style="display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap;">
            <label style="flex:1;min-width:210px;padding:11px 14px;border-radius:12px;border:1.5px solid ${cfg.mode === 'local' ? 'var(--eb-primary)' : 'var(--border-subtle)'};background:${cfg.mode === 'local' ? 'var(--eb-soft)' : 'var(--bg-surface-soft)'};cursor:pointer;">
              <div style="display:flex;align-items:center;gap:7px;font-weight:800;font-size:13.5px;">
                <input type="radio" name="sync-mode" value="local" ${cfg.mode === 'local' ? 'checked' : ''} />
                方式 1：百度网盘同步空间（推荐）
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">
                对接百度网盘客户端的本地同步目录，无需申请 API、支持 700MB+ 原书全自动增量同步
              </div>
            </label>
            <label style="flex:1;min-width:210px;padding:11px 14px;border-radius:12px;border:1.5px solid ${cfg.mode === 'openapi' ? 'var(--eb-primary)' : 'var(--border-subtle)'};background:${cfg.mode === 'openapi' ? 'var(--eb-soft)' : 'var(--bg-surface-soft)'};cursor:pointer;">
              <div style="display:flex;align-items:center;gap:7px;font-weight:800;font-size:13.5px;">
                <input type="radio" name="sync-mode" value="openapi" ${cfg.mode === 'openapi' ? 'checked' : ''} />
                方式 2：百度开放平台 Open API
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">
                无需安装百度网盘客户端，直接通过官方 4MB 分片接口上传/下载云端文件
              </div>
            </label>
          </div>

          <div id="sync-local-panel" style="display:${cfg.mode === 'local' ? 'block' : 'none'};margin-bottom:14px;">
            <div class="eb-field" style="margin-bottom:10px;">
              <label>本机百度网盘同步文件夹路径 *</label>
              <input id="sy-local-dir" type="text" value="${esc(cfg.localDir || '')}" placeholder="例如：D:\\BaiduSyncdisk\\电子课本同步" />
            </div>
            ${eb.syncDetectedDirs.length > 0 ? `
              <div style="margin-bottom:10px;font-size:12px;color:var(--text-secondary);">
                自动探测到本机同步目录（点击一键填入）：
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:5px;">
                  ${eb.syncDetectedDirs.map(d => `<button type="button" class="btn sy-pick-dir" data-dir="${esc(d)}" style="padding:4px 9px;font-size:11.5px;">📁 ${esc(d)}</button>`).join('')}
                </div>
              </div>
            ` : `
              <div style="font-size:12px;color:var(--text-muted);margin-bottom:10px;">
                提示：在百度网盘电脑客户端开启「同步空间」后，将其本地文件夹路径填入上方（例如 <code>D:\\BaiduSyncdisk\\电子课本同步</code>），若子目录不存在系统会自动创建。
              </div>
            `}
          </div>

          <div id="sync-openapi-panel" style="display:${cfg.mode === 'openapi' ? 'block' : 'none'};margin-bottom:14px;">
            <div class="eb-form-grid">
              <div class="eb-field">
                <label>AppKey（百度网盘开放平台）</label>
                <input id="sy-app-key" type="text" value="${esc(cfg.appKey || '')}" placeholder="pan.baidu.com/union 控制台获取" />
              </div>
              <div class="eb-field">
                <label>SecretKey</label>
                <input id="sy-secret-key" type="password" value="${esc(cfg.secretKey || '')}" placeholder="留空保持不变" />
              </div>
              <div class="eb-field full">
                <label>网盘同步目录（开放平台应用目录）</label>
                <input id="sy-remote-dir" type="text" value="${esc(cfg.remoteDir || '/apps/dianzikeben')}" placeholder="/apps/你的应用名" />
              </div>
              <div class="eb-field full">
                <label>Access Token（可直接粘贴，或通过下方授权码换取）</label>
                <input id="sy-token" type="text" value="${esc(cfg.accessToken || '')}" placeholder="${cfg.hasAccessToken ? '已保存 Token（留空保持不变）' : '粘贴你的 Access Token'}" />
              </div>
            </div>
            <div style="background:var(--bg-surface-soft);border:1px solid var(--border-subtle);border-radius:10px;padding:10px 12px;margin-bottom:10px;">
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">OAuth2 快速授权换取 Token（支持自动续期）</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="btn" id="sy-open-oauth" style="padding:5px 10px;font-size:12px;">1. 打开百度授权页</button>
                <input id="sy-oauth-code" type="text" placeholder="2. 粘贴授权页显示的 code" style="flex:1;min-width:160px;padding:6px 9px;border-radius:8px;border:1px solid var(--border-strong);font-size:12px;" />
                <button type="button" class="btn btn-eb" id="sy-exchange-code" style="padding:5px 11px;font-size:12px;">3. 换取并保存 Token</button>
              </div>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:12px;background:var(--bg-surface-soft);border:1px solid var(--border-subtle);margin-bottom:14px;font-size:13px;">
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;">
              <input type="checkbox" id="sy-inc-gen" ${cfg.includeGenerated ? 'checked' : ''} />
              <strong>同步「新书库」PDF 与已保存合成方案</strong>（推荐开启）
            </label>
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;">
              <input type="checkbox" id="sy-inc-books" ${cfg.includeBooks ? 'checked' : ''} />
              <strong>同时同步「原电子课本」PDF</strong>（大教材仅在首次或修改后增量复制）
            </label>
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;">
              <input type="checkbox" id="sy-auto-push" ${cfg.autoPushOnChange ? 'checked' : ''} />
              本地新增/编辑/擦除新书库后，自动推送到同步空间目录（仅同步空间模式生效）
            </label>
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;">
              <input type="checkbox" id="sy-auto-pull" ${cfg.autoPullOnStartup ? 'checked' : ''} />
              每次启动服务时，自动从同步空间目录拉取另一台电脑的最新数据
            </label>
          </div>

          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn btn-eb" id="sy-save-cfg">💾 保存同步配置</button>
            <button class="btn" id="sy-test-cfg">🔍 测试连接 / 检测目录</button>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:16px;">
          <div class="eb-card">
            <h3 style="font-size:16px;font-weight:800;margin-bottom:10px;">一键双向同步</h3>
            <p style="font-size:12.5px;color:var(--text-secondary);margin-bottom:14px;">
              当前本地共有 <strong>${eb.books.length}</strong> 册原课本、<strong>${eb.generated.length}</strong> 份新书库 PDF、<strong>${eb.presets.length}</strong> 份合成方案。
            </p>
            <div style="display:flex;flex-direction:column;gap:10px;">
              <button class="btn btn-eb" id="sy-push-now" style="justify-content:center;padding:11px;font-size:14px;">
                ⬆ 推送本机数据到百度网盘
              </button>
              <button class="btn btn-primary-it" id="sy-pull-now" style="justify-content:center;padding:11px;font-size:14px;">
                ⬇ 从百度网盘拉取数据到本机
              </button>
            </div>
            ${eb.syncLastLog ? `
              <div style="margin-top:14px;padding:11px 12px;border-radius:10px;background:#f0fdf4;border:1px solid #bbf7d0;color:#166534;font-size:12.5px;white-space:pre-wrap;">${esc(eb.syncLastLog)}</div>
            ` : ''}
          </div>

          <div class="eb-card">
            <h3 style="font-size:15px;font-weight:800;margin-bottom:8px;">💻 换一台电脑怎么同步？</h3>
            <ol style="padding-left:18px;font-size:12.5px;color:var(--text-secondary);line-height:1.85;">
              <li>在新电脑拉取纯代码并安装依赖：<br/><code>git clone https://github.com/yuyizheng04/dianzikeben.git</code><br/><code>npm install &amp;&amp; npm start</code></li>
              <li>登录同一百度网盘账号（开启「同步空间」或填入开放平台 Token）。</li>
              <li>打开本页填入同步目录，点击 <strong>「⬇ 从百度网盘拉取数据到本机」</strong>（或终端运行 <code>npm run baidu:pull</code>），原课本、新书库 PDF、封面与编辑记录将全部恢复！</li>
            </ol>
          </div>
        </div>
      </div>
    `;

    const readFormCfg = () => ({
      mode: document.querySelector('input[name="sync-mode"]:checked')?.value || 'local',
      localDir: document.getElementById('sy-local-dir').value.trim(),
      appKey: document.getElementById('sy-app-key').value.trim(),
      secretKey: document.getElementById('sy-secret-key').value.trim(),
      remoteDir: document.getElementById('sy-remote-dir').value.trim() || '/apps/dianzikeben',
      accessToken: document.getElementById('sy-token').value.trim(),
      includeGenerated: document.getElementById('sy-inc-gen').checked,
      includeBooks: document.getElementById('sy-inc-books').checked,
      autoPushOnChange: document.getElementById('sy-auto-push').checked,
      autoPullOnStartup: document.getElementById('sy-auto-pull').checked
    });

    document.querySelectorAll('input[name="sync-mode"]').forEach(r => {
      r.addEventListener('change', () => {
        if (!eb.syncConfig) eb.syncConfig = { ...cfg };
        eb.syncConfig.mode = r.value;
        renderShell();
      });
    });

    elRoot.querySelectorAll('.sy-pick-dir').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('sy-local-dir').value = btn.dataset.dir;
      });
    });

    async function saveCfg(silent = false) {
      const payload = readFormCfg();
      const res = await api('/api/ebooks/sync/config', {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      eb.syncConfig = res.config;
      if (!silent) toastFn('✓ 百度网盘同步配置已保存到本地数据库');
      return res.config;
    }

    document.getElementById('sy-save-cfg').addEventListener('click', async () => {
      try {
        await saveCfg(false);
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });

    document.getElementById('sy-test-cfg').addEventListener('click', async () => {
      try {
        await saveCfg(true);
        const res = await api('/api/ebooks/sync/test', { method: 'POST' });
        eb.syncLastLog = `✓ 连接检测通过：${res.message}`;
        toastFn(res.message);
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });

    document.getElementById('sy-open-oauth').addEventListener('click', async () => {
      try {
        await saveCfg(true);
        const { url } = await api('/api/ebooks/sync/oauth-url', {
          method: 'POST',
          body: JSON.stringify({ appKey: document.getElementById('sy-app-key').value.trim() })
        });
        window.open(url, '_blank');
        toastFn('已打开百度网盘授权页，完成授权后把页面上的 code 粘贴回来即可');
      } catch (err) {
        toastFn(err.message);
      }
    });

    document.getElementById('sy-exchange-code').addEventListener('click', async () => {
      const code = document.getElementById('sy-oauth-code').value.trim();
      if (!code) { toastFn('请先粘贴授权码 code'); return; }
      try {
        const res = await api('/api/ebooks/sync/oauth-exchange', {
          method: 'POST',
          body: JSON.stringify({
            appKey: document.getElementById('sy-app-key').value.trim(),
            secretKey: document.getElementById('sy-secret-key').value.trim(),
            code
          })
        });
        eb.syncConfig = res.config;
        toastFn('✓ 已成功换取并保存百度网盘 Access Token');
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });

    const pushBtn = document.getElementById('sy-push-now');
    pushBtn.addEventListener('click', async () => {
      pushBtn.disabled = true;
      pushBtn.innerHTML = `<span class="eb-spinner"></span> 正在增量推送到百度网盘...`;
      try {
        await saveCfg(true);
        const { result: r } = await api('/api/ebooks/sync/push', { method: 'POST' });
        eb.syncLastLog =
          `✓ 推送完成（${r.mode === 'openapi' ? `OpenAPI ${r.remoteRoot}` : r.syncRoot}）\n` +
          `- 新书库 PDF：共 ${r.generatedTotal} 份（本次新增/更新 ${r.copiedGenerated}，已最新跳过 ${r.skippedGenerated}）\n` +
          `- 原电子课本：共 ${r.booksTotal} 册（本次新增/更新 ${r.copiedBooks}，已最新跳过 ${r.skippedBooks}）\n` +
          `- 合成方案：共 ${r.presetsTotal} 份`;
        toastFn('✓ 本机数据已成功推送到百度网盘');
        renderShell();
      } catch (err) {
        toastFn(err.message);
        pushBtn.disabled = false;
        pushBtn.textContent = '⬆ 推送本机数据到百度网盘';
      }
    });

    const pullBtn = document.getElementById('sy-pull-now');
    pullBtn.addEventListener('click', async () => {
      pullBtn.disabled = true;
      pullBtn.innerHTML = `<span class="eb-spinner"></span> 正在从百度网盘拉取合并...`;
      try {
        await saveCfg(true);
        const { result: r } = await api('/api/ebooks/sync/pull', { method: 'POST' });
        await refreshCoreData();
        eb.syncLastLog =
          `✓ 拉取合并完成（${r.mode === 'openapi' ? `OpenAPI ${r.remoteRoot}` : r.syncRoot}）\n` +
          `- 新书库 PDF：下载/复制 ${r.copiedGenerated} 个文件（新增 ${r.addedGenerated}，更新 ${r.updatedGenerated}）\n` +
          `- 原电子课本：下载/复制 ${r.copiedBooks} 个文件（新增 ${r.addedBooks}，更新 ${r.updatedBooks}）\n` +
          `- 合成方案：新增 ${r.addedPresets} 份`;
        toastFn('✓ 已从百度网盘拉取并合并到本地数据库');
        renderShell();
      } catch (err) {
        toastFn(err.message);
        pullBtn.disabled = false;
        pullBtn.textContent = '⬇ 从百度网盘拉取数据到本机';
      }
    });
  }

  // ==================== 模态弹窗集合 ====================
  function openModal(html, wide = false) {
    const mRoot = document.getElementById('modal-root');
    const sizeCls = wide === 'xl' ? 'xl' : (wide ? 'wide' : '');
    mRoot.innerHTML = `<div class="modal-card ${sizeCls}">${html}</div>`;
    mRoot.classList.remove('hidden');
    mRoot.onclick = (e) => {
      if (e.target === mRoot) closeModal();
    };
  }

  function closeModal() {
    const mRoot = document.getElementById('modal-root');
    mRoot.classList.add('hidden');
    mRoot.innerHTML = '';
  }

  function formatPageSetSummary(pageSet) {
    const nums = [...pageSet].sort((a, b) => a - b);
    if (!nums.length) return '无';
    const ranges = [];
    let s = nums[0];
    let e = nums[0];
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] === e + 1) e = nums[i];
      else {
        ranges.push(s === e ? `P${s}` : `P${s}-${e}`);
        s = e = nums[i];
      }
    }
    ranges.push(s === e ? `P${s}` : `P${s}-${e}`);
    return ranges.length > 8 ? `${ranges.slice(0, 8).join('、')} 等` : ranges.join('、');
  }

  /** 编辑 PDF 页面弹窗（支持原课本与新书库 PDF：缩略图点选 / 按页码范围批量删除部分页面） */
  async function openEditBookPagesModal(book, kind = 'book') {
    const isGen = kind === 'generated';
    const docLabel = isGen ? '新书库 PDF' : '电子课本';
    let totalPages = Math.max(1, book.page_count || 1);
    const perGroup = 12;
    let curGroup = 1;
    const markedSet = new Set();
    let saveMode = 'overwrite'; // 'overwrite' | 'copy'
    let newTitle = `${book.title}（删页版）`;
    let doc = null;
    const thumbCache = new Map();

    openModal(`
      <div class="modal-header">
        <div>
          <h3 style="font-size:16px;font-weight:800;">编辑${docLabel}（删除部分页面）· ${esc(book.title)}</h3>
          <div id="edp-subtitle" style="font-size:12px;color:var(--text-muted);margin-top:2px;">
            共 ${totalPages} 页 · 点击页面缩略图或输入页码范围标记要删除的页面
          </div>
        </div>
        <button class="btn" id="edp-close" style="padding:4px 10px;">✕</button>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;background:var(--bg-surface-soft);border:1px solid var(--border-subtle);border-radius:12px;padding:11px 14px;margin-bottom:12px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:260px;">
          <input id="edp-range-in" type="text" placeholder="按页码批量标记删除，如：1-3, 15, 220-226" style="flex:1;min-width:200px;padding:7px 10px;border-radius:9px;border:1.5px solid var(--border-subtle);font-size:12.5px;" />
          <button class="btn btn-danger-soft" id="edp-mark-range" style="padding:6px 11px;font-size:12px;">标记删除</button>
          <button class="btn" id="edp-unmark-range" style="padding:6px 11px;font-size:12px;">取消标记</button>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button class="btn" id="edp-mark-group" style="padding:6px 10px;font-size:12px;">标记本组全删</button>
          <button class="btn" id="edp-unmark-group" style="padding:6px 10px;font-size:12px;">取消本组</button>
          <button class="btn" id="edp-clear-all" style="padding:6px 10px;font-size:12px;">清空标记</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button class="btn" id="edp-prev-g" style="padding:5px 10px;font-size:12px;">◀ 上一组</button>
          <span id="edp-g-info" style="font-size:12.5px;font-weight:700;color:var(--text-secondary);">第 1 ~ 12 页</span>
          <button class="btn" id="edp-next-g" style="padding:5px 10px;font-size:12px;">下一组 ▶</button>
          <span style="font-size:12px;color:var(--text-muted);margin-left:6px;">跳至第</span>
          <input id="edp-jump-pg" type="number" min="1" max="${totalPages}" value="1" style="width:60px;padding:4px 7px;border-radius:7px;border:1px solid var(--border-strong);font-size:12px;text-align:center;" />
          <button class="btn" id="edp-jump-btn" style="padding:5px 9px;font-size:12px;">页</button>
        </div>
        <div id="edp-stat-badges" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"></div>
      </div>

      <div id="edp-grid" class="eb-del-grid">
        <div style="grid-column:1 / -1;color:#94a3b8;padding:48px;text-align:center;">正在加载${docLabel}页面缩略图...</div>
      </div>

      <div style="margin-top:14px;padding:12px 14px;border-radius:12px;background:var(--bg-surface-soft);border:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;font-size:13px;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;">
              <input type="radio" name="edp-mode" value="overwrite" checked />
              覆盖更新原${docLabel}
            </label>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;">
              <input type="radio" name="edp-mode" value="copy" />
              另存为新${docLabel}（保留原文件）
            </label>
          </div>
          <input id="edp-copy-title" type="text" value="${esc(newTitle)}" placeholder="另存为的新名称" style="display:none;flex:1;min-width:220px;padding:6px 10px;border-radius:9px;border:1.5px solid var(--border-subtle);font-size:12.5px;" />
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div id="edp-del-summary" style="font-size:12.5px;color:var(--text-secondary);">
            尚未标记要删除的页面
          </div>
          <div style="display:flex;gap:8px;flex-shrink:0;">
            <button class="btn" id="edp-cancel">取消</button>
            <button class="btn btn-eb" id="edp-apply" disabled>✓ 确认删除所选页面并保存 PDF</button>
          </div>
        </div>
      </div>

      <div id="edp-zoom-box" class="hidden" style="margin-top:12px;background:#0f172a;border-radius:12px;padding:12px;text-align:center;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;color:#e2e8f0;font-size:12.5px;">
          <strong id="edp-zoom-title">放大查看</strong>
          <button class="btn btn-ghost-dark" id="edp-zoom-close" style="padding:3px 9px;font-size:11.5px;">收起放大预览</button>
        </div>
        <div id="edp-zoom-canvas-wrap" style="max-height:48vh;overflow:auto;display:flex;justify-content:center;"></div>
      </div>
    `, true);

    const cleanupModal = () => {
      if (isGen && doc) {
        try { doc.destroy(); } catch (_) {}
        doc = null;
      }
      closeModal();
    };
    document.getElementById('edp-close').addEventListener('click', cleanupModal);
    document.getElementById('edp-cancel').addEventListener('click', cleanupModal);
    document.getElementById('edp-zoom-close').addEventListener('click', () => {
      document.getElementById('edp-zoom-box').classList.add('hidden');
    });

    const copyTitleEl = document.getElementById('edp-copy-title');
    document.querySelectorAll('input[name="edp-mode"]').forEach(r => {
      r.addEventListener('change', () => {
        saveMode = r.value;
        copyTitleEl.style.display = saveMode === 'copy' ? 'block' : 'none';
      });
    });

    function refreshStatsUi() {
      const delCnt = markedSet.size;
      const keepCnt = Math.max(0, totalPages - delCnt);
      const badges = document.getElementById('edp-stat-badges');
      if (badges) {
        badges.innerHTML = `
          <span class="badge badge-neutral">原共 ${totalPages} 页</span>
          <span class="badge" style="background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;">待删 ${delCnt} 页</span>
          <span class="badge badge-success">保留 ${keepCnt} 页</span>
        `;
      }
      const sumEl = document.getElementById('edp-del-summary');
      if (sumEl) {
        sumEl.textContent = delCnt === 0
          ? '尚未标记要删除的页面'
          : `待删除（共 ${delCnt} 页）：${formatPageSetSummary(markedSet)}`;
      }
      const applyBtn = document.getElementById('edp-apply');
      if (applyBtn) {
        applyBtn.disabled = delCnt === 0 || keepCnt === 0;
        applyBtn.textContent = delCnt === 0
          ? '✓ 确认删除所选页面并保存 PDF'
          : `✓ 确认删除这 ${delCnt} 页并保存 PDF（保留 ${keepCnt} 页）`;
      }
    }

    async function renderZoomPreview(pageNum) {
      if (!doc) return;
      const box = document.getElementById('edp-zoom-box');
      const titleEl = document.getElementById('edp-zoom-title');
      const wrap = document.getElementById('edp-zoom-canvas-wrap');
      box.classList.remove('hidden');
      titleEl.textContent = `放大预览：第 ${pageNum} 页 / 共 ${totalPages} 页`;
      wrap.innerHTML = `<div style="color:#94a3b8;padding:30px;">正在渲染高清预览...</div>`;
      try {
        const pg = await doc.getPage(pageNum);
        const baseVp = pg.getViewport({ scale: 1 });
        const scale = 680 / Math.max(1, baseVp.width);
        const vp = pg.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.floor(vp.width);
        c.height = Math.floor(vp.height);
        c.style.background = '#fff';
        c.style.borderRadius = '6px';
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: ctx, viewport: vp }).promise;
        wrap.innerHTML = '';
        wrap.appendChild(c);
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (err) {
        wrap.innerHTML = `<div style="color:#fca5a5;padding:20px;">预览失败：${esc(err.message)}</div>`;
      }
    }

    async function renderGroup() {
      const grid = document.getElementById('edp-grid');
      if (!grid || !doc) return;
      const totalGroups = Math.max(1, Math.ceil(totalPages / perGroup));
      curGroup = Math.max(1, Math.min(totalGroups, curGroup));
      const startP = (curGroup - 1) * perGroup + 1;
      const endP = Math.min(totalPages, startP + perGroup - 1);

      document.getElementById('edp-g-info').textContent = `第 ${startP} ~ ${endP} 页（第 ${curGroup}/${totalGroups} 组）`;
      document.getElementById('edp-prev-g').disabled = curGroup <= 1;
      document.getElementById('edp-next-g').disabled = curGroup >= totalGroups;
      document.getElementById('edp-jump-pg').value = startP;

      grid.innerHTML = '';
      for (let p = startP; p <= endP; p++) {
        const isMarked = markedSet.has(p);
        const tile = document.createElement('div');
        tile.className = `eb-del-tile ${isMarked ? 'marked' : ''}`;
        tile.innerHTML = `
          <div class="eb-del-tile-imgbox">
            <button type="button" class="eb-del-zoom-btn" title="放大查看此页">🔍</button>
            <div class="eb-del-img-slot" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;">
              ${thumbCache.has(p) ? `<img src="${thumbCache.get(p)}" alt="第${p}页" />` : `<span style="font-size:11px;color:#94a3b8;">P${p}...</span>`}
            </div>
            <div class="eb-del-overlay"><span class="eb-del-stamp">🗑 待删除</span></div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;">
            <strong>第 ${p} 页</strong>
            <span class="edp-tile-flag" style="font-size:11px;color:${isMarked ? '#fca5a5' : '#94a3b8'};">${isMarked ? '将删除' : '保留'}</span>
          </div>
        `;
        grid.appendChild(tile);

        tile.querySelector('.eb-del-zoom-btn').addEventListener('click', (e) => {
          e.stopPropagation();
          renderZoomPreview(p);
        });

        tile.addEventListener('click', () => {
          if (markedSet.has(p)) markedSet.delete(p);
          else markedSet.add(p);
          const nowMarked = markedSet.has(p);
          tile.classList.toggle('marked', nowMarked);
          const flag = tile.querySelector('.edp-tile-flag');
          if (flag) {
            flag.textContent = nowMarked ? '将删除' : '保留';
            flag.style.color = nowMarked ? '#fca5a5' : '#94a3b8';
          }
          refreshStatsUi();
        });

        if (!thumbCache.has(p)) {
          renderPdfPageThumb(doc, p, 170).then(url => {
            if (url) {
              thumbCache.set(p, url);
              const slot = tile.querySelector('.eb-del-img-slot');
              if (slot) slot.innerHTML = `<img src="${url}" alt="第${p}页" />`;
            }
          });
        }
      }
      refreshStatsUi();
    }

    document.getElementById('edp-prev-g').addEventListener('click', () => { curGroup--; renderGroup(); });
    document.getElementById('edp-next-g').addEventListener('click', () => { curGroup++; renderGroup(); });
    const jumpFn = () => {
      const target = Math.max(1, Math.min(totalPages, Math.floor(Number(document.getElementById('edp-jump-pg').value) || 1)));
      curGroup = Math.ceil(target / perGroup);
      renderGroup();
    };
    document.getElementById('edp-jump-btn').addEventListener('click', jumpFn);
    document.getElementById('edp-jump-pg').addEventListener('keydown', (e) => { if (e.key === 'Enter') jumpFn(); });

    const rangeIn = document.getElementById('edp-range-in');
    document.getElementById('edp-mark-range').addEventListener('click', () => {
      const pages = parsePageRanges(rangeIn.value, totalPages);
      if (!pages.length) { toastFn(`请输入有效页码范围（1 ~ ${totalPages}）`); return; }
      pages.forEach(p => markedSet.add(p));
      toastFn(`已标记 ${pages.length} 页为待删除`);
      renderGroup();
    });
    document.getElementById('edp-unmark-range').addEventListener('click', () => {
      const pages = parsePageRanges(rangeIn.value, totalPages);
      if (!pages.length) { toastFn(`请输入要取消标记的页码范围`); return; }
      pages.forEach(p => markedSet.delete(p));
      toastFn(`已取消 ${pages.length} 页的删除标记`);
      renderGroup();
    });
    document.getElementById('edp-mark-group').addEventListener('click', () => {
      const startP = (curGroup - 1) * perGroup + 1;
      const endP = Math.min(totalPages, startP + perGroup - 1);
      for (let p = startP; p <= endP; p++) markedSet.add(p);
      renderGroup();
    });
    document.getElementById('edp-unmark-group').addEventListener('click', () => {
      const startP = (curGroup - 1) * perGroup + 1;
      const endP = Math.min(totalPages, startP + perGroup - 1);
      for (let p = startP; p <= endP; p++) markedSet.delete(p);
      renderGroup();
    });
    document.getElementById('edp-clear-all').addEventListener('click', () => {
      markedSet.clear();
      renderGroup();
    });

    const applyBtn = document.getElementById('edp-apply');
    applyBtn.addEventListener('click', async () => {
      const deletePages = [...markedSet].sort((a, b) => a - b);
      if (!deletePages.length) return;
      if (deletePages.length >= totalPages) {
        toastFn('不能删除全部页面，请至少保留 1 页');
        return;
      }
      const modeTip = saveMode === 'copy'
        ? `将另存为新${docLabel}「${copyTitleEl.value.trim() || `${book.title}（删页版）`}」`
        : `将直接覆盖更新原${docLabel}《${book.title}》`;
      if (!confirm(`确认删除选中的 ${deletePages.length} 页（保留 ${totalPages - deletePages.length} 页）？\n${modeTip}。`)) {
        return;
      }

      applyBtn.disabled = true;
      applyBtn.innerHTML = `<span class="eb-spinner"></span> 正在无损重打包 PDF（超大文件约需数秒）...`;
      try {
        // 如果第 1 页在待删列表中，预先用新的第一页生成新封面缩略图
        let coverData = '';
        if (markedSet.has(1) && doc) {
          let firstKept = 1;
          while (firstKept <= totalPages && markedSet.has(firstKept)) firstKept++;
          if (firstKept <= totalPages) {
            coverData = await renderPdfPageThumb(doc, firstKept, 200);
          }
        }

        const endpoint = isGen
          ? `/api/ebooks/generated/${book.id}/delete-pages`
          : `/api/ebooks/books/${book.id}/delete-pages`;
        const res = await api(endpoint, {
          method: 'POST',
          body: JSON.stringify({
            deletePages,
            saveMode,
            newTitle: copyTitleEl.value.trim(),
            cover_data: coverData
          })
        });

        if (!isGen) {
          invalidateBookPdfCache(book.id);
          if (saveMode === 'overwrite' && eb.extractBookId === book.id) {
            eb.extractPage = 1;
          }
        }
        const savedObj = isGen ? res.item : res.book;
        await refreshCoreData();
        cleanupModal();
        toastFn(saveMode === 'copy'
          ? `✓ 已删除 ${res.deletedCount} 页并另存为新${docLabel}《${savedObj.title}》（共 ${res.keptCount} 页）`
          : `✓ 已从《${savedObj.title}》删除 ${res.deletedCount} 页，剩余 ${res.keptCount} 页（${fmtSize(savedObj.file_size)}）`);
        renderShell();
      } catch (err) {
        toastFn(err.message || '删除页面失败');
        refreshStatsUi();
      }
    });

    try {
      if (isGen) {
        const pdfjs = await getPdfJs();
        const ver = encodeURIComponent(book.file_path || book.updated_at || '');
        doc = await pdfjs.getDocument(pdfDocParams(`/api/ebooks/generated/${book.id}/file?v=${ver}`)).promise;
      } else {
        doc = await loadBookPdfDoc(book.id);
      }
      totalPages = doc.numPages || book.page_count || 1;
      document.getElementById('edp-jump-pg').max = totalPages;
      document.getElementById('edp-subtitle').textContent = `共 ${totalPages} 页 · 点击缩略图或输入页码范围标记要删除的页面（点击右上角 🔍 可放大查看）`;
      await renderGroup();
    } catch (err) {
      const grid = document.getElementById('edp-grid');
      if (grid) grid.innerHTML = `<div style="grid-column:1 / -1;color:#fca5a5;padding:30px;text-align:center;">加载${docLabel}失败：${esc(err.message)}</div>`;
    }
  }

  function openEditBookModal(book) {
    openModal(`
      <div class="modal-header">
        <h3 style="font-size:16px;font-weight:800;">编辑电子课本信息</h3>
        <button class="btn" id="m-close" style="padding:4px 10px;">✕</button>
      </div>
      <div class="eb-form-grid">
        <div class="eb-field full">
          <label>课本名称 *</label>
          <input id="m-b-title" type="text" value="${esc(book.title)}" />
        </div>
        <div class="eb-field">
          <label>学科</label>
          <select id="m-b-subj">
            ${SUBJECTS.map(s => `<option value="${s}" ${book.subject === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="eb-field">
          <label>册别 / 年级</label>
          <input id="m-b-grade" type="text" value="${esc(book.grade)}" />
        </div>
        <div class="eb-field">
          <label>版本 / 出版社</label>
          <input id="m-b-pub" type="text" value="${esc(book.publisher)}" />
        </div>
        <div class="eb-field">
          <label>年份</label>
          <input id="m-b-year" type="number" value="${book.year || new Date().getFullYear()}" />
        </div>
        <div class="eb-field full">
          <label>备注</label>
          <textarea id="m-b-notes" rows="2">${esc(book.notes)}</textarea>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button class="btn" id="m-cancel">取消</button>
        <button class="btn btn-eb" id="m-save">保存修改</button>
      </div>
    `);
    document.getElementById('m-close').addEventListener('click', closeModal);
    document.getElementById('m-cancel').addEventListener('click', closeModal);
    document.getElementById('m-save').addEventListener('click', async () => {
      try {
        await api(`/api/ebooks/books/${book.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: document.getElementById('m-b-title').value.trim(),
            subject: document.getElementById('m-b-subj').value,
            grade: document.getElementById('m-b-grade').value.trim(),
            publisher: document.getElementById('m-b-pub').value.trim(),
            year: Number(document.getElementById('m-b-year').value) || book.year,
            notes: document.getElementById('m-b-notes').value.trim()
          })
        });
        await refreshCoreData();
        closeModal();
        toastFn('✓ 课本信息已更新');
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });
  }

  function openEditGeneratedModal(item) {
    openModal(`
      <div class="modal-header">
        <h3 style="font-size:16px;font-weight:800;">编辑新 PDF 信息</h3>
        <button class="btn" id="m-close" style="padding:4px 10px;">✕</button>
      </div>
      <div class="eb-form-grid">
        <div class="eb-field full">
          <label>文档标题 *</label>
          <input id="m-g-title" type="text" value="${esc(item.title)}" />
        </div>
        <div class="eb-field">
          <label>学科</label>
          <select id="m-g-subj">
            ${SUBJECTS.map(s => `<option value="${s}" ${item.subject === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="eb-field">
          <label>册别 / 年级</label>
          <input id="m-g-grade" type="text" value="${esc(item.grade)}" />
        </div>
        <div class="eb-field full">
          <label>备注说明</label>
          <textarea id="m-g-notes" rows="3">${esc(item.notes)}</textarea>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button class="btn" id="m-cancel">取消</button>
        <button class="btn btn-eb" id="m-save">保存修改</button>
      </div>
    `);
    document.getElementById('m-close').addEventListener('click', closeModal);
    document.getElementById('m-cancel').addEventListener('click', closeModal);
    document.getElementById('m-save').addEventListener('click', async () => {
      try {
        await api(`/api/ebooks/generated/${item.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: document.getElementById('m-g-title').value.trim(),
            subject: document.getElementById('m-g-subj').value,
            grade: document.getElementById('m-g-grade').value.trim(),
            notes: document.getElementById('m-g-notes').value.trim()
          })
        });
        await refreshGenerated();
        closeModal();
        toastFn('✓ 新 PDF 信息已更新');
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });
  }

  function openAppendPagesModal() {
    if (!eb.books.length) {
      toastFn('请先导入至少一本 PDF 电子课本');
      return;
    }
    openModal(`
      <div class="modal-header">
        <h3 style="font-size:16px;font-weight:800;">从已导入课本按页码批量追加</h3>
        <button class="btn" id="m-close" style="padding:4px 10px;">✕</button>
      </div>
      <div class="eb-form-grid">
        <div class="eb-field full">
          <label>选择电子课本</label>
          <select id="m-ap-book">
            ${eb.books.map(b => `<option value="${b.id}">${esc(b.title)}（共 ${b.page_count} 页）</option>`).join('')}
          </select>
        </div>
        <div class="eb-field full">
          <label>页码范围（支持逗号与区间）</label>
          <input id="m-ap-range" type="text" placeholder="例如：1-10, 15, 20-25" />
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button class="btn" id="m-cancel">取消</button>
        <button class="btn btn-eb" id="m-confirm">追加到合成清单</button>
      </div>
    `);
    document.getElementById('m-close').addEventListener('click', closeModal);
    document.getElementById('m-cancel').addEventListener('click', closeModal);
    document.getElementById('m-confirm').addEventListener('click', async () => {
      const bookId = Number(document.getElementById('m-ap-book').value);
      const book = eb.books.find(b => b.id === bookId);
      if (!book) return;
      const pages = parsePageRanges(document.getElementById('m-ap-range').value, book.page_count || 1);
      if (!pages.length) {
        toastFn(`请输入有效页码（1 ~ ${book.page_count}）`);
        return;
      }
      const btn = document.getElementById('m-confirm');
      btn.disabled = true;
      btn.textContent = '追加中...';
      try {
        const doc = await loadBookPdfDoc(book.id);
        for (let i = 0; i < pages.length; i++) {
          const p = pages[i];
          const thumb = i < 12 ? await renderPdfPageThumb(doc, p, 120) : '';
          eb.queue.push({
            uid: uid(),
            bookId: book.id,
            bookTitle: book.title,
            page: p,
            mode: 'full',
            crop: null,
            rotate: 0,
            thumb
          });
        }
        saveQueueToDb(true);
        closeModal();
        toastFn(`✓ 已从《${book.title}》追加 ${pages.length} 页`);
        renderShell();
      } catch (err) {
        toastFn(err.message);
        btn.disabled = false;
        btn.textContent = '追加到合成清单';
      }
    });
  }

  /** 交互式 PDF 页面擦除编辑弹窗（框选擦除 / 画笔涂擦 / 吸管取色 / 批量同步到多页 / 无损写回 PDF） */
  async function openPdfEraseModal(item) {
    let curPage = 1;
    let totalPages = Math.max(1, item.page_count || 1);
    let zoom = 1.0;
    let mode = 'rect'; // 'rect' | 'brush' | 'eyedropper'
    let prevDrawMode = 'rect';
    let brushPx = 22;
    let eraseColor = '#ffffff';
    let saveMode = 'overwrite';
    let doc = null;

    // 每页的擦除操作栈：{ [pageNum]: [{ type:'rect', x, y, w, h, color } | { type:'brush', r, pts, color }] }
    const opsByPage = {};
    const getPageOps = (pg) => {
      if (!opsByPage[pg]) opsByPage[pg] = [];
      return opsByPage[pg];
    };

    openModal(`
      <div class="modal-header" style="flex-wrap:wrap;gap:10px;">
        <div>
          <h3 style="font-size:16.5px;font-weight:900;">🧹 PDF 编辑擦除 · ${esc(item.title)}</h3>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
            拖动框选或画笔涂抹即可擦除页面中的图标、水印或多余标注；全彩页可先点「💧 吸管取色」吸取背景色后无缝擦除（无损写回原 PDF）
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn" id="pfe-zout" style="padding:4px 9px;">－</button>
          <span id="pfe-zlbl" style="font-family:var(--font-mono);font-size:12.5px;min-width:44px;text-align:center;font-weight:700;">100%</span>
          <button type="button" class="btn" id="pfe-zin" style="padding:4px 9px;">＋</button>
          <button type="button" class="btn" id="pfe-zfit" style="padding:4px 9px;font-size:12px;">适应窗口</button>
          <button type="button" class="btn" id="pfe-close" style="padding:4px 11px;font-size:12.5px;">取消</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;background:#0f172a;color:#fff;padding:8px 14px;border-radius:12px;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost-dark" id="pfe-prev" style="padding:4px 10px;font-size:12px;">◀ 上一页</button>
          <span style="font-size:12px;color:#cbd5e1;">第</span>
          <input id="pfe-pg-in" class="eb-page-jump-input" type="number" min="1" max="${totalPages}" value="1" />
          <span id="pfe-pg-total" style="font-size:12px;color:#cbd5e1;">/ ${totalPages} 页</span>
          <button type="button" class="btn btn-ghost-dark" id="pfe-next" style="padding:4px 10px;font-size:12px;">下一页 ▶</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span id="pfe-summary-badge" style="font-size:12px;color:#fdba74;font-weight:700;">本页 0 处 · 全书共 0 处擦除</span>
          <button type="button" class="btn btn-ghost-dark" id="pfe-sync-pages" style="padding:4px 10px;font-size:12px;" title="把当前页的擦除区域同步应用到所有页或指定页码范围（适合批量去除每页同位置图标/角标）">📋 同步本页擦除到其他页</button>
        </div>
      </div>

      <div class="eb-fe-toolbar">
        <div class="eb-fe-group">
          <button type="button" class="btn eb-fe-tool active" id="pfe-mode-rect" title="按住左键拉出矩形一键覆盖擦除图标或角标">⬜ 框选擦除</button>
          <button type="button" class="btn eb-fe-tool" id="pfe-mode-brush" title="按住左键自由涂抹擦除">🖌 画笔涂擦</button>
          <button type="button" class="btn eb-fe-tool" id="pfe-mode-dropper" title="点击页面上的背景颜色进行取色，用于彩色底纹上无缝擦除图标">💧 吸管取色</button>
        </div>

        <div class="eb-fe-group">
          <span style="font-size:12px;color:var(--text-secondary);">擦除色</span>
          <input type="color" id="pfe-color" class="eb-fe-color-dot" value="#ffffff" title="点击自定义擦除填充色" />
          <button type="button" class="btn" id="pfe-color-white" style="padding:3px 8px;font-size:11.5px;">纯白</button>
        </div>

        <div class="eb-fe-group" id="pfe-brush-ctl" style="display:none;">
          <span style="font-size:12px;color:var(--text-secondary);">笔刷</span>
          <input type="range" id="pfe-brush-size" min="6" max="60" step="2" value="${brushPx}" style="width:86px;accent-color:var(--eb-primary);cursor:pointer;" />
          <strong id="pfe-brush-val" style="font-size:12px;font-family:var(--font-mono);min-width:34px;">${brushPx}px</strong>
          <button type="button" class="btn pfe-bsize" data-bsize="10" style="padding:3px 7px;font-size:11.5px;">小</button>
          <button type="button" class="btn pfe-bsize" data-bsize="22" style="padding:3px 7px;font-size:11.5px;">中</button>
          <button type="button" class="btn pfe-bsize" data-bsize="40" style="padding:3px 7px;font-size:11.5px;">大</button>
        </div>

        <div class="eb-fe-group" style="margin-left:auto;">
          <button type="button" class="btn" id="pfe-undo" style="padding:4px 10px;font-size:12px;" disabled>↩ 撤销</button>
          <button type="button" class="btn btn-danger-soft" id="pfe-clear-pg" style="padding:4px 10px;font-size:12px;" disabled>清空本页</button>
        </div>
      </div>

      <div id="pfe-viewport" style="background:#1e293b;border-radius:12px;padding:16px;text-align:center;height:52vh;overflow:auto;">
        <div style="position:relative;display:inline-block;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,0.4);line-height:0;">
          <canvas id="pfe-canvas" class="eb-cursor-crosshair" style="display:block;touch-action:none;"></canvas>
        </div>
      </div>

      <div style="margin-top:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:12.5px;">
          <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="radio" name="pfe-save-mode" value="overwrite" checked />
            覆盖保存原 PDF
          </label>
          <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
            <input type="radio" name="pfe-save-mode" value="copy" />
            另存为新 PDF
          </label>
          <input id="pfe-copy-name" type="text" value="${esc(item.title)}（擦除版）" style="display:none;padding:5px 9px;border-radius:8px;border:1.5px solid var(--border-subtle);font-size:12.5px;width:210px;" />
        </div>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn" id="pfe-cancel">取消</button>
          <button type="button" class="btn btn-eb" id="pfe-save" disabled>✓ 保存擦除效果到 PDF</button>
        </div>
      </div>
    `, true);

    const canvas = document.getElementById('pfe-canvas');
    const ctx = canvas.getContext('2d');
    const viewportEl = document.getElementById('pfe-viewport');
    const zoomLbl = document.getElementById('pfe-zlbl');
    const pgInput = document.getElementById('pfe-pg-in');
    const summaryBadge = document.getElementById('pfe-summary-badge');
    const undoBtn = document.getElementById('pfe-undo');
    const clearPgBtn = document.getElementById('pfe-clear-pg');
    const saveBtn = document.getElementById('pfe-save');
    const colorInput = document.getElementById('pfe-color');
    const brushCtl = document.getElementById('pfe-brush-ctl');
    const brushSlider = document.getElementById('pfe-brush-size');
    const brushVal = document.getElementById('pfe-brush-val');
    const btnRect = document.getElementById('pfe-mode-rect');
    const btnBrush = document.getElementById('pfe-mode-brush');
    const btnDropper = document.getElementById('pfe-mode-dropper');
    const copyNameEl = document.getElementById('pfe-copy-name');

    // 离屏高清底图 canvas（供快速重绘和吸管取色）
    const baseCanvas = document.createElement('canvas');
    const baseCtx = baseCanvas.getContext('2d', { willReadFrequently: true });
    let imgW = 600;
    let imgH = 800;
    let dragging = false;
    let startPt = null;
    let curRect = null;
    let curBrush = null;
    let hoverPt = null;

    function countAllOps() {
      let total = 0;
      let pages = 0;
      for (const ops of Object.values(opsByPage)) {
        if (ops && ops.length > 0) {
          pages++;
          total += ops.length;
        }
      }
      return { total, pages };
    }

    function updateUiState() {
      const pageOps = getPageOps(curPage);
      const { total, pages } = countAllOps();
      summaryBadge.textContent = `本页 ${pageOps.length} 处 · 全书 ${pages} 页共 ${total} 处擦除`;
      undoBtn.disabled = pageOps.length === 0;
      clearPgBtn.disabled = pageOps.length === 0;
      saveBtn.disabled = total === 0;
      saveBtn.textContent = total === 0
        ? '✓ 保存擦除效果到 PDF'
        : `✓ 保存 ${pages} 页（${total} 处擦除）到 PDF`;
    }

    function drawOpsOnCtx(targetCtx, w, h, ops) {
      if (!Array.isArray(ops) || !ops.length) return;
      const maxDim = Math.max(w, h);
      for (const op of ops) {
        targetCtx.save();
        const col = op.color || '#ffffff';
        if (op.type === 'rect') {
          targetCtx.fillStyle = col;
          targetCtx.fillRect(op.x * w, op.y * h, op.w * w, op.h * h);
        } else if (op.type === 'brush' && Array.isArray(op.pts) && op.pts.length > 0) {
          const rPx = Math.max(1.5, (op.r || 0.01) * maxDim);
          targetCtx.strokeStyle = col;
          targetCtx.fillStyle = col;
          targetCtx.lineCap = 'round';
          targetCtx.lineJoin = 'round';
          targetCtx.lineWidth = rPx * 2;
          if (op.pts.length === 1) {
            targetCtx.beginPath();
            targetCtx.arc(op.pts[0][0] * w, op.pts[0][1] * h, rPx, 0, Math.PI * 2);
            targetCtx.fill();
          } else {
            targetCtx.beginPath();
            targetCtx.moveTo(op.pts[0][0] * w, op.pts[0][1] * h);
            for (let i = 1; i < op.pts.length; i++) {
              targetCtx.lineTo(op.pts[i][0] * w, op.pts[i][1] * h);
            }
            targetCtx.stroke();
          }
        }
        targetCtx.restore();
      }
    }

    function redraw() {
      if (!imgW || !imgH) return;
      ctx.clearRect(0, 0, imgW, imgH);
      ctx.drawImage(baseCanvas, 0, 0, imgW, imgH);
      drawOpsOnCtx(ctx, imgW, imgH, getPageOps(curPage));
      if (curBrush) {
        drawOpsOnCtx(ctx, imgW, imgH, [curBrush]);
      }
      if (mode === 'rect' && curRect && curRect.w > 0 && curRect.h > 0) {
        ctx.save();
        ctx.fillStyle = eraseColor;
        ctx.globalAlpha = 0.78;
        ctx.fillRect(curRect.x * imgW, curRect.y * imgH, curRect.w * imgW, curRect.h * imgH);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = Math.max(1.5, 2 / zoom);
        ctx.setLineDash([Math.max(4, 6 / zoom), Math.max(3, 4 / zoom)]);
        ctx.strokeRect(curRect.x * imgW, curRect.y * imgH, curRect.w * imgW, curRect.h * imgH);
        ctx.restore();
      }
      if (mode === 'brush' && hoverPt) {
        const radius = Math.max(2, (brushPx / 2) / zoom);
        ctx.save();
        ctx.beginPath();
        ctx.arc(hoverPt.x * imgW, hoverPt.y * imgH, radius, 0, Math.PI * 2);
        ctx.fillStyle = eraseColor;
        ctx.globalAlpha = 0.45;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = Math.max(1.2, 1.8 / zoom);
        ctx.stroke();
        ctx.restore();
      }
    }

    function applyZoom(nextZoom) {
      zoom = Math.max(0.25, Math.min(3.5, +Number(nextZoom).toFixed(2)));
      canvas.style.width = `${Math.max(80, Math.round(imgW * zoom))}px`;
      canvas.style.height = `${Math.max(80, Math.round(imgH * zoom))}px`;
      zoomLbl.textContent = `${Math.round(zoom * 100)}%`;
      redraw();
    }

    function fitToViewport() {
      const availW = Math.max(240, (viewportEl.clientWidth || 820) - 40);
      const availH = Math.max(220, (viewportEl.clientHeight || 420) - 40);
      const fitScale = Math.min(availW / imgW, availH / imgH, 1.8);
      applyZoom(fitScale);
    }

    async function loadPageToCanvas(pgNum, autoFit = false) {
      if (!doc) return;
      curPage = Math.max(1, Math.min(totalPages, pgNum));
      pgInput.value = curPage;
      const page = await doc.getPage(curPage);
      const baseVp = page.getViewport({ scale: 1 });
      const renderScale = Math.min(2.2, Math.max(1.2, 1100 / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale: renderScale });
      imgW = Math.floor(vp.width);
      imgH = Math.floor(vp.height);
      baseCanvas.width = imgW;
      baseCanvas.height = imgH;
      canvas.width = imgW;
      canvas.height = imgH;
      baseCtx.fillStyle = '#ffffff';
      baseCtx.fillRect(0, 0, imgW, imgH);
      await page.render({ canvasContext: baseCtx, viewport: vp }).promise;
      if (autoFit) fitToViewport();
      else applyZoom(zoom);
      updateUiState();
    }

    function setMode(nextMode) {
      mode = nextMode;
      if (nextMode === 'rect' || nextMode === 'brush') prevDrawMode = nextMode;
      btnRect.classList.toggle('active', mode === 'rect');
      btnBrush.classList.toggle('active', mode === 'brush');
      btnDropper.classList.toggle('active', mode === 'eyedropper');
      brushCtl.style.display = mode === 'brush' ? 'inline-flex' : 'none';
      canvas.classList.toggle('eb-cursor-dropper', mode === 'eyedropper');
      canvas.classList.toggle('eb-cursor-crosshair', mode !== 'eyedropper');
      redraw();
    }

    function getNormPt(e) {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))),
        y: Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)))
      };
    }

    function rgbToHex(r, g, b) {
      const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
      return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }

    canvas.onpointerdown = (e) => {
      if (e.button !== 0) return;
      const pt = getNormPt(e);
      hoverPt = pt;
      if (mode === 'eyedropper') {
        const px = Math.min(imgW - 1, Math.max(0, Math.floor(pt.x * imgW)));
        const py = Math.min(imgH - 1, Math.max(0, Math.floor(pt.y * imgH)));
        const data = baseCtx.getImageData(px, py, 1, 1).data;
        eraseColor = rgbToHex(data[0], data[1], data[2]);
        colorInput.value = eraseColor;
        toastFn(`✓ 已吸取背景色 ${eraseColor.toUpperCase()}，已自动切回擦除工具`);
        setMode(prevDrawMode);
        return;
      }

      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      if (mode === 'rect') {
        startPt = pt;
        curRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
      } else {
        const radiusPx = Math.max(2, (brushPx / 2) / zoom);
        const rNorm = radiusPx / Math.max(imgW, imgH);
        curBrush = { type: 'brush', r: rNorm, color: eraseColor, pts: [[pt.x, pt.y]] };
      }
      redraw();
    };

    canvas.onpointermove = (e) => {
      const pt = getNormPt(e);
      hoverPt = pt;
      if (!dragging) {
        if (mode === 'brush') redraw();
        return;
      }
      if (mode === 'rect' && startPt) {
        curRect = {
          x: Math.min(startPt.x, pt.x),
          y: Math.min(startPt.y, pt.y),
          w: Math.abs(pt.x - startPt.x),
          h: Math.abs(pt.y - startPt.y)
        };
      } else if (mode === 'brush' && curBrush) {
        const last = curBrush.pts[curBrush.pts.length - 1];
        const dx = (pt.x - last[0]) * imgW;
        const dy = (pt.y - last[1]) * imgH;
        if (dx * dx + dy * dy >= 9) {
          curBrush.pts.push([pt.x, pt.y]);
        }
      }
      redraw();
    };

    canvas.onpointerleave = () => {
      if (!dragging) {
        hoverPt = null;
        if (mode === 'brush') redraw();
      }
    };

    canvas.onpointerup = () => {
      if (!dragging) return;
      dragging = false;
      const pageOps = getPageOps(curPage);
      if (mode === 'rect' && curRect) {
        if (curRect.w * imgW >= 3 && curRect.h * imgH >= 3) {
          pageOps.push({
            type: 'rect',
            x: +curRect.x.toFixed(5),
            y: +curRect.y.toFixed(5),
            w: +curRect.w.toFixed(5),
            h: +curRect.h.toFixed(5),
            color: eraseColor
          });
          updateUiState();
        }
        curRect = null;
        startPt = null;
      } else if (mode === 'brush' && curBrush) {
        curBrush.pts = curBrush.pts.map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]);
        curBrush.r = +curBrush.r.toFixed(5);
        pageOps.push(curBrush);
        curBrush = null;
        updateUiState();
      }
      redraw();
    };

    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        const pageOps = getPageOps(curPage);
        if (pageOps.length > 0) {
          e.preventDefault();
          pageOps.pop();
          updateUiState();
          redraw();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const cleanup = () => {
      window.removeEventListener('keydown', onKeyDown);
      if (doc) {
        try { doc.destroy(); } catch (_) {}
        doc = null;
      }
      closeModal();
    };

    document.getElementById('pfe-close').addEventListener('click', cleanup);
    document.getElementById('pfe-cancel').addEventListener('click', cleanup);
    document.getElementById('pfe-zin').addEventListener('click', () => applyZoom(zoom + 0.2));
    document.getElementById('pfe-zout').addEventListener('click', () => applyZoom(zoom - 0.2));
    document.getElementById('pfe-zfit').addEventListener('click', fitToViewport);
    document.getElementById('pfe-prev').addEventListener('click', () => { if (curPage > 1) loadPageToCanvas(curPage - 1); });
    document.getElementById('pfe-next').addEventListener('click', () => { if (curPage < totalPages) loadPageToCanvas(curPage + 1); });
    pgInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadPageToCanvas(Number(pgInput.value) || 1); });
    pgInput.addEventListener('change', () => loadPageToCanvas(Number(pgInput.value) || 1));

    btnRect.addEventListener('click', () => setMode('rect'));
    btnBrush.addEventListener('click', () => setMode('brush'));
    btnDropper.addEventListener('click', () => {
      setMode('eyedropper');
      toastFn('请直接点击 PDF 页面上需要吸取的背景颜色');
    });

    colorInput.addEventListener('input', () => {
      eraseColor = colorInput.value || '#ffffff';
      redraw();
    });
    document.getElementById('pfe-color-white').addEventListener('click', () => {
      eraseColor = '#ffffff';
      colorInput.value = '#ffffff';
      redraw();
    });

    brushSlider.addEventListener('input', () => {
      brushPx = Number(brushSlider.value) || 22;
      brushVal.textContent = `${brushPx}px`;
      redraw();
    });
    document.querySelectorAll('.pfe-bsize').forEach(b => {
      b.addEventListener('click', () => {
        brushPx = Number(b.dataset.bsize) || 22;
        brushSlider.value = String(brushPx);
        brushVal.textContent = `${brushPx}px`;
        redraw();
      });
    });

    undoBtn.addEventListener('click', () => {
      const pageOps = getPageOps(curPage);
      if (pageOps.length) {
        pageOps.pop();
        updateUiState();
        redraw();
      }
    });
    clearPgBtn.addEventListener('click', () => {
      opsByPage[curPage] = [];
      updateUiState();
      redraw();
    });

    // 同步本页擦除到其他页（批量去页眉/角标/图标）
    document.getElementById('pfe-sync-pages').addEventListener('click', () => {
      const curOps = getPageOps(curPage);
      if (!curOps.length) {
        toastFn('请先在当前页框选或涂抹至少 1 处擦除区域');
        return;
      }
      const raw = prompt(
        `将当前第 ${curPage} 页的 ${curOps.length} 处擦除同步应用到哪些页？\n输入页码范围（如 1-${totalPages}）、all（全部页）、odd（奇数页）或 even（偶数页）：`,
        `1-${totalPages}`
      );
      if (!raw || !raw.trim()) return;
      const val = raw.trim().toLowerCase();
      let targets = [];
      if (val === 'all' || val === '全部') {
        for (let p = 1; p <= totalPages; p++) targets.push(p);
      } else if (val === 'odd' || val === '奇数') {
        for (let p = 1; p <= totalPages; p += 2) targets.push(p);
      } else if (val === 'even' || val === '偶数') {
        for (let p = 2; p <= totalPages; p += 2) targets.push(p);
      } else {
        targets = parsePageRanges(raw, totalPages);
      }
      targets = targets.filter(p => p !== curPage);
      if (!targets.length) {
        toastFn('未匹配到其他有效页码');
        return;
      }
      for (const p of targets) {
        const dst = getPageOps(p);
        curOps.forEach(op => dst.push(JSON.parse(JSON.stringify(op))));
      }
      updateUiState();
      toastFn(`✓ 已将本页擦除同步应用到其他 ${targets.length} 页`);
    });

    document.querySelectorAll('input[name="pfe-save-mode"]').forEach(r => {
      r.addEventListener('change', () => {
        saveMode = r.value;
        copyNameEl.style.display = saveMode === 'copy' ? 'inline-block' : 'none';
      });
    });

    saveBtn.addEventListener('click', async () => {
      const { total } = countAllOps();
      if (total === 0) return;
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<span class="eb-spinner"></span> 正在无损写入 PDF...`;
      try {
        // 如果第 1 页有擦除，用擦除后的画布生成新封面缩略图
        let coverData = '';
        if (opsByPage[1] && opsByPage[1].length > 0 && doc) {
          const p1 = await doc.getPage(1);
          const bvp = p1.getViewport({ scale: 1 });
          const sc = 200 / Math.max(100, bvp.width);
          const vp = p1.getViewport({ scale: sc });
          const cc = document.createElement('canvas');
          cc.width = Math.max(1, Math.floor(vp.width));
          cc.height = Math.max(1, Math.floor(vp.height));
          const cctx = cc.getContext('2d');
          cctx.fillStyle = '#ffffff';
          cctx.fillRect(0, 0, cc.width, cc.height);
          await p1.render({ canvasContext: cctx, viewport: vp }).promise;
          drawOpsOnCtx(cctx, cc.width, cc.height, opsByPage[1]);
          coverData = cc.toDataURL('image/jpeg', 0.8);
        }

        const res = await api(`/api/ebooks/generated/${item.id}/erase`, {
          method: 'POST',
          body: JSON.stringify({
            opsByPage,
            saveMode,
            newTitle: copyNameEl.value.trim(),
            cover_data: coverData
          })
        });
        await refreshCoreData();
        cleanup();
        toastFn(saveMode === 'copy'
          ? `✓ 已擦除 ${res.editedPages} 页（共 ${res.totalOpsApplied} 处）并另存为《${res.item.title}》`
          : `✓ 已保存擦除效果（${res.editedPages} 页共 ${res.totalOpsApplied} 处）到《${res.item.title}》`);
        renderShell();
      } catch (err) {
        toastFn(err.message || '保存擦除失败');
        updateUiState();
      }
    });

    try {
      const pdfjs = await getPdfJs();
      const ver = encodeURIComponent(item.file_path || item.updated_at || '');
      doc = await pdfjs.getDocument(pdfDocParams(`/api/ebooks/generated/${item.id}/file?v=${ver}`)).promise;
      totalPages = doc.numPages || item.page_count || 1;
      pgInput.max = totalPages;
      document.getElementById('pfe-pg-total').textContent = `/ ${totalPages} 页`;
      await loadPageToCanvas(1, true);
    } catch (err) {
      viewportEl.innerHTML = `<div style="color:#fca5a5;padding:40px;">加载 PDF 失败：${esc(err.message)}</div>`;
    }
  }

  /** PDF 清晰度增强入口：默认进入「🤖 大模型识图转纯矢量 PDF」，支持一键切换另外两种模式 */
  function openPdfEnhanceModal(target, initialPage = 1) {
    return openPdfVisionTextModal(target, initialPage);
  }

  /**
   * 文档级高清图像增强核心算法（纯本地实时处理，零错字、完整保留公式/符号/表格线）：
   * 1) 积分图局部光照归一化（自动漂白不均匀灰底与扫描阴影）
   * 2) 3x3 Unsharp Mask 锐化（去除扫描模糊与边缘发虚）
   * 3) 可选柔化笔画加粗（针对细淡宋体/印刷偏浅的扫描讲义）
   * 4) 打印级黑白场色阶曲线（灰底纯白化、文字墨色加黑、保留边缘抗锯齿）
   */
  function applyDocumentClarityToCanvas(srcCanvas, dstCanvas, cfg) {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    dstCanvas.width = w;
    dstCanvas.height = h;
    const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const dctx = dstCanvas.getContext('2d');
    const srcImg = sctx.getImageData(0, 0, w, h);
    const sd = srcImg.data;
    const outImg = dctx.createImageData(w, h);
    const od = outImg.data;
    const n = w * h;

    const lum = new Float32Array(n);
    const sat = new Uint8Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = sd[p];
      const g = sd[p + 1];
      const b = sd[p + 2];
      lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
      sat[i] = maxC - minC;
    }

    // 1) 积分图计算局部背景亮度（将暗字截断在 >=140，准确估算纸张底色）
    const deShadow = cfg.preset === 'color_book' ? 0.45 : 0.88;
    const rad = Math.max(16, Math.min(64, Math.round(Math.min(w, h) * 0.025)));
    const integral = new Float64Array((w + 1) * (h + 1));
    const stride = w + 1;
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      const rowOff = y * w;
      const curRow = (y + 1) * stride;
      const prevRow = y * stride;
      for (let x = 0; x < w; x++) {
        const v = lum[rowOff + x];
        rowSum += v < 145 ? 145 : v;
        integral[curRow + x + 1] = integral[prevRow + x + 1] + rowSum;
      }
    }

    const norm = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const y0 = y - rad < 0 ? 0 : y - rad;
      const y1 = y + rad >= h ? h - 1 : y + rad;
      const r0 = y0 * stride;
      const r1 = (y1 + 1) * stride;
      const dy = y1 - y0 + 1;
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const x0 = x - rad < 0 ? 0 : x - rad;
        const x1 = x + rad >= w ? w - 1 : x + rad;
        const area = (x1 - x0 + 1) * dy;
        const localBg = (integral[r1 + x1 + 1] - integral[r0 + x1 + 1] - integral[r1 + x0] + integral[r0 + x0]) / area;
        const idx = rowOff + x;
        const l = lum[idx];
        const bg = localBg > 130 ? localBg : 130;
        const divided = (l / bg) * 255;
        const clamped = divided > 255 ? 255 : divided;
        norm[idx] = l * (1 - deShadow) + clamped * deShadow;
      }
    }

    // 2) 3x3 Unsharp Mask 锐化（消除扫描发虚与边缘模糊）
    const sharpAmt = (Math.max(0, Math.min(100, Number(cfg.sharpness) || 0)) / 100) * 2.3;
    const sharp = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < h - 1 ? y + 1 : h - 1;
      const rowOff = y * w;
      const rowM = ym * w;
      const rowP = yp * w;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < w - 1 ? x + 1 : w - 1;
        const c = norm[rowOff + x];
        const blur = (
          c * 4 +
          (norm[rowOff + xm] + norm[rowOff + xp] + norm[rowM + x] + norm[rowP + x]) * 2 +
          (norm[rowM + xm] + norm[rowM + xp] + norm[rowP + xm] + norm[rowP + xp])
        ) * 0.0625;
        let v = c + sharpAmt * (c - blur);
        if (v < 0) v = 0;
        else if (v > 255) v = 255;
        sharp[rowOff + x] = v;
      }
    }

    // 3) 可选柔化笔画加粗（针对细淡宋体，保留抗锯齿不发糊）
    const thickenLevel = Number(cfg.thicken) || 0; // 0 | 1 | 2
    let work = sharp;
    if (thickenLevel > 0) {
      const alpha = thickenLevel >= 2 ? 0.62 : 0.34;
      const thick = new Float32Array(n);
      for (let y = 0; y < h; y++) {
        const ym = y > 0 ? y - 1 : 0;
        const yp = y < h - 1 ? y + 1 : h - 1;
        const rowOff = y * w;
        const rowM = ym * w;
        const rowP = yp * w;
        for (let x = 0; x < w; x++) {
          const xm = x > 0 ? x - 1 : 0;
          const xp = x < w - 1 ? x + 1 : w - 1;
          const c = sharp[rowOff + x];
          let mn = c;
          const a1 = sharp[rowOff + xm]; if (a1 < mn) mn = a1;
          const a2 = sharp[rowOff + xp]; if (a2 < mn) mn = a2;
          const a3 = sharp[rowM + x]; if (a3 < mn) mn = a3;
          const a4 = sharp[rowP + x]; if (a4 < mn) mn = a4;
          thick[rowOff + x] = c * (1 - alpha) + mn * alpha;
        }
      }
      work = thick;
    }

    // 4) 打印级黑白场色阶曲线（去底灰 + 文字加黑）
    const whitePt = Math.max(150, Math.min(252, Number(cfg.whitePt) || 222));
    const darkness = Math.max(0, Math.min(100, Number(cfg.darkness) || 55));
    const blackPt = Math.min(whitePt - 25, 12 + darkness * 1.12);
    const span = Math.max(10, whitePt - blackPt);
    const gamma = 1.0 + (darkness / 100) * 1.15;
    const isBw = cfg.preset === 'bw_print';
    const isColorBook = cfg.preset === 'color_book';

    // 预计算 256 级查找表，极速渲染
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      if (v >= whitePt) {
        lut[v] = 255;
      } else if (v <= blackPt) {
        lut[v] = 0;
      } else {
        const t = (v - blackPt) / span;
        lut[v] = Math.max(0, Math.min(255, Math.round(Math.pow(t, gamma) * 255)));
      }
    }

    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const wv = work[i];
      const idx255 = wv < 0 ? 0 : (wv > 255 ? 255 : (wv + 0.5) | 0);
      const outL = lut[idx255];

      if (isBw) {
        od[p] = outL;
        od[p + 1] = outL;
        od[p + 2] = outL;
        od[p + 3] = 255;
      } else {
        const s = sat[i];
        const satThresh = isColorBook ? 14 : 26;
        if (s <= satThresh) {
          od[p] = outL;
          od[p + 1] = outL;
          od[p + 2] = outL;
          od[p + 3] = 255;
        } else {
          // 保留彩色插图/红蓝标注色相，仅按亮度增益清晰化并微提饱和度
          const origL = lum[i] > 1 ? lum[i] : 1;
          const ratio = outL / origL;
          const boost = isColorBook ? 1.06 : 1.02;
          let rr = sd[p] * ratio;
          let gg = sd[p + 1] * ratio;
          let bb = sd[p + 2] * ratio;
          const mid = 0.299 * rr + 0.587 * gg + 0.114 * bb;
          rr = mid + (rr - mid) * boost;
          gg = mid + (gg - mid) * boost;
          bb = mid + (bb - mid) * boost;
          od[p] = rr < 0 ? 0 : (rr > 255 ? 255 : rr | 0);
          od[p + 1] = gg < 0 ? 0 : (gg > 255 ? 255 : gg | 0);
          od[p + 2] = bb < 0 ? 0 : (bb > 255 ? 255 : bb | 0);
          od[p + 3] = 255;
        }
      }
    }

    dctx.putImageData(outImg, 0, 0);
  }

  /** PDF 直接高清增强弹窗（零错字 · 实时对比 · 一键全书批处理） */
  async function openPdfDirectClarityModal(target, initialPage = 1) {
    const kind = target.kind === 'book' ? 'book' : 'generated';
    const item = target.item;
    const ver = encodeURIComponent(item.file_path || item.updated_at || '');
    const pdfUrl = kind === 'book'
      ? `/api/ebooks/books/${item.id}/file?v=${ver}`
      : `/api/ebooks/generated/${item.id}/file?v=${ver}`;
    const saveEndpoint = kind === 'book'
      ? `/api/ebooks/books/${item.id}/enhance-clarity`
      : `/api/ebooks/generated/${item.id}/enhance-clarity`;

    const PRESETS = {
      bw_print: {
        name: '🖨️ 黑白极致清晰（推荐·讲义/试卷）',
        desc: '纯白去灰底 + 锐利纯黑文字与表格线，零压缩伪影，打印最清晰',
        sharpness: 75,
        darkness: 60,
        whitePt: 220,
        thicken: 1
      },
      doc_sharp: {
        name: '📄 文档智能高清（保留彩色标注）',
        desc: '自动漂白纸张灰底、加深黑字，同时完整保留红笔/蓝字等彩色内容',
        sharpness: 65,
        darkness: 50,
        whitePt: 224,
        thicken: 1
      },
      color_book: {
        name: '🎨 全彩课本去灰锐化',
        desc: '温和去黄去灰并提升清晰度，保护全彩教材插图色彩自然',
        sharpness: 45,
        darkness: 25,
        whitePt: 236,
        thicken: 0
      }
    };

    let curPage = Math.max(1, Number(initialPage) || 1);
    let totalPages = Math.max(1, item.page_count || 1);
    let zoom = 1.0;
    let doc = null;
    let compareOrig = false;
    let splitCompare = false;
    let busy = false;
    let saveMode = 'overwrite';
    let applyScope = totalPages <= 40 ? 'all' : 'current';
    let outputDpi = 220;

    const cfg = {
      preset: 'bw_print',
      sharpness: PRESETS.bw_print.sharpness,
      darkness: PRESETS.bw_print.darkness,
      whitePt: PRESETS.bw_print.whitePt,
      thicken: PRESETS.bw_print.thicken
    };

    openModal(`
      <div class="modal-header" style="flex-wrap:wrap;gap:10px;margin-bottom:8px;">
        <div>
          <h3 style="font-size:16.5px;font-weight:900;">✨ PDF 提高清晰度 · ${esc(item.title)}</h3>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
            直接对扫描页面做局部去底灰、超清锐化与文字笔画加黑，<strong>100% 零错字</strong>，完整保留代码符号、公式与表格线
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn" id="clr-zout" style="padding:4px 9px;">－</button>
          <span id="clr-zlbl" style="font-family:var(--font-mono);font-size:12.5px;min-width:44px;text-align:center;font-weight:700;">100%</span>
          <button type="button" class="btn" id="clr-zin" style="padding:4px 9px;">＋</button>
          <button type="button" class="btn" id="clr-zfit" style="padding:4px 9px;font-size:12px;">适应窗口</button>
          <button type="button" class="btn" id="clr-close" style="padding:4px 11px;font-size:12.5px;">取消</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="eb-enh-mode-tabs">
          <button type="button" class="eb-enh-mode-tab active" id="clr-tab-direct">✨ 直接高清增强（免改字）</button>
          <button type="button" class="eb-enh-mode-tab" id="clr-tab-vision">🤖 大模型识图转纯矢量 PDF</button>
          <button type="button" class="eb-enh-mode-tab" id="clr-tab-ocr">🔤 原位矢量文字覆盖</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
          <button type="button" class="btn" id="clr-split-btn" style="padding:5px 11px;font-size:12px;">↔ 左右分屏对比</button>
          <button type="button" class="btn btn-primary-it" id="clr-hold-orig" style="padding:5px 11px;font-size:12px;">👁 按住对比原图</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;background:#0f172a;color:#fff;padding:8px 14px;border-radius:12px;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost-dark" id="clr-prev" style="padding:4px 10px;font-size:12px;">◀ 上一页</button>
          <span style="font-size:12px;color:#cbd5e1;">第</span>
          <input id="clr-pg-in" class="eb-page-jump-input" type="number" min="1" max="${totalPages}" value="${curPage}" />
          <span id="clr-pg-total" style="font-size:12px;color:#cbd5e1;">/ ${totalPages} 页</span>
          <button type="button" class="btn btn-ghost-dark" id="clr-next" style="padding:4px 10px;font-size:12px;">下一页 ▶</button>
        </div>
        <span id="clr-preview-tip" style="font-size:12px;color:#86efac;font-weight:700;">● 实时高清增强预览中（拖动右侧滑块即时生效）</span>
      </div>

      <div class="eb-ocr-layout">
        <div class="eb-ocr-stage" id="clr-stage">
          <div style="color:#94a3b8;padding:80px 40px;">正在渲染高清预览...</div>
        </div>

        <aside class="eb-ocr-sidebar">
          <div class="eb-ocr-sidebar-head">
            <strong style="font-size:13px;">清晰度增强参数</strong>
            <button type="button" class="btn" id="clr-reset" style="padding:3px 8px;font-size:11.5px;">恢复默认</button>
          </div>
          <div class="eb-clarity-panel">
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div style="font-size:12px;font-weight:800;color:var(--text-primary);">一键场景预设</div>
              ${Object.entries(PRESETS).map(([k, p]) => `
                <button type="button" class="eb-clarity-preset ${k === cfg.preset ? 'active' : ''}" data-clr-preset="${k}">
                  <div style="font-size:12.5px;font-weight:800;color:var(--text-primary);">${p.name}</div>
                  <div style="font-size:11px;color:var(--text-muted);margin-top:2px;line-height:1.4;">${p.desc}</div>
                </button>
              `).join('')}
            </div>

            <div class="eb-clarity-slider-row">
              <div class="eb-clarity-slider-head"><span>锐化强度（消除模糊发虚）</span><span id="clr-val-sharp">${cfg.sharpness}%</span></div>
              <input type="range" id="clr-sharp" min="0" max="100" step="5" value="${cfg.sharpness}" />
            </div>

            <div class="eb-clarity-slider-row">
              <div class="eb-clarity-slider-head"><span>文字加黑加深（墨色更浓）</span><span id="clr-val-dark">${cfg.darkness}%</span></div>
              <input type="range" id="clr-dark" min="0" max="100" step="5" value="${cfg.darkness}" />
            </div>

            <div class="eb-clarity-slider-row">
              <div class="eb-clarity-slider-head"><span>去底灰阈值（越小漂白越彻底）</span><span id="clr-val-white">${cfg.whitePt}</span></div>
              <input type="range" id="clr-white" min="165" max="248" step="2" value="${cfg.whitePt}" />
            </div>

            <div style="display:flex;flex-direction:column;gap:5px;">
              <div style="font-size:12px;font-weight:700;color:var(--text-secondary);">细文字笔画加粗（适合淡宋体扫描件）</div>
              <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
                <button type="button" class="btn eb-fe-tool ${cfg.thicken === 0 ? 'active' : ''}" data-clr-thick="0" style="justify-content:center;">不加粗</button>
                <button type="button" class="btn eb-fe-tool ${cfg.thicken === 1 ? 'active' : ''}" data-clr-thick="1" style="justify-content:center;">轻度加粗</button>
                <button type="button" class="btn eb-fe-tool ${cfg.thicken === 2 ? 'active' : ''}" data-clr-thick="2" style="justify-content:center;">中度加粗</button>
              </div>
            </div>

            <div style="display:flex;flex-direction:column;gap:5px;">
              <div style="font-size:12px;font-weight:700;color:var(--text-secondary);">输出清晰度（分辨率）</div>
              <select id="clr-dpi" style="padding:6px 9px;border-radius:8px;border:1px solid var(--border-subtle);font-size:12.5px;background:#fff;">
                <option value="160">标准高清（160 DPI · 体积小/速度快）</option>
                <option value="220" selected>打印超清（220 DPI · 推荐清晰度）</option>
                <option value="300">极致超清（300 DPI · 印刷级锐利）</option>
              </select>
            </div>
          </div>
        </aside>
      </div>

      <div style="margin-top:12px;padding:10px 12px;background:var(--bg-surface-soft);border:1px solid var(--border-subtle);border-radius:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
        <div style="display:flex;flex-direction:column;gap:6px;font-size:12.5px;">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <strong style="color:var(--text-secondary);">处理范围：</strong>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-weight:700;">
              <input type="radio" name="clr-scope" value="all" ${applyScope === 'all' ? 'checked' : ''} /> 全部页面（共 ${totalPages} 页）
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-weight:700;">
              <input type="radio" name="clr-scope" value="current" ${applyScope === 'current' ? 'checked' : ''} /> 仅当前页（第 <span id="clr-scope-cur">${curPage}</span> 页）
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-weight:700;">
              <input type="radio" name="clr-scope" value="range" /> 指定页码
            </label>
            <input id="clr-range-in" type="text" placeholder="如 1-5, 8" value="1-${Math.min(totalPages, 10)}" style="display:none;padding:3px 8px;border-radius:7px;border:1px solid var(--border-subtle);font-size:12px;width:120px;" />
          </div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <strong style="color:var(--text-secondary);">保存方式：</strong>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="clr-save-mode" value="overwrite" checked /> 覆盖更新当前 PDF
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="clr-save-mode" value="copy" /> 另存为高清副本
            </label>
            <input id="clr-copy-title" type="text" value="${esc(item.title)}（高清增强版）" style="display:none;padding:3px 8px;border-radius:7px;border:1px solid var(--border-subtle);font-size:12px;min-width:210px;" />
          </div>
        </div>
        <button type="button" class="btn btn-eb" id="clr-save-btn" style="padding:9px 20px;font-size:13.5px;">
          ✨ 一键高清增强并保存 PDF
        </button>
      </div>
    `, 'xl');

    const cleanup = () => {
      if (doc) {
        try { doc.destroy(); } catch (_) {}
        doc = null;
      }
      if (origDoc) {
        try { origDoc.destroy(); } catch (_) {}
        origDoc = null;
      }
      closeModal();
    };
    document.getElementById('clr-close').addEventListener('click', cleanup);

    // 切换到大模型识图转纯矢量 PDF 模式
    document.getElementById('clr-tab-vision').addEventListener('click', () => {
      if (busy) return;
      const pg = curPage;
      cleanup();
      openPdfVisionTextModal(target, pg);
    });

    // 切换到原位矢量文字覆盖模式
    document.getElementById('clr-tab-ocr').addEventListener('click', () => {
      if (busy) return;
      const pg = curPage;
      cleanup();
      openPdfOcrVectorModal(target, pg);
    });

    const stageEl = document.getElementById('clr-stage');
    const pgInputEl = document.getElementById('clr-pg-in');
    const tipEl = document.getElementById('clr-preview-tip');
    const saveBtn = document.getElementById('clr-save-btn');

    let origCanvas = null;
    let enhCanvas = null;
    let dispCanvas = null;
    let dispW = 0;
    let dispH = 0;

    function drawPreviewCanvas() {
      if (!origCanvas || !enhCanvas || !dispCanvas) return;
      const ctx = dispCanvas.getContext('2d');
      ctx.clearRect(0, 0, dispCanvas.width, dispCanvas.height);

      if (compareOrig) {
        ctx.drawImage(origCanvas, 0, 0);
        tipEl.textContent = '○ 当前显示：原始扫描页面（松开恢复高清效果）';
        tipEl.style.color = '#cbd5e1';
      } else if (splitCompare) {
        const half = Math.floor(dispCanvas.width / 2);
        ctx.drawImage(origCanvas, 0, 0, half, dispCanvas.height, 0, 0, half, dispCanvas.height);
        ctx.drawImage(enhCanvas, half, 0, dispCanvas.width - half, dispCanvas.height, half, 0, dispCanvas.width - half, dispCanvas.height);
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = Math.max(2, Math.round(dispCanvas.width / 450));
        ctx.beginPath();
        ctx.moveTo(half, 0);
        ctx.lineTo(half, dispCanvas.height);
        ctx.stroke();
        // 标签
        const pad = 12;
        const fontSize = Math.max(14, Math.round(dispCanvas.width / 55));
        ctx.font = `700 ${fontSize}px "Microsoft YaHei", sans-serif`;
        ctx.fillStyle = 'rgba(15,23,42,0.78)';
        ctx.fillRect(half - 78, pad, 70, fontSize + 10);
        ctx.fillStyle = '#fff';
        ctx.fillText('原图', half - 58, pad + fontSize + 1);
        ctx.fillStyle = 'rgba(234,88,12,0.9)';
        ctx.fillRect(half + 8, pad, 96, fontSize + 10);
        ctx.fillStyle = '#fff';
        ctx.fillText('高清增强', half + 18, pad + fontSize + 1);
        tipEl.textContent = '◐ 左右分屏对比：左侧原图 / 右侧高清增强';
        tipEl.style.color = '#fdba74';
      } else {
        ctx.drawImage(enhCanvas, 0, 0);
        tipEl.textContent = '● 实时高清增强预览中（拖动右侧滑块即时生效）';
        tipEl.style.color = '#86efac';
      }
    }

    function recomputeEnhancedPreview() {
      if (!origCanvas || !enhCanvas) return;
      applyDocumentClarityToCanvas(origCanvas, enhCanvas, cfg);
      drawPreviewCanvas();
    }

    async function renderCurrentPage() {
      if (!doc) return;
      document.getElementById('clr-zlbl').textContent = `${Math.round(zoom * 100)}%`;
      pgInputEl.value = String(curPage);
      document.getElementById('clr-pg-total').textContent = `/ ${totalPages} 页`;
      const curScopeEl = document.getElementById('clr-scope-cur');
      if (curScopeEl) curScopeEl.textContent = String(curPage);

      const page = await doc.getPage(curPage);
      const baseVp = page.getViewport({ scale: 1 });
      const stageInnerW = Math.max(460, stageEl.clientWidth - 36);
      const dispScale = (Math.min(760, stageInnerW) * zoom) / Math.max(1, baseVp.width);
      dispW = Math.floor(baseVp.width * dispScale);
      dispH = Math.floor(baseVp.height * dispScale);

      // 以较高分辨率渲染预览，确保真实反映锐化与笔画加粗细节
      const renderScale = Math.min(2.6, Math.max(1.5, 1300 / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale: renderScale });

      origCanvas = document.createElement('canvas');
      origCanvas.width = Math.floor(vp.width);
      origCanvas.height = Math.floor(vp.height);
      const octx = origCanvas.getContext('2d', { willReadFrequently: true });
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, origCanvas.width, origCanvas.height);
      await page.render({ canvasContext: octx, viewport: vp }).promise;

      enhCanvas = document.createElement('canvas');
      applyDocumentClarityToCanvas(origCanvas, enhCanvas, cfg);

      dispCanvas = document.createElement('canvas');
      dispCanvas.width = origCanvas.width;
      dispCanvas.height = origCanvas.height;
      dispCanvas.style.width = `${dispW}px`;
      dispCanvas.style.height = `${dispH}px`;
      dispCanvas.style.background = '#fff';
      dispCanvas.style.boxShadow = '0 12px 32px rgba(0,0,0,0.45)';
      dispCanvas.style.display = 'block';

      stageEl.innerHTML = '';
      stageEl.appendChild(dispCanvas);
      drawPreviewCanvas();
    }

    function syncControlsUI() {
      document.getElementById('clr-sharp').value = String(cfg.sharpness);
      document.getElementById('clr-val-sharp').textContent = `${cfg.sharpness}%`;
      document.getElementById('clr-dark').value = String(cfg.darkness);
      document.getElementById('clr-val-dark').textContent = `${cfg.darkness}%`;
      document.getElementById('clr-white').value = String(cfg.whitePt);
      document.getElementById('clr-val-white').textContent = String(cfg.whitePt);
      document.querySelectorAll('[data-clr-preset]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.clrPreset === cfg.preset);
      });
      document.querySelectorAll('[data-clr-thick]').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.clrThick) === cfg.thicken);
      });
    }

    // 绑定预设与参数控件
    document.querySelectorAll('[data-clr-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.clrPreset;
        const p = PRESETS[key];
        if (!p) return;
        cfg.preset = key;
        cfg.sharpness = p.sharpness;
        cfg.darkness = p.darkness;
        cfg.whitePt = p.whitePt;
        cfg.thicken = p.thicken;
        syncControlsUI();
        recomputeEnhancedPreview();
      });
    });

    let sliderTimer = null;
    const scheduleRecompute = () => {
      clearTimeout(sliderTimer);
      sliderTimer = setTimeout(recomputeEnhancedPreview, 35);
    };

    document.getElementById('clr-sharp').addEventListener('input', (e) => {
      cfg.sharpness = Number(e.target.value) || 0;
      document.getElementById('clr-val-sharp').textContent = `${cfg.sharpness}%`;
      scheduleRecompute();
    });
    document.getElementById('clr-dark').addEventListener('input', (e) => {
      cfg.darkness = Number(e.target.value) || 0;
      document.getElementById('clr-val-dark').textContent = `${cfg.darkness}%`;
      scheduleRecompute();
    });
    document.getElementById('clr-white').addEventListener('input', (e) => {
      cfg.whitePt = Number(e.target.value) || 220;
      document.getElementById('clr-val-white').textContent = String(cfg.whitePt);
      scheduleRecompute();
    });
    document.querySelectorAll('[data-clr-thick]').forEach(btn => {
      btn.addEventListener('click', () => {
        cfg.thicken = Number(btn.dataset.clrThick) || 0;
        syncControlsUI();
        recomputeEnhancedPreview();
      });
    });
    document.getElementById('clr-dpi').addEventListener('change', (e) => {
      outputDpi = Number(e.target.value) || 220;
    });
    document.getElementById('clr-reset').addEventListener('click', () => {
      const p = PRESETS[cfg.preset] || PRESETS.bw_print;
      cfg.sharpness = p.sharpness;
      cfg.darkness = p.darkness;
      cfg.whitePt = p.whitePt;
      cfg.thicken = p.thicken;
      syncControlsUI();
      recomputeEnhancedPreview();
    });

    // 缩放、翻页与对比
    document.getElementById('clr-zout').addEventListener('click', () => { zoom = Math.max(0.5, +(zoom - 0.15).toFixed(2)); renderCurrentPage(); });
    document.getElementById('clr-zin').addEventListener('click', () => { zoom = Math.min(2.4, +(zoom + 0.15).toFixed(2)); renderCurrentPage(); });
    document.getElementById('clr-zfit').addEventListener('click', () => { zoom = 1.0; renderCurrentPage(); });
    document.getElementById('clr-prev').addEventListener('click', () => { if (curPage > 1 && !busy) { curPage--; renderCurrentPage(); } });
    document.getElementById('clr-next').addEventListener('click', () => { if (curPage < totalPages && !busy) { curPage++; renderCurrentPage(); } });
    pgInputEl.addEventListener('change', () => {
      if (busy) return;
      const p = Math.max(1, Math.min(totalPages, Math.floor(Number(pgInputEl.value) || 1)));
      if (p !== curPage) { curPage = p; renderCurrentPage(); }
    });

    const splitBtn = document.getElementById('clr-split-btn');
    splitBtn.addEventListener('click', () => {
      splitCompare = !splitCompare;
      splitBtn.classList.toggle('btn-eb', splitCompare);
      drawPreviewCanvas();
    });
    const holdBtn = document.getElementById('clr-hold-orig');
    holdBtn.addEventListener('mousedown', () => { compareOrig = true; drawPreviewCanvas(); });
    holdBtn.addEventListener('mouseup', () => { compareOrig = false; drawPreviewCanvas(); });
    holdBtn.addEventListener('mouseleave', () => { if (compareOrig) { compareOrig = false; drawPreviewCanvas(); } });

    document.querySelectorAll('input[name="clr-scope"]').forEach(r => {
      r.addEventListener('change', () => {
        applyScope = r.value;
        document.getElementById('clr-range-in').style.display = applyScope === 'range' ? '' : 'none';
      });
    });
    document.querySelectorAll('input[name="clr-save-mode"]').forEach(r => {
      r.addEventListener('change', () => {
        saveMode = r.value === 'copy' ? 'copy' : 'overwrite';
        document.getElementById('clr-copy-title').style.display = saveMode === 'copy' ? '' : 'none';
      });
    });

    // 一键高清渲染并保存 PDF
    saveBtn.addEventListener('click', async () => {
      if (!doc || busy) return;
      let pageNums = [];
      if (applyScope === 'all') {
        pageNums = Array.from({ length: totalPages }, (_, i) => i + 1);
      } else if (applyScope === 'current') {
        pageNums = [curPage];
      } else {
        pageNums = parsePageRanges(document.getElementById('clr-range-in').value, totalPages);
      }
      if (!pageNums.length) {
        toastFn('请指定至少 1 个有效页码');
        return;
      }

      busy = true;
      saveBtn.disabled = true;
      const origBtnHtml = saveBtn.innerHTML;
      const imagesByPage = {};
      let coverData = '';
      const scaleFactor = outputDpi / 72;

      try {
        for (let i = 0; i < pageNums.length; i++) {
          const pg = pageNums[i];
          saveBtn.innerHTML = `<span class="eb-spinner"></span> 正在高清处理 ${i + 1} / ${pageNums.length}（第 ${pg} 页）...`;
          const page = await doc.getPage(pg);
          const baseVp = page.getViewport({ scale: 1 });
          // 限制单边最大像素避免超大画布内存溢出
          const maxSideScale = 3200 / Math.max(1, Math.max(baseVp.width, baseVp.height));
          const finalScale = Math.min(scaleFactor, maxSideScale);
          const vp = page.getViewport({ scale: finalScale });

          const rawC = document.createElement('canvas');
          rawC.width = Math.floor(vp.width);
          rawC.height = Math.floor(vp.height);
          const rctx = rawC.getContext('2d', { willReadFrequently: true });
          rctx.fillStyle = '#ffffff';
          rctx.fillRect(0, 0, rawC.width, rawC.height);
          await page.render({ canvasContext: rctx, viewport: vp }).promise;

          const outC = document.createElement('canvas');
          applyDocumentClarityToCanvas(rawC, outC, cfg);

          // 黑白极致清晰使用无损 PNG（零文字边缘压缩锯齿），彩色/文档使用高质 JPEG
          imagesByPage[String(pg)] = cfg.preset === 'bw_print'
            ? outC.toDataURL('image/png')
            : outC.toDataURL('image/jpeg', 0.93);

          // 若处理了第 1 页，顺便刷新高清封面缩略图
          if (pg === 1) {
            const thumbC = document.createElement('canvas');
            const tw = 240;
            const th = Math.round((outC.height / Math.max(1, outC.width)) * tw);
            thumbC.width = tw;
            thumbC.height = th;
            thumbC.getContext('2d').drawImage(outC, 0, 0, tw, th);
            coverData = thumbC.toDataURL('image/jpeg', 0.85);
          }

          // 让出主线程保持进度条流畅
          await new Promise(r => setTimeout(r, 10));
        }

        saveBtn.innerHTML = `<span class="eb-spinner"></span> 正在封装高清 PDF...`;
        const newTitle = document.getElementById('clr-copy-title').value.trim();
        const res = await api(saveEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imagesByPage,
            saveMode,
            newTitle,
            cover_data: coverData
          })
        });

        cleanup();
        await refreshCoreData();
        renderShell();
        toastFn(`✓ 已完成 ${res.editedPages} 页高清清晰度增强并保存 PDF`);
      } catch (err) {
        toastFn(`高清增强失败：${err.message}`);
        busy = false;
        saveBtn.disabled = false;
        saveBtn.innerHTML = origBtnHtml;
      }
    });

    try {
      const pdfjs = await getPdfJs();
      doc = await pdfjs.getDocument(pdfDocParams(pdfUrl)).promise;
      totalPages = doc.numPages || 1;
      curPage = Math.max(1, Math.min(totalPages, curPage));
      pgInputEl.max = String(totalPages);
      await renderCurrentPage();
    } catch (err) {
      stageEl.innerHTML = `<div style="color:#fca5a5;padding:40px;">加载 PDF 失败：${esc(err.message)}</div>`;
    }
  }

  /** 前端 Python 代码段自动检测、加框与逻辑 4 空格缩进（用于复制左侧矢量页与一键格式化） */
  function autoFormatPythonBlocksFrontend(markdown) {
    const isPyLine = (raw) => {
      const s = String(raw || '').trim();
      if (!s) return false;
      if (/^(#{1,6}\s|\||!\[|<!--|[A-D]\s*[.．、])/.test(s)) return false;
      if (/^(例\s*\d+|第[一二三四五六七八九十\d]+[讲章节]|[一二三四五六七八九十]+[、.．]|\d+[、.．]\s*[\u4e00-\u9fff]|解析[:：]|执行该程序段|下列|答案[:：]|说明[:：])/.test(s)) return false;
      if (/^[\u4e00-\u9fff（(【]/.test(s)) return false;
      if (/^(?:if(?:\s|["'(])|elif(?:\s|["'(])|else\s*:|for\s+\w|while(?:\s|["'(])|def\s+\w|class\s+\w|try\s*:|except(?:\s|:)|finally\s*:|return\b|break\b|continue\b|pass\b|import\s+\w|from\s+\w+\s+import\b|with\s+)/.test(s)) return true;
      if (/^(?:print\s*\(|input\s*\(|#)/.test(s)) return true;
      if (/^[A-Za-z_][A-Za-z0-9_.\[\],\s]*\s*(?:\+=|-=|\*=|\/=|\/\/=|%=|=)\s*.+/.test(s)) {
        const noComment = s.split('#')[0];
        const noStr = noComment.replace(/(["'“”])(?:\\.|[^"'“”])*\1/g, '');
        if (/[\u4e00-\u9fff]/.test(noStr)) return false;
        return true;
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\s*\(.*\)\s*(?:#.*)?$/.test(s)) return true;
      return false;
    };
    const normSyntax = (line) => {
      let s = String(line || '').trim().replace(/^(if|elif|while)(["'(])/g, '$1 $2');
      if (/^(if|elif|else|for|while|def|class|try|except|finally)\b/.test(s) && s.endsWith('：')) {
        s = s.slice(0, -1) + ':';
      }
      return s;
    };
    const indentPy = (rawLines) => {
      const lines = rawLines.map(l => String(l || '').replace(/\t/g, '    '));
      const nonEmpty = lines.filter(l => l.trim().length > 0);
      if (!nonEmpty.length) return lines;
      if (nonEmpty.some(l => /^ {2,}\S/.test(l))) {
        return lines.map(l => {
          const m = l.match(/^(\s*)(.*)$/);
          const body = normSyntax(m ? m[2] : l);
          return body ? (m ? m[1] : '') + body : '';
        });
      }
      const stack = [];
      const out = [];
      for (let idx = 0; idx < lines.length; idx++) {
        const body = normSyntax(lines[idx]);
        if (!body) { out.push(''); continue; }
        let level = stack.length;
        if (/^elif\b/.test(body) || /^else\s*:/.test(body)) {
          let found = -1;
          for (let k = stack.length - 1; k >= 0; k--) {
            if (stack[k].kind === 'if') { found = k; break; }
          }
          if (found >= 0) { level = stack[found].level; stack.length = found; }
          else level = Math.max(0, stack.length - 1);
          out.push('    '.repeat(level) + body);
          stack.push({ kind: /^elif\b/.test(body) ? 'if' : 'else', level, bodyCount: 0 });
          continue;
        }
        if (/^(except\b|finally\s*:)/.test(body)) {
          let found = -1;
          for (let k = stack.length - 1; k >= 0; k--) {
            if (stack[k].kind === 'try') { found = k; break; }
          }
          if (found >= 0) { level = stack[found].level; stack.length = found; }
          else level = Math.max(0, stack.length - 1);
          out.push('    '.repeat(level) + body);
          stack.push({ kind: /^except\b/.test(body) ? 'try' : 'finally', level, bodyCount: 0 });
          continue;
        }
        if (/^return\b/.test(body) && stack.length >= 2) {
          const top = stack[stack.length - 1];
          const defIdx = stack.findIndex(s => s.kind === 'def');
          const isLastNonEmpty = lines.slice(idx + 1).every(l => !String(l || '').trim());
          if (top.kind === 'loop' && top.bodyCount > 0 && defIdx >= 0 && isLastNonEmpty) {
            stack.length = defIdx + 1;
            level = stack[defIdx].level + 1;
          }
        }
        if (stack.length > 0) stack[stack.length - 1].bodyCount++;
        out.push('    '.repeat(level) + body);
        const codeNoComment = body.split('#')[0].trim();
        if (codeNoComment.endsWith(':')) {
          if (/^if\b/.test(codeNoComment)) stack.push({ kind: 'if', level, bodyCount: 0 });
          else if (/^try\s*:/.test(codeNoComment)) stack.push({ kind: 'try', level, bodyCount: 0 });
          else if (/^(for|while)\b/.test(codeNoComment)) stack.push({ kind: 'loop', level, bodyCount: 0 });
          else stack.push({ kind: 'def', level, bodyCount: 0 });
        }
      }
      return out;
    };

    const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const t = lines[i].trim();
      if (t.startsWith('```')) {
        const fence = lines[i];
        const isPy = /^```(?:python|py)?\s*$/i.test(t);
        i++;
        const blk = [];
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          blk.push(lines[i]);
          i++;
        }
        const closeFence = i < lines.length ? lines[i++] : '```';
        out.push(fence, ...(isPy ? indentPy(blk) : blk), closeFence);
        continue;
      }
      if (isPyLine(lines[i])) {
        const collected = [];
        let j = i;
        while (j < lines.length) {
          if (isPyLine(lines[j])) { collected.push(lines[j]); j++; }
          else if (!lines[j].trim() && j + 1 < lines.length && isPyLine(lines[j + 1])) { j++; }
          else break;
        }
        const hasCtrl = collected.some(l => /^(if|elif|else|for|while|def|class)\b/.test(normSyntax(l)));
        if (collected.length >= 2 || hasCtrl) {
          out.push('```python', ...indentPy(collected), '```');
          i = j;
          continue;
        }
      }
      out.push(lines[i]);
      i++;
    }
    return { text: out.join('\n'), indentPy };
  }

  /** 轻量 Markdown 预览渲染（支持标题、段落、表格、代码块、可拖动内嵌配图，严格 HTML 转义） */
  function renderSimpleMarkdownHtml(md, pageAssets = {}) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const html = [];
    let i = 0;
    const isSep = (l) => {
      const t = l.trim();
      if (!t.includes('|')) return false;
      const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      return cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c));
    };
    const cleanLatex = (raw) => {
      const cvt = (e) => String(e || '')
        .replace(/\\text\{([^{}]*)\}/g, '$1')
        .replace(/\\mathrm\{([^{}]*)\}/g, '$1')
        .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2')
        .replace(/\\leq\b|\\le\b/g, '≤')
        .replace(/\\geq\b|\\ge\b/g, '≥')
        .replace(/\\neq\b|\\ne\b/g, '≠')
        .replace(/\\times\b/g, '×')
        .replace(/\\div\b/g, '÷')
        .replace(/\\pm\b/g, '±')
        .replace(/\\cdot\b/g, '·')
        .replace(/\\approx\b/g, '≈')
        .replace(/\\leftarrow\b|\\gets\b/g, '←')
        .replace(/\\rightarrow\b|\\to\b/g, '→')
        .replace(/\\([%&_#{}])/g, '$1')
        .trim();
      return String(raw || '')
        .replace(/\$\$([^$\n]+?)\$\$/g, (_, e) => cvt(e))
        .replace(/\\\((.+?)\\\)/g, (_, e) => cvt(e))
        .replace(/\\\[(.+?)\\\]/g, (_, e) => cvt(e))
        .replace(/\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (_, e) => cvt(e));
    };
    const decodeEntities = (s) => String(s || '')
      .replace(/<\/?(?:div|span|p|u|b|strong|em|i|font|center|section|pre|code)\b[^>]*>/gi, '')
      .replace(/&nbsp;|&#160;|&ensp;|&emsp;|&thinsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&');
    const renderBlankHtml = (escapedStr) => String(escapedStr || '')
      .replace(/\[\[BLANK\]\]|[\[【]\s*(?:空白?|填空|长方形|矩形|代码)?(?:方框|空框|框)\s*[\]】]/g, '<span class="eb-inline-blank" title="长方形填空框"></span>')
      .replace(/(?<![A-Za-z0-9_])_{2,}\s*([①-⑩])\s*_{2,}(?![A-Za-z0-9_])|([①-⑩])\s*(?<![A-Za-z0-9_])_{3,}(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])_{3,}(?![A-Za-z0-9_])\s*([①-⑩])/g, (_, n1, n2, n3) => `<span class="eb-inline-line eb-inline-line-num" title="带编号划线填空">${n1 || n2 || n3}</span>`)
      .replace(/(?<![A-Za-z0-9_])_{4,}(?![A-Za-z0-9_])/g, '<span class="eb-inline-line" title="划线填空"></span>');
    const cleanInline = (s) => decodeEntities(cleanLatex(s))
      .replace(/\\([*_~<>[\]|#`])/g, '$1')
      .replace(/(^|[\s（(，。；：、])\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*(?=$|[\s）)，。；：、])/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    const { indentPy } = autoFormatPythonBlocksFrontend('');
    const renderTableCellHtml = (rawCell) => {
      const cleaned = cleanInline(rawCell);
      const parts = cleaned.split(/<br\s*\/?>/i);
      const looksLikePy = parts.length >= 2 && parts.some(p => /^(?:def |while |for |if |elif |else:|return\b|print\s*\()/.test(p.trim()));
      if (looksLikePy) {
        // 表格内并排代码用紧凑 2 空格缩进 + 顶部左对齐，避免窄列折行错乱
        const indented = indentPy(parts).map(l => l.replace(/^( +)/, m => ' '.repeat(Math.round(m.length / 2)))).join('\n');
        return { html: `<div class="eb-td-code">${renderBlankHtml(esc(indented))}</div>`, isCode: true };
      }
      if (parts.length > 1) {
        return { html: parts.map(p => renderBlankHtml(esc(p.trim()))).join('<br/>'), isCode: false };
      }
      return { html: renderBlankHtml(esc(cleaned)), isCode: false };
    };
    const splitRow = (l) => {
      let t = l.trim();
      if (t.startsWith('|')) t = t.slice(1);
      if (t.endsWith('|')) t = t.slice(0, -1);
      return t.split('|').map(c => renderTableCellHtml(c));
    };
    while (i < lines.length) {
      const startIdx = i;
      const t = lines[i].trim();
      if (!t) { i++; continue; }
      const cm = t.match(/^<!--([\s\S]*)-->$/);
      if (cm) {
        html.push(`<div class="eb-md-block" data-block-type="hint" data-line-start="${startIdx}" data-line-end="${startIdx}" style="margin:6px 0;padding:6px 10px;border:1px dashed #fb923c;border-radius:8px;background:#fff7ed;color:#9a3412;font-size:12px;">💡 ${esc(cm[1].trim())}（可直接把配图拖到此处替换）</div>`);
        i++;
        continue;
      }
      const im = t.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (im) {
        let alt = im[1].trim();
        let widthPct = 42;
        const wm = alt.match(/^(.*?)\|\s*(\d{1,3})%?$/);
        if (wm) {
          alt = wm[1].trim();
          widthPct = Math.max(15, Math.min(100, Number(wm[2]) || 42));
        }
        const rawSrc = im[2].trim();
        const imgUrl = rawSrc.startsWith('asset:') ? (pageAssets[rawSrc.slice(6).trim()] || '') : (rawSrc.startsWith('data:image/') ? rawSrc : '');
        const maxPreviewH = Math.round(130 + widthPct * 2.0);
        const body = imgUrl
          ? `<img src="${imgUrl}" alt="${esc(alt)}" draggable="false" style="max-width:${widthPct}%;max-height:${maxPreviewH}px;width:auto;height:auto;object-fit:contain;border:1px solid #e2e8f0;border-radius:6px;background:#fff;pointer-events:none;" />`
          : `<div style="padding:8px;color:#64748b;font-size:12px;">[未找到配图：${esc(rawSrc)}]</div>`;
        const fidAttr = rawSrc.startsWith('asset:') ? rawSrc.slice(6).trim() : '';
        html.push(`
          <div class="eb-md-block eb-md-img-block" draggable="true" data-block-type="image" data-line-start="${startIdx}" data-line-end="${startIdx}" data-img-line="${startIdx}">
            <div class="eb-md-img-bar">
              <span>⠿ 按住拖动调整配图位置（${widthPct}%）</span>
              <div style="display:flex;gap:4px;">
                ${fidAttr ? `<button type="button" class="eb-ocr-mini-btn" data-md-edit-fig="${esc(fidAttr)}" title="打开裁剪与擦除编辑器，裁掉多余白边或擦除误入文字">✂️🧹 裁剪/擦除</button>` : ''}
                <button type="button" class="eb-ocr-mini-btn" data-md-move="up" data-line="${startIdx}" title="向上移动一段">↑ 上移</button>
                <button type="button" class="eb-ocr-mini-btn" data-md-move="down" data-line="${startIdx}" title="向下移动一段">↓ 下移</button>
              </div>
            </div>
            ${body}
          </div>
        `);
        i++;
        continue;
      }
      if (t.startsWith('```')) {
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          code.push(lines[i]);
          i++;
        }
        const endIdx = i < lines.length ? i : lines.length - 1;
        if (i < lines.length) i++;
        html.push(`<div class="eb-md-block" data-block-type="code" data-line-start="${startIdx}" data-line-end="${endIdx}"><pre><code>${renderBlankHtml(esc(code.join('\n')))}</code></pre></div>`);
        continue;
      }
      if (/^>\s?/.test(t)) {
        const boxLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          const content = cleanInline(lines[i].trim().replace(/^>\s?/, ''));
          if (content) boxLines.push(renderBlankHtml(esc(content)));
          i++;
        }
        const endIdx = i - 1;
        html.push(`<div class="eb-md-block" data-block-type="textbox" data-line-start="${startIdx}" data-line-end="${endIdx}"><div class="eb-md-textbox">${boxLines.join('<br/>')}</div></div>`);
        continue;
      }
      if (t.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
        const heads = splitRow(lines[i]);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim().length > 0) {
          if (isSep(lines[i])) { i++; continue; }
          bodyRows.push(splitRow(lines[i]));
          i++;
        }
        const endIdx = i - 1;
        const hasCodeTable = bodyRows.some(r => r.some(cell => cell && cell.isCode));
        const tblCls = hasCodeTable ? ' class="eb-code-table"' : '';
        html.push(`<div class="eb-md-block" data-block-type="table" data-line-start="${startIdx}" data-line-end="${endIdx}"><table${tblCls}><thead><tr>${heads.map(h => `<th>${h.html}</th>`).join('')}</tr></thead><tbody>${bodyRows.map(r => `<tr>${heads.map((_, c) => {
          const cell = r[c] || { html: '', isCode: false };
          return `<td${cell.isCode ? ' style="vertical-align:top;text-align:left;"' : ''}>${cell.html}</td>`;
        }).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      const hm = t.match(/^(#{1,6})\s+(.+)$/);
      if (hm) {
        const lvl = Math.min(6, hm[1].length);
        html.push(`<div class="eb-md-block" data-block-type="heading" data-line-start="${startIdx}" data-line-end="${startIdx}"><h${lvl}>${esc(cleanInline(hm[2]))}</h${lvl}></div>`);
        i++;
        continue;
      }
      const parseChoiceOpt = (raw) => {
        const s = cleanInline(raw);
        if (!s || s.includes('|') || s.startsWith('>') || s.startsWith('#') || s.startsWith('![')) return null;
        if (/(?:^|\s)[A-D]\s*[.．、].+\s+[B-D]\s*[.．、]/.test(s)) return null;
        const cm2 = s.match(/^([A-D])\s*[.．、]\s*(.+)$/);
        if (!cm2) return null;
        return { letter: cm2[1], text: `${cm2[1]}. ${cm2[2].trim()}` };
      };
      const calcVisW = (str) => {
        let w = 0;
        for (const ch of Array.from(String(str || ''))) w += ch.charCodeAt(0) > 127 ? 2 : 1;
        return w;
      };
      const firstChoice = parseChoiceOpt(t);
      if (firstChoice && firstChoice.letter === 'A') {
        const expected = ['A', 'B', 'C', 'D'];
        const found = [{ ...firstChoice, lineIdx: startIdx }];
        let j = i + 1;
        while (j < lines.length && found.length < 4) {
          let k = j;
          if (k < lines.length && !lines[k].trim()) k++;
          if (k >= lines.length) break;
          const nextOpt = parseChoiceOpt(lines[k]);
          if (nextOpt && nextOpt.letter === expected[found.length]) {
            found.push({ ...nextOpt, lineIdx: k });
            j = k + 1;
          } else {
            break;
          }
        }
        if (found.length === 4) {
          const ws = found.map(o => calcVisW(o.text));
          const sum4 = ws.reduce((a, b) => a + b, 0);
          const lastIdx = found[found.length - 1].lineIdx;
          if (sum4 + 9 <= 66) {
            html.push(`<div class="eb-md-block" data-block-type="paragraph" data-line-start="${startIdx}" data-line-end="${lastIdx}"><div class="eb-choice-row">${found.map(o => `<span>${renderBlankHtml(esc(o.text))}</span>`).join('')}</div></div>`);
            i = j;
            continue;
          }
          if (ws[0] + ws[1] + 4 <= 64 && ws[2] + ws[3] + 4 <= 64) {
            html.push(`<div class="eb-md-block" data-block-type="paragraph" data-line-start="${startIdx}" data-line-end="${lastIdx}"><div class="eb-choice-row"><span>${renderBlankHtml(esc(found[0].text))}</span><span>${renderBlankHtml(esc(found[1].text))}</span></div><div class="eb-choice-row"><span>${renderBlankHtml(esc(found[2].text))}</span><span>${renderBlankHtml(esc(found[3].text))}</span></div></div>`);
            i = j;
            continue;
          }
        }
      }
      html.push(`<div class="eb-md-block" data-block-type="paragraph" data-line-start="${startIdx}" data-line-end="${startIdx}"><p style="margin:4px 0;white-space:pre-wrap;">${renderBlankHtml(esc(cleanInline(t)))}</p></div>`);
      i++;
    }
    return html.join('') || '<div style="color:var(--text-muted);text-align:center;padding:40px;">暂无内容</div>';
  }

  /** 独立顶层配图裁剪与擦除弹窗（不关闭下层大模型识图弹窗，支持框选擦除/画笔涂擦/吸管取色/框选裁剪/多步撤销） */
  function openFigureEditOverlay(initialDataUrl, title, onSave) {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.style.zIndex = '260';

    let mode = 'erase-rect'; // 'erase-rect' | 'crop' | 'brush' | 'eyedropper'
    let eraseColor = '#ffffff';
    let brushPx = 20;
    let zoom = 1.0;
    let cropRect = null; // 归一化 { x, y, w, h }
    let dragStart = null;
    let liveRect = null;
    let brushPts = null;

    const workCanvas = document.createElement('canvas');
    const undoStack = []; // DataURL snapshots

    backdrop.innerHTML = `
      <div class="modal-card wide" style="max-width:960px;">
        <div class="modal-header" style="margin-bottom:10px;">
          <div>
            <h3 style="font-size:16px;font-weight:900;">✂️🧹 配图裁剪与擦除 · ${esc(title || '配图')}</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
              可先用「⬜ 框选擦除 / 🖌 画笔」擦掉多余文字或噪点，再用「✂️ 框选裁剪」裁掉白边（支持多步撤销，不影响下方已识别文字）
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="btn" id="fige-zout" style="padding:4px 9px;">－</button>
            <span id="fige-zlbl" style="font-family:var(--font-mono);font-size:12px;min-width:44px;text-align:center;font-weight:700;">100%</span>
            <button type="button" class="btn" id="fige-zin" style="padding:4px 9px;">＋</button>
            <button type="button" class="btn" id="fige-close" style="padding:4px 10px;">取消</button>
          </div>
        </div>

        <div class="eb-fe-toolbar">
          <div class="eb-fe-group">
            <button type="button" class="btn eb-fe-tool active" id="fige-mode-rect" title="拖动矩形一键白色擦除多余文字或杂边">⬜ 框选擦除</button>
            <button type="button" class="btn eb-fe-tool" id="fige-mode-brush" title="按住左键自由涂抹擦除">🖌 画笔涂擦</button>
            <button type="button" class="btn eb-fe-tool" id="fige-mode-crop" title="拖动框选保留区域后点击确认裁剪">✂️ 框选裁剪</button>
            <button type="button" class="btn eb-fe-tool" id="fige-mode-dropper" title="点击图片背景吸取擦除颜色">💧 吸管取色</button>
          </div>

          <div class="eb-fe-group" id="fige-crop-bar" style="display:none;">
            <button type="button" class="btn btn-eb" id="fige-apply-crop" style="padding:4px 11px;font-size:12px;" disabled>✓ 确认裁剪</button>
            <button type="button" class="btn" id="fige-cancel-crop" style="padding:4px 9px;font-size:12px;">重选</button>
          </div>

          <div class="eb-fe-group" id="fige-color-bar">
            <span style="font-size:12px;color:var(--text-secondary);">擦除色</span>
            <input type="color" id="fige-color" class="eb-fe-color-dot" value="#ffffff" />
            <button type="button" class="btn" id="fige-color-white" style="padding:3px 7px;font-size:11.5px;">纯白</button>
          </div>

          <div class="eb-fe-group" id="fige-brush-bar" style="display:none;">
            <span style="font-size:12px;color:var(--text-secondary);">笔刷</span>
            <input type="range" id="fige-brush-size" min="6" max="60" step="2" value="${brushPx}" style="width:80px;accent-color:var(--eb-primary);" />
            <strong id="fige-brush-val" style="font-size:11.5px;font-family:var(--font-mono);min-width:32px;">${brushPx}px</strong>
          </div>

          <div class="eb-fe-group" style="margin-left:auto;">
            <button type="button" class="btn" id="fige-undo" style="padding:4px 9px;font-size:12px;" disabled>↩ 撤销</button>
            <button type="button" class="btn" id="fige-reset" style="padding:4px 9px;font-size:12px;">↺ 还原原图</button>
          </div>
        </div>

        <div id="fige-stage" style="background:#1e293b;border-radius:12px;padding:16px;min-height:360px;max-height:58vh;overflow:auto;display:flex;justify-content:center;align-items:center;">
          <canvas id="fige-canvas" class="eb-cursor-crosshair" style="display:block;background:#fff;box-shadow:0 10px 28px rgba(0,0,0,0.45);touch-action:none;"></canvas>
        </div>

        <div style="margin-top:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <span id="fige-dim" style="font-size:12px;color:var(--text-muted);font-family:var(--font-mono);">加载图片中...</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn" id="fige-cancel">取消</button>
            <button type="button" class="btn btn-eb" id="fige-save" style="padding:7px 18px;font-size:13px;">💾 保存修图并应用</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const viewCanvas = backdrop.querySelector('#fige-canvas');
    const stageEl = backdrop.querySelector('#fige-stage');
    const dimEl = backdrop.querySelector('#fige-dim');
    const undoBtn = backdrop.querySelector('#fige-undo');
    const applyCropBtn = backdrop.querySelector('#fige-apply-crop');

    const closeOverlay = () => {
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    };
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeOverlay(); });
    backdrop.querySelector('#fige-close').addEventListener('click', closeOverlay);
    backdrop.querySelector('#fige-cancel').addEventListener('click', closeOverlay);

    function loadDataUrlToWork(url) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onerror = () => reject(new Error('加载配图失败'));
        img.onload = () => {
          workCanvas.width = Math.max(1, img.width);
          workCanvas.height = Math.max(1, img.height);
          const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, workCanvas.width, workCanvas.height);
          ctx.drawImage(img, 0, 0);
          resolve();
        };
        img.src = url;
      });
    }

    function pushSnapshot() {
      undoStack.push(workCanvas.toDataURL('image/png'));
      if (undoStack.length > 30) undoStack.shift();
      undoBtn.disabled = undoStack.length <= 1;
    }

    function renderView() {
      const w = workCanvas.width;
      const h = workCanvas.height;
      if (!w || !h) return;
      const maxStageW = Math.max(360, (stageEl.clientWidth || 820) - 36);
      const fitScale = Math.min(1.4, maxStageW / w);
      const dispW = Math.max(60, Math.round(w * fitScale * zoom));
      const dispH = Math.max(40, Math.round(h * fitScale * zoom));

      viewCanvas.width = w;
      viewCanvas.height = h;
      viewCanvas.style.width = `${dispW}px`;
      viewCanvas.style.height = `${dispH}px`;
      backdrop.querySelector('#fige-zlbl').textContent = `${Math.round(zoom * 100)}%`;
      dimEl.textContent = `当前尺寸：${w} × ${h} px · 可撤销步骤：${Math.max(0, undoStack.length - 1)}`;

      const ctx = viewCanvas.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(workCanvas, 0, 0);

      // 实时预览正在框选的擦除区域
      if (mode === 'erase-rect' && liveRect && liveRect.w > 0.002 && liveRect.h > 0.002) {
        const rx = liveRect.x * w;
        const ry = liveRect.y * h;
        const rw = liveRect.w * w;
        const rh = liveRect.h * h;
        ctx.save();
        ctx.fillStyle = eraseColor;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = Math.max(2, w / 320);
        ctx.setLineDash([8, 5]);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
      }

      // 实时预览画笔擦除笔迹
      if (mode === 'brush' && brushPts && brushPts.length > 0) {
        const r = Math.max(2, (brushPx / Math.max(1, dispW)) * w);
        ctx.save();
        ctx.strokeStyle = eraseColor;
        ctx.fillStyle = eraseColor;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = r * 2;
        if (brushPts.length === 1) {
          ctx.beginPath();
          ctx.arc(brushPts[0].x * w, brushPts[0].y * h, r, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(brushPts[0].x * w, brushPts[0].y * h);
          for (let i = 1; i < brushPts.length; i++) ctx.lineTo(brushPts[i].x * w, brushPts[i].y * h);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 裁剪框与半透明遮罩
      const activeCrop = mode === 'crop' ? (liveRect || cropRect) : null;
      if (activeCrop && activeCrop.w > 0.005 && activeCrop.h > 0.005) {
        const cx = activeCrop.x * w;
        const cy = activeCrop.y * h;
        const cw = activeCrop.w * w;
        const ch = activeCrop.h * h;
        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.48)';
        ctx.fillRect(0, 0, w, cy);
        ctx.fillRect(0, cy + ch, w, h - (cy + ch));
        ctx.fillRect(0, cy, cx, ch);
        ctx.fillRect(cx + cw, cy, w - (cx + cw), ch);
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = Math.max(2.5, w / 280);
        ctx.setLineDash([8, 5]);
        ctx.strokeRect(cx, cy, cw, ch);
        ctx.restore();
      }
      applyCropBtn.disabled = !(mode === 'crop' && cropRect && cropRect.w > 0.01 && cropRect.h > 0.01);
    }

    function setMode(next) {
      mode = next;
      cropRect = null;
      liveRect = null;
      brushPts = null;
      const btnMap = {
        'erase-rect': '#fige-mode-rect',
        brush: '#fige-mode-brush',
        crop: '#fige-mode-crop',
        eyedropper: '#fige-mode-dropper'
      };
      for (const [k, sel] of Object.entries(btnMap)) {
        backdrop.querySelector(sel).classList.toggle('active', k === next);
      }
      backdrop.querySelector('#fige-crop-bar').style.display = next === 'crop' ? '' : 'none';
      backdrop.querySelector('#fige-brush-bar').style.display = next === 'brush' ? '' : 'none';
      backdrop.querySelector('#fige-color-bar').style.display = next === 'crop' ? 'none' : '';
      viewCanvas.classList.toggle('eb-cursor-dropper', next === 'eyedropper');
      viewCanvas.classList.toggle('eb-cursor-crosshair', next !== 'eyedropper');
      renderView();
    }

    function getNormPt(e) {
      const rect = viewCanvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
        y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
      };
    }

    function applyCurrentCrop() {
      if (!cropRect || cropRect.w < 0.01 || cropRect.h < 0.01) return;
      const w = workCanvas.width;
      const h = workCanvas.height;
      const sx = Math.max(0, Math.floor(cropRect.x * w));
      const sy = Math.max(0, Math.floor(cropRect.y * h));
      const sw = Math.max(8, Math.min(w - sx, Math.ceil(cropRect.w * w)));
      const sh = Math.max(8, Math.min(h - sy, Math.ceil(cropRect.h * h)));
      const tmp = document.createElement('canvas');
      tmp.width = sw;
      tmp.height = sh;
      tmp.getContext('2d').drawImage(workCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      workCanvas.width = sw;
      workCanvas.height = sh;
      workCanvas.getContext('2d').drawImage(tmp, 0, 0);
      cropRect = null;
      pushSnapshot();
      renderView();
      toastFn(`✓ 已裁剪为 ${sw} × ${sh} px`);
    }

    viewCanvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const pt = getNormPt(e);
      if (mode === 'eyedropper') {
        const px = Math.min(workCanvas.width - 1, Math.max(0, Math.floor(pt.x * workCanvas.width)));
        const py = Math.min(workCanvas.height - 1, Math.max(0, Math.floor(pt.y * workCanvas.height)));
        const data = workCanvas.getContext('2d').getImageData(px, py, 1, 1).data;
        eraseColor = '#' + [data[0], data[1], data[2]].map(v => v.toString(16).padStart(2, '0')).join('');
        backdrop.querySelector('#fige-color').value = eraseColor;
        setMode('erase-rect');
        toastFn(`✓ 已吸取颜色 ${eraseColor.toUpperCase()}，已切回框选擦除`);
        return;
      }
      if (mode === 'brush') {
        brushPts = [pt];
        renderView();
        return;
      }
      dragStart = pt;
      liveRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
      renderView();
    });

    viewCanvas.addEventListener('mousemove', (e) => {
      const pt = getNormPt(e);
      if (mode === 'brush' && brushPts) {
        brushPts.push(pt);
        renderView();
      } else if (dragStart) {
        liveRect = {
          x: Math.min(dragStart.x, pt.x),
          y: Math.min(dragStart.y, pt.y),
          w: Math.abs(pt.x - dragStart.x),
          h: Math.abs(pt.y - dragStart.y)
        };
        renderView();
      }
    });

    const finishPointer = () => {
      const w = workCanvas.width;
      const h = workCanvas.height;
      const wctx = workCanvas.getContext('2d');
      if (mode === 'brush' && brushPts && brushPts.length > 0) {
        const dispW = parseFloat(viewCanvas.style.width) || w;
        const r = Math.max(2, (brushPx / Math.max(1, dispW)) * w);
        wctx.save();
        wctx.strokeStyle = eraseColor;
        wctx.fillStyle = eraseColor;
        wctx.lineCap = 'round';
        wctx.lineJoin = 'round';
        wctx.lineWidth = r * 2;
        if (brushPts.length === 1) {
          wctx.beginPath();
          wctx.arc(brushPts[0].x * w, brushPts[0].y * h, r, 0, Math.PI * 2);
          wctx.fill();
        } else {
          wctx.beginPath();
          wctx.moveTo(brushPts[0].x * w, brushPts[0].y * h);
          for (let i = 1; i < brushPts.length; i++) wctx.lineTo(brushPts[i].x * w, brushPts[i].y * h);
          wctx.stroke();
        }
        wctx.restore();
        brushPts = null;
        pushSnapshot();
        renderView();
        return;
      }
      if (dragStart && liveRect) {
        const r = liveRect;
        dragStart = null;
        liveRect = null;
        if (mode === 'erase-rect' && r.w > 0.004 && r.h > 0.004) {
          wctx.fillStyle = eraseColor;
          wctx.fillRect(r.x * w, r.y * h, r.w * w, r.h * h);
          pushSnapshot();
        } else if (mode === 'crop' && r.w > 0.01 && r.h > 0.01) {
          cropRect = r;
        }
        renderView();
      }
    };
    viewCanvas.addEventListener('mouseup', finishPointer);
    viewCanvas.addEventListener('mouseleave', () => { if (dragStart || brushPts) finishPointer(); });
    viewCanvas.addEventListener('dblclick', () => { if (mode === 'crop' && cropRect) applyCurrentCrop(); });

    backdrop.querySelector('#fige-mode-rect').addEventListener('click', () => setMode('erase-rect'));
    backdrop.querySelector('#fige-mode-brush').addEventListener('click', () => setMode('brush'));
    backdrop.querySelector('#fige-mode-crop').addEventListener('click', () => setMode('crop'));
    backdrop.querySelector('#fige-mode-dropper').addEventListener('click', () => setMode('eyedropper'));
    applyCropBtn.addEventListener('click', applyCurrentCrop);
    backdrop.querySelector('#fige-cancel-crop').addEventListener('click', () => { cropRect = null; renderView(); });

    backdrop.querySelector('#fige-color').addEventListener('input', (e) => { eraseColor = e.target.value || '#ffffff'; });
    backdrop.querySelector('#fige-color-white').addEventListener('click', () => {
      eraseColor = '#ffffff';
      backdrop.querySelector('#fige-color').value = '#ffffff';
    });
    backdrop.querySelector('#fige-brush-size').addEventListener('input', (e) => {
      brushPx = Number(e.target.value) || 20;
      backdrop.querySelector('#fige-brush-val').textContent = `${brushPx}px`;
    });

    backdrop.querySelector('#fige-zout').addEventListener('click', () => { zoom = Math.max(0.4, +(zoom - 0.15).toFixed(2)); renderView(); });
    backdrop.querySelector('#fige-zin').addEventListener('click', () => { zoom = Math.min(2.5, +(zoom + 0.15).toFixed(2)); renderView(); });

    undoBtn.addEventListener('click', async () => {
      if (undoStack.length <= 1) return;
      undoStack.pop();
      const prevUrl = undoStack[undoStack.length - 1];
      await loadDataUrlToWork(prevUrl);
      undoBtn.disabled = undoStack.length <= 1;
      cropRect = null;
      renderView();
    });

    backdrop.querySelector('#fige-reset').addEventListener('click', async () => {
      await loadDataUrlToWork(initialDataUrl);
      undoStack.length = 0;
      pushSnapshot();
      cropRect = null;
      renderView();
    });

    backdrop.querySelector('#fige-save').addEventListener('click', () => {
      if (mode === 'crop' && cropRect) applyCurrentCrop();
      const outUrl = workCanvas.toDataURL('image/png');
      closeOverlay();
      if (typeof onSave === 'function') onSave(outUrl);
    });

    loadDataUrlToWork(initialDataUrl).then(() => {
      pushSnapshot();
      renderView();
    }).catch(err => {
      dimEl.textContent = `加载失败：${err.message}`;
    });
  }

  /** 大模型识图转文字 -> 100% 纯矢量高清 PDF 重排弹窗（对接阿里云百炼 qwen3.8-flash 等视觉大模型） */
  async function openPdfVisionTextModal(target, initialPage = 1) {
    const kind = target.kind === 'book' ? 'book' : 'generated';
    const item = target.item;
    const ver = encodeURIComponent(item.file_path || item.updated_at || '');
    const pdfUrl = kind === 'book'
      ? `/api/ebooks/books/${item.id}/file?v=${ver}`
      : `/api/ebooks/generated/${item.id}/file?v=${ver}`;
    const saveEndpoint = kind === 'book'
      ? `/api/ebooks/books/${item.id}/rebuild-vector`
      : `/api/ebooks/generated/${item.id}/rebuild-vector`;

    const origPdfUrl = kind === 'book'
      ? `/api/ebooks/books/${item.id}/original-file`
      : `/api/ebooks/generated/${item.id}/original-file`;

    let curPage = Math.max(1, Number(initialPage) || 1);
    let totalPages = Math.max(1, item.page_count || 1);
    let zoom = 1.0;
    let doc = null;
    let origDoc = null;
    let origTotalPages = 0;
    let origPage = curPage;
    let leftSource = 'current'; // 'current' | 'orig'
    let busy = false;
    let viewMode = 'edit'; // 'edit' | 'preview'
    let saveMode = 'overwrite';
    let selectedFontId = '';
    let baseFontSize = 13.5;
    let visionCfg = { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-flash', hasApiKey: false, apiKey: '' };

    const mdByPage = {};
    // 每页单独插入的配图：{ [pageNum]: { fig_1: 'data:image/png;base64,...' } }
    const assetsByPage = {};
    const replacedPages = new Set();
    const getPageAssets = (pg) => {
      if (!assetsByPage[pg]) assetsByPage[pg] = {};
      return assetsByPage[pg];
    };
    let cropFigureMode = false;
    let figureSeq = 0;

    openModal(`
      <div class="modal-header" style="flex-wrap:wrap;gap:10px;margin-bottom:8px;">
        <div>
          <h3 style="font-size:16.5px;font-weight:900;">🤖 大模型识图转纯矢量 PDF · ${esc(item.title)}</h3>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
            接入与题库同款的视觉大模型（阿里云百炼 <code>qwen3.8-flash</code> / <code>qwen-vl-max</code> 等），精准识图转文字与表格，并一键重排为<strong>100% 纯矢量高清 PDF</strong>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn" id="vis-toggle-cfg" style="padding:4px 10px;font-size:12px;">⚙️ 大模型 API 设置</button>
          <button type="button" class="btn" id="vis-zout" style="padding:4px 9px;">－</button>
          <span id="vis-zlbl" style="font-family:var(--font-mono);font-size:12.5px;min-width:44px;text-align:center;font-weight:700;">100%</span>
          <button type="button" class="btn" id="vis-zin" style="padding:4px 9px;">＋</button>
          <button type="button" class="btn" id="vis-close" style="padding:4px 11px;font-size:12.5px;">取消</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="eb-enh-mode-tabs">
          <button type="button" class="eb-enh-mode-tab" id="vis-tab-direct">✨ 直接高清增强（免改字）</button>
          <button type="button" class="eb-enh-mode-tab active" id="vis-tab-vision">🤖 大模型识图转纯矢量 PDF</button>
          <button type="button" class="eb-enh-mode-tab" id="vis-tab-ocr">🔤 原位矢量文字覆盖</button>
        </div>
        <span id="vis-cfg-badge" style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:10px;">正在读取大模型配置...</span>
      </div>

      <div id="vis-cfg-box" class="eb-vision-cfg-box" style="display:none;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <strong style="font-size:13px;color:#9a3412;">⚙️ 视觉大模型 API 配置（仅保存在本机 SQLite，绝不上传 GitHub）</strong>
          <span style="font-size:11.5px;color:#9a3412;">默认兼容阿里云百炼（与题库同款）及所有 OpenAI 兼容视觉接口</span>
        </div>
        <div style="display:grid;grid-template-columns:1.2fr 1fr 1.2fr;gap:8px;">
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11.5px;font-weight:700;color:#7c2d12;">
            API Base URL
            <input id="vis-cfg-url" type="text" value="https://dashscope.aliyuncs.com/compatible-mode/v1" style="padding:5px 8px;border-radius:7px;border:1px solid #fdba74;font-size:12px;background:#fff;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11.5px;font-weight:700;color:#7c2d12;">
            视觉模型名（可自填）
            <input id="vis-cfg-model" list="vis-model-presets" type="text" value="qwen3.8-flash" style="padding:5px 8px;border-radius:7px;border:1px solid #fdba74;font-size:12px;background:#fff;" />
            <datalist id="vis-model-presets">
              <option value="qwen3.8-flash">qwen3.8-flash（题库同款·快且准）</option>
              <option value="qwen-vl-max">qwen-vl-max（旗舰识图·表格公式最强）</option>
              <option value="qwen-vl-plus">qwen-vl-plus（高性价比识图）</option>
              <option value="qwen-vl-ocr">qwen-vl-ocr（百炼专用 OCR）</option>
              <option value="qwen2.5-vl-72b-instruct">qwen2.5-vl-72b-instruct</option>
            </datalist>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11.5px;font-weight:700;color:#7c2d12;">
            API Key（DASHSCOPE_API_KEY）
            <input id="vis-cfg-key" type="password" placeholder="粘贴 sk-xxx（留空则保持已保存密钥）" style="padding:5px 8px;border-radius:7px;border:1px solid #fdba74;font-size:12px;background:#fff;" />
          </label>
        </div>
        <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;">
          <span id="vis-cfg-msg" style="font-size:12px;color:#9a3412;margin-right:auto;"></span>
          <button type="button" class="btn" id="vis-cfg-test" style="padding:4px 11px;font-size:12px;">🔌 测试连接</button>
          <button type="button" class="btn btn-eb" id="vis-cfg-save" style="padding:4px 12px;font-size:12px;">💾 保存配置</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;background:#0f172a;color:#fff;padding:8px 14px;border-radius:12px;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost-dark" id="vis-prev" style="padding:4px 10px;font-size:12px;">◀ 上一页</button>
          <span style="font-size:12px;color:#cbd5e1;">第</span>
          <input id="vis-pg-in" class="eb-page-jump-input" type="number" min="1" max="${totalPages}" value="${curPage}" />
          <span id="vis-pg-total" style="font-size:12px;color:#cbd5e1;">/ ${totalPages} 页</span>
          <button type="button" class="btn btn-ghost-dark" id="vis-next" style="padding:4px 10px;font-size:12px;">下一页 ▶</button>
          <button type="button" class="btn" id="vis-del-page" style="padding:4px 10px;font-size:12px;background:rgba(239,68,68,0.18);border:1px solid rgba(248,113,113,0.45);color:#fecaca;" title="从当前 PDF 中直接删除当前页（不影响保留的原稿底页）">🗑️ 删除本页</button>
          <button type="button" class="btn" id="vis-reflow-pages" style="padding:4px 10px;font-size:12px;background:rgba(59,130,246,0.22);border:1px solid rgba(96,165,250,0.55);color:#dbeafe;font-weight:700;" title="页面智能整理：把后页内容往前移动填补页尾空行，并尽量让同一道题与代码完整显示在同一页内">📐 页面整理</button>
          <button type="button" class="btn" id="vis-all-transcribe-reflow" style="padding:4px 12px;font-size:12px;background:linear-gradient(135deg,#7c3aed,#2563eb);border:1px solid rgba(167,139,250,0.65);color:#fff;font-weight:700;" title="一键使用视觉大模型依次识别全本所有页面，并自动智能整理分页（整题不拆页、拼接跨页代码），需要配图的位置保留提醒框供后续手动补全">🚀 全本识别并整理</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span id="vis-status" style="font-size:12px;color:#fdba74;font-weight:700;">已转写 0 页</span>
          <button type="button" class="btn btn-eb" id="vis-run-one" style="padding:4px 12px;font-size:12px;">🤖 大模型识别本页</button>
          <button type="button" class="btn btn-ghost-dark" id="vis-run-batch" style="padding:4px 10px;font-size:12px;">⚡ 批量识别多页</button>
          <button type="button" class="btn btn-ghost-dark" id="vis-crop-fig" style="padding:4px 10px;font-size:12px;" title="开启后直接在左侧原图拖动框选流程图或插图，自动高清去底灰并插入右侧光标位置">✂️ 框选原页配图</button>
          <button type="button" class="btn btn-ghost-dark" id="vis-upload-fig" style="padding:4px 10px;font-size:12px;" title="从电脑选择本地图片插入到当前页（也支持在右侧编辑器直接 Ctrl+V 粘贴截图）">🖼️ 上传配图</button>
          <button type="button" class="btn" id="vis-replace-cur" style="padding:4px 12px;font-size:12px;background:#16a34a;border-color:#15803d;color:#fff;font-weight:700;" title="立即用右侧识别并编辑好的纯矢量文字与配图，替换原 PDF 的当前这一页（不关闭窗口，左侧立刻刷新预览）" disabled>✅ 替换本页</button>
          <input type="file" id="vis-fig-file" accept="image/*" style="display:none;" />
        </div>
      </div>

      <div id="vis-crop-hint" style="display:none;background:#ffedd5;border:1px solid #fb923c;color:#9a3412;padding:6px 12px;border-radius:9px;margin-bottom:8px;font-size:12px;font-weight:700;align-items:center;justify-content:space-between;">
        <span>✂️ 框选配图模式已开启：请在左侧原 PDF 页面上按住左键框选流程图/插图区域，松手即自动去底灰高清裁剪并插入到右侧光标处</span>
        <button type="button" class="btn" id="vis-crop-cancel" style="padding:2px 8px;font-size:11.5px;">退出框选</button>
      </div>

      <div id="vis-pending-figs-bar" style="display:none;background:#fffbeb;border:1px solid #f59e0b;color:#92400e;padding:6px 12px;border-radius:9px;margin-bottom:8px;font-size:12px;align-items:center;gap:6px;flex-wrap:wrap;"></div>

      <div class="eb-vision-layout">
        <div class="eb-ocr-sidebar" style="background:#1e293b;border-color:#334155;">
          <div class="eb-ocr-sidebar-head" style="background:#0f172a;border-bottom-color:#334155;color:#e2e8f0;padding:7px 10px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <button type="button" class="eb-ocr-mini-btn active" id="vis-src-cur" style="font-weight:700;">📄 当前 PDF</button>
              <button type="button" class="eb-ocr-mini-btn" id="vis-src-orig" style="font-weight:700;display:none;" title="切换到未替换前的原始扫描底稿，方便随时框选截取流程图或配图">🖼️ 保留原稿（截配图）</button>
              <button type="button" class="eb-ocr-mini-btn" id="vis-extract-to-right" style="font-weight:700;background:#1e3a8a;border-color:#3b82f6;color:#dbeafe;" title="直接读取左侧当前矢量 PDF 页面的文字复制到右侧编辑器进行二次编辑（无需重新调用大模型）">📥 复制本页到右侧编辑</button>
            </div>
            <div id="vis-orig-nav" style="display:none;align-items:center;gap:4px;">
              <button type="button" class="eb-ocr-mini-btn" id="vis-orig-prev">◀</button>
              <span id="vis-orig-ind" style="font-size:11.5px;color:#fdba74;font-family:var(--font-mono);font-weight:700;">原稿 1/1</span>
              <button type="button" class="eb-ocr-mini-btn" id="vis-orig-next">▶</button>
            </div>
          </div>
          <div class="eb-ocr-stage" id="vis-stage" style="flex:1 1 0;height:auto;min-height:0;border-radius:0;">
            <div style="color:#94a3b8;padding:80px 40px;">正在加载原 PDF 页面...</div>
          </div>
        </div>

        <aside class="eb-ocr-sidebar">
          <div class="eb-ocr-sidebar-head">
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="eb-ocr-mini-btn active" id="vis-view-edit">✏️ 编辑文字/表格</button>
              <button type="button" class="eb-ocr-mini-btn" id="vis-view-preview">👁 预览排版</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="eb-ocr-mini-btn" id="vis-format-code" title="自动为本页（或选中的）Python 代码段加上方框并按逻辑 4 空格缩进">🐍 代码加框缩进</button>
              <button type="button" class="eb-ocr-mini-btn" id="vis-box-text" title="在编辑框选中文字后点击，为其加上实线文字框（> ...）">⬜ 文字加框</button>
              <button type="button" class="eb-ocr-mini-btn" id="vis-copy-md">📋 复制文字</button>
              <button type="button" class="eb-ocr-mini-btn danger" id="vis-clear-md">清空本页</button>
            </div>
          </div>
          <div id="vis-assets-bar" class="eb-vis-assets-bar" style="display:none;"></div>
          <textarea id="vis-editor" class="eb-vision-editor" placeholder="点击上方「🤖 大模型识别本页」，大模型将对照左侧扫描图精准识别出完整文字、Python 代码符号与 Markdown 表格。&#10;&#10;若页面中有流程图或示意图：把光标放到想要插图的位置，点击上方「✂️ 框选原页配图」在左图直接框选，或点「🖼️ 上传配图」/ 直接 Ctrl+V 粘贴截图即可！"></textarea>
          <div id="vis-preview" class="eb-vision-md-preview" style="display:none;"></div>
        </aside>
      </div>

      <div style="margin-top:12px;padding:10px 12px;background:var(--bg-surface-soft);border:1px solid var(--border-subtle);border-radius:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
        <div style="display:flex;flex-direction:column;gap:6px;font-size:12.5px;">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <span style="font-weight:700;color:var(--text-secondary);">矢量字体：</span>
            <select id="vis-font-sel" style="padding:4px 8px;border-radius:7px;border:1px solid var(--border-subtle);font-size:12px;background:#fff;">
              <option value="">正在检测中文字体...</option>
            </select>
            <span style="font-weight:700;color:var(--text-secondary);">字号：</span>
            <select id="vis-fontsize-sel" style="padding:4px 8px;border-radius:7px;border:1px solid var(--border-subtle);font-size:12px;background:#fff;">
              <option value="9.5">紧凑（9.5pt）</option>
              <option value="10.8">标准（10.8pt）</option>
              <option value="12">偏大（12pt）</option>
              <option value="13.5" selected>大字版（13.5pt·默认）</option>
            </select>
          </div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <strong style="color:var(--text-secondary);">保存方式：</strong>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="vis-save-mode" value="copy" /> 另存为纯矢量高清副本
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="vis-save-mode" value="overwrite" checked /> 覆盖更新当前 PDF
            </label>
            <input id="vis-copy-title" type="text" value="${esc(item.title)}（大模型纯矢量版）" style="display:none;padding:3px 8px;border-radius:7px;border:1px solid var(--border-subtle);font-size:12px;min-width:220px;" />
          </div>
        </div>
        <button type="button" class="btn btn-eb" id="vis-save-btn" style="padding:9px 18px;font-size:13.5px;" disabled>
          🖨️ 生成纯矢量高清 PDF 并保存
        </button>
      </div>
    `, 'xl');

    const cleanup = () => {
      if (doc) {
        try { doc.destroy(); } catch (_) {}
        doc = null;
      }
      if (origDoc) {
        try { origDoc.destroy(); } catch (_) {}
        origDoc = null;
      }
      closeModal();
    };
    document.getElementById('vis-close').addEventListener('click', cleanup);
    document.getElementById('vis-tab-direct').addEventListener('click', () => {
      if (busy) return;
      const pg = curPage;
      cleanup();
      openPdfDirectClarityModal(target, pg);
    });
    document.getElementById('vis-tab-ocr').addEventListener('click', () => {
      if (busy) return;
      const pg = curPage;
      cleanup();
      openPdfOcrVectorModal(target, pg);
    });

    const stageEl = document.getElementById('vis-stage');
    const editorEl = document.getElementById('vis-editor');
    const previewEl = document.getElementById('vis-preview');
    const cfgBoxEl = document.getElementById('vis-cfg-box');
    const cfgBadgeEl = document.getElementById('vis-cfg-badge');
    const cfgMsgEl = document.getElementById('vis-cfg-msg');
    const statusEl = document.getElementById('vis-status');
    const saveBtn = document.getElementById('vis-save-btn');
    const replaceCurBtn = document.getElementById('vis-replace-cur');
    const delPageBtn = document.getElementById('vis-del-page');
    const pgInputEl = document.getElementById('vis-pg-in');
    const fontSelEl = document.getElementById('vis-font-sel');

    function updateVisionStatus() {
      const donePages = Object.entries(mdByPage).filter(([, v]) => String(v || '').trim().length > 0).length;
      const hasCurText = String(mdByPage[curPage] || '').trim().length > 0;
      statusEl.textContent = `已转写 ${donePages} / ${totalPages} 页${replacedPages.has(curPage) ? ' · 本页已替换✓' : ''}`;
      saveBtn.disabled = donePages === 0 || busy;
      if (replaceCurBtn) replaceCurBtn.disabled = !hasCurText || busy;
      if (delPageBtn) delPageBtn.disabled = totalPages <= 1 || busy;
    }

    function updateCfgBadge() {
      if (visionCfg.hasApiKey) {
        cfgBadgeEl.innerHTML = `<span style="color:#15803d;">✓ 已配置大模型：<code>${esc(visionCfg.model)}</code>（${esc(visionCfg.apiKey)}）</span>`;
      } else {
        cfgBadgeEl.innerHTML = `<span style="color:#c2410c;">⚠ 尚未配置 API Key，请先点击右上角「⚙️ 大模型 API 设置」填入密钥</span>`;
      }
    }

    const assetsBarEl = document.getElementById('vis-assets-bar');
    const cropHintEl = document.getElementById('vis-crop-hint');
    const cropBtnEl = document.getElementById('vis-crop-fig');
    const srcCurBtn = document.getElementById('vis-src-cur');
    const srcOrigBtn = document.getElementById('vis-src-orig');
    const origNavEl = document.getElementById('vis-orig-nav');
    const origIndEl = document.getElementById('vis-orig-ind');
    let leftOvCanvas = null;
    let leftDragRect = null;
    let leftDragStart = null;

    function updateLeftSourceUI() {
      const hasOrig = Boolean(origDoc);
      srcOrigBtn.style.display = hasOrig ? '' : 'none';
      const isOrig = leftSource === 'orig' && hasOrig;
      srcCurBtn.classList.toggle('active', !isOrig);
      srcOrigBtn.classList.toggle('active', isOrig);
      origNavEl.style.display = isOrig ? 'flex' : 'none';
      if (isOrig) {
        origPage = Math.max(1, Math.min(origTotalPages, origPage));
        origIndEl.textContent = `原稿 ${origPage}/${origTotalPages}`;
      }
    }

    async function loadOriginalDocIfAvailable() {
      if (origDoc) return true;
      try {
        const probe = await fetch(origPdfUrl, { method: 'HEAD' });
        if (!probe.ok) return false;
        const pdfjs = await getPdfJs();
        origDoc = await pdfjs.getDocument(pdfDocParams(`${origPdfUrl}?v=${Date.now()}`)).promise;
        origTotalPages = origDoc.numPages || 1;
        origPage = Math.max(1, Math.min(origTotalPages, curPage));
        updateLeftSourceUI();
        return true;
      } catch {
        return false;
      }
    }

    function setCropFigureMode(active) {
      cropFigureMode = Boolean(active);
      cropHintEl.style.display = cropFigureMode ? 'flex' : 'none';
      cropBtnEl.classList.toggle('btn-eb', cropFigureMode);
      cropBtnEl.classList.toggle('btn-ghost-dark', !cropFigureMode);
      if (leftOvCanvas) {
        leftOvCanvas.classList.toggle('eb-cursor-crosshair', cropFigureMode);
        leftOvCanvas.style.pointerEvents = cropFigureMode ? 'auto' : 'none';
        const ctx = leftOvCanvas.getContext('2d');
        ctx.clearRect(0, 0, leftOvCanvas.width, leftOvCanvas.height);
      }
      leftDragRect = null;
      leftDragStart = null;
    }

    let dragPayload = null;

    function applyMarkdownText(nextText) {
      editorEl.value = nextText;
      mdByPage[curPage] = nextText;
      if (viewMode === 'preview') renderPreviewPane();
      renderPendingFiguresBar();
      updateVisionStatus();
    }

    function moveOrInsertFigureLine(payload, targetStart, targetEnd, placement) {
      const lines = String(editorEl.value || '').replace(/\r\n/g, '\n').split('\n');
      let lineText = '';
      let srcLine = -1;

      if (payload.kind === 'move-line') {
        srcLine = payload.lineIdx;
        if (srcLine < 0 || srcLine >= lines.length) return;
        if (placement !== 'replace-hint' && srcLine >= targetStart && srcLine <= targetEnd) return;
        lineText = lines[srcLine];
        lines.splice(srcLine, 1);
        if (srcLine < targetStart) targetStart--;
        if (srcLine < targetEnd) targetEnd--;
      } else if (payload.kind === 'insert-asset') {
        lineText = `![配图${payload.idx}|42%](asset:${payload.fid})`;
      } else {
        return;
      }

      if (placement === 'replace-hint') {
        lines.splice(targetStart, targetEnd - targetStart + 1, lineText);
      } else if (placement === 'before') {
        lines.splice(Math.max(0, targetStart), 0, lineText);
      } else {
        lines.splice(Math.min(lines.length, targetEnd + 1), 0, lineText);
      }

      applyMarkdownText(lines.join('\n').replace(/\n{3,}/g, '\n\n'));
      toastFn('✓ 已更新配图排版位置');
    }

    function renderPreviewPane() {
      previewEl.innerHTML = renderSimpleMarkdownHtml(editorEl.value, getPageAssets(curPage));

      const clearDropHints = () => {
        previewEl.querySelectorAll('.eb-md-block').forEach(el => {
          el.classList.remove('drop-before', 'drop-after', 'drop-replace');
        });
      };

      const blocks = Array.from(previewEl.querySelectorAll('.eb-md-block'));

      // 绑定图片块拖拽
      previewEl.querySelectorAll('.eb-md-img-block[draggable="true"]').forEach(imgBlk => {
        imgBlk.addEventListener('dragstart', (e) => {
          dragPayload = { kind: 'move-line', lineIdx: Number(imgBlk.dataset.imgLine) };
          imgBlk.classList.add('is-dragging');
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', 'move-figure');
          }
        });
        imgBlk.addEventListener('dragend', () => {
          imgBlk.classList.remove('is-dragging');
          dragPayload = null;
          clearDropHints();
        });
      });

      // 绑定预览中配图的「裁剪/擦除」按钮
      previewEl.querySelectorAll('[data-md-edit-fig]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const fid = btn.dataset.mdEditFig;
          const url = getPageAssets(curPage)[fid];
          if (!url) return;
          openFigureEditOverlay(url, fid, (editedUrl) => {
            getPageAssets(curPage)[fid] = editedUrl;
            renderAssetsBar();
            renderPreviewPane();
            toastFn('✓ 配图裁剪/擦除已生效');
          });
        });
      });

      // 绑定上下微调按钮
      previewEl.querySelectorAll('[data-md-move]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const dir = btn.dataset.mdMove;
          const lineIdx = Number(btn.dataset.line);
          const curIdx = blocks.findIndex(b => Number(b.dataset.lineStart) === lineIdx);
          if (curIdx < 0) return;
          const neighborIdx = dir === 'up' ? curIdx - 1 : curIdx + 1;
          if (neighborIdx < 0 || neighborIdx >= blocks.length) {
            toastFn(dir === 'up' ? '已经在页面最顶部了' : '已经在页面最底部了');
            return;
          }
          const nb = blocks[neighborIdx];
          const nbStart = Number(nb.dataset.lineStart);
          const nbEnd = Number(nb.dataset.lineEnd);
          const placement = nb.dataset.blockType === 'hint' ? 'replace-hint' : (dir === 'up' ? 'before' : 'after');
          moveOrInsertFigureLine({ kind: 'move-line', lineIdx }, nbStart, nbEnd, placement);
        });
      });

      // 所有段落/表格/代码块/提示块作为投放目标
      blocks.forEach(blk => {
        blk.addEventListener('dragover', (e) => {
          if (!dragPayload) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = dragPayload.kind === 'insert-asset' ? 'copy' : 'move';
          clearDropHints();
          if (blk.dataset.blockType === 'hint') {
            blk.classList.add('drop-replace');
          } else {
            const rect = blk.getBoundingClientRect();
            const isTopHalf = (e.clientY - rect.top) < rect.height / 2;
            blk.classList.add(isTopHalf ? 'drop-before' : 'drop-after');
          }
        });
        blk.addEventListener('dragleave', () => {
          blk.classList.remove('drop-before', 'drop-after', 'drop-replace');
        });
        blk.addEventListener('drop', (e) => {
          if (!dragPayload) return;
          e.preventDefault();
          const tStart = Number(blk.dataset.lineStart);
          const tEnd = Number(blk.dataset.lineEnd);
          let placement = 'after';
          if (blk.dataset.blockType === 'hint') {
            placement = 'replace-hint';
          } else {
            const rect = blk.getBoundingClientRect();
            placement = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after';
          }
          const payload = dragPayload;
          dragPayload = null;
          clearDropHints();
          moveOrInsertFigureLine(payload, tStart, tEnd, placement);
        });
      });
    }

    function insertTagAtCursor(tagText) {
      const curVal = editorEl.value || '';
      // 若处于「预览排版」且存在大模型标记的 <!-- 配图位置... --> 占位提示，优先原地替换它
      if (viewMode === 'preview') {
        const hintRe = /^<!--[\s\S]*?-->/m;
        if (hintRe.test(curVal)) {
          applyMarkdownText(curVal.replace(hintRe, tagText));
          return;
        }
      }
      const start = Number.isFinite(editorEl.selectionStart) ? editorEl.selectionStart : curVal.length;
      const end = Number.isFinite(editorEl.selectionEnd) ? editorEl.selectionEnd : start;
      const prefix = start > 0 && curVal[start - 1] !== '\n' ? '\n' : '';
      const suffix = end < curVal.length && curVal[end] !== '\n' ? '\n' : '\n';
      const nextVal = curVal.slice(0, start) + prefix + tagText + suffix + curVal.slice(end);
      editorEl.value = nextVal;
      mdByPage[curPage] = nextVal;
      const newPos = start + prefix.length + tagText.length + suffix.length;
      if (viewMode === 'edit') {
        editorEl.focus();
        try { editorEl.setSelectionRange(newPos, newPos); } catch (_) {}
      } else {
        renderPreviewPane();
      }
      updateVisionStatus();
    }

    function addFigureDataUrl(dataUrl, labelPrefix = '配图', widthPct = 42) {
      figureSeq++;
      const figId = `fig_${curPage}_${figureSeq}`;
      const pageAssets = getPageAssets(curPage);
      pageAssets[figId] = dataUrl;
      const count = Object.keys(pageAssets).length;
      const safePct = Math.max(20, Math.min(85, Math.round(Number(widthPct) || 42)));
      insertTagAtCursor(`![${labelPrefix}${count}|${safePct}%](asset:${figId})`);
      renderAssetsBar();
      toastFn(`✓ 已插入配图（宽度 ${safePct}%），可在上方配图条点「小/中/大」调节大小`);
    }

    function convertBlobToPngDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error('无效的图片格式'));
          img.onload = () => {
            const maxW = 1800;
            const scale = img.width > maxW ? (maxW / img.width) : 1;
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(img.width * scale));
            c.height = Math.max(1, Math.round(img.height * scale));
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0, c.width, c.height);
            resolve(c.toDataURL('image/png'));
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(blob);
      });
    }

    async function cropFigureFromCurrentPage(region) {
      const activeDoc = (leftSource === 'orig' && origDoc) ? origDoc : doc;
      const activePg = (leftSource === 'orig' && origDoc) ? origPage : curPage;
      if (!activeDoc) return;
      const page = await activeDoc.getPage(activePg);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(4.0, Math.max(2.6, 2200 / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale });
      const fullC = document.createElement('canvas');
      fullC.width = Math.floor(vp.width);
      fullC.height = Math.floor(vp.height);
      const fctx = fullC.getContext('2d', { willReadFrequently: true });
      fctx.fillStyle = '#ffffff';
      fctx.fillRect(0, 0, fullC.width, fullC.height);
      await page.render({ canvasContext: fctx, viewport: vp }).promise;

      const sx = Math.max(0, Math.floor(region.x * fullC.width));
      const sy = Math.max(0, Math.floor(region.y * fullC.height));
      const sw = Math.max(12, Math.min(fullC.width - sx, Math.ceil(region.w * fullC.width)));
      const sh = Math.max(12, Math.min(fullC.height - sy, Math.ceil(region.h * fullC.height)));

      const cropC = document.createElement('canvas');
      cropC.width = sw;
      cropC.height = sh;
      const cctx = cropC.getContext('2d', { willReadFrequently: true });
      cctx.fillStyle = '#ffffff';
      cctx.fillRect(0, 0, sw, sh);
      cctx.drawImage(fullC, sx, sy, sw, sh, 0, 0, sw, sh);

      // 自动漂白去灰并锐化线条，让截取的流程图/示意图与纯矢量文字完美融合
      const cleanC = document.createElement('canvas');
      applyDocumentClarityToCanvas(cropC, cleanC, {
        preset: 'doc_sharp',
        sharpness: 65,
        darkness: 52,
        whitePt: 222,
        thicken: 1
      });
      return cleanC.toDataURL('image/png');
    }

    function renderAssetsBar() {
      const pageAssets = getPageAssets(curPage);
      const entries = Object.entries(pageAssets);
      if (!entries.length) {
        assetsBarEl.style.display = 'none';
        assetsBarEl.innerHTML = '';
        return;
      }
      assetsBarEl.style.display = 'flex';
      assetsBarEl.innerHTML = `<span style="font-size:11.5px;font-weight:800;color:#9a3412;flex-shrink:0;">本页配图 (${entries.length})：</span>` +
        entries.map(([fid, url], idx) => `
          <div class="eb-vis-asset-chip" draggable="true" data-chip-fid="${esc(fid)}" data-chip-idx="${idx + 1}" title="可按住直接拖入下方「预览排版」的任意段落位置">
            <img src="${url}" alt="${esc(fid)}" draggable="false" />
            <div style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-size:11px;font-weight:700;color:#7c2d12;">⠿ 配图${idx + 1}</span>
              <div style="display:flex;gap:3px;">
                <button type="button" class="eb-ocr-mini-btn" data-fig-edit="${esc(fid)}" data-fidx="${idx + 1}" title="裁剪或擦除该配图中的多余文字/白边">修图</button>
                <button type="button" class="eb-ocr-mini-btn" data-fig-w="32" data-fid="${esc(fid)}" title="宽度 32%（紧凑小图）">小</button>
                <button type="button" class="eb-ocr-mini-btn" data-fig-w="45" data-fid="${esc(fid)}" title="宽度 45%（流程图适中）">中</button>
                <button type="button" class="eb-ocr-mini-btn" data-fig-w="82" data-fid="${esc(fid)}" title="宽度 82%（横向宽图/四栏代码图）">宽</button>
                <button type="button" class="eb-ocr-mini-btn" data-fig-ins="${esc(fid)}" data-fidx="${idx + 1}" title="在当前光标处重新插入">插</button>
                <button type="button" class="eb-ocr-mini-btn danger" data-fig-del="${esc(fid)}" title="移除配图">删</button>
              </div>
            </div>
          </div>
        `).join('');

      assetsBarEl.querySelectorAll('.eb-vis-asset-chip[draggable="true"]').forEach(chip => {
        chip.addEventListener('dragstart', (e) => {
          dragPayload = { kind: 'insert-asset', fid: chip.dataset.chipFid, idx: Number(chip.dataset.chipIdx) || 1 };
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'copy';
            e.dataTransfer.setData('text/plain', 'insert-figure');
          }
        });
        chip.addEventListener('dragend', () => { dragPayload = null; });
      });

      assetsBarEl.querySelectorAll('[data-fig-edit]').forEach(btn => {
        btn.addEventListener('click', () => {
          const fid = btn.dataset.figEdit;
          const url = getPageAssets(curPage)[fid];
          if (!url) return;
          openFigureEditOverlay(url, `配图${btn.dataset.fidx || ''}`, (editedUrl) => {
            getPageAssets(curPage)[fid] = editedUrl;
            renderAssetsBar();
            if (viewMode === 'preview') renderPreviewPane();
            toastFn('✓ 配图裁剪/擦除已生效');
          });
        });
      });

      assetsBarEl.querySelectorAll('[data-fig-w]').forEach(btn => {
        btn.addEventListener('click', () => {
          const fid = btn.dataset.fid;
          const pct = btn.dataset.figW;
          const escFid = fid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(`!\\[([^\\]|]*?)(?:\\|\\d{1,3}%?)?\\]\\(asset:${escFid}\\)`, 'g');
          const curTxt = editorEl.value || '';
          const nextTxt = curTxt.replace(re, (_, alt) => `![${alt || '配图'}|${pct}%](asset:${fid})`);
          applyMarkdownText(nextTxt);
          toastFn(`✓ 已调整配图宽度为 ${pct}%`);
        });
      });

      assetsBarEl.querySelectorAll('[data-fig-ins]').forEach(btn => {
        btn.addEventListener('click', () => {
          insertTagAtCursor(`![配图${btn.dataset.fidx}|42%](asset:${btn.dataset.figIns})`);
        });
      });

      assetsBarEl.querySelectorAll('[data-fig-del]').forEach(btn => {
        btn.addEventListener('click', () => {
          const fid = btn.dataset.figDel;
          delete getPageAssets(curPage)[fid];
          const escFid = fid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(`^.*!\\[[^\\]]*\\]\\(asset:${escFid}\\).*\\n?`, 'gm');
          const nextTxt = (editorEl.value || '').replace(re, '');
          renderAssetsBar();
          applyMarkdownText(nextTxt);
        });
      });
    }

    function collectPendingFigures() {
      const list = [];
      const pages = Object.keys(mdByPage).map(Number).filter(n => Number.isFinite(n) && n >= 1).sort((a, b) => a - b);
      for (const pn of pages) {
        const md = String(mdByPage[pn] || '');
        const matches = md.matchAll(/<!--([\s\S]*?)-->/g);
        let idxOnPage = 0;
        for (const m of matches) {
          const inner = String(m[1] || '').trim();
          if (/(?:配图|流程图|示意图|插图|图形|图片)/.test(inner)) {
            idxOnPage++;
            const om = inner.match(/原稿第\s*(\d+)\s*页/);
            list.push({
              pageNum: pn,
              sourcePage: om ? Number(om[1]) : 0,
              idxOnPage,
              hint: inner
            });
          }
        }
      }
      return list;
    }

    function renderPendingFiguresBar() {
      const bar = document.getElementById('vis-pending-figs-bar');
      if (!bar) return;
      const pending = collectPendingFigures();
      if (!pending.length) {
        bar.style.display = 'none';
        bar.innerHTML = '';
        return;
      }
      bar.style.display = 'flex';
      const chips = pending.map((pf, idx) => {
        const origLbl = pf.sourcePage > 0 ? `（原稿第 ${pf.sourcePage} 页）` : '';
        return `<button type="button" class="eb-ocr-mini-btn" data-jump-fig-pg="${pf.pageNum}" data-jump-orig-pg="${pf.sourcePage}" style="background:#fff;border-color:#f59e0b;color:#92400e;font-weight:700;" title="点击跳转到第 ${pf.pageNum} 页并在左侧打开原稿对应页，方便框选补全配图">📍 第 ${pf.pageNum} 页${origLbl}</button>`;
      }).join('');
      bar.innerHTML = `
        <span style="font-weight:800;flex-shrink:0;">🖼️ 待手动补全配图（${pending.length} 处）：</span>
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;flex:1;">${chips}</div>
        <span style="font-size:11.5px;color:#b45309;">点页码切到对应页并框选补图，补完点「✅ 替换本页」即可</span>
      `;
      bar.querySelectorAll('[data-jump-fig-pg]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (busy) return;
          const targetPg = Math.max(1, Math.min(totalPages, Number(btn.dataset.jumpFigPg) || curPage));
          const targetOrigPg = Number(btn.dataset.jumpOrigPg) || 0;
          curPage = targetPg;
          if (origDoc && targetOrigPg >= 1 && targetOrigPg <= origTotalPages) {
            leftSource = 'orig';
            origPage = targetOrigPg;
          } else if (origDoc) {
            leftSource = 'orig';
            origPage = Math.max(1, Math.min(origTotalPages, targetPg));
          }
          // 切换到预览模式让用户直观看到待补配图位置，并开启框选模式方便立刻截配图
          viewMode = 'preview';
          document.getElementById('vis-view-preview').classList.add('active');
          document.getElementById('vis-view-edit').classList.remove('active');
          editorEl.style.display = 'none';
          previewEl.style.display = '';
          await renderLeftPage();
          setCropFigureMode(true);
          toastFn(`已定位到第 ${targetPg} 页${targetOrigPg ? `（左侧已切至原稿第 ${targetOrigPg} 页）` : ''}，请直接框选流程图补图，补完点击「✅ 替换本页」`);
        });
      });
    }

    function syncEditorWithPage() {
      editorEl.value = mdByPage[curPage] || '';
      renderAssetsBar();
      if (viewMode === 'preview') {
        renderPreviewPane();
      }
      renderPendingFiguresBar();
      updateVisionStatus();
    }

    async function renderPageForVision(pageNum, useOrig = false) {
      const targetDoc = (useOrig && origDoc) ? origDoc : doc;
      const safePg = Math.max(1, Math.min(targetDoc.numPages || 1, pageNum));
      const page = await targetDoc.getPage(safePg);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2.6, Math.max(1.6, 1650 / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale });
      const rawC = document.createElement('canvas');
      rawC.width = Math.floor(vp.width);
      rawC.height = Math.floor(vp.height);
      const rctx = rawC.getContext('2d', { willReadFrequently: true });
      rctx.fillStyle = '#ffffff';
      rctx.fillRect(0, 0, rawC.width, rawC.height);
      await page.render({ canvasContext: rctx, viewport: vp }).promise;
      // 轻度增强对比度与去灰，让大模型看清细淡字迹和运算符
      const enhC = document.createElement('canvas');
      applyDocumentClarityToCanvas(rawC, enhC, {
        preset: 'doc_sharp',
        sharpness: 55,
        darkness: 42,
        whitePt: 228,
        thicken: 0
      });
      return enhC.toDataURL('image/jpeg', 0.9);
    }

    async function renderLeftPage() {
      const useOrig = leftSource === 'orig' && Boolean(origDoc);
      const activeDoc = useOrig ? origDoc : doc;
      if (!activeDoc) return;
      document.getElementById('vis-zlbl').textContent = `${Math.round(zoom * 100)}%`;
      pgInputEl.value = String(curPage);
      document.getElementById('vis-pg-total').textContent = `/ ${totalPages} 页`;
      updateLeftSourceUI();
      const activePg = useOrig ? Math.max(1, Math.min(origTotalPages, origPage)) : curPage;
      const page = await activeDoc.getPage(activePg);
      const baseVp = page.getViewport({ scale: 1 });
      const stageW = Math.max(380, stageEl.clientWidth - 28);
      const scale = (Math.min(620, stageW) * zoom) / Math.max(1, baseVp.width);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale: scale * dpr });
      const dispW = Math.floor(baseVp.width * scale);
      const dispH = Math.floor(baseVp.height * scale);
      const wrap = document.createElement('div');
      wrap.style.position = 'relative';
      wrap.style.width = `${dispW}px`;
      wrap.style.height = `${dispH}px`;
      wrap.style.flexShrink = '0';
      wrap.style.boxShadow = '0 10px 28px rgba(0,0,0,0.45)';
      wrap.style.background = '#fff';

      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      canvas.style.width = `${dispW}px`;
      canvas.style.height = `${dispH}px`;
      canvas.style.display = 'block';
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      leftOvCanvas = document.createElement('canvas');
      leftOvCanvas.width = dispW;
      leftOvCanvas.height = dispH;
      leftOvCanvas.style.position = 'absolute';
      leftOvCanvas.style.inset = '0';
      leftOvCanvas.style.width = `${dispW}px`;
      leftOvCanvas.style.height = `${dispH}px`;
      leftOvCanvas.classList.toggle('eb-cursor-crosshair', cropFigureMode);
      leftOvCanvas.style.pointerEvents = cropFigureMode ? 'auto' : 'none';

      const drawLeftSel = () => {
        const octx = leftOvCanvas.getContext('2d');
        octx.clearRect(0, 0, dispW, dispH);
        if (!leftDragRect || leftDragRect.w < 0.005 || leftDragRect.h < 0.005) return;
        octx.save();
        octx.fillStyle = 'rgba(234, 88, 12, 0.16)';
        octx.strokeStyle = '#ea580c';
        octx.lineWidth = 2;
        octx.setLineDash([6, 4]);
        octx.fillRect(leftDragRect.x * dispW, leftDragRect.y * dispH, leftDragRect.w * dispW, leftDragRect.h * dispH);
        octx.strokeRect(leftDragRect.x * dispW, leftDragRect.y * dispH, leftDragRect.w * dispW, leftDragRect.h * dispH);
        octx.restore();
      };

      const getPt = (e) => {
        const rect = leftOvCanvas.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
          y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
        };
      };

      leftOvCanvas.addEventListener('mousedown', (e) => {
        if (!cropFigureMode || e.button !== 0 || busy) return;
        leftDragStart = getPt(e);
        leftDragRect = { x: leftDragStart.x, y: leftDragStart.y, w: 0, h: 0 };
      });
      leftOvCanvas.addEventListener('mousemove', (e) => {
        if (!leftDragStart) return;
        const p = getPt(e);
        leftDragRect = {
          x: Math.min(leftDragStart.x, p.x),
          y: Math.min(leftDragStart.y, p.y),
          w: Math.abs(p.x - leftDragStart.x),
          h: Math.abs(p.y - leftDragStart.y)
        };
        drawLeftSel();
      });
      leftOvCanvas.addEventListener('mouseup', async () => {
        if (!leftDragStart) return;
        const region = leftDragRect;
        leftDragStart = null;
        leftDragRect = null;
        drawLeftSel();
        if (region && region.w > 0.015 && region.h > 0.012) {
          try {
            toastFn('正在高清裁剪并去底灰处理配图...');
            const cleanDataUrl = await cropFigureFromCurrentPage(region);
            // 按原稿中实际框选宽度占比与宽高比自动计算教材自然尺寸（竖/方流程图紧凑，横向宽图保持清晰宽度）
            const cropAspect = (region.w * baseVp.width) / Math.max(1, region.h * baseVp.height);
            const maxNaturalPct = cropAspect >= 2.2 ? 90 : (cropAspect >= 1.6 ? 74 : 52);
            const naturalPct = Math.max(24, Math.min(maxNaturalPct, Math.round((region.w / 0.83) * 100)));
            addFigureDataUrl(cleanDataUrl, '流程图', naturalPct);
            setCropFigureMode(false);
          } catch (err) {
            toastFn(`截取配图失败：${err.message}`);
          }
        }
      });

      wrap.appendChild(canvas);
      wrap.appendChild(leftOvCanvas);
      stageEl.innerHTML = '';
      stageEl.appendChild(wrap);
      syncEditorWithPage();
    }

    // 配置面板事件
    document.getElementById('vis-toggle-cfg').addEventListener('click', () => {
      cfgBoxEl.style.display = cfgBoxEl.style.display === 'none' ? '' : 'none';
    });
    const readCfgInputs = () => ({
      baseUrl: document.getElementById('vis-cfg-url').value.trim(),
      model: document.getElementById('vis-cfg-model').value.trim(),
      apiKey: document.getElementById('vis-cfg-key').value.trim()
    });
    document.getElementById('vis-cfg-save').addEventListener('click', async () => {
      try {
        const res = await api('/api/ebooks/vision/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(readCfgInputs())
        });
        visionCfg = res.config;
        document.getElementById('vis-cfg-key').value = '';
        updateCfgBadge();
        cfgMsgEl.textContent = '✓ 已保存到本机数据库';
        toastFn('✓ 大模型 API 配置已保存');
      } catch (err) {
        cfgMsgEl.textContent = `保存失败：${err.message}`;
      }
    });
    document.getElementById('vis-cfg-test').addEventListener('click', async () => {
      const btn = document.getElementById('vis-cfg-test');
      btn.disabled = true;
      cfgMsgEl.textContent = '正在测试连接...';
      try {
        const res = await api('/api/ebooks/vision/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(readCfgInputs())
        });
        cfgMsgEl.textContent = `✓ 连接成功！模型 ${res.model} 回复：${res.reply}`;
      } catch (err) {
        cfgMsgEl.textContent = `✗ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });

    // 翻页、原稿底页切换与缩放
    srcCurBtn.addEventListener('click', () => {
      if (leftSource !== 'current') { leftSource = 'current'; renderLeftPage(); }
    });
    srcOrigBtn.addEventListener('click', () => {
      if (origDoc && leftSource !== 'orig') { leftSource = 'orig'; renderLeftPage(); }
    });
    // 公共辅助：从 PDF 指定页面提取矢量文字层 + 表格/代码框 + 内嵌配图，供「复制本页」与「页面整理」共用
    async function extractVectorPageContent(activeDoc, activePg, targetAssetPage = activePg) {
      const pdfjs = await getPdfJs();
      const page = await activeDoc.getPage(activePg);
      const baseVp = page.getViewport({ scale: 1 });
      const pageW = Math.max(1, baseVp.width);
      const pageH = Math.max(1, baseVp.height);

        const [tc, ops] = await Promise.all([
          page.getTextContent(),
          page.getOperatorList()
        ]);

        const rawItems = (tc.items || [])
          .filter(it => it && typeof it.str === 'string' && it.str.length > 0 && Array.isArray(it.transform))
          .map(it => ({
            str: it.str,
            x: Number(it.transform[4]) || 0,
            y: Number(it.transform[5]) || 0,
            w: Number(it.width) || 0,
            h: Math.max(6, Math.abs(Number(it.transform[3]) || Number(it.height) || 12))
          }));

        // 1) 提取页面内嵌的所有文章配图及其 PDF 坐标（自动过滤全页扫描底图与极小杂点）
        const mulM = (m1, m2) => [
          m1[0] * m2[0] + m1[2] * m2[1],
          m1[1] * m2[0] + m1[3] * m2[1],
          m1[0] * m2[2] + m1[2] * m2[3],
          m1[1] * m2[2] + m1[3] * m2[3],
          m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
          m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
        ];
        const applyPt = (m, px, py) => [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]];
        const ctmStack = [];
        let ctm = [1, 0, 0, 1, 0, 0];
        const rawImgs = [];
        const strokedRects = [];

        for (let i = 0; i < ops.fnArray.length; i++) {
          const fn = ops.fnArray[i];
          const args = ops.argsArray[i];
          if (fn === pdfjs.OPS.save) {
            ctmStack.push([...ctm]);
          } else if (fn === pdfjs.OPS.restore) {
            ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
          } else if (fn === pdfjs.OPS.transform && Array.isArray(args) && args.length >= 6) {
            ctm = mulM(ctm, args);
          } else if (fn === pdfjs.OPS.constructPath && Array.isArray(args) && args.length >= 3) {
            const paintOp = args[0];
            const bbox = args[2];
            if ((paintOp === pdfjs.OPS.stroke || paintOp === pdfjs.OPS.fillStroke || paintOp === pdfjs.OPS.eoFillStroke) && bbox && bbox.length >= 4) {
              const p1 = applyPt(ctm, bbox[0], bbox[1]);
              const p2 = applyPt(ctm, bbox[2], bbox[3]);
              const rx0 = Math.min(p1[0], p2[0]);
              const rx1 = Math.max(p1[0], p2[0]);
              const ry0 = Math.min(p1[1], p2[1]);
              const ry1 = Math.max(p1[1], p2[1]);
              const rw = rx1 - rx0;
              const rh = ry1 - ry0;
              if (rw >= 16 && rh >= 12 && !(rw > pageW * 0.96 && rh > pageH * 0.96)) {
                strokedRects.push({ x0: rx0, y0: ry0, x1: rx1, y1: ry1, w: rw, h: rh, paintOp });
              }
            }
          } else if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) {
            const pts = [
              applyPt(ctm, 0, 0),
              applyPt(ctm, 1, 0),
              applyPt(ctm, 0, 1),
              applyPt(ctm, 1, 1)
            ];
            const xs = pts.map(p => p[0]);
            const ys = pts.map(p => p[1]);
            const x0 = Math.min(...xs);
            const x1 = Math.max(...xs);
            const y0 = Math.min(...ys);
            const y1 = Math.max(...ys);
            const iw = x1 - x0;
            const ih = y1 - y0;
            // 跳过极小图标/装饰点或整页扫描底图
            if (iw < 18 || ih < 18) continue;
            if (iw > pageW * 0.94 && ih > pageH * 0.92) continue;
            rawImgs.push({
              isInline: fn === pdfjs.OPS.paintInlineImageXObject,
              imgArg: args?.[0],
              x0, y0, x1, y1, iw, ih,
              yMid: (y0 + y1) / 2
            });
          }
        }

        if (!rawItems.length && !rawImgs.length) {
          return { emptyScan: true, markdown: '', assets: {}, structuredCount: 0, figCount: 0 };
        }

        // 将 pdfjs 图像对象转为无损 PNG DataURL
        const pdfImgObjToDataUrl = (imgObj) => {
          if (!imgObj) return '';
          if (imgObj.bitmap) {
            const c = document.createElement('canvas');
            c.width = imgObj.bitmap.width || imgObj.width || 1;
            c.height = imgObj.bitmap.height || imgObj.height || 1;
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(imgObj.bitmap, 0, 0);
            return c.toDataURL('image/png');
          }
          if (imgObj.data && imgObj.width > 0 && imgObj.height > 0) {
            const w = imgObj.width;
            const h = imgObj.height;
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            const out = ctx.createImageData(w, h);
            const dst = out.data;
            const src = imgObj.data;
            const pxCount = w * h;
            if (src.length === pxCount * 4) {
              dst.set(src);
            } else if (src.length === pxCount * 3) {
              for (let s = 0, d = 0; d < dst.length; s += 3, d += 4) {
                dst[d] = src[s];
                dst[d + 1] = src[s + 1];
                dst[d + 2] = src[s + 2];
                dst[d + 3] = 255;
              }
            } else if (src.length >= Math.ceil(pxCount / 8) && imgObj.kind === 1) {
              // 1bpp 黑白掩码图
              const rowBytes = Math.ceil(w / 8);
              for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                  const byte = src[y * rowBytes + (x >> 3)];
                  const bit = (byte >> (7 - (x & 7))) & 1;
                  const val = bit ? 255 : 0;
                  const idx = (y * w + x) * 4;
                  dst[idx] = dst[idx + 1] = dst[idx + 2] = val;
                  dst[idx + 3] = 255;
                }
              }
            } else {
              return '';
            }
            ctx.putImageData(out, 0, 0);
            return c.toDataURL('image/png');
          }
          return '';
        };

        const getObjSafe = (name) => new Promise((resolve) => {
          if (!name) return resolve(null);
          try {
            if (page.objs.has(name)) return resolve(page.objs.get(name));
            if (page.commonObjs && page.commonObjs.has(name)) return resolve(page.commonObjs.get(name));
            const timer = setTimeout(() => resolve(null), 600);
            page.objs.get(name, (obj) => { clearTimeout(timer); resolve(obj || null); });
          } catch {
            resolve(null);
          }
        });

        let fallbackRenderCanvas = null;
        const cropFromFallbackRender = async (ri) => {
          if (!fallbackRenderCanvas) {
            const sc = Math.min(3.2, Math.max(2.2, 1800 / pageW));
            const vp = page.getViewport({ scale: sc });
            fallbackRenderCanvas = document.createElement('canvas');
            fallbackRenderCanvas.width = Math.floor(vp.width);
            fallbackRenderCanvas.height = Math.floor(vp.height);
            const fctx = fallbackRenderCanvas.getContext('2d');
            fctx.fillStyle = '#ffffff';
            fctx.fillRect(0, 0, fallbackRenderCanvas.width, fallbackRenderCanvas.height);
            await page.render({ canvasContext: fctx, viewport: vp }).promise;
          }
          const fw = fallbackRenderCanvas.width;
          const fh = fallbackRenderCanvas.height;
          const sx = Math.max(0, Math.floor((ri.x0 / pageW) * fw));
          const sy = Math.max(0, Math.floor(((pageH - ri.y1) / pageH) * fh));
          const sw = Math.max(12, Math.min(fw - sx, Math.ceil((ri.iw / pageW) * fw)));
          const sh = Math.max(12, Math.min(fh - sy, Math.ceil((ri.ih / pageH) * fh)));
          const c = document.createElement('canvas');
          c.width = sw;
          c.height = sh;
          c.getContext('2d').drawImage(fallbackRenderCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
          return c.toDataURL('image/png');
        };

        // 解析全部配图并收集到本地配图字典
        const contentW = pageW * 0.83;
        const extractedAssets = {};
        const extractedFigs = [];
        for (const ri of rawImgs) {
          let dataUrl = '';
          if (ri.isInline && ri.imgArg) {
            dataUrl = pdfImgObjToDataUrl(ri.imgArg);
          } else if (typeof ri.imgArg === 'string') {
            const obj = await getObjSafe(ri.imgArg);
            dataUrl = pdfImgObjToDataUrl(obj);
          }
          if (!dataUrl) {
            dataUrl = await cropFromFallbackRender(ri);
          }
          if (!dataUrl) continue;
          figureSeq++;
          const figId = `fig_${targetAssetPage}_${figureSeq}`;
          extractedAssets[figId] = dataUrl;
          const imgAspect = ri.iw / Math.max(1, ri.ih);
          const maxCapPct = imgAspect >= 2.2 ? 90 : (imgAspect >= 1.6 ? 74 : 52);
          const widthPct = Math.max(24, Math.min(maxCapPct, Math.round((ri.iw / contentW) * 100)));
          extractedFigs.push({ kind: 'image', y: ri.yMid, figId, widthPct });
        }

        // 2) 从 PDF 矢量边框矩形中还原表格（Markdown 表格）与代码块（```python ... ```）
        const consumedTextIdx = new Set();
        const joinItemsToLines = (itemsArr) => {
          if (!itemsArr.length) return [];
          const sorted = [...itemsArr].sort((a, b) => {
            const tol = Math.min(a.h, b.h) * 0.45;
            if (Math.abs(a.y - b.y) > tol) return b.y - a.y;
            return a.x - b.x;
          });
          const grouped = [];
          for (const it of sorted) {
            const last = grouped[grouped.length - 1];
            if (last && Math.abs(last.y - it.y) <= Math.max(last.h, it.h) * 0.48) {
              last.items.push(it);
            } else {
              grouped.push({ y: it.y, h: it.h, items: [it] });
            }
          }
          return grouped.map(ln => {
            ln.items.sort((a, b) => a.x - b.x);
            let txt = '';
            let prevEnd = null;
            for (const seg of ln.items) {
              if (prevEnd !== null) {
                const gap = seg.x - prevEnd;
                if (gap > seg.h * 1.4) txt += '    ';
                else if (gap > seg.h * 0.28 && !txt.endsWith(' ') && !seg.str.startsWith(' ')) txt += ' ';
              }
              txt += seg.str;
              prevEnd = seg.x + seg.w;
            }
            return { y: ln.y, h: ln.h, minX: ln.items[0].x, text: txt.trimEnd() };
          }).filter(l => l.text.trim().length > 0);
        };

        // 连通分组：相邻/接触（4pt 以内）的描边矩形归为同一表格，孤立大矩形视为代码块
        const visitedRect = new Array(strokedRects.length).fill(false);
        const rectTouches = (a, b) =>
          a.x0 <= b.x1 + 4 && a.x1 >= b.x0 - 4 && a.y0 <= b.y1 + 4 && a.y1 >= b.y0 - 4;
        const rectGroups = [];
        for (let i = 0; i < strokedRects.length; i++) {
          if (visitedRect[i]) continue;
          const grp = [strokedRects[i]];
          visitedRect[i] = true;
          for (let q = 0; q < grp.length; q++) {
            for (let j = 0; j < strokedRects.length; j++) {
              if (!visitedRect[j] && rectTouches(grp[q], strokedRects[j])) {
                visitedRect[j] = true;
                grp.push(strokedRects[j]);
              }
            }
          }
          rectGroups.push(grp);
        }

        const structuredEntries = [];
        for (const grp of rectGroups) {
          if (grp.length >= 2) {
            // 多单元格表格：按行（y0 容差 3pt）分组，每行按 x0 从左到右排列
            const rowBuckets = [];
            const sortedCells = [...grp].sort((a, b) => (Math.abs(a.y0 - b.y0) > 3 ? b.y0 - a.y0 : a.x0 - b.x0));
            for (const cell of sortedCells) {
              const bucket = rowBuckets.find(rb => Math.abs(rb.y0 - cell.y0) <= 3);
              if (bucket) bucket.cells.push(cell);
              else rowBuckets.push({ y0: cell.y0, y1: cell.y1, cells: [cell] });
            }
            rowBuckets.sort((a, b) => b.y1 - a.y1);
            const maxCols = Math.max(1, ...rowBuckets.map(r => r.cells.length));
            const mdRows = rowBuckets.map(rb => {
              rb.cells.sort((a, b) => a.x0 - b.x0);
              const vals = rb.cells.map(cell => {
                const inside = [];
                for (let ti = 0; ti < rawItems.length; ti++) {
                  if (consumedTextIdx.has(ti)) continue;
                  const it = rawItems[ti];
                  const cx = it.x + it.w * 0.5;
                  const cy = it.y + it.h * 0.3;
                  if (cx >= cell.x0 - 2 && cx <= cell.x1 + 2 && cy >= cell.y0 - 2 && cy <= cell.y1 + 2) {
                    inside.push(it);
                    consumedTextIdx.add(ti);
                  }
                }
                const cellLines = joinItemsToLines(inside).map(l => l.text.trim().replace(/\|/g, '\\|'));
                return cellLines.join('<br>');
              });
              while (vals.length < maxCols) vals.push('');
              return `| ${vals.join(' | ')} |`;
            });
            if (mdRows.length >= 1) {
              const sep = `| ${Array(maxCols).fill('---').join(' | ')} |`;
              const tableMd = mdRows.length === 1
                ? `${mdRows[0]}\n${sep}`
                : `${mdRows[0]}\n${sep}\n${mdRows.slice(1).join('\n')}`;
              const topY = Math.max(...grp.map(c => c.y1));
              structuredEntries.push({ kind: 'block', y: topY, text: `\n${tableMd}\n` });
            }
          } else if (grp.length === 1) {
            // 独立单框：区分「中文说明文字框（> ...）」与「Python 代码框（```python）」；若为空白小长方形则视为行内填空框 [[BLANK]]
            const box = grp[0];
            if (box.w >= pageW * 0.25 && box.h >= 18) {
              const inside = [];
              const insideIdxs = [];
              for (let ti = 0; ti < rawItems.length; ti++) {
                if (consumedTextIdx.has(ti)) continue;
                const it = rawItems[ti];
                const cx = it.x + it.w * 0.5;
                const cy = it.y + it.h * 0.3;
                if (cx >= box.x0 - 2 && cx <= box.x1 + 2 && cy >= box.y0 - 2 && cy <= box.y1 + 2) {
                  inside.push(it);
                  insideIdxs.push(ti);
                }
              }
              if (inside.length > 0) {
                insideIdxs.forEach(idx => consumedTextIdx.add(idx));
                const boxLines = joinItemsToLines(inside);
                const fullBoxText = boxLines.map(l => l.text).join('');
                const cjkCount = (fullBoxText.match(/[\u4e00-\u9fff]/g) || []).length;
                const isChineseProseBox = cjkCount >= 6 && !/^(?:def |for |while |if |elif |else:|import )/m.test(boxLines.map(l => l.text.trim()).join('\n'));
                if (isChineseProseBox) {
                  structuredEntries.push({
                    kind: 'block',
                    y: box.y1,
                    text: `\n${boxLines.map(l => `> ${l.text.trim()}`).join('\n')}\n`
                  });
                } else {
                  const baseX = Math.min(...boxLines.map(l => l.minX));
                  const avgH = boxLines.reduce((acc, l) => acc + l.h, 0) / Math.max(1, boxLines.length);
                  const indentStep = Math.max(8, avgH * 1.15);
                  const formattedCode = boxLines.map(l => {
                    const lvl = Math.max(0, Math.round((l.minX - baseX) / indentStep));
                    return '    '.repeat(lvl) + l.text.trim();
                  });
                  structuredEntries.push({
                    kind: 'block',
                    y: box.y1,
                    text: `\n\`\`\`python\n${formattedCode.join('\n')}\n\`\`\`\n`
                  });
                }
              }
            }
          }
        }

        // 3) 剩余未归入表格/代码框的普通矢量文字按 Y 坐标分行，并自动合并 PDF 软折行（避免 "表示运\n动状态" 或 "“绿\n”"）
        const remainItems = rawItems.filter((_, idx) => !consumedTextIdx.has(idx));
        const rawTextLines = joinItemsToLines(remainItems);
        const textEntries = [];
        const isParaStartLine = (s) =>
          /^(?:例\s*\d+|变式\s*\d*|练习\s*\d*|习题\s*\d*|思考\s*\d*|训练\s*\d*|真题\s*\d*|解析\s*[:：]|答案\s*[:：]|说明\s*[:：]|注意\s*[:：]|提示\s*[:：]|第[一二三四五六七八九十\d]+[讲章节题]|[一二三四五六七八九十]+[、.．]|\d+\s*[.．、]|[A-D]\s*[.．、]|[①-⑩]\s*[\u4e00-\u9fff]|[-*•]\s+)/.test(s);
        const visW = (s) => { let w = 0; for (const ch of Array.from(s)) w += ch.charCodeAt(0) > 127 ? 2 : 1; return w; };
        for (const ln of rawTextLines) {
          const ct = ln.text.trim();
          const prev = textEntries[textEntries.length - 1];
          if (prev && Math.abs(prev.lastY - ln.y) <= Math.max(prev.h, ln.h) * 2.1) {
            const pt = prev.text.trim();
            const isLonePunct = /^[”’"）)》】、，。！？；：]+$/.test(ct);
            const prevEndsTerm = /[。！？：:）)》】]$/.test(pt);
            const prevIsMultiOpt = /(?:^|\s)A\s*[.．、].+\s+B\s*[.．、]/.test(pt);
            const prevIsShortTitle = /^(?:\d+\s*[.．、]|[一二三四五六七八九十]+[、.．])/.test(pt) && visW(pt) <= 44 && !/[，,；;。！？]/.test(pt);
            if (isLonePunct || (!prevEndsTerm && !prevIsMultiOpt && !prevIsShortTitle && (visW(pt) >= 24 || /[，,、；“（(]$/.test(pt)) && !isParaStartLine(ct))) {
              const lastCh = pt[pt.length - 1] || '';
              const firstCh = ct[0] || '';
              const sep = isLonePunct
                ? ''
                : ((/[A-Za-z0-9]/.test(lastCh) && /[A-Za-z0-9\u4e00-\u9fff]/.test(firstCh)) || (/[\u4e00-\u9fff]/.test(lastCh) && /[A-Za-z0-9]/.test(firstCh)) ? ' ' : '');
              prev.text = pt + sep + ct;
              prev.lastY = ln.y;
              continue;
            }
          }
          textEntries.push({ kind: 'text', y: ln.y, lastY: ln.y, h: ln.h, text: ct });
        }

        // 4) 将普通文字、表格/代码框与配图严格按 PDF 纵向位置从上到下合并
        const merged = [...textEntries, ...structuredEntries, ...extractedFigs].sort((a, b) => b.y - a.y);
        let figDisplayIdx = 0;
        const mergedLines = merged.map(entry => {
          if (entry.kind === 'image') {
            figDisplayIdx++;
            return `\n![配图${figDisplayIdx}|${entry.widthPct}%](asset:${entry.figId})\n`;
          }
          return entry.text;
        });

        const rawExtracted = mergedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (!rawExtracted) {
          return { emptyScan: true, markdown: '', assets: {}, structuredCount: 0, figCount: 0 };
        }
        const extracted = autoFormatPythonBlocksFrontend(rawExtracted).text;
        return {
          emptyScan: false,
          markdown: extracted,
          assets: extractedAssets,
          structuredCount: structuredEntries.length,
          figCount: extractedFigs.length
        };
    }

    // 直接从当前 PDF 页面读取矢量文字层 + 内嵌配图，按原始上下顺序复制到右侧编辑器（无需重新调用大模型）
    document.getElementById('vis-extract-to-right').addEventListener('click', async () => {
      const useOrig = leftSource === 'orig' && Boolean(origDoc);
      const activeDoc = useOrig ? origDoc : doc;
      const activePg = useOrig ? Math.max(1, Math.min(origTotalPages, origPage)) : curPage;
      if (!activeDoc || busy) return;
      try {
        if (editorEl.value.trim() && !confirm('右侧编辑器当前已有内容，是否用左侧页面提取的文字和配图覆盖？')) {
          return;
        }
        const res = await extractVectorPageContent(activeDoc, activePg, curPage);
        if (res.emptyScan || !res.markdown) {
          toastFn('该页面是纯扫描图片（不含矢量文字层或独立配图），请点击「🤖 大模型识别本页」');
          return;
        }
        const pageAssets = getPageAssets(curPage);
        Object.assign(pageAssets, res.assets || {});
        renderAssetsBar();
        applyMarkdownText(res.markdown);
        toastFn(`✓ 已将第 ${activePg} 页文字、${res.structuredCount} 个表格/代码框与 ${res.figCount} 张配图复制到右侧`);
      } catch (err) {
        toastFn(`读取本页内容失败：${err.message}`);
      }
    });

    // 页面智能整理弹窗：把后页内容往前移动填补页尾空白，并尽量保持同一道题与代码在同一页内
    document.getElementById('vis-reflow-pages').addEventListener('click', () => {
      if (!doc || busy) return;
      if (totalPages < 2) return toastFn('当前 PDF 仅 1 页，无需跨页整理');

      if (editorEl.value && editorEl.value.trim()) {
        mdByPage[curPage] = editorEl.value;
      }

      const defaultStart = curPage;
      const defaultEnd = Math.min(totalPages, curPage + 1);
      const overlay = document.createElement('div');
      overlay.className = 'modal-backdrop';
      overlay.style.zIndex = '255';
      overlay.innerHTML = `
        <div class="modal-card" style="max-width:540px;width:94vw;padding:18px 20px;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
            <div style="font-size:16px;font-weight:800;color:var(--text-primary);">📐 页面智能整理（消除空行 & 整题防拆页）</div>
            <button type="button" class="btn" id="rf-close" style="padding:3px 9px;font-size:12px;">✕</button>
          </div>
          <div style="font-size:12.5px;color:var(--text-secondary);line-height:1.6;margin-bottom:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:9px 12px;">
            将选定页码范围内的内容连贯重排：自动把后页内容往前移动填满页尾空白、拼接跨页截断的 Python 代码块，并尽量让同一道题的题干与代码完整显示在同一页内。<br/>
            <span style="color:#0369a1;">💡 范围内已转写为矢量文字的页面会自动读取，无需逐页手动复制到右侧。</span>
          </div>

          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <span style="font-size:12.5px;font-weight:700;">整理范围：第</span>
            <input id="rf-start" type="number" min="1" max="${totalPages}" value="${defaultStart}" style="width:68px;padding:4px 8px;border:1px solid var(--border-subtle);border-radius:7px;font-size:13px;font-weight:700;text-align:center;" />
            <span style="font-size:12.5px;font-weight:700;">页 到 第</span>
            <input id="rf-end" type="number" min="1" max="${totalPages}" value="${defaultEnd}" style="width:68px;padding:4px 8px;border:1px solid var(--border-subtle);border-radius:7px;font-size:13px;font-weight:700;text-align:center;" />
            <span style="font-size:12.5px;color:var(--text-muted);">页（共 ${totalPages} 页）</span>
          </div>

          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
            <span style="font-size:12px;color:var(--text-muted);">快捷选择：</span>
            <button type="button" class="btn" id="rf-q-next1" style="padding:3px 9px;font-size:11.5px;">合并当前页+后1页 (${curPage}~${Math.min(totalPages, curPage + 1)})</button>
            <button type="button" class="btn" id="rf-q-next2" style="padding:3px 9px;font-size:11.5px;">当前页+后2页 (${curPage}~${Math.min(totalPages, curPage + 2)})</button>
            <button type="button" class="btn" id="rf-q-tail" style="padding:3px 9px;font-size:11.5px;">当前页到末页 (${curPage}~${totalPages})</button>
            <button type="button" class="btn" id="rf-q-all" style="padding:3px 9px;font-size:11.5px;">全本 (1~${totalPages})</button>
          </div>

          <div style="display:flex;flex-direction:column;gap:7px;margin-bottom:12px;font-size:12.5px;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="rf-keep-q" checked />
              <span><strong>尽量保持同一道题与代码在同一页内</strong>（当前页放不下整题时，整题移至下一页开头）</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="rf-merge-code" checked />
              <span><strong>自动拼接跨页截断的 Python 代码块</strong>（上一页末尾代码与下一页开头代码自动合并）</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;">
              <strong>配图尺寸控制：</strong>
              <select id="rf-img-maxw" style="padding:3px 8px;border:1px solid var(--border-subtle);border-radius:7px;font-size:12px;background:#fff;">
                <option value="35">紧凑（流程图≤35%，宽图自动放大）</option>
                <option value="42" selected>智能比例（流程图≤42%，宽图≤84%·推荐）</option>
                <option value="55">偏大（流程图≤55%，宽图≤84%）</option>
                <option value="0">保持原图宽度（仅自动限高）</option>
              </select>
            </label>
          </div>

          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:12px;font-size:12.5px;">
            <strong>保存方式：</strong>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="rf-save-mode" value="overwrite" checked /> 覆盖更新当前 PDF
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="rf-save-mode" value="copy" /> 另存为整理版副本
            </label>
          </div>

          <div id="rf-progress" style="display:none;font-size:12px;color:#0369a1;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:7px 10px;margin-bottom:10px;"></div>

          <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn" id="rf-cancel">取消</button>
            <button type="button" class="btn btn-eb" id="rf-run">📐 开始整理并重排</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      const startIn = overlay.querySelector('#rf-start');
      const endIn = overlay.querySelector('#rf-end');
      const progEl = overlay.querySelector('#rf-progress');
      const runBtn = overlay.querySelector('#rf-run');
      const closeOv = () => overlay.remove();

      overlay.querySelector('#rf-close').addEventListener('click', closeOv);
      overlay.querySelector('#rf-cancel').addEventListener('click', closeOv);
      overlay.addEventListener('click', (e) => { if (e.target === overlay && !busy) closeOv(); });

      overlay.querySelector('#rf-q-next1').addEventListener('click', () => { startIn.value = String(curPage); endIn.value = String(Math.min(totalPages, curPage + 1)); });
      overlay.querySelector('#rf-q-next2').addEventListener('click', () => { startIn.value = String(curPage); endIn.value = String(Math.min(totalPages, curPage + 2)); });
      overlay.querySelector('#rf-q-tail').addEventListener('click', () => { startIn.value = String(curPage); endIn.value = String(totalPages); });
      overlay.querySelector('#rf-q-all').addEventListener('click', () => { startIn.value = '1'; endIn.value = String(totalPages); });

      runBtn.addEventListener('click', async () => {
        if (busy) return;
        const sPg = Math.max(1, Math.min(totalPages, Math.floor(Number(startIn.value) || curPage)));
        const ePg = Math.max(1, Math.min(totalPages, Math.floor(Number(endIn.value) || totalPages)));
        if (ePg <= sPg) {
          toastFn('请至少选择 2 页连续页码进行整理（结束页需大于起始页）');
          return;
        }
        const keepQuestionTogether = Boolean(overlay.querySelector('#rf-keep-q')?.checked);
        const mergeSplitCode = Boolean(overlay.querySelector('#rf-merge-code')?.checked);
        const maxImageWidthPct = Number(overlay.querySelector('#rf-img-maxw')?.value) || 0;
        const rfSaveMode = overlay.querySelector('input[name="rf-save-mode"]:checked')?.value || 'overwrite';

        busy = true;
        runBtn.disabled = true;
        progEl.style.display = 'block';
        progEl.style.color = '#0369a1';
        progEl.style.background = '#eff6ff';
        progEl.style.borderColor = '#bfdbfe';
        updateVisionStatus();

        try {
          const payloadMd = {};
          const payloadAssets = {};
          const scanOnlyPages = [];

          for (let p = sPg; p <= ePg; p++) {
            const existingMd = String(mdByPage[p] || '').trim();
            if (existingMd) {
              payloadMd[String(p)] = existingMd;
              payloadAssets[String(p)] = getPageAssets(p);
            } else {
              progEl.textContent = `正在自动读取第 ${p} / ${ePg} 页的矢量文字、代码块与配图...`;
              const ext = await extractVectorPageContent(doc, p, p);
              if (ext.emptyScan || !ext.markdown) {
                scanOnlyPages.push(p);
              } else {
                payloadMd[String(p)] = ext.markdown;
                payloadAssets[String(p)] = ext.assets || {};
              }
            }
          }

          if (scanOnlyPages.length > 0) {
            progEl.style.color = '#9a3412';
            progEl.style.background = '#fff7ed';
            progEl.style.borderColor = '#fdba74';
            progEl.textContent = `⚠️ 第 ${scanOnlyPages.join('、')} 页尚未转写为矢量文字（仍是扫描图片），无法直接整理。请先用「大模型识别」转写这些页面，或缩小整理范围。`;
            return;
          }

          progEl.textContent = `正在智能整理第 ${sPg} ~ ${ePg} 页并重新生成高清矢量 PDF...`;
          const reflowEndpoint = kind === 'book'
            ? `/api/ebooks/books/${item.id}/reflow-pages`
            : `/api/ebooks/generated/${item.id}/reflow-pages`;

          const res = await api(reflowEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              startPage: sPg,
              endPage: ePg,
              markdownByPage: payloadMd,
              assetsByPage: payloadAssets,
              fontId: selectedFontId,
              baseFontSize,
              keepQuestionTogether,
              mergeSplitCode,
              maxImageWidthPct,
              saveMode: rfSaveMode,
              newTitle: `${item.title}（页面整理版）`
            })
          });

          if (rfSaveMode === 'copy') {
            await refreshCoreData();
            renderShell();
            closeOv();
            toastFn(`✓ 已另存为整理版副本（第 ${sPg}~${ePg} 页整理为 ${res.newRangeCount} 页，全书共 ${res.totalPages} 页）`);
            return;
          }

          const savedObj = kind === 'book' ? res.book : res.item;
          if (savedObj) {
            item.file_path = savedObj.file_path;
            item.page_count = savedObj.page_count;
            item.file_size = savedObj.file_size;
            item.updated_at = savedObj.updated_at;
          }
          if (kind === 'book') invalidateBookPdfCache(item.id);

          for (const k of Object.keys(mdByPage)) delete mdByPage[k];
          for (const k of Object.keys(assetsByPage)) delete assetsByPage[k];
          if (res.draft && res.draft.markdownByPage) {
            for (const [k, v] of Object.entries(res.draft.markdownByPage)) {
              const pn = Number(k);
              if (pn >= 1 && typeof v === 'string' && v.trim()) mdByPage[pn] = v;
            }
          }
          if (res.draft && res.draft.assetsByPage) {
            for (const [k, v] of Object.entries(res.draft.assetsByPage)) {
              const pn = Number(k);
              if (pn >= 1 && v && typeof v === 'object') assetsByPage[pn] = v;
            }
          }

          const pdfjs = await getPdfJs();
          if (doc) {
            try { doc.destroy(); } catch (_) {}
            doc = null;
          }
          const nextVer = encodeURIComponent(item.file_path || Date.now());
          const nextPdfUrl = kind === 'book'
            ? `/api/ebooks/books/${item.id}/file?v=${nextVer}`
            : `/api/ebooks/generated/${item.id}/file?v=${nextVer}`;
          doc = await pdfjs.getDocument(pdfDocParams(nextPdfUrl)).promise;
          totalPages = doc.numPages || res.totalPages || totalPages;
          pgInputEl.max = String(totalPages);
          const pgTotalEl = document.getElementById('vis-pg-total');
          if (pgTotalEl) pgTotalEl.textContent = `/ ${totalPages} 页`;
          curPage = Math.max(1, Math.min(totalPages, sPg));
          await loadOriginalDocIfAvailable();
          leftSource = 'current';
          await renderLeftPage();
          await refreshCoreData();
          renderShell();
          closeOv();
          const pfCount = Array.isArray(res.pendingFigures) ? res.pendingFigures.length : 0;
          toastFn(`✓ 页面整理完成！第 ${sPg}~${ePg} 页（原 ${res.oldRangeCount} 页）已紧凑整理为 ${res.newRangeCount} 页${pfCount ? `，保留了 ${pfCount} 处待补配图提醒` : ''}`);
        } catch (err) {
          progEl.style.color = '#b91c1c';
          progEl.style.background = '#fef2f2';
          progEl.style.borderColor = '#fecaca';
          progEl.textContent = `整理失败：${err.message}`;
        } finally {
          busy = false;
          runBtn.disabled = false;
          updateVisionStatus();
        }
      });
    });

    // 一键全本大模型识别 + 智能整理分页（流程图/插图自动保留“待补配图”提示与原稿页码，供后续手动补全）
    document.getElementById('vis-all-transcribe-reflow').addEventListener('click', () => {
      if (!doc || busy) return;
      if (!visionCfg || !visionCfg.hasApiKey) {
        cfgPanelEl.style.display = 'block';
        toastFn('请先在上方填写并保存视觉大模型 API Key（DASHSCOPE_API_KEY）');
        return;
      }
      if (editorEl.value && editorEl.value.trim()) {
        mdByPage[curPage] = editorEl.value;
      }

      const overlay = document.createElement('div');
      overlay.className = 'modal-backdrop';
      overlay.style.zIndex = '255';
      overlay.innerHTML = `
        <div class="modal-card" style="max-width:560px;width:94vw;padding:18px 20px;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
            <div style="font-size:16px;font-weight:800;color:var(--text-primary);">🚀 大模型识别所有页面并智能整理</div>
            <button type="button" class="btn" id="ar-close" style="padding:3px 9px;font-size:12px;">✕</button>
          </div>
          <div style="font-size:12.5px;color:var(--text-secondary);line-height:1.65;margin-bottom:12px;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:10px;padding:9px 12px;">
            <strong>全自动三步流程：</strong><br/>
            1️⃣ 依次调用视觉大模型（<code>${esc(visionCfg.model || 'qwen3.8-flash')}</code>）精准识别范围内所有页面的文字、Python 代码与表格；<br/>
            2️⃣ 自动智能整理分页：前移填补空行、拼接跨页代码、尽量保持同一道题与代码在同一页内；<br/>
            3️⃣ 检测到流程图/插图时自动在 PDF 与右侧编辑器保留<strong>「待补配图（含原稿页码）」提示框</strong>，并在顶部生成一键跳转清单，方便你后续快速手动框选补图。
          </div>

          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <span style="font-size:12.5px;font-weight:700;">识别并整理范围：第</span>
            <input id="ar-start" type="number" min="1" max="${totalPages}" value="1" style="width:68px;padding:4px 8px;border:1px solid var(--border-subtle);border-radius:7px;font-size:13px;font-weight:700;text-align:center;" />
            <span style="font-size:12.5px;font-weight:700;">页 到 第</span>
            <input id="ar-end" type="number" min="1" max="${totalPages}" value="${totalPages}" style="width:68px;padding:4px 8px;border:1px solid var(--border-subtle);border-radius:7px;font-size:13px;font-weight:700;text-align:center;" />
            <span style="font-size:12.5px;color:var(--text-muted);">页（共 ${totalPages} 页）</span>
          </div>

          <div style="display:flex;flex-direction:column;gap:7px;margin-bottom:12px;font-size:12.5px;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="ar-skip-done" checked />
              <span><strong>跳过右侧已有文字的页面</strong>（避免对已识别页面重复调用大模型）</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="ar-auto-reflow" checked />
              <span><strong>识别完成后自动智能整理并保存纯矢量 PDF</strong>（整题防拆页 + 拼接跨页代码 + 保留待补配图提示）</span>
            </label>
          </div>

          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:12px;font-size:12.5px;">
            <strong>保存方式：</strong>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="ar-save-mode" value="overwrite" checked /> 覆盖更新当前 PDF（自动保留原稿底页）
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="radio" name="ar-save-mode" value="copy" /> 另存为新副本
            </label>
          </div>

          <div id="ar-prog-wrap" style="display:none;margin-bottom:10px;">
            <div style="height:8px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin-bottom:6px;">
              <div id="ar-prog-bar" style="height:100%;width:0%;background:linear-gradient(90deg,#7c3aed,#2563eb);transition:width 0.25s ease;"></div>
            </div>
            <div id="ar-prog-msg" style="font-size:12px;color:#1d4ed8;font-weight:600;">准备开始...</div>
          </div>

          <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn" id="ar-stop" style="display:none;background:#fee2e2;border-color:#fca5a5;color:#b91c1c;">⏹ 中途停止</button>
            <button type="button" class="btn" id="ar-cancel">取消</button>
            <button type="button" class="btn btn-eb" id="ar-run" style="background:linear-gradient(135deg,#7c3aed,#2563eb);border-color:#6d28d9;">🚀 开始全本识别并整理</button>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      const startIn = overlay.querySelector('#ar-start');
      const endIn = overlay.querySelector('#ar-end');
      const progWrap = overlay.querySelector('#ar-prog-wrap');
      const progBar = overlay.querySelector('#ar-prog-bar');
      const progMsg = overlay.querySelector('#ar-prog-msg');
      const runBtn = overlay.querySelector('#ar-run');
      const stopBtn = overlay.querySelector('#ar-stop');
      const cancelBtn = overlay.querySelector('#ar-cancel');
      const closeBtn = overlay.querySelector('#ar-close');
      let stopRequested = false;

      const closeOv = () => { if (!busy) overlay.remove(); };
      closeBtn.addEventListener('click', closeOv);
      cancelBtn.addEventListener('click', closeOv);
      overlay.addEventListener('click', (e) => { if (e.target === overlay && !busy) closeOv(); });
      stopBtn.addEventListener('click', () => {
        stopRequested = true;
        stopBtn.disabled = true;
        progMsg.textContent = '正在停止当前任务（已识别页面的文字会保留）...';
      });

      runBtn.addEventListener('click', async () => {
        if (busy) return;
        const sPg = Math.max(1, Math.min(totalPages, Math.floor(Number(startIn.value) || 1)));
        const ePg = Math.max(sPg, Math.min(totalPages, Math.floor(Number(endIn.value) || totalPages)));
        const skipDone = Boolean(overlay.querySelector('#ar-skip-done')?.checked);
        const autoReflow = Boolean(overlay.querySelector('#ar-auto-reflow')?.checked);
        const arSaveMode = overlay.querySelector('input[name="ar-save-mode"]:checked')?.value || 'overwrite';

        busy = true;
        stopRequested = false;
        runBtn.disabled = true;
        cancelBtn.style.display = 'none';
        stopBtn.style.display = '';
        stopBtn.disabled = false;
        progWrap.style.display = 'block';
        progBar.style.width = '2%';
        updateVisionStatus();

        const totalWork = ePg - sPg + 1;
        let doneCount = 0;
        let recognizedCount = 0;
        let skippedCount = 0;
        const failedPages = [];

        try {
          for (let p = sPg; p <= ePg; p++) {
            if (stopRequested) break;
            if (skipDone && mdByPage[p] && mdByPage[p].trim()) {
              skippedCount++;
              doneCount++;
              progBar.style.width = `${Math.round((doneCount / (totalWork + 1)) * 100)}%`;
              progMsg.textContent = `第 ${p} 页已有草稿，已跳过（${doneCount}/${totalWork}）`;
              continue;
            }

            progMsg.textContent = `🤖 正在用大模型识别第 ${p} / ${ePg} 页（已完成 ${doneCount}/${totalWork}）...`;
            let ok = false;
            let lastErr = '';
            for (let attempt = 1; attempt <= 2; attempt++) {
              if (stopRequested) break;
              try {
                const imgUrl = await renderPageForVision(p, false);
                const trRes = await api('/api/ebooks/vision/transcribe', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ imageDataUrl: imgUrl })
                });
                mdByPage[p] = trRes.markdown || '';
                ok = true;
                recognizedCount++;
                break;
              } catch (err) {
                lastErr = err.message || '识别失败';
                if (attempt === 1 && !stopRequested) {
                  progMsg.textContent = `第 ${p} 页识别重试中（${lastErr}）...`;
                }
              }
            }
            if (!ok && !stopRequested) {
              failedPages.push({ page: p, err: lastErr });
            }
            doneCount++;
            progBar.style.width = `${Math.round((doneCount / (totalWork + 1)) * 100)}%`;
            if (p === curPage) syncEditorWithPage();
            else updateVisionStatus();
          }

          if (stopRequested) {
            progMsg.style.color = '#9a3412';
            progMsg.textContent = `已停止：成功识别 ${recognizedCount} 页（跳过 ${skippedCount} 页），已识别内容已保留在编辑器中。`;
            syncEditorWithPage();
            return;
          }

          if (failedPages.length > 0) {
            progMsg.style.color = '#b91c1c';
            progMsg.textContent = `⚠️ 第 ${failedPages.map(f => f.page).join('、')} 页识别失败（${failedPages[0].err}），已跳过自动整理，请检查失败页后重试。`;
            syncEditorWithPage();
            return;
          }

          if (!autoReflow) {
            progBar.style.width = '100%';
            syncEditorWithPage();
            overlay.remove();
            toastFn(`✓ 已完成第 ${sPg}~${ePg} 页大模型识别（新识别 ${recognizedCount} 页，跳过 ${skippedCount} 页）`);
            return;
          }

          // 阶段 2：全自动智能整理分页 + 保留待补配图提示框
          progMsg.textContent = `📐 全部 ${totalWork} 页识别完成！正在智能整理分页并生成纯矢量高清 PDF...`;
          progBar.style.width = '92%';

          const payloadMd = {};
          const payloadAssets = {};
          for (let p = sPg; p <= ePg; p++) {
            payloadMd[String(p)] = String(mdByPage[p] || '').trim();
            payloadAssets[String(p)] = getPageAssets(p);
          }

          const reflowEndpoint = kind === 'book'
            ? `/api/ebooks/books/${item.id}/reflow-pages`
            : `/api/ebooks/generated/${item.id}/reflow-pages`;

          const res = await api(reflowEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              startPage: sPg,
              endPage: ePg,
              markdownByPage: payloadMd,
              assetsByPage: payloadAssets,
              fontId: selectedFontId,
              baseFontSize,
              keepQuestionTogether: true,
              mergeSplitCode: true,
              keepFigureHints: true,
              maxImageWidthPct: 42,
              saveMode: arSaveMode,
              newTitle: `${item.title}（全本纯矢量整理版）`
            })
          });

          progBar.style.width = '100%';

          if (arSaveMode === 'copy') {
            await refreshCoreData();
            renderShell();
            overlay.remove();
            const pfLen = Array.isArray(res.pendingFigures) ? res.pendingFigures.length : 0;
            toastFn(`✓ 全本识别并整理已另存为副本（原 ${res.oldRangeCount} 页 → ${res.newRangeCount} 页${pfLen ? `，${pfLen} 处配图待补` : ''}）`);
            return;
          }

          const savedObj = kind === 'book' ? res.book : res.item;
          if (savedObj) {
            item.file_path = savedObj.file_path;
            item.page_count = savedObj.page_count;
            item.file_size = savedObj.file_size;
            item.updated_at = savedObj.updated_at;
          }
          if (kind === 'book') invalidateBookPdfCache(item.id);

          for (const k of Object.keys(mdByPage)) delete mdByPage[k];
          for (const k of Object.keys(assetsByPage)) delete assetsByPage[k];
          if (res.draft && res.draft.markdownByPage) {
            for (const [k, v] of Object.entries(res.draft.markdownByPage)) {
              const pn = Number(k);
              if (pn >= 1 && typeof v === 'string' && v.trim()) mdByPage[pn] = v;
            }
          }
          if (res.draft && res.draft.assetsByPage) {
            for (const [k, v] of Object.entries(res.draft.assetsByPage)) {
              const pn = Number(k);
              if (pn >= 1 && v && typeof v === 'object') assetsByPage[pn] = v;
            }
          }

          const pdfjs = await getPdfJs();
          if (doc) {
            try { doc.destroy(); } catch (_) {}
            doc = null;
          }
          const nextVer = encodeURIComponent(item.file_path || Date.now());
          const nextPdfUrl = kind === 'book'
            ? `/api/ebooks/books/${item.id}/file?v=${nextVer}`
            : `/api/ebooks/generated/${item.id}/file?v=${nextVer}`;
          doc = await pdfjs.getDocument(pdfDocParams(nextPdfUrl)).promise;
          totalPages = doc.numPages || res.totalPages || totalPages;
          pgInputEl.max = String(totalPages);
          const pgTotalEl = document.getElementById('vis-pg-total');
          if (pgTotalEl) pgTotalEl.textContent = `/ ${totalPages} 页`;
          curPage = Math.max(1, Math.min(totalPages, sPg));
          await loadOriginalDocIfAvailable();
          leftSource = 'current';
          await renderLeftPage();
          await refreshCoreData();
          renderShell();
          overlay.remove();

          const pfList = Array.isArray(res.pendingFigures) ? res.pendingFigures : [];
          if (pfList.length > 0) {
            toastFn(`✓ 全本识别并整理完成（原 ${res.oldRangeCount} 页 → ${res.newRangeCount} 页）！检测到 ${pfList.length} 处待补配图，请点上方黄色提示条快速切原稿补图`);
          } else {
            toastFn(`✓ 全本识别并整理完成！第 ${sPg}~${ePg} 页（原 ${res.oldRangeCount} 页）已紧凑重排为 ${res.newRangeCount} 页`);
          }
        } catch (err) {
          progMsg.style.color = '#b91c1c';
          progMsg.textContent = `处理失败：${err.message}`;
        } finally {
          busy = false;
          runBtn.disabled = false;
          stopBtn.style.display = 'none';
          cancelBtn.style.display = '';
          updateVisionStatus();
        }
      });
    });

    document.getElementById('vis-orig-prev').addEventListener('click', () => {
      if (origDoc && origPage > 1 && !busy) { origPage--; renderLeftPage(); }
    });
    document.getElementById('vis-orig-next').addEventListener('click', () => {
      if (origDoc && origPage < origTotalPages && !busy) { origPage++; renderLeftPage(); }
    });

    document.getElementById('vis-zout').addEventListener('click', () => { zoom = Math.max(0.5, +(zoom - 0.15).toFixed(2)); renderLeftPage(); });
    document.getElementById('vis-zin').addEventListener('click', () => { zoom = Math.min(2.2, +(zoom + 0.15).toFixed(2)); renderLeftPage(); });
    document.getElementById('vis-prev').addEventListener('click', () => {
      if (curPage > 1 && !busy) {
        curPage--;
        if (origDoc && leftSource === 'current') origPage = Math.max(1, Math.min(origTotalPages, curPage));
        renderLeftPage();
      }
    });
    document.getElementById('vis-next').addEventListener('click', () => {
      if (curPage < totalPages && !busy) {
        curPage++;
        if (origDoc && leftSource === 'current') origPage = Math.max(1, Math.min(origTotalPages, curPage));
        renderLeftPage();
      }
    });
    pgInputEl.addEventListener('change', () => {
      if (busy) return;
      const p = Math.max(1, Math.min(totalPages, Math.floor(Number(pgInputEl.value) || 1)));
      if (p !== curPage) {
        curPage = p;
        if (origDoc && leftSource === 'current') origPage = Math.max(1, Math.min(origTotalPages, curPage));
        renderLeftPage();
      }
    });

    // 直接从当前 PDF 删除当前页（不关闭弹窗，不影响保留原稿，自动顺移后续已转写页码）
    delPageBtn.addEventListener('click', async () => {
      if (!doc || busy) return;
      if (totalPages <= 1) {
        toastFn('只剩 1 页，不能删除全部页面');
        return;
      }
      if (!confirm(`确认从当前 PDF 中删除第 ${curPage} 页（删除后剩余 ${totalPages - 1} 页）？\n（不会影响「保留原稿」底页）`)) {
        return;
      }

      busy = true;
      const oldHtml = delPageBtn.innerHTML;
      delPageBtn.innerHTML = `<span class="eb-spinner"></span> 删除中...`;
      updateVisionStatus();

      try {
        const delPg = curPage;
        let coverData = '';
        if (delPg === 1 && totalPages >= 2) {
          coverData = await renderPdfPageThumb(doc, 2, 200);
        }
        const delEndpoint = kind === 'book'
          ? `/api/ebooks/books/${item.id}/delete-pages`
          : `/api/ebooks/generated/${item.id}/delete-pages`;
        const res = await api(delEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deletePages: [delPg],
            saveMode: 'overwrite',
            cover_data: coverData
          })
        });

        const savedObj = kind === 'book' ? res.book : res.item;
        if (savedObj) {
          item.file_path = savedObj.file_path;
          item.page_count = savedObj.page_count;
          item.file_size = savedObj.file_size;
          item.updated_at = savedObj.updated_at;
        }
        if (kind === 'book') invalidateBookPdfCache(item.id);

        // 顺移内存中后续页码的转写文字、配图与已替换标记
        const shiftMap = (obj) => {
          const next = {};
          for (const [k, v] of Object.entries(obj)) {
            const p = Number(k);
            if (p < delPg) next[p] = v;
            else if (p > delPg) next[p - 1] = v;
          }
          for (const k of Object.keys(obj)) delete obj[k];
          Object.assign(obj, next);
        };
        shiftMap(mdByPage);
        shiftMap(assetsByPage);
        const nextReplaced = new Set();
        for (const p of replacedPages) {
          if (p < delPg) nextReplaced.add(p);
          else if (p > delPg) nextReplaced.add(p - 1);
        }
        replacedPages.clear();
        for (const p of nextReplaced) replacedPages.add(p);

        const pdfjs = await getPdfJs();
        if (doc) {
          try { doc.destroy(); } catch (_) {}
          doc = null;
        }
        const nextVer = encodeURIComponent(item.file_path || Date.now());
        const nextPdfUrl = kind === 'book'
          ? `/api/ebooks/books/${item.id}/file?v=${nextVer}`
          : `/api/ebooks/generated/${item.id}/file?v=${nextVer}`;
        doc = await pdfjs.getDocument(pdfDocParams(nextPdfUrl)).promise;
        totalPages = doc.numPages || item.page_count || Math.max(1, totalPages - 1);
        curPage = Math.max(1, Math.min(totalPages, delPg));
        pgInputEl.max = String(totalPages);
        leftSource = 'current';
        await renderLeftPage();

        await refreshCoreData();
        renderShell();
        toastFn(`✓ 已删除第 ${delPg} 页，当前剩余 ${totalPages} 页`);
      } catch (err) {
        toastFn(`删除本页失败：${err.message}`);
      } finally {
        busy = false;
        delPageBtn.innerHTML = oldHtml;
        updateVisionStatus();
      }
    });

    // 编辑 / 预览切换与复制
    editorEl.addEventListener('input', () => {
      mdByPage[curPage] = editorEl.value;
      updateVisionStatus();
    });
    document.getElementById('vis-view-edit').addEventListener('click', () => {
      viewMode = 'edit';
      document.getElementById('vis-view-edit').classList.add('active');
      document.getElementById('vis-view-preview').classList.remove('active');
      editorEl.style.display = '';
      previewEl.style.display = 'none';
    });
    document.getElementById('vis-view-preview').addEventListener('click', () => {
      viewMode = 'preview';
      document.getElementById('vis-view-preview').classList.add('active');
      document.getElementById('vis-view-edit').classList.remove('active');
      renderPreviewPane();
      editorEl.style.display = 'none';
      previewEl.style.display = '';
    });

    // 框选原页配图 / 上传本地配图 / 剪贴板粘贴截图
    cropBtnEl.addEventListener('click', () => setCropFigureMode(!cropFigureMode));
    document.getElementById('vis-crop-cancel').addEventListener('click', () => setCropFigureMode(false));

    const figFileIn = document.getElementById('vis-fig-file');
    document.getElementById('vis-upload-fig').addEventListener('click', () => figFileIn.click());

    // 立即用当前页识别结果替换原 PDF 的这一页，并原地刷新左侧预览
    replaceCurBtn.addEventListener('click', async () => {
      if (!doc || busy) return;
      const curMd = String(editorEl.value || mdByPage[curPage] || '').trim();
      if (!curMd) return toastFn('当前页暂无识别文字，请先点击「🤖 大模型识别本页」');

      busy = true;
      replaceCurBtn.disabled = true;
      const oldHtml = replaceCurBtn.innerHTML;
      replaceCurBtn.innerHTML = `<span class="eb-spinner"></span> 替换中...`;
      updateVisionStatus();

      try {
        const res = await api(saveEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            markdownByPage: { [String(curPage)]: curMd },
            assetsByPage: { [String(curPage)]: getPageAssets(curPage) },
            fontId: selectedFontId,
            baseFontSize,
            saveMode: 'overwrite'
          })
        });

        const savedObj = kind === 'book' ? res.book : res.item;
        if (savedObj) {
          item.file_path = savedObj.file_path;
          item.page_count = savedObj.page_count;
          item.file_size = savedObj.file_size;
          item.updated_at = savedObj.updated_at;
        }
        if (kind === 'book') invalidateBookPdfCache(item.id);
        replacedPages.add(curPage);

        // 原地重新加载更新后的 PDF，立刻在左侧看到替换为纯矢量后的新页面
        const pdfjs = await getPdfJs();
        if (doc) {
          try { doc.destroy(); } catch (_) {}
          doc = null;
        }
        const nextVer = encodeURIComponent(item.file_path || Date.now());
        const nextPdfUrl = kind === 'book'
          ? `/api/ebooks/books/${item.id}/file?v=${nextVer}`
          : `/api/ebooks/generated/${item.id}/file?v=${nextVer}`;
        doc = await pdfjs.getDocument(pdfDocParams(nextPdfUrl)).promise;
        totalPages = doc.numPages || item.page_count || totalPages;
        pgInputEl.max = String(totalPages);
        // 首次覆盖后后端已自动保留原始底稿，加载原稿备份以便后续随时切回框选配图
        await loadOriginalDocIfAvailable();
        leftSource = 'current';
        await renderLeftPage();

        // 若替换的是第 1 页，顺便刷新后台列表数据与封面
        await refreshCoreData();
        renderShell();
        toastFn(`✓ 已用新识别的纯矢量页面替换第 ${curPage} 页（原稿底页已保留，点「🖼️ 保留原稿」可随时切回截配图）`);
      } catch (err) {
        toastFn(`替换本页失败：${err.message}`);
      } finally {
        busy = false;
        replaceCurBtn.innerHTML = oldHtml;
        updateVisionStatus();
      }
    });
    figFileIn.addEventListener('change', async () => {
      const f = figFileIn.files?.[0];
      figFileIn.value = '';
      if (!f) return;
      try {
        const pngUrl = await convertBlobToPngDataUrl(f);
        addFigureDataUrl(pngUrl, '配图');
      } catch (err) {
        toastFn(`插入配图失败：${err.message}`);
      }
    });

    editorEl.addEventListener('paste', async (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type && it.type.startsWith('image/')) {
          e.preventDefault();
          const blob = it.getAsFile();
          if (blob) {
            try {
              const pngUrl = await convertBlobToPngDataUrl(blob);
              addFigureDataUrl(pngUrl, '粘贴配图');
            } catch (err) {
              toastFn(`粘贴图片失败：${err.message}`);
            }
          }
          break;
        }
      }
    });
    // 一键为选中代码（或整页未加框的 Python 代码段）加框并按逻辑缩进
    document.getElementById('vis-format-code').addEventListener('click', () => {
      const curTxt = editorEl.value || '';
      if (!curTxt.trim()) return toastFn('当前页暂无文字可格式化');
      const s = editorEl.selectionStart;
      const e = editorEl.selectionEnd;
      if (viewMode === 'edit' && Number.isFinite(s) && Number.isFinite(e) && e > s) {
        const selected = curTxt.slice(s, e);
        const { indentPy } = autoFormatPythonBlocksFrontend('');
        const indented = indentPy(selected.replace(/\r\n/g, '\n').split('\n')).join('\n');
        const wrapped = `\`\`\`python\n${indented}\n\`\`\``;
        const nextVal = curTxt.slice(0, s) + wrapped + curTxt.slice(e);
        applyMarkdownText(nextVal);
        toastFn('✓ 已为选中的 Python 代码加框并按逻辑缩进');
      } else {
        const nextVal = autoFormatPythonBlocksFrontend(curTxt).text;
        applyMarkdownText(nextVal);
        toastFn('✓ 已自动为本页 Python 代码段加框并按逻辑缩进');
      }
    });

    // 一键为编辑框中选中的文字加上实线文字框（> ...）
    document.getElementById('vis-box-text').addEventListener('click', () => {
      const curTxt = editorEl.value || '';
      const s = editorEl.selectionStart;
      const e = editorEl.selectionEnd;
      if (viewMode !== 'edit' || !Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
        toastFn('请先切到「✏️ 编辑文字/表格」并选中要加框的文字');
        return;
      }
      const selected = curTxt.slice(s, e);
      const boxed = selected
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(l => l.trim() ? (l.trim().startsWith('>') ? l.trim() : `> ${l.trim()}`) : '')
        .filter(Boolean)
        .join('\n');
      const prefix = s > 0 && curTxt[s - 1] !== '\n' ? '\n' : '';
      const suffix = e < curTxt.length && curTxt[e] !== '\n' ? '\n' : '';
      applyMarkdownText(curTxt.slice(0, s) + prefix + boxed + suffix + curTxt.slice(e));
      toastFn('✓ 已为选中文字加上实线边框');
    });

    document.getElementById('vis-copy-md').addEventListener('click', async () => {
      const txt = editorEl.value.trim();
      if (!txt) return toastFn('当前页暂无可复制的文字');
      try {
        await navigator.clipboard.writeText(txt);
        toastFn('✓ 已复制本页识别文字到剪贴板');
      } catch {
        editorEl.select();
        document.execCommand('copy');
        toastFn('✓ 已复制本页识别文字');
      }
    });
    document.getElementById('vis-clear-md').addEventListener('click', () => {
      delete mdByPage[curPage];
      syncEditorWithPage();
    });

    // 大模型识别单页
    document.getElementById('vis-run-one').addEventListener('click', async () => {
      if (!doc || busy) return;
      if (!visionCfg.hasApiKey && !document.getElementById('vis-cfg-key').value.trim()) {
        cfgBoxEl.style.display = '';
        toastFn('请先在上方填写大模型 API Key 并保存');
        return;
      }
      busy = true;
      const btn = document.getElementById('vis-run-one');
      const oldHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="eb-spinner"></span> 大模型识图中...`;
      updateVisionStatus();
      try {
        const useOrigForOcr = leftSource === 'orig' && Boolean(origDoc);
        const imageDataUrl = await renderPageForVision(useOrigForOcr ? origPage : curPage, useOrigForOcr);
        const res = await api('/api/ebooks/vision/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageDataUrl })
        });
        mdByPage[curPage] = res.markdown || '';
        syncEditorWithPage();
        toastFn(`✓ 大模型（${res.model}）已完成第 ${curPage} 页识图转文字`);
      } catch (err) {
        toastFn(`识图失败：${err.message}`);
      } finally {
        busy = false;
        btn.disabled = false;
        btn.innerHTML = oldHtml;
        updateVisionStatus();
      }
    });

    // 大模型批量识别多页
    document.getElementById('vis-run-batch').addEventListener('click', async () => {
      if (!doc || busy) return;
      if (!visionCfg.hasApiKey && !document.getElementById('vis-cfg-key').value.trim()) {
        cfgBoxEl.style.display = '';
        toastFn('请先在上方填写大模型 API Key 并保存');
        return;
      }
      const defRange = totalPages <= 15 ? `1-${totalPages}` : `${curPage}-${Math.min(totalPages, curPage + 4)}`;
      const expr = prompt(`请输入要调用视觉大模型批量识图转文字的页码范围（总计 ${totalPages} 页，如 1-5, 8）：`, defRange);
      if (!expr) return;
      const pages = parsePageRanges(expr, totalPages);
      if (!pages.length) return toastFn('未解析到有效页码');

      busy = true;
      const btn = document.getElementById('vis-run-batch');
      btn.disabled = true;
      updateVisionStatus();
      let done = 0;
      try {
        for (const pg of pages) {
          btn.textContent = `⏳ 识图中 ${done + 1}/${pages.length}（第 ${pg} 页）...`;
          const imageDataUrl = await renderPageForVision(pg);
          const res = await api('/api/ebooks/vision/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageDataUrl })
          });
          mdByPage[pg] = res.markdown || '';
          done++;
          if (pg === curPage) syncEditorWithPage();
          updateVisionStatus();
        }
        toastFn(`✓ 大模型批量识图完成，共转写 ${done} 页`);
      } catch (err) {
        toastFn(`批量识图中断（已完成 ${done} 页）：${err.message}`);
      } finally {
        busy = false;
        btn.disabled = false;
        btn.textContent = '⚡ 批量识别多页';
        syncEditorWithPage();
      }
    });

    fontSelEl.addEventListener('change', () => { selectedFontId = fontSelEl.value; });
    document.getElementById('vis-fontsize-sel').addEventListener('change', (e) => { baseFontSize = Number(e.target.value) || 10.8; });
    document.querySelectorAll('input[name="vis-save-mode"]').forEach(r => {
      r.addEventListener('change', () => {
        saveMode = r.value === 'overwrite' ? 'overwrite' : 'copy';
        document.getElementById('vis-copy-title').style.display = saveMode === 'copy' ? '' : 'none';
      });
    });

    // 重排生成 100% 纯矢量高清 PDF
    saveBtn.addEventListener('click', async () => {
      if (busy) return;
      const payload = {};
      for (const [k, v] of Object.entries(mdByPage)) {
        if (String(v || '').trim()) payload[k] = String(v).trim();
      }
      if (!Object.keys(payload).length) return toastFn('请先让大模型识别至少 1 页文字');

      busy = true;
      saveBtn.disabled = true;
      const oldHtml = saveBtn.innerHTML;
      saveBtn.innerHTML = `<span class="eb-spinner"></span> 正在排版生成纯矢量 PDF...`;
      try {
        const res = await api(saveEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            markdownByPage: payload,
            assetsByPage,
            fontId: selectedFontId,
            baseFontSize,
            saveMode,
            newTitle: document.getElementById('vis-copy-title').value.trim()
          })
        });
        cleanup();
        await refreshCoreData();
        renderShell();
        toastFn(`✓ 已重排生成 ${res.editedPages} 页 100% 纯矢量高清 PDF（文字/表格无限放大清晰、可选中复制）`);
      } catch (err) {
        toastFn(`生成失败：${err.message}`);
        busy = false;
        saveBtn.disabled = false;
        saveBtn.innerHTML = oldHtml;
      }
    });

    try {
      const draftUrl = kind === 'book'
        ? `/api/ebooks/books/${item.id}/vision-draft`
        : `/api/ebooks/generated/${item.id}/vision-draft`;
      const [cfgRes, fontRes, draftRes, pdfjs] = await Promise.all([
        api('/api/ebooks/vision/config'),
        api('/api/ebooks/ocr/fonts'),
        api(draftUrl).catch(() => null),
        getPdfJs()
      ]);
      if (draftRes && typeof draftRes === 'object') {
        if (draftRes.markdownByPage && typeof draftRes.markdownByPage === 'object') {
          for (const [k, v] of Object.entries(draftRes.markdownByPage)) {
            if (typeof v === 'string' && v.trim()) {
              mdByPage[Number(k)] = v;
              replacedPages.add(Number(k));
            }
          }
        }
        if (draftRes.assetsByPage && typeof draftRes.assetsByPage === 'object') {
          for (const [k, v] of Object.entries(draftRes.assetsByPage)) {
            if (v && typeof v === 'object') assetsByPage[Number(k)] = { ...v };
          }
        }
      }
      if (cfgRes?.config) {
        visionCfg = cfgRes.config;
        document.getElementById('vis-cfg-url').value = visionCfg.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
        document.getElementById('vis-cfg-model').value = visionCfg.model || 'qwen3.8-flash';
        if (!visionCfg.hasApiKey) cfgBoxEl.style.display = '';
      }
      updateCfgBadge();

      const fonts = fontRes?.fonts || [];
      if (fonts.length > 0) {
        selectedFontId = fonts[0].id;
        fontSelEl.innerHTML = fonts.map(f => `<option value="${esc(f.id)}">${esc(f.label)}</option>`).join('');
      } else {
        fontSelEl.innerHTML = '<option value="">未检测到可用 TTF 字体</option>';
      }

      doc = await pdfjs.getDocument(pdfDocParams(pdfUrl)).promise;
      totalPages = doc.numPages || 1;
      curPage = Math.max(1, Math.min(totalPages, curPage));
      pgInputEl.max = String(totalPages);
      await loadOriginalDocIfAvailable();
      await renderLeftPage();
    } catch (err) {
      stageEl.innerHTML = `<div style="color:#fca5a5;padding:40px;">加载 PDF 失败：${esc(err.message)}</div>`;
    }
  }

  /** PDF 清晰度增强（原位矢量文字覆盖：支持离线定位 + 大模型视觉精校） */
  async function openPdfOcrVectorModal(target, initialPage = 1) {
    const kind = target.kind === 'book' ? 'book' : 'generated';
    const item = target.item;
    const ver = encodeURIComponent(item.file_path || item.updated_at || '');
    const pdfUrl = kind === 'book'
      ? `/api/ebooks/books/${item.id}/file?v=${ver}`
      : `/api/ebooks/generated/${item.id}/file?v=${ver}`;
    const saveEndpoint = kind === 'book'
      ? `/api/ebooks/books/${item.id}/enhance-text`
      : `/api/ebooks/generated/${item.id}/enhance-text`;

    let curPage = Math.max(1, Number(initialPage) || 1);
    let totalPages = Math.max(1, item.page_count || 1);
    let zoom = 1.0;
    let toolMode = 'select'; // 'select' | 'region' | 'manual' | 'eyedropper'
    let showPreview = true;
    let compareOrig = false;
    let defaultBgColor = '#ffffff';
    let defaultTextColor = '#111111';
    let globalFontScale = 1.0;
    let selectedFontId = '';
    let availFonts = [];
    let saveMode = 'overwrite';
    let doc = null;
    let selectedBlockId = null;
    let busyOcr = false;

    // 每页识别/编辑后的矢量文字块：{ [pageNum]: [{ id, text, x, y, w, h, fontScale, align, color, bgColor, bgEnabled }] }
    const blocksByPage = {};
    const getPageBlocks = (pg) => {
      if (!blocksByPage[pg]) blocksByPage[pg] = [];
      return blocksByPage[pg];
    };

    const CSS_FONT_MAP = {
      'noto-serif': '"Noto Serif SC", "SimSun", "STSong", serif',
      'simfang': '"FangSong", "STFangsong", serif',
      'deng': '"DengXian", "Microsoft YaHei", sans-serif',
      'noto-sans': '"Noto Sans SC", "Microsoft YaHei", sans-serif',
      'simhei': '"SimHei", "Heiti SC", sans-serif',
      'simkai': '"KaiTi", "STKaiti", serif',
      'deng-bold': '"DengXian", "SimHei", sans-serif'
    };
    const getCssFont = (fid) => CSS_FONT_MAP[fid] || '"Noto Serif SC", "SimSun", "Microsoft YaHei", sans-serif';

    openModal(`
      <div class="modal-header" style="flex-wrap:wrap;gap:10px;margin-bottom:8px;">
        <div>
          <h3 style="font-size:16.5px;font-weight:900;">✨ PDF 提高清晰度（OCR 矢量文字重绘）· ${esc(item.title)}</h3>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
            先离线识别模糊扫描文字，核对/修正后以<strong>真正可缩放、可选中的高清矢量中文字体</strong>写回 PDF，保留原有表格与插图
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn" id="enh-zout" style="padding:4px 9px;">－</button>
          <span id="enh-zlbl" style="font-family:var(--font-mono);font-size:12.5px;min-width:44px;text-align:center;font-weight:700;">100%</span>
          <button type="button" class="btn" id="enh-zin" style="padding:4px 9px;">＋</button>
          <button type="button" class="btn" id="enh-zfit" style="padding:4px 9px;font-size:12px;">适应窗口</button>
          <button type="button" class="btn" id="enh-close" style="padding:4px 11px;font-size:12.5px;">取消</button>
        </div>
      </div>

      <div class="eb-enh-mode-tabs">
        <button type="button" class="eb-enh-mode-tab" id="enh-tab-direct">✨ 直接高清增强（免改字）</button>
        <button type="button" class="eb-enh-mode-tab" id="enh-tab-vision">🤖 大模型识图转纯矢量 PDF</button>
        <button type="button" class="eb-enh-mode-tab active" id="enh-tab-ocr">🔤 原位矢量文字覆盖</button>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;background:#0f172a;color:#fff;padding:8px 14px;border-radius:12px;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost-dark" id="enh-prev" style="padding:4px 10px;font-size:12px;">◀ 上一页</button>
          <span style="font-size:12px;color:#cbd5e1;">第</span>
          <input id="enh-pg-in" class="eb-page-jump-input" type="number" min="1" max="${totalPages}" value="${curPage}" />
          <span id="enh-pg-total" style="font-size:12px;color:#cbd5e1;">/ ${totalPages} 页</span>
          <button type="button" class="btn btn-ghost-dark" id="enh-next" style="padding:4px 10px;font-size:12px;">下一页 ▶</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span id="enh-status" style="font-size:12px;color:#fdba74;font-weight:700;">本页 0 个文字块 · 全书共 0 页已处理</span>
          <button type="button" class="btn btn-ghost-dark" id="enh-batch-ocr" style="padding:4px 10px;font-size:12px;" title="按页码范围自动逐页离线识别文字">⚡ 批量识别多页</button>
        </div>
      </div>

      <div class="eb-fe-toolbar">
        <div class="eb-fe-group">
          <button type="button" class="btn btn-eb" id="enh-ocr-page" style="padding:5px 12px;font-size:12.5px;" title="高清渲染当前页并自动识别全部模糊文字">🔍 识别本页全部文字</button>
          <button type="button" class="btn eb-fe-tool" id="enh-mode-region" title="拖动框选页面上局部模糊的文字区域进行高精度识别">⬜ 框选区域识别</button>
          <button type="button" class="btn eb-fe-tool active" id="enh-mode-select" title="点击选中、拖动位置或拖拽右下角调整文字块大小">🖱 选中/微调</button>
          <button type="button" class="btn eb-fe-tool" id="enh-mode-manual" title="拖动拉框手动添加清晰的矢量文字（适合补录符号或公式）">➕ 手动加字</button>
          <button type="button" class="btn eb-fe-tool" id="enh-mode-dropper" title="点击页面背景吸取底色，使遮盖层无缝融合">💧 吸底色</button>
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:700;color:#9a3412;background:#ffedd5;padding:3px 8px;border-radius:7px;cursor:pointer;" title="勾选后先定位坐标，再交由视觉大模型对照原图精校所有文字并剔除误检噪点">
            <input type="checkbox" id="enh-use-vision" /> 🤖 大模型精校
          </label>
        </div>

        <div class="eb-fe-group">
          <span style="font-size:12px;color:var(--text-secondary);">矢量字体</span>
          <select id="enh-font-sel" style="padding:4px 8px;border-radius:8px;border:1px solid var(--border-subtle);font-size:12px;background:#fff;">
            <option value="">正在检测本机中文字体...</option>
          </select>
        </div>

        <div class="eb-fe-group">
          <span style="font-size:12px;color:var(--text-secondary);">字色</span>
          <input type="color" id="enh-text-color" class="eb-fe-color-dot" value="#111111" title="矢量文字颜色" />
          <span style="font-size:12px;color:var(--text-secondary);">底色</span>
          <input type="color" id="enh-bg-color" class="eb-fe-color-dot" value="#ffffff" title="覆盖模糊旧字的背景色" />
        </div>

        <div class="eb-fe-group">
          <span style="font-size:12px;color:var(--text-secondary);">字号</span>
          <button type="button" class="btn" id="enh-scale-down" style="padding:3px 7px;font-size:11.5px;">A-</button>
          <span id="enh-scale-lbl" style="font-family:var(--font-mono);font-size:12px;min-width:38px;text-align:center;">100%</span>
          <button type="button" class="btn" id="enh-scale-up" style="padding:3px 7px;font-size:11.5px;">A+</button>
        </div>

        <div class="eb-fe-group" style="margin-left:auto;">
          <button type="button" class="btn" id="enh-compare" style="padding:4px 10px;font-size:12px;" title="按住或点击对比原模糊扫描页">👁 按住对比原图</button>
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;">
            <input type="checkbox" id="enh-show-preview" checked /> 矢量预览
          </label>
        </div>
      </div>

      <div class="eb-ocr-layout">
        <div class="eb-ocr-stage" id="enh-stage">
          <div style="color:#94a3b8;padding:80px 40px;">正在加载 PDF 页面...</div>
        </div>

        <aside class="eb-ocr-sidebar">
          <div class="eb-ocr-sidebar-head">
            <strong id="enh-list-title" style="font-size:13px;">本页识别文字（0 处）</strong>
            <button type="button" class="btn btn-danger-soft" id="enh-clear-pg" style="padding:3px 8px;font-size:11.5px;" disabled>清空本页</button>
          </div>
          <div class="eb-ocr-list" id="enh-list">
            <div style="padding:26px 12px;text-align:center;color:var(--text-muted);font-size:12.5px;line-height:1.7;">
              点击上方 <strong>「🔍 识别本页全部文字」</strong> 或 <strong>「⬜ 框选区域识别」</strong> 开始识别。<br/>
              识别后可在此逐条校对修正文字，再以高清矢量字体写回 PDF。
            </div>
          </div>
        </aside>
      </div>

      <div style="margin-top:12px;padding:10px 12px;background:var(--bg-surface-soft);border:1px solid var(--border-subtle);border-radius:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
        <div style="display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:12.5px;">
            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
              <input type="radio" name="enh-save-mode" value="overwrite" checked /> 覆盖更新当前 PDF
            </label>
            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:700;">
              <input type="radio" name="enh-save-mode" value="copy" /> 另存为新 PDF 副本
            </label>
            <input id="enh-copy-title" type="text" value="${esc(item.title)}（矢量高清版）" style="display:none;padding:4px 9px;border-radius:8px;border:1px solid var(--border-subtle);font-size:12.5px;min-width:220px;" />
          </div>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
            <input type="checkbox" id="enh-whiten-bg" />
            同时漂白去灰已处理页面的底色（适合底灰较重的扫描件；默认不勾选，100% 保留原 PDF 底层并叠加纯矢量文字）
          </label>
        </div>
        <button type="button" class="btn btn-eb" id="enh-save-btn" style="padding:8px 18px;font-size:13.5px;" disabled>
          💾 写入矢量文字并保存 PDF
        </button>
      </div>
    `, 'xl');

    const cleanup = () => {
      if (doc) {
        try { doc.destroy(); } catch (_) {}
        doc = null;
      }
      if (origDoc) {
        try { origDoc.destroy(); } catch (_) {}
        origDoc = null;
      }
      closeModal();
    };
    document.getElementById('enh-close').addEventListener('click', cleanup);
    document.getElementById('enh-tab-direct').addEventListener('click', () => {
      if (busyOcr) return;
      const pg = curPage;
      cleanup();
      openPdfDirectClarityModal(target, pg);
    });
    document.getElementById('enh-tab-vision').addEventListener('click', () => {
      if (busyOcr) return;
      const pg = curPage;
      cleanup();
      openPdfVisionTextModal(target, pg);
    });

    const stageEl = document.getElementById('enh-stage');
    const listEl = document.getElementById('enh-list');
    const statusEl = document.getElementById('enh-status');
    const saveBtn = document.getElementById('enh-save-btn');
    const clearPgBtn = document.getElementById('enh-clear-pg');
    const listTitleEl = document.getElementById('enh-list-title');
    const fontSelEl = document.getElementById('enh-font-sel');
    const pgInputEl = document.getElementById('enh-pg-in');

    let baseCanvas = null;
    let ovCanvas = null;
    let dispW = 0;
    let dispH = 0;
    let dragState = null;

    // 对比度拉伸预处理：将暗淡灰字压黑、灰底漂白，显著提升离线 OCR 准确率
    function enhanceCanvasForOcr(canvas) {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      const blackPt = 52;
      const whitePt = 216;
      const span = Math.max(1, whitePt - blackPt);
      for (let i = 0; i < d.length; i += 4) {
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        let v = ((lum - blackPt) / span) * 255;
        if (v < 0) v = 0;
        else if (v > 255) v = 255;
        // 轻微 S 曲线增强字迹锐利度
        v = v < 145 ? Math.max(0, v * 0.88) : Math.min(255, 145 + (v - 145) * 1.15);
        d[i] = d[i + 1] = d[i + 2] = v;
      }
      ctx.putImageData(imgData, 0, 0);
    }

    // 可选底图漂白去灰（保留彩色与黑色线条，仅漂白浅灰扫描底噪）
    async function renderWhitenedPageDataUrl(pageNum) {
      const page = await doc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2.6, Math.max(1.6, 1750 / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const imgData = ctx.getImageData(0, 0, c.width, c.height);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i]; const g = d[i + 1]; const b = d[i + 2];
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // 低饱和度浅灰扫描底色漂白为纯白，黑灰线条适当加深
        if (maxC - minC < 24) {
          if (lum > 212) {
            d[i] = d[i + 1] = d[i + 2] = 255;
          } else if (lum < 180) {
            const k = Math.max(0, (lum - 25) * 0.92);
            d[i] = d[i + 1] = d[i + 2] = k;
          }
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return c.toDataURL('image/jpeg', 0.92);
    }

    // 高清渲染页面或局部框选区用于离线 OCR
    async function renderForOcr(pageNum, region = null) {
      const page = await doc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const targetFullW = region ? Math.min(3400, Math.max(2400, 1400 / Math.max(0.25, region.w))) : 2300;
      const scale = Math.min(4.5, Math.max(2.0, targetFullW / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale });
      const fullCanvas = document.createElement('canvas');
      fullCanvas.width = Math.floor(vp.width);
      fullCanvas.height = Math.floor(vp.height);
      const fctx = fullCanvas.getContext('2d', { willReadFrequently: true });
      fctx.fillStyle = '#ffffff';
      fctx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
      await page.render({ canvasContext: fctx, viewport: vp }).promise;

      let outCanvas = fullCanvas;
      if (region) {
        const sx = Math.max(0, Math.floor(region.x * fullCanvas.width));
        const sy = Math.max(0, Math.floor(region.y * fullCanvas.height));
        const sw = Math.max(16, Math.min(fullCanvas.width - sx, Math.ceil(region.w * fullCanvas.width)));
        const sh = Math.max(16, Math.min(fullCanvas.height - sy, Math.ceil(region.h * fullCanvas.height)));
        outCanvas = document.createElement('canvas');
        outCanvas.width = sw;
        outCanvas.height = sh;
        const octx = outCanvas.getContext('2d', { willReadFrequently: true });
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, sw, sh);
        octx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      }

      enhanceCanvasForOcr(outCanvas);
      return outCanvas.toDataURL('image/png');
    }

    function updateSummary() {
      const curBlocks = getPageBlocks(curPage).filter(b => String(b.text || '').trim().length > 0);
      let totalEditedPages = 0;
      let totalBlocks = 0;
      for (const arr of Object.values(blocksByPage)) {
        const valid = arr.filter(b => String(b.text || '').trim().length > 0);
        if (valid.length > 0) {
          totalEditedPages++;
          totalBlocks += valid.length;
        }
      }
      statusEl.textContent = `本页 ${curBlocks.length} 个文字块 · 全书共 ${totalEditedPages} 页 / ${totalBlocks} 处矢量文字`;
      listTitleEl.textContent = `本页识别文字（${getPageBlocks(curPage).length} 处）`;
      clearPgBtn.disabled = getPageBlocks(curPage).length === 0;
      saveBtn.disabled = totalBlocks === 0 || busyOcr;
    }

    function setToolMode(next) {
      toolMode = next;
      const map = {
        select: 'enh-mode-select',
        region: 'enh-mode-region',
        manual: 'enh-mode-manual',
        eyedropper: 'enh-mode-dropper'
      };
      for (const [m, id] of Object.entries(map)) {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('active', m === next);
      }
      if (ovCanvas) {
        ovCanvas.classList.toggle('eb-cursor-crosshair', next === 'region' || next === 'manual');
        ovCanvas.classList.toggle('eb-cursor-dropper', next === 'eyedropper');
        ovCanvas.style.cursor = (next === 'region' || next === 'manual' || next === 'eyedropper') ? '' : 'default';
      }
    }

    function redrawOverlay() {
      if (!ovCanvas) return;
      const ctx = ovCanvas.getContext('2d');
      ctx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
      if (compareOrig || !showPreview) {
        // 仅绘制当前框选虚线
        if (dragState && (dragState.kind === 'region' || dragState.kind === 'manual')) {
          const r = dragState.rect;
          if (r && r.w > 0.002 && r.h > 0.002) {
            ctx.save();
            ctx.strokeStyle = '#ea580c';
            ctx.lineWidth = 2;
            ctx.setLineDash([6, 4]);
            ctx.fillStyle = 'rgba(234, 88, 12, 0.12)';
            ctx.fillRect(r.x * dispW, r.y * dispH, r.w * dispW, r.h * dispH);
            ctx.strokeRect(r.x * dispW, r.y * dispH, r.w * dispW, r.h * dispH);
            ctx.restore();
          }
        }
        return;
      }

      const blocks = getPageBlocks(curPage);
      const cssFont = getCssFont(selectedFontId);
      const isBoldFont = selectedFontId === 'deng-bold';

      for (const blk of blocks) {
        const bx = blk.x * dispW;
        const by = blk.y * dispH;
        const bw = blk.w * dispW;
        const bh = blk.h * dispH;
        const isSel = blk.id === selectedBlockId;

        if (blk.bgEnabled !== false) {
          ctx.fillStyle = blk.bgColor || defaultBgColor || '#ffffff';
          ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
        }

        const lines = String(blk.text || '').split('\n').map(s => s.trim()).filter(Boolean);
        if (lines.length > 0) {
          const lineBoxH = bh / lines.length;
          const baseSize = Math.max(7, Math.min(72, lineBoxH * 0.84 * globalFontScale * (Number(blk.fontScale) || 1.0)));
          ctx.fillStyle = blk.color || defaultTextColor || '#111111';
          ctx.textBaseline = 'middle';

          for (let li = 0; li < lines.length; li++) {
            const lineTxt = lines[li];
            let fs = baseSize;
            ctx.font = `${isBoldFont ? '700 ' : ''}${fs}px ${cssFont}`;
            const measured = ctx.measureText(lineTxt).width;
            if (measured > bw * 1.12 && bw > 10) {
              fs = Math.max(6, fs * ((bw * 1.06) / measured));
              ctx.font = `${isBoldFont ? '700 ' : ''}${fs}px ${cssFont}`;
            }
            const tw = ctx.measureText(lineTxt).width;
            let tx = bx;
            if (blk.align === 'center') tx = bx + (bw - tw) / 2;
            else if (blk.align === 'right') tx = bx + (bw - tw);
            const ty = by + li * lineBoxH + lineBoxH / 2;
            ctx.fillText(lineTxt, tx, ty);
          }
        }

        // 细边框提示可编辑区域
        ctx.save();
        ctx.strokeStyle = isSel ? '#ea580c' : 'rgba(37, 99, 235, 0.32)';
        ctx.lineWidth = isSel ? 2 : 1;
        if (!isSel) ctx.setLineDash([3, 3]);
        ctx.strokeRect(bx, by, bw, bh);
        if (isSel) {
          ctx.fillStyle = '#ea580c';
          ctx.fillRect(bx + bw - 5, by + bh - 5, 8, 8);
        }
        ctx.restore();
      }

      if (dragState && (dragState.kind === 'region' || dragState.kind === 'manual')) {
        const r = dragState.rect;
        if (r && r.w > 0.002 && r.h > 0.002) {
          ctx.save();
          ctx.strokeStyle = '#ea580c';
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.fillStyle = 'rgba(234, 88, 12, 0.12)';
          ctx.fillRect(r.x * dispW, r.y * dispH, r.w * dispW, r.h * dispH);
          ctx.strokeRect(r.x * dispW, r.y * dispH, r.w * dispW, r.h * dispH);
          ctx.restore();
        }
      }
    }

    function renderSidebarList(focusId = null) {
      const blocks = getPageBlocks(curPage);
      if (!blocks.length) {
        listEl.innerHTML = `
          <div style="padding:26px 12px;text-align:center;color:var(--text-muted);font-size:12.5px;line-height:1.7;">
            本页暂无矢量文字块。<br/>
            点击 <strong>「🔍 识别本页全部文字」</strong> 或 <strong>「⬜ 框选区域识别」</strong> 自动提取文字，或用 <strong>「➕ 手动加字」</strong> 添加。
          </div>
        `;
        updateSummary();
        return;
      }

      listEl.innerHTML = blocks.map((blk, idx) => `
        <div class="eb-ocr-card ${blk.id === selectedBlockId ? 'active' : ''}" data-card-id="${esc(blk.id)}">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">
            <span style="font-size:11px;font-weight:800;color:var(--eb-primary);font-family:var(--font-mono);">#${idx + 1}</span>
            <span style="font-size:11px;color:var(--text-muted);font-family:var(--font-mono);">字号 ${Math.round((Number(blk.fontScale) || 1) * 100)}%</span>
          </div>
          <textarea data-edit-text="${esc(blk.id)}" rows="1">${esc(blk.text)}</textarea>
          <div class="eb-ocr-card-meta">
            <div style="display:flex;gap:3px;">
              <button type="button" class="eb-ocr-mini-btn" data-blk-act="smaller" data-bid="${esc(blk.id)}" title="缩小此块字号">A-</button>
              <button type="button" class="eb-ocr-mini-btn" data-blk-act="larger" data-bid="${esc(blk.id)}" title="放大此块字号">A+</button>
              <button type="button" class="eb-ocr-mini-btn ${blk.align === 'left' || !blk.align ? 'active' : ''}" data-blk-act="left" data-bid="${esc(blk.id)}">左</button>
              <button type="button" class="eb-ocr-mini-btn ${blk.align === 'center' ? 'active' : ''}" data-blk-act="center" data-bid="${esc(blk.id)}">中</button>
              <button type="button" class="eb-ocr-mini-btn ${blk.align === 'right' ? 'active' : ''}" data-blk-act="right" data-bid="${esc(blk.id)}">右</button>
            </div>
            <div style="display:flex;gap:3px;">
              <button type="button" class="eb-ocr-mini-btn ${blk.bgEnabled !== false ? 'active' : ''}" data-blk-act="toggle-bg" data-bid="${esc(blk.id)}" title="是否用背景色遮盖底层的模糊旧字">遮旧字</button>
              <button type="button" class="eb-ocr-mini-btn danger" data-blk-act="del" data-bid="${esc(blk.id)}" title="删除此文字块">删</button>
            </div>
          </div>
        </div>
      `).join('');

      listEl.querySelectorAll('[data-edit-text]').forEach(ta => {
        const bid = ta.dataset.editText;
        ta.addEventListener('focus', () => {
          if (selectedBlockId !== bid) {
            selectedBlockId = bid;
            listEl.querySelectorAll('.eb-ocr-card').forEach(c => c.classList.toggle('active', c.dataset.cardId === bid));
            redrawOverlay();
          }
        });
        ta.addEventListener('input', () => {
          const blk = getPageBlocks(curPage).find(x => x.id === bid);
          if (blk) {
            blk.text = ta.value;
            redrawOverlay();
            updateSummary();
          }
        });
      });

      listEl.querySelectorAll('[data-blk-act]').forEach(btn => {
        btn.addEventListener('click', () => {
          const bid = btn.dataset.bid;
          const act = btn.dataset.blkAct;
          const arr = getPageBlocks(curPage);
          const idx = arr.findIndex(x => x.id === bid);
          if (idx < 0) return;
          const blk = arr[idx];
          if (act === 'del') {
            arr.splice(idx, 1);
            if (selectedBlockId === bid) selectedBlockId = null;
          } else if (act === 'smaller') {
            blk.fontScale = Math.max(0.5, +((Number(blk.fontScale) || 1) - 0.1).toFixed(2));
          } else if (act === 'larger') {
            blk.fontScale = Math.min(2.4, +((Number(blk.fontScale) || 1) + 0.1).toFixed(2));
          } else if (act === 'left' || act === 'center' || act === 'right') {
            blk.align = act;
          } else if (act === 'toggle-bg') {
            blk.bgEnabled = blk.bgEnabled === false;
          }
          renderSidebarList();
          redrawOverlay();
        });
      });

      if (focusId) {
        const card = listEl.querySelector(`.eb-ocr-card[data-card-id="${CSS.escape(focusId)}"]`);
        if (card) {
          card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          const ta = card.querySelector('textarea');
          if (ta) ta.focus();
        }
      }
      updateSummary();
    }

    function getCanvasNormPt(e) {
      const rect = ovCanvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
        y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
      };
    }

    async function runOcrForCurrentPage(region = null) {
      if (!doc || busyOcr) return;
      busyOcr = true;
      const ocrBtn = document.getElementById('enh-ocr-page');
      const oldText = ocrBtn.innerHTML;
      ocrBtn.disabled = true;
      ocrBtn.innerHTML = `<span class="eb-spinner"></span> 正在识别第 ${curPage} 页...`;
      updateSummary();

      try {
        const dataUrl = await renderForOcr(curPage, region);
        const useVisionLlm = Boolean(document.getElementById('enh-use-vision')?.checked);
        const res = await api('/api/ebooks/ocr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageDataUrl: dataUrl, region, useVisionLlm })
        });
        const newBlocks = (res.blocks || []).map(b => ({
          ...b,
          color: defaultTextColor,
          bgColor: defaultBgColor,
          bgEnabled: true
        }));
        if (!region) {
          blocksByPage[curPage] = newBlocks;
        } else {
          blocksByPage[curPage] = [...getPageBlocks(curPage), ...newBlocks];
        }
        selectedBlockId = newBlocks[0]?.id || null;
        renderSidebarList();
        redrawOverlay();
        if (newBlocks.length === 0) {
          toastFn('该区域未识别到文字，可放大或改用「手动加字」');
        } else if (useVisionLlm) {
          toastFn(`✓ 大模型精校完成：保留 ${newBlocks.length} 处文字（修正 ${res.correctedCount || 0} 处，剔除噪点 ${res.removedCount || 0} 处）`);
        } else {
          toastFn(`✓ 已识别 ${newBlocks.length} 个文字块，可在右侧核对修正错别字`);
        }
      } catch (err) {
        toastFn(`识别失败：${err.message}`);
      } finally {
        busyOcr = false;
        ocrBtn.disabled = false;
        ocrBtn.innerHTML = oldText;
        updateSummary();
      }
    }

    async function renderPage() {
      if (!doc) return;
      document.getElementById('enh-zlbl').textContent = `${Math.round(zoom * 100)}%`;
      pgInputEl.value = String(curPage);
      document.getElementById('enh-pg-total').textContent = `/ ${totalPages} 页`;

      const page = await doc.getPage(curPage);
      const baseVp = page.getViewport({ scale: 1 });
      const stageInnerW = Math.max(460, stageEl.clientWidth - 36);
      const scale = (Math.min(760, stageInnerW) * zoom) / Math.max(1, baseVp.width);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale: scale * dpr });

      dispW = Math.floor(baseVp.width * scale);
      dispH = Math.floor(baseVp.height * scale);

      const wrap = document.createElement('div');
      wrap.style.position = 'relative';
      wrap.style.width = `${dispW}px`;
      wrap.style.height = `${dispH}px`;
      wrap.style.boxShadow = '0 12px 32px rgba(0,0,0,0.45)';
      wrap.style.background = '#fff';
      wrap.style.flexShrink = '0';

      baseCanvas = document.createElement('canvas');
      baseCanvas.width = Math.floor(vp.width);
      baseCanvas.height = Math.floor(vp.height);
      baseCanvas.style.width = `${dispW}px`;
      baseCanvas.style.height = `${dispH}px`;
      baseCanvas.style.display = 'block';
      const bctx = baseCanvas.getContext('2d', { willReadFrequently: true });
      bctx.fillStyle = '#ffffff';
      bctx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
      await page.render({ canvasContext: bctx, viewport: vp }).promise;

      ovCanvas = document.createElement('canvas');
      ovCanvas.width = dispW;
      ovCanvas.height = dispH;
      ovCanvas.style.position = 'absolute';
      ovCanvas.style.inset = '0';
      ovCanvas.style.width = `${dispW}px`;
      ovCanvas.style.height = `${dispH}px`;
      ovCanvas.classList.toggle('eb-cursor-crosshair', toolMode === 'region' || toolMode === 'manual');
      ovCanvas.classList.toggle('eb-cursor-dropper', toolMode === 'eyedropper');
      ovCanvas.style.cursor = (toolMode === 'region' || toolMode === 'manual' || toolMode === 'eyedropper') ? '' : 'default';

      ovCanvas.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || busyOcr) return;
        const pt = getCanvasNormPt(e);

        if (toolMode === 'eyedropper') {
          const px = Math.min(baseCanvas.width - 1, Math.max(0, Math.floor(pt.x * baseCanvas.width)));
          const py = Math.min(baseCanvas.height - 1, Math.max(0, Math.floor(pt.y * baseCanvas.height)));
          const data = baseCanvas.getContext('2d').getImageData(px, py, 1, 1).data;
          const hex = '#' + [data[0], data[1], data[2]].map(v => v.toString(16).padStart(2, '0')).join('');
          defaultBgColor = hex;
          document.getElementById('enh-bg-color').value = hex;
          for (const b of getPageBlocks(curPage)) b.bgColor = hex;
          redrawOverlay();
          setToolMode('select');
          toastFn(`✓ 已吸取背景色 ${hex.toUpperCase()} 并应用到本页`);
          return;
        }

        if (toolMode === 'region' || toolMode === 'manual') {
          dragState = { kind: toolMode, start: pt, rect: { x: pt.x, y: pt.y, w: 0, h: 0 } };
          return;
        }

        // select 模式：检测是否命中某文字块或其右下角缩放手柄
        const blocks = getPageBlocks(curPage);
        for (let i = blocks.length - 1; i >= 0; i--) {
          const blk = blocks[i];
          const hx = blk.x + blk.w;
          const hy = blk.y + blk.h;
          const nearHandle = blk.id === selectedBlockId
            && Math.abs((pt.x - hx) * dispW) <= 9
            && Math.abs((pt.y - hy) * dispH) <= 9;
          if (nearHandle) {
            dragState = { kind: 'resize', blk, start: pt, origW: blk.w, origH: blk.h };
            return;
          }
          if (pt.x >= blk.x && pt.x <= hx && pt.y >= blk.y && pt.y <= hy) {
            selectedBlockId = blk.id;
            dragState = { kind: 'move', blk, start: pt, origX: blk.x, origY: blk.y };
            renderSidebarList(blk.id);
            redrawOverlay();
            return;
          }
        }
        selectedBlockId = null;
        renderSidebarList();
        redrawOverlay();
      });

      ovCanvas.addEventListener('mousemove', (e) => {
        if (!dragState) return;
        const pt = getCanvasNormPt(e);
        if (dragState.kind === 'region' || dragState.kind === 'manual') {
          const x = Math.min(dragState.start.x, pt.x);
          const y = Math.min(dragState.start.y, pt.y);
          const w = Math.abs(pt.x - dragState.start.x);
          const h = Math.abs(pt.y - dragState.start.y);
          dragState.rect = { x, y, w, h };
          redrawOverlay();
        } else if (dragState.kind === 'move') {
          const dx = pt.x - dragState.start.x;
          const dy = pt.y - dragState.start.y;
          dragState.blk.x = Math.max(0, Math.min(1 - dragState.blk.w, dragState.origX + dx));
          dragState.blk.y = Math.max(0, Math.min(1 - dragState.blk.h, dragState.origY + dy));
          redrawOverlay();
        } else if (dragState.kind === 'resize') {
          const dx = pt.x - dragState.start.x;
          const dy = pt.y - dragState.start.y;
          dragState.blk.w = Math.max(0.015, Math.min(1 - dragState.blk.x, dragState.origW + dx));
          dragState.blk.h = Math.max(0.01, Math.min(1 - dragState.blk.y, dragState.origH + dy));
          redrawOverlay();
        }
      });

      const finishDrag = async () => {
        if (!dragState) return;
        const st = dragState;
        dragState = null;
        if (st.kind === 'region' && st.rect.w > 0.01 && st.rect.h > 0.008) {
          redrawOverlay();
          await runOcrForCurrentPage(st.rect);
        } else if (st.kind === 'manual' && st.rect.w > 0.01 && st.rect.h > 0.008) {
          const newBlk = {
            id: `tb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            text: '在此输入清晰文字',
            x: +st.rect.x.toFixed(5),
            y: +st.rect.y.toFixed(5),
            w: +st.rect.w.toFixed(5),
            h: +st.rect.h.toFixed(5),
            fontScale: 1.0,
            align: 'left',
            color: defaultTextColor,
            bgColor: defaultBgColor,
            bgEnabled: true
          };
          getPageBlocks(curPage).push(newBlk);
          selectedBlockId = newBlk.id;
          setToolMode('select');
          renderSidebarList(newBlk.id);
          redrawOverlay();
        } else {
          redrawOverlay();
        }
      };
      ovCanvas.addEventListener('mouseup', finishDrag);
      ovCanvas.addEventListener('mouseleave', () => {
        if (dragState && (dragState.kind === 'move' || dragState.kind === 'resize')) finishDrag();
      });

      wrap.appendChild(baseCanvas);
      wrap.appendChild(ovCanvas);
      stageEl.innerHTML = '';
      stageEl.appendChild(wrap);
      renderSidebarList();
      redrawOverlay();
    }

    // 绑定顶部与工具栏事件
    document.getElementById('enh-zout').addEventListener('click', () => { zoom = Math.max(0.5, +(zoom - 0.15).toFixed(2)); renderPage(); });
    document.getElementById('enh-zin').addEventListener('click', () => { zoom = Math.min(2.2, +(zoom + 0.15).toFixed(2)); renderPage(); });
    document.getElementById('enh-zfit').addEventListener('click', () => { zoom = 1.0; renderPage(); });

    document.getElementById('enh-prev').addEventListener('click', () => { if (curPage > 1) { curPage--; selectedBlockId = null; renderPage(); } });
    document.getElementById('enh-next').addEventListener('click', () => { if (curPage < totalPages) { curPage++; selectedBlockId = null; renderPage(); } });
    pgInputEl.addEventListener('change', () => {
      const p = Math.max(1, Math.min(totalPages, Math.floor(Number(pgInputEl.value) || 1)));
      if (p !== curPage) { curPage = p; selectedBlockId = null; renderPage(); }
    });

    document.getElementById('enh-ocr-page').addEventListener('click', () => runOcrForCurrentPage(null));
    document.getElementById('enh-mode-select').addEventListener('click', () => setToolMode('select'));
    document.getElementById('enh-mode-region').addEventListener('click', () => setToolMode('region'));
    document.getElementById('enh-mode-manual').addEventListener('click', () => setToolMode('manual'));
    document.getElementById('enh-mode-dropper').addEventListener('click', () => setToolMode('eyedropper'));

    fontSelEl.addEventListener('change', () => {
      selectedFontId = fontSelEl.value;
      redrawOverlay();
    });

    document.getElementById('enh-text-color').addEventListener('input', (e) => {
      defaultTextColor = e.target.value || '#111111';
      for (const b of getPageBlocks(curPage)) b.color = defaultTextColor;
      redrawOverlay();
    });
    document.getElementById('enh-bg-color').addEventListener('input', (e) => {
      defaultBgColor = e.target.value || '#ffffff';
      for (const b of getPageBlocks(curPage)) b.bgColor = defaultBgColor;
      redrawOverlay();
    });

    document.getElementById('enh-scale-down').addEventListener('click', () => {
      globalFontScale = Math.max(0.6, +(globalFontScale - 0.08).toFixed(2));
      document.getElementById('enh-scale-lbl').textContent = `${Math.round(globalFontScale * 100)}%`;
      redrawOverlay();
    });
    document.getElementById('enh-scale-up').addEventListener('click', () => {
      globalFontScale = Math.min(1.8, +(globalFontScale + 0.08).toFixed(2));
      document.getElementById('enh-scale-lbl').textContent = `${Math.round(globalFontScale * 100)}%`;
      redrawOverlay();
    });

    document.getElementById('enh-show-preview').addEventListener('change', (e) => {
      showPreview = e.target.checked;
      redrawOverlay();
    });

    const cmpBtn = document.getElementById('enh-compare');
    cmpBtn.addEventListener('mousedown', () => { compareOrig = true; redrawOverlay(); });
    cmpBtn.addEventListener('mouseup', () => { compareOrig = false; redrawOverlay(); });
    cmpBtn.addEventListener('mouseleave', () => { if (compareOrig) { compareOrig = false; redrawOverlay(); } });

    clearPgBtn.addEventListener('click', () => {
      blocksByPage[curPage] = [];
      selectedBlockId = null;
      renderSidebarList();
      redrawOverlay();
    });

    // 批量识别多页
    document.getElementById('enh-batch-ocr').addEventListener('click', async () => {
      if (!doc || busyOcr) return;
      const defaultRange = totalPages <= 20 ? `1-${totalPages}` : `${curPage}-${Math.min(totalPages, curPage + 4)}`;
      const expr = prompt(`请输入要批量离线 OCR 识别的页码范围（总计 ${totalPages} 页，如 1-5, 8）：`, defaultRange);
      if (!expr) return;
      const pages = parsePageRanges(expr, totalPages);
      if (!pages.length) {
        toastFn('未解析到有效页码');
        return;
      }
      busyOcr = true;
      const batchBtn = document.getElementById('enh-batch-ocr');
      batchBtn.disabled = true;
      updateSummary();
      let done = 0;
      let totalFound = 0;
      try {
        for (const pg of pages) {
          batchBtn.textContent = `⏳ 正在识别 ${done + 1}/${pages.length}（第 ${pg} 页）...`;
          const dataUrl = await renderForOcr(pg, null);
          const useVisionLlm = Boolean(document.getElementById('enh-use-vision')?.checked);
          const res = await api('/api/ebooks/ocr', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageDataUrl: dataUrl, useVisionLlm })
          });
          const found = (res.blocks || []).map(b => ({
            ...b,
            color: defaultTextColor,
            bgColor: defaultBgColor,
            bgEnabled: true
          }));
          blocksByPage[pg] = found;
          totalFound += found.length;
          done++;
          if (pg === curPage) {
            renderSidebarList();
            redrawOverlay();
          }
          updateSummary();
        }
        toastFn(`✓ 批量识别完成：共 ${done} 页，识别出 ${totalFound} 处文字块`);
      } catch (err) {
        toastFn(`批量识别中断（已完成 ${done} 页）：${err.message}`);
      } finally {
        busyOcr = false;
        batchBtn.disabled = false;
        batchBtn.textContent = '⚡ 批量识别多页';
        renderSidebarList();
        redrawOverlay();
      }
    });

    // 保存模式切换
    document.querySelectorAll('input[name="enh-save-mode"]').forEach(r => {
      r.addEventListener('change', () => {
        saveMode = r.value === 'copy' ? 'copy' : 'overwrite';
        document.getElementById('enh-copy-title').style.display = saveMode === 'copy' ? '' : 'none';
      });
    });

    // 写入矢量文字并保存 PDF
    saveBtn.addEventListener('click', async () => {
      if (busyOcr) return;
      const payloadPages = {};
      for (const [pgStr, arr] of Object.entries(blocksByPage)) {
        const valid = arr.filter(b => String(b.text || '').trim().length > 0);
        if (valid.length > 0) payloadPages[pgStr] = valid;
      }
      const editedPageNums = Object.keys(payloadPages).map(Number);
      if (editedPageNums.length === 0) {
        toastFn('请先识别或添加至少一处矢量文字');
        return;
      }

      saveBtn.disabled = true;
      const origHtml = saveBtn.innerHTML;
      saveBtn.innerHTML = `<span class="eb-spinner"></span> 正在嵌入矢量字体并保存...`;

      try {
        const whitenBg = document.getElementById('enh-whiten-bg').checked;
        const bgImagesByPage = {};
        if (whitenBg) {
          for (let i = 0; i < editedPageNums.length; i++) {
            const pg = editedPageNums[i];
            saveBtn.innerHTML = `<span class="eb-spinner"></span> 正在漂白底色 ${i + 1}/${editedPageNums.length}...`;
            bgImagesByPage[String(pg)] = await renderWhitenedPageDataUrl(pg);
          }
          saveBtn.innerHTML = `<span class="eb-spinner"></span> 正在写入矢量文字层...`;
        }

        const newTitle = document.getElementById('enh-copy-title').value.trim();
        const res = await api(saveEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pages: payloadPages,
            fontId: selectedFontId,
            globalFontScale,
            bgImagesByPage,
            saveMode,
            newTitle
          })
        });

        cleanup();
        await refreshCoreData();
        renderShell();
        toastFn(`✓ 已写入 ${res.totalBlocksApplied} 处高清矢量文字（共 ${res.editedPages} 页，文字可无限缩放与选中）`);
      } catch (err) {
        toastFn(`保存失败：${err.message}`);
        saveBtn.disabled = false;
        saveBtn.innerHTML = origHtml;
      }
    });

    // 初始化：加载可用矢量字体 + 大模型配置状态 + 加载 PDF
    try {
      const [fontRes, visCfgRes, pdfjs] = await Promise.all([
        api('/api/ebooks/ocr/fonts'),
        api('/api/ebooks/vision/config').catch(() => null),
        getPdfJs()
      ]);
      const useVisEl = document.getElementById('enh-use-vision');
      if (useVisEl && visCfgRes?.config?.hasApiKey) {
        useVisEl.checked = true;
      }
      availFonts = fontRes.fonts || [];
      if (availFonts.length > 0) {
        selectedFontId = availFonts[0].id;
        fontSelEl.innerHTML = availFonts.map(f => `<option value="${esc(f.id)}">${esc(f.label)}</option>`).join('');
      } else {
        fontSelEl.innerHTML = '<option value="">未检测到可用 TTF 字体</option>';
      }

      doc = await pdfjs.getDocument(pdfDocParams(pdfUrl)).promise;
      totalPages = doc.numPages || 1;
      curPage = Math.max(1, Math.min(totalPages, curPage));
      pgInputEl.max = String(totalPages);
      await renderPage();
    } catch (err) {
      stageEl.innerHTML = `<div style="color:#fca5a5;padding:40px;">加载 PDF 失败：${esc(err.message)}</div>`;
    }
  }

  /** 内置离线 PDF 翻页预览弹窗 */
  async function openPdfPreviewModal(pdfUrl, title, downloadUrl, enhanceTarget = null) {
    let curPage = 1;
    let totalPages = 1;
    let zoom = 1.0;
    let doc = null;

    openModal(`
      <div class="modal-header">
        <div>
          <h3 style="font-size:16px;font-weight:800;">${esc(title)}</h3>
          <div id="pv-meta" style="font-size:12px;color:var(--text-muted);margin-top:2px;">正在加载 PDF...</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          ${enhanceTarget ? `<button class="btn btn-primary-it" id="pv-enhance" style="padding:5px 12px;font-size:12px;" title="一键直接高清去灰锐化（零错字），或切换到 OCR 矢量文字重绘">✨ 提高清晰度</button>` : ''}
          <a class="btn btn-eb" href="${downloadUrl}" style="padding:5px 12px;font-size:12px;">⬇ 下载 PDF</a>
          <button class="btn" id="pv-close" style="padding:5px 10px;">✕</button>
        </div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;background:#0f172a;color:#fff;padding:9px 14px;border-radius:12px 12px 0 0;">
        <div style="display:flex;align-items:center;gap:6px;">
          <button class="btn btn-ghost-dark" id="pv-prev" style="padding:4px 10px;font-size:12px;">◀ 上一页</button>
          <span id="pv-ind" style="font-family:var(--font-mono);font-size:12.5px;">1 / 1</span>
          <button class="btn btn-ghost-dark" id="pv-next" style="padding:4px 10px;font-size:12px;">下一页 ▶</button>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <button class="btn btn-ghost-dark" id="pv-zout" style="padding:4px 9px;font-size:12px;">－</button>
          <span id="pv-zval" style="font-family:var(--font-mono);font-size:12px;">100%</span>
          <button class="btn btn-ghost-dark" id="pv-zin" style="padding:4px 9px;font-size:12px;">＋</button>
        </div>
      </div>
      <div id="pv-stage" style="background:#1e293b;padding:16px;min-height:460px;max-height:68vh;overflow:auto;display:flex;justify-content:center;align-items:flex-start;border-radius:0 0 12px 12px;">
        <div style="color:#94a3b8;padding:60px;">正在渲染页面...</div>
      </div>
    `, true);

    const cleanup = () => {
      if (doc) {
        try { doc.destroy(); } catch (_) {}
        doc = null;
      }
      if (origDoc) {
        try { origDoc.destroy(); } catch (_) {}
        origDoc = null;
      }
      closeModal();
    };
    document.getElementById('pv-close').addEventListener('click', cleanup);
    const pvEnhanceBtn = document.getElementById('pv-enhance');
    if (pvEnhanceBtn && enhanceTarget) {
      pvEnhanceBtn.addEventListener('click', () => {
        const targetPage = curPage;
        cleanup();
        openPdfEnhanceModal(enhanceTarget, targetPage);
      });
    }

    async function renderPage() {
      if (!doc) return;
      const stage = document.getElementById('pv-stage');
      if (!stage) return;
      document.getElementById('pv-ind').textContent = `${curPage} / ${totalPages}`;
      document.getElementById('pv-zval').textContent = `${Math.round(zoom * 100)}%`;
      const page = await doc.getPage(curPage);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = (720 * zoom) / Math.max(1, baseVp.width);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale: scale * dpr });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      canvas.style.width = `${Math.floor(baseVp.width * scale)}px`;
      canvas.style.height = `${Math.floor(baseVp.height * scale)}px`;
      canvas.style.background = '#fff';
      canvas.style.boxShadow = '0 10px 30px rgba(0,0,0,0.45)';
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      stage.innerHTML = '';
      stage.appendChild(canvas);
    }

    document.getElementById('pv-prev').addEventListener('click', () => { if (curPage > 1) { curPage--; renderPage(); } });
    document.getElementById('pv-next').addEventListener('click', () => { if (curPage < totalPages) { curPage++; renderPage(); } });
    document.getElementById('pv-zout').addEventListener('click', () => { zoom = Math.max(0.5, +(zoom - 0.15).toFixed(2)); renderPage(); });
    document.getElementById('pv-zin').addEventListener('click', () => { zoom = Math.min(2.0, +(zoom + 0.15).toFixed(2)); renderPage(); });

    try {
      const pdfjs = await getPdfJs();
      doc = await pdfjs.getDocument(pdfDocParams(pdfUrl)).promise;
      totalPages = doc.numPages || 1;
      const meta = document.getElementById('pv-meta');
      if (meta) meta.textContent = `共 ${totalPages} 页 · 支持翻页与缩放预览`;
      await renderPage();
    } catch (err) {
      const stage = document.getElementById('pv-stage');
      if (stage) stage.innerHTML = `<div style="color:#fca5a5;padding:40px;">加载预览失败：${esc(err.message)}</div>`;
    }
  }

  async function mount(container, subTab = 'import', showToast = null) {
    hostContainer = container;
    if (showToast) toastFn = showToast;
    eb.tab = subTab || 'import';
    await refreshCoreData();
    renderShell();
  }

  global.EbookApp = { mount };
})(window);
