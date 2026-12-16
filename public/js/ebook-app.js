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
              <div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;">
                <button class="btn btn-primary-it" data-edit-pages="${b.id}" style="padding:6px 12px;font-size:12.5px;" title="可视化浏览并删除该电子课本中的部分页面">
                  ✎ 编辑课本
                </button>
                <button class="btn btn-eb" data-go-extract="${b.id}" style="padding:6px 12px;font-size:12.5px;">
                  ${iconMarkup('scissors', '#fff')} 截取页面
                </button>
                <button class="btn" data-preview-book="${b.id}" style="padding:6px 10px;font-size:12px;">预览</button>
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
        if (book) openPdfPreviewModal(`/api/ebooks/books/${book.id}/file`, book.title, `/api/ebooks/books/${book.id}/file?download=1`);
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
          openPdfPreviewModal(`/api/ebooks/generated/${item.id}/file?v=${ver}`, item.title, `/api/ebooks/generated/${item.id}/file?download=1&v=${ver}`);
        }
      });
    });

    elRoot.querySelectorAll('[data-erase-gen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = eb.generated.find(x => x.id === Number(btn.dataset.eraseGen));
        if (item) openPdfEraseModal(item);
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
    mRoot.innerHTML = `<div class="modal-card ${wide ? 'wide' : ''}">${html}</div>`;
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

  /** 编辑电子课本页面弹窗：支持缩略图点选 / 按页码范围批量删除部分页面 */
  async function openEditBookPagesModal(book) {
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
          <h3 style="font-size:16px;font-weight:800;">编辑电子课本（删除部分页面）· ${esc(book.title)}</h3>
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
        <div style="grid-column:1 / -1;color:#94a3b8;padding:48px;text-align:center;">正在加载电子课本页面缩略图...</div>
      </div>

      <div style="margin-top:14px;padding:12px 14px;border-radius:12px;background:var(--bg-surface-soft);border:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;font-size:13px;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;">
              <input type="radio" name="edp-mode" value="overwrite" checked />
              覆盖更新原电子课本
            </label>
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;">
              <input type="radio" name="edp-mode" value="copy" />
              另存为新电子课本（保留原书）
            </label>
          </div>
          <input id="edp-copy-title" type="text" value="${esc(newTitle)}" placeholder="另存为的新书名" style="display:none;flex:1;min-width:220px;padding:6px 10px;border-radius:9px;border:1.5px solid var(--border-subtle);font-size:12.5px;" />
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

    document.getElementById('edp-close').addEventListener('click', closeModal);
    document.getElementById('edp-cancel').addEventListener('click', closeModal);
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
        ? `将另存为新课本「${copyTitleEl.value.trim() || `${book.title}（删页版）`}」`
        : `将直接覆盖更新原课本《${book.title}》`;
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

        const res = await api(`/api/ebooks/books/${book.id}/delete-pages`, {
          method: 'POST',
          body: JSON.stringify({
            deletePages,
            saveMode,
            newTitle: copyTitleEl.value.trim(),
            cover_data: coverData
          })
        });

        invalidateBookPdfCache(book.id);
        if (saveMode === 'overwrite' && eb.extractBookId === book.id) {
          eb.extractPage = 1;
        }
        await refreshCoreData();
        closeModal();
        toastFn(saveMode === 'copy'
          ? `✓ 已删除 ${res.deletedCount} 页并另存为新课本《${res.book.title}》（共 ${res.keptCount} 页）`
          : `✓ 已从《${res.book.title}》删除 ${res.deletedCount} 页，剩余 ${res.keptCount} 页（${fmtSize(res.book.file_size)}）`);
        renderShell();
      } catch (err) {
        toastFn(err.message || '删除页面失败');
        refreshStatsUi();
      }
    });

    try {
      doc = await loadBookPdfDoc(book.id);
      totalPages = doc.numPages || book.page_count || 1;
      document.getElementById('edp-jump-pg').max = totalPages;
      document.getElementById('edp-subtitle').textContent = `共 ${totalPages} 页 · 点击缩略图或输入页码范围标记要删除的页面（点击右上角 🔍 可放大查看）`;
      await renderGroup();
    } catch (err) {
      const grid = document.getElementById('edp-grid');
      if (grid) grid.innerHTML = `<div style="grid-column:1 / -1;color:#fca5a5;padding:30px;text-align:center;">加载课本失败：${esc(err.message)}</div>`;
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
          <canvas id="pfe-canvas" style="display:block;cursor:crosshair;touch-action:none;"></canvas>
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
      canvas.style.cursor = mode === 'eyedropper' ? 'copy' : 'crosshair';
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

  /** 内置离线 PDF 翻页预览弹窗 */
  async function openPdfPreviewModal(pdfUrl, title, downloadUrl) {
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
        <div style="display:flex;gap:8px;align-items:center;">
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
      closeModal();
    };
    document.getElementById('pv-close').addEventListener('click', cleanup);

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
