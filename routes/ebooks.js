const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const JSZip = require('jszip');
const { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle } = require('pdf-lib');
const { db, BOOKS_DIR, GENERATED_DIR } = require('../db/database');
const {
  getSyncConfig,
  saveSyncConfig,
  getPublicSyncConfig,
  detectLocalBaiduDirs,
  buildOAuthAuthorizeUrl,
  exchangeOAuthCode,
  openApiGetUserInfo,
  pushToBaidu,
  pullFromBaidu,
  triggerAutoPushIfEnabled
} = require('../db/baidu-sync');
const {
  getAvailableFonts,
  recognizeImageDataUrl,
  applyVectorTextToPdf,
  replacePagesWithEnhancedImages
} = require('../db/ocr-service');
const {
  getPublicVisionConfig,
  saveVisionConfig,
  testVisionConnection,
  visionRefineOcrBlocks,
  visionTranscribePageToMarkdown,
  renderMarkdownPagesToVectorPdf,
  reflowMarkdownPagesToVectorPdf
} = require('../db/vision-llm');

const router = express.Router();

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, BOOKS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.pdf';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, safeName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const orig = file.originalname || '';
    if (!/\.pdf$/i.test(orig) && file.mimetype !== 'application/pdf') {
      return cb(new Error('仅支持上传 PDF 格式的电子课本文件'));
    }
    cb(null, true);
  }
});

function safeParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function sanitizeFileName(name, fallback = '电子课本截取') {
  const clean = String(name || '')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || fallback;
}

function sendPdfAttachment(res, fileBufferOrPath, downloadName, inline = false) {
  const safeBase = sanitizeFileName(downloadName.replace(/\.pdf$/i, ''), 'ebook');
  const fileName = `${safeBase}.pdf`;
  const encoded = encodeURIComponent(fileName);
  const disposition = inline ? 'inline' : 'attachment';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${disposition}; filename="ebook.pdf"; filename*=UTF-8''${encoded}`);
  if (Buffer.isBuffer(fileBufferOrPath)) {
    res.setHeader('Content-Length', fileBufferOrPath.length);
    return res.send(fileBufferOrPath);
  }
  return res.sendFile(fileBufferOrPath);
}

/**
 * 将前端可见（已考虑页面原始 Rotation）的归一化框选区域 (nx, ny, nw, nh)
 * 转换为未旋转 PDF 用户坐标系下的裁剪边界 { left, bottom, right, top }
 */
function visualCropToPdfBox(box, rotAngle, crop) {
  const rot = ((Number(rotAngle) % 360) + 360) % 360;
  const u0 = Math.max(0, Math.min(1, Number(crop.x) || 0));
  const v0 = Math.max(0, Math.min(1, Number(crop.y) || 0));
  const u1 = Math.max(u0 + 0.005, Math.min(1, u0 + (Number(crop.w) || 1)));
  const v1 = Math.max(v0 + 0.005, Math.min(1, v0 + (Number(crop.h) || 1)));

  let px0;
  let px1;
  let py0;
  let py1;

  if (rot === 90) {
    px0 = box.x + v0 * box.width;
    px1 = box.x + v1 * box.width;
    py0 = box.y + u0 * box.height;
    py1 = box.y + u1 * box.height;
  } else if (rot === 180) {
    px0 = box.x + (1 - u1) * box.width;
    px1 = box.x + (1 - u0) * box.width;
    py0 = box.y + v0 * box.height;
    py1 = box.y + v1 * box.height;
  } else if (rot === 270) {
    px0 = box.x + (1 - v1) * box.width;
    px1 = box.x + (1 - v0) * box.width;
    py0 = box.y + (1 - u1) * box.height;
    py1 = box.y + (1 - u0) * box.height;
  } else {
    px0 = box.x + u0 * box.width;
    px1 = box.x + u1 * box.width;
    py0 = box.y + (1 - v1) * box.height;
    py1 = box.y + (1 - v0) * box.height;
  }

  return {
    left: Math.min(px0, px1),
    right: Math.max(px0, px1),
    bottom: Math.min(py0, py1),
    top: Math.max(py0, py1)
  };
}

/**
 * 将前端可见归一化坐标 (u, v) ∈ [0,1]^2 映射到未旋转 PDF 用户空间坐标 { x, y }
 */
function visualPointToPdf(box, rotAngle, u, v) {
  const rot = ((Number(rotAngle) % 360) + 360) % 360;
  const cu = Math.max(0, Math.min(1, Number(u) || 0));
  const cv = Math.max(0, Math.min(1, Number(v) || 0));
  if (rot === 90) {
    return { x: box.x + cv * box.width, y: box.y + cu * box.height };
  }
  if (rot === 180) {
    return { x: box.x + (1 - cu) * box.width, y: box.y + cv * box.height };
  }
  if (rot === 270) {
    return { x: box.x + (1 - cv) * box.width, y: box.y + (1 - cu) * box.height };
  }
  return { x: box.x + cu * box.width, y: box.y + (1 - cv) * box.height };
}

function parseHexToRgb(hex) {
  const clean = String(hex || '#ffffff').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return rgb(r, g, b);
  }
  return rgb(1, 1, 1);
}

/**
 * 将 PDFEmbeddedPage 按总顺时针角度 cwDeg 绘制到目标矩形 (tx, ty, tw, th) 内
 */
function drawRotatedEmbeddedPage(outPage, embedded, tx, ty, tw, th, cwDeg) {
  const rot = ((cwDeg % 360) + 360) % 360;
  if (rot === 90) {
    outPage.drawPage(embedded, {
      x: tx,
      y: ty + th,
      width: th,
      height: tw,
      rotate: degrees(-90)
    });
  } else if (rot === 180) {
    outPage.drawPage(embedded, {
      x: tx + tw,
      y: ty + th,
      width: tw,
      height: th,
      rotate: degrees(180)
    });
  } else if (rot === 270) {
    outPage.drawPage(embedded, {
      x: tx + tw,
      y: ty,
      width: th,
      height: tw,
      rotate: degrees(90)
    });
  } else {
    outPage.drawPage(embedded, {
      x: tx,
      y: ty,
      width: tw,
      height: th,
      rotate: degrees(0)
    });
  }
}

const PAGE_SIZES = {
  a4: { width: 595.28, height: 841.89 },
  b5: { width: 498.90, height: 708.66 },
  a5: { width: 419.53, height: 595.28 }
};

/**
 * 核心 PDF 无损合成引擎：
 * items: [{ bookId, generatedId, page, mode: 'full'|'crop', crop?: {x,y,w,h}, rotate?: 0|90|180|270 }]
 * options: { pageSize: 'original'|'a4'|'b5'|'a5', marginMm: number, showPageNumber: boolean, headerImageDataUrl?: string }
 */
async function buildPdfFromItems(items, options = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('请至少选择一个要截取或合并的页面');
  }

  const pageSizeMode = String(options.pageSize || 'original').toLowerCase();
  const marginPt = Math.max(0, Math.min(80, (Number(options.marginMm) || 10) * 2.83465));
  const showPageNumber = Boolean(options.showPageNumber);
  const headerImageDataUrl = typeof options.headerImageDataUrl === 'string' ? options.headerImageDataUrl : '';

  const outPdf = await PDFDocument.create();
  outPdf.setTitle(String(options.title || '电子课本截取汇编'));
  outPdf.setCreator('电子书管理系统');

  const srcDocCache = new Map();
  const bookMetaCache = new Map();

  async function loadSourceDoc(item) {
    if (item.generatedId) {
      const key = `gen:${item.generatedId}`;
      if (srcDocCache.has(key)) return srcDocCache.get(key);
      const row = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(Number(item.generatedId));
      if (!row || !row.file_path) throw new Error(`找不到已生成的 PDF #${item.generatedId}`);
      const absPath = path.join(GENERATED_DIR, row.file_path);
      if (!fs.existsSync(absPath)) throw new Error(`PDF 文件缺失：${row.title}`);
      const bytes = fs.readFileSync(absPath);
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      srcDocCache.set(key, doc);
      return doc;
    }

    const bookId = Number(item.bookId);
    const key = `book:${bookId}`;
    if (srcDocCache.has(key)) return srcDocCache.get(key);
    const book = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(bookId);
    if (!book || !book.file_path) throw new Error(`找不到电子课本 #${bookId}`);
    bookMetaCache.set(bookId, book);
    const absPath = path.join(BOOKS_DIR, book.file_path);
    if (!fs.existsSync(absPath)) throw new Error(`电子课本文件缺失：${book.title}`);
    const bytes = fs.readFileSync(absPath);
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    srcDocCache.set(key, doc);
    return doc;
  }

  let headerImg = null;
  if (headerImageDataUrl && headerImageDataUrl.startsWith('data:image/png;base64,')) {
    try {
      const b64 = headerImageDataUrl.slice('data:image/png;base64,'.length);
      headerImg = await outPdf.embedPng(Buffer.from(b64, 'base64'));
    } catch (_) {
      headerImg = null;
    }
  }

  const totalPages = items.length;
  const helvetica = showPageNumber ? await outPdf.embedFont(StandardFonts.Helvetica) : null;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const srcDoc = await loadSourceDoc(item);
    const srcPageCount = srcDoc.getPageCount();
    const pageNum = Math.max(1, Math.min(srcPageCount, Math.floor(Number(item.page) || 1)));
    const pageIdx = pageNum - 1;
    const srcPage = srcDoc.getPage(pageIdx);
    const userRotate = ((Number(item.rotate) || 0) % 360 + 360) % 360;
    const isCrop = item.mode === 'crop' && item.crop && Number(item.crop.w) > 0.005 && Number(item.crop.h) > 0.005;

    let outPage = null;

    if (!isCrop && pageSizeMode === 'original') {
      const [copied] = await outPdf.copyPages(srcDoc, [pageIdx]);
      if (userRotate !== 0) {
        const origRot = ((copied.getRotation().angle % 360) + 360) % 360;
        copied.setRotation(degrees((origRot + userRotate) % 360));
      }
      outPage = outPdf.addPage(copied);
    } else {
      const rawCrop = srcPage.getCropBox();
      const rawMedia = srcPage.getMediaBox();
      const baseBox = (rawCrop && rawCrop.width > 0 && rawCrop.height > 0) ? rawCrop : rawMedia;
      const origRot = ((srcPage.getRotation().angle % 360) + 360) % 360;

      const clipBox = isCrop
        ? visualCropToPdfBox(baseBox, origRot, item.crop)
        : {
          left: baseBox.x,
          bottom: baseBox.y,
          right: baseBox.x + baseBox.width,
          top: baseBox.y + baseBox.height
        };

      const rawW = Math.max(1, clipBox.right - clipBox.left);
      const rawH = Math.max(1, clipBox.top - clipBox.bottom);
      const totalCwRot = (origRot + userRotate) % 360;
      const dispW = (totalCwRot === 90 || totalCwRot === 270) ? rawH : rawW;
      const dispH = (totalCwRot === 90 || totalCwRot === 270) ? rawW : rawH;

      try {
        const embedded = await outPdf.embedPage(srcPage, clipBox);
        if (pageSizeMode === 'original' || !PAGE_SIZES[pageSizeMode]) {
          const padBottom = showPageNumber ? 22 : 0;
          const padTop = headerImg ? 24 : 0;
          outPage = outPdf.addPage([dispW, dispH + padBottom + padTop]);
          drawRotatedEmbeddedPage(outPage, embedded, 0, padBottom, dispW, dispH, totalCwRot);
        } else {
          const preset = PAGE_SIZES[pageSizeMode];
          // 如果截取区域明显是横向宽图，自动适配横向页面
          const isLandscape = dispW > dispH * 1.15;
          const targetW = isLandscape ? preset.height : preset.width;
          const targetH = isLandscape ? preset.width : preset.height;
          outPage = outPdf.addPage([targetW, targetH]);

          const topReserve = headerImg ? Math.max(marginPt, 30) : marginPt;
          const bottomReserve = showPageNumber ? Math.max(marginPt, 28) : marginPt;
          const availW = Math.max(40, targetW - marginPt * 2);
          const availH = Math.max(40, targetH - topReserve - bottomReserve);
          const scale = Math.min(availW / dispW, availH / dispH);
          const drawW = dispW * scale;
          const drawH = dispH * scale;
          const tx = (targetW - drawW) / 2;
          const ty = bottomReserve + (availH - drawH) / 2;
          drawRotatedEmbeddedPage(outPage, embedded, tx, ty, drawW, drawH, totalCwRot);
        }
      } catch (_) {
        // 极少数空白/特殊流页面回退至 copyPages + setCropBox
        const [copied] = await outPdf.copyPages(srcDoc, [pageIdx]);
        if (isCrop) {
          copied.setCropBox(clipBox.left, clipBox.bottom, rawW, rawH);
          copied.setMediaBox(clipBox.left, clipBox.bottom, rawW, rawH);
        }
        if (userRotate !== 0) {
          copied.setRotation(degrees(totalCwRot));
        }
        outPage = outPdf.addPage(copied);
      }
    }

    // 绘制可选页眉与页码（仅对 0° 新页面或使用当前可见尺寸）
    if (outPage && (showPageNumber || headerImg)) {
      const { width: pw, height: ph } = outPage.getSize();
      const pageRot = ((outPage.getRotation().angle % 360) + 360) % 360;
      if (pageRot === 0) {
        if (headerImg) {
          const maxH = 16;
          const ratio = headerImg.width / Math.max(1, headerImg.height);
          const hw = Math.min(pw - 36, maxH * ratio);
          const hh = hw / Math.max(0.1, ratio);
          outPage.drawImage(headerImg, {
            x: (pw - hw) / 2,
            y: ph - hh - 8,
            width: hw,
            height: hh,
            opacity: 0.82
          });
        }
        if (showPageNumber && helvetica) {
          const label = `${i + 1} / ${totalPages}`;
          const fontSize = 9.5;
          const textW = helvetica.widthOfTextAtSize(label, fontSize);
          outPage.drawText(label, {
            x: (pw - textW) / 2,
            y: 9,
            size: fontSize,
            font: helvetica,
            color: rgb(0.35, 0.4, 0.48)
          });
        }
      }
    }
  }

  const pdfBytes = await outPdf.save({ useObjectStreams: false });
  return Buffer.from(pdfBytes);
}

function summarizeSourceItems(items) {
  const byBook = new Map();
  for (const it of items) {
    const key = it.bookTitle || (it.bookId ? `课本 #${it.bookId}` : '已生成PDF');
    if (!byBook.has(key)) byBook.set(key, []);
    byBook.get(key).push({ page: Number(it.page) || 1, crop: it.mode === 'crop' });
  }
  const parts = [];
  for (const [title, pages] of byBook.entries()) {
    const nums = [...new Set(pages.map(p => p.page))].sort((a, b) => a - b);
    const ranges = [];
    let s = nums[0];
    let e = nums[0];
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] === e + 1) {
        e = nums[i];
      } else {
        ranges.push(s === e ? `P${s}` : `P${s}-${e}`);
        s = e = nums[i];
      }
    }
    if (nums.length) ranges.push(s === e ? `P${s}` : `P${s}-${e}`);
    const hasCrop = pages.some(p => p.crop);
    parts.push(`《${title}》${ranges.slice(0, 4).join('、')}${ranges.length > 4 ? ' 等' : ''}${hasCrop ? '(含裁剪)' : ''}`);
  }
  return parts.join('；');
}

// ==================== 1. 电子课本导入与管理 ====================
router.get('/books', (req, res) => {
  const books = db.prepare(`
    SELECT * FROM eb_books ORDER BY created_at DESC, id DESC
  `).all();
  res.json({ books });
});

router.post('/books', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: '请先选择要导入的 PDF 电子课本文件' });
    }
    const body = req.body || {};
    const origName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const title = (body.title || '').trim() || path.parse(origName).name || '未命名电子课本';
    const subject = (body.subject || '信息技术').trim();
    const grade = (body.grade || '必修1').trim();
    const publisher = (body.publisher || '').trim();
    const year = Number(body.year) || new Date().getFullYear();
    const notes = (body.notes || '').trim();
    const coverData = typeof body.cover_data === 'string' && body.cover_data.length < 2 * 1024 * 1024
      ? body.cover_data
      : '';

    let pageCount = Math.max(1, Number(body.page_count) || 1);
    const absPath = path.join(BOOKS_DIR, req.file.filename);
    // 若前端尚未解析出多页且文件体积在 150MB 以内，则由后端用 pdf-lib 读取精确页数（避免超大 PDF 上传时占满内存）
    if (pageCount <= 1 && (req.file.size || 0) <= 150 * 1024 * 1024) {
      try {
        const pdfBytes = fs.readFileSync(absPath);
        const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
        pageCount = Math.max(1, pdfDoc.getPageCount());
      } catch (_) {
        // 保留前端传入的页数
      }
    }

    const info = db.prepare(`
      INSERT INTO eb_books (title, subject, grade, publisher, year, page_count, file_size, source_name, file_path, cover_data, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(title, subject, grade, publisher, year, pageCount, req.file.size || 0, origName, req.file.filename, coverData, notes);

    const book = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ book });
  } catch (err) {
    res.status(500).json({ error: err.message || '导入电子课本失败' });
  }
});

router.get('/books/:id/file', (req, res) => {
  const book = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(Number(req.params.id));
  if (!book || !book.file_path) {
    return res.status(404).json({ error: '未找到该电子课本文件' });
  }
  const absPath = path.join(BOOKS_DIR, book.file_path);
  if (!fs.existsSync(absPath)) {
    return res.status(404).json({ error: '磁盘上的电子课本 PDF 文件不存在' });
  }
  const download = req.query.download === '1';
  sendPdfAttachment(res, absPath, book.title, !download);
});

router.patch('/books/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '电子课本不存在' });

  const b = req.body || {};
  const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : existing.title;
  const subject = typeof b.subject === 'string' && b.subject.trim() ? b.subject.trim() : existing.subject;
  const grade = typeof b.grade === 'string' ? b.grade.trim() : existing.grade;
  const publisher = typeof b.publisher === 'string' ? b.publisher.trim() : existing.publisher;
  const year = b.year !== undefined ? (Number(b.year) || existing.year) : existing.year;
  const notes = typeof b.notes === 'string' ? b.notes.trim() : existing.notes;
  const coverData = typeof b.cover_data === 'string' ? b.cover_data : existing.cover_data;

  db.prepare(`
    UPDATE eb_books
    SET title = ?, subject = ?, grade = ?, publisher = ?, year = ?, notes = ?, cover_data = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(title, subject, grade, publisher, year, notes, coverData, id);

  const book = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
  res.json({ book });
});

router.delete('/books/:id', (req, res) => {
  const id = Number(req.params.id);
  const book = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
  if (!book) return res.status(404).json({ error: '电子课本不存在' });
  if (book.file_path) {
    const absPath = path.join(BOOKS_DIR, book.file_path);
    if (fs.existsSync(absPath)) {
      try { fs.unlinkSync(absPath); } catch (_) {}
    }
  }
  db.prepare('DELETE FROM eb_books WHERE id = ?').run(id);
  res.json({ deleted: true });
});

// 编辑电子课本：删除指定页码（支持覆盖原课本或另存为新课本，无损重打包并自动瘦身）
router.post('/books/:id/delete-pages', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const book = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    if (!book || !book.file_path) {
      return res.status(404).json({ error: '电子课本不存在' });
    }
    const oldAbsPath = path.join(BOOKS_DIR, book.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的电子课本 PDF 文件不存在' });
    }

    const b = req.body || {};
    const rawDel = Array.isArray(b.deletePages) ? b.deletePages : [];
    const delSet = new Set(rawDel.map(n => Math.floor(Number(n))).filter(n => Number.isFinite(n) && n >= 1));
    if (delSet.size === 0) {
      return res.status(400).json({ error: '请至少选择 1 个要删除的页码' });
    }

    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const totalPages = srcDoc.getPageCount();

    const keepIndices = [];
    let actualDeleted = 0;
    for (let i = 0; i < totalPages; i++) {
      if (delSet.has(i + 1)) {
        actualDeleted++;
      } else {
        keepIndices.push(i);
      }
    }

    if (actualDeleted === 0) {
      return res.status(400).json({ error: '所选页码超出该课本总页数范围' });
    }
    if (keepIndices.length === 0) {
      return res.status(400).json({ error: '不能删除全部页面，请至少保留 1 页' });
    }

    const outPdf = await PDFDocument.create();
    const copied = await outPdf.copyPages(srcDoc, keepIndices);
    copied.forEach(p => outPdf.addPage(p));
    const outBytes = await outPdf.save({ useObjectStreams: false });
    const outBuf = Buffer.from(outBytes);

    const newFileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(BOOKS_DIR, newFileName);
    fs.writeFileSync(newAbsPath, outBuf);

    const nextCover = typeof b.cover_data === 'string' && b.cover_data.length > 0 && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : book.cover_data;

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${book.title}（删页精简版）`;
      const info = db.prepare(`
        INSERT INTO eb_books (title, subject, grade, publisher, year, page_count, file_size, source_name, file_path, cover_data, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        book.subject,
        book.grade,
        book.publisher,
        book.year,
        keepIndices.length,
        outBuf.length,
        book.source_name,
        newFileName,
        nextCover,
        book.notes
      );
      const created = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(info.lastInsertRowid);
      return res.status(201).json({
        book: created,
        mode: 'copy',
        deletedCount: actualDeleted,
        keptCount: keepIndices.length
      });
    }

    // 覆盖更新原电子课本：先更新数据库指向新文件，再删除旧文件，避免中断损坏
    db.prepare(`
      UPDATE eb_books
      SET file_path = ?, page_count = ?, file_size = ?, cover_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, keepIndices.length, outBuf.length, nextCover, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    shiftVisionDraftAfterDelete('book', id, delSet);
    return res.json({
      book: updated,
      mode: 'overwrite',
      deletedCount: actualDeleted,
      keptCount: keepIndices.length
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '删除页面失败' });
  }
});

// ==================== 2. 新 PDF 生成、书库管理与导出 ====================
router.get('/generated', (req, res) => {
  const { q, subject, book_id } = req.query || {};
  let sql = 'SELECT * FROM eb_generated WHERE 1=1';
  const params = [];
  if (q && String(q).trim()) {
    const like = `%${String(q).trim()}%`;
    sql += ' AND (title LIKE ? OR source_summary LIKE ? OR notes LIKE ?)';
    params.push(like, like, like);
  }
  if (subject && subject !== '全部') {
    sql += ' AND subject = ?';
    params.push(subject);
  }
  sql += ' ORDER BY updated_at DESC, id DESC';

  let rows = db.prepare(sql).all(...params).map(r => ({
    ...r,
    source_items: safeParse(r.source_items, []),
    export_opts: safeParse(r.export_opts, {})
  }));

  if (book_id && book_id !== '全部') {
    const bid = Number(book_id);
    rows = rows.filter(r => Array.isArray(r.source_items) && r.source_items.some(it => Number(it.bookId) === bid));
  }

  res.json({ items: rows });
});

// 生成新 PDF 并存入书库（或覆盖更新已有记录）
router.post('/generated', async (req, res) => {
  try {
    const b = req.body || {};
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) {
      return res.status(400).json({ error: '待合成页面列表不能为空' });
    }
    const title = (b.title || '').trim() || `电子课本截取_${new Date().toISOString().slice(0, 10)}`;
    const subject = (b.subject || '信息技术').trim();
    const grade = (b.grade || '').trim();
    const notes = (b.notes || '').trim();
    const coverData = typeof b.cover_data === 'string' && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : '';
    const exportOpts = (b.export_opts && typeof b.export_opts === 'object') ? b.export_opts : {};

    const pdfBuf = await buildPdfFromItems(items, { ...exportOpts, title });
    const fileName = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const absPath = path.join(GENERATED_DIR, fileName);
    fs.writeFileSync(absPath, pdfBuf);

    // 精简存入数据库的 source_items（保留必要字段与缩略图）
    const cleanItems = items.map(it => ({
      uid: it.uid || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      bookId: it.bookId ? Number(it.bookId) : null,
      bookTitle: it.bookTitle || '',
      generatedId: it.generatedId ? Number(it.generatedId) : null,
      page: Number(it.page) || 1,
      mode: it.mode === 'crop' ? 'crop' : 'full',
      crop: it.mode === 'crop' && it.crop ? it.crop : null,
      rotate: Number(it.rotate) || 0,
      label: it.label || '',
      thumb: typeof it.thumb === 'string' && it.thumb.length < 300 * 1024 ? it.thumb : ''
    }));
    const sourceSummary = summarizeSourceItems(cleanItems);

    const info = db.prepare(`
      INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      title,
      subject,
      grade,
      cleanItems.length,
      pdfBuf.length,
      fileName,
      coverData || (cleanItems[0]?.thumb || ''),
      sourceSummary,
      JSON.stringify(cleanItems),
      JSON.stringify(exportOpts),
      notes
    );

    const created = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(info.lastInsertRowid);
    triggerAutoPushIfEnabled();
    res.status(201).json({
      item: {
        ...created,
        source_items: safeParse(created.source_items, []),
        export_opts: safeParse(created.export_opts, {})
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '生成新 PDF 失败' });
  }
});

// 直接实时合成并下载 PDF（不强制入库，也可由前端同时调入库接口）
router.post('/export/pdf', async (req, res) => {
  try {
    const b = req.body || {};
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) {
      return res.status(400).json({ error: '待导出页面不能为空' });
    }
    const exportOpts = (b.export_opts && typeof b.export_opts === 'object') ? b.export_opts : {};
    const fileName = (b.fileName || exportOpts.fileName || b.title || '电子课本导出').trim();
    const pdfBuf = await buildPdfFromItems(items, { ...exportOpts, title: fileName });
    sendPdfAttachment(res, pdfBuf, fileName, false);
  } catch (err) {
    res.status(500).json({ error: err.message || '导出 PDF 失败' });
  }
});

// 将多份已生成的 PDF 合并为单个新 PDF 或打包为 ZIP 下载
router.post('/generated/batch-export', async (req, res) => {
  try {
    const b = req.body || {};
    const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Boolean) : [];
    const format = b.format === 'zip' ? 'zip' : 'merge';
    const fileName = sanitizeFileName(b.fileName || '电子书合集', '电子书合集');
    if (!ids.length) {
      return res.status(400).json({ error: '请先勾选至少一份已生成的 PDF' });
    }

    const rows = ids
      .map(id => db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id))
      .filter(r => r && r.file_path && fs.existsSync(path.join(GENERATED_DIR, r.file_path)));

    if (!rows.length) {
      return res.status(404).json({ error: '所选 PDF 文件不存在' });
    }

    if (format === 'zip') {
      const zip = new JSZip();
      const usedNames = new Set();
      for (const r of rows) {
        let base = sanitizeFileName(r.title, `ebook_${r.id}`);
        let name = `${base}.pdf`;
        let idx = 2;
        while (usedNames.has(name)) {
          name = `${base}_${idx++}.pdf`;
        }
        usedNames.add(name);
        zip.file(name, fs.readFileSync(path.join(GENERATED_DIR, r.file_path)));
      }
      const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
      const encoded = encodeURIComponent(`${fileName}.zip`);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="ebooks.zip"; filename*=UTF-8''${encoded}`);
      res.setHeader('Content-Length', zipBuf.length);
      return res.send(zipBuf);
    }

    // 合并为单个 PDF
    const mergedPdf = await PDFDocument.create();
    mergedPdf.setTitle(fileName);
    for (const r of rows) {
      const srcBytes = fs.readFileSync(path.join(GENERATED_DIR, r.file_path));
      const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
      const copied = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
      copied.forEach(p => mergedPdf.addPage(p));
    }
    const mergedBuf = Buffer.from(await mergedPdf.save({ useObjectStreams: false }));
    return sendPdfAttachment(res, mergedBuf, fileName, false);
  } catch (err) {
    res.status(500).json({ error: err.message || '批量导出失败' });
  }
});

router.get('/generated/:id/file', (req, res) => {
  const row = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(Number(req.params.id));
  if (!row || !row.file_path) return res.status(404).json({ error: '未找到该 PDF 记录' });
  const absPath = path.join(GENERATED_DIR, row.file_path);
  if (!fs.existsSync(absPath)) return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
  const download = req.query.download === '1';
  sendPdfAttachment(res, absPath, row.title, !download);
});

router.patch('/generated/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'PDF 记录不存在' });

  const b = req.body || {};
  const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : existing.title;
  const subject = typeof b.subject === 'string' && b.subject.trim() ? b.subject.trim() : existing.subject;
  const grade = typeof b.grade === 'string' ? b.grade.trim() : existing.grade;
  const notes = typeof b.notes === 'string' ? b.notes.trim() : existing.notes;

  db.prepare(`
    UPDATE eb_generated
    SET title = ?, subject = ?, grade = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(title, subject, grade, notes, id);

  const updated = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
  triggerAutoPushIfEnabled();
  res.json({
    item: {
      ...updated,
      source_items: safeParse(updated.source_items, []),
      export_opts: safeParse(updated.export_opts, {})
    }
  });
});

router.delete('/generated/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'PDF 记录不存在' });
  if (existing.file_path) {
    const absPath = path.join(GENERATED_DIR, existing.file_path);
    if (fs.existsSync(absPath)) {
      try { fs.unlinkSync(absPath); } catch (_) {}
    }
  }
  db.prepare('DELETE FROM eb_generated WHERE id = ?').run(id);
  triggerAutoPushIfEnabled();
  res.json({ deleted: true });
});

// 新书库 PDF 无损擦除编辑（支持框选矩形 + 自由画笔 + 自定义/吸管背景色，矢量绘制写回 PDF）
router.post('/generated/:id/erase', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: 'PDF 记录不存在' });
    }
    const oldAbsPath = path.join(GENERATED_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
    }

    const b = req.body || {};
    const opsByPage = (b.opsByPage && typeof b.opsByPage === 'object') ? b.opsByPage : {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';

    const pageEntries = Object.entries(opsByPage)
      .map(([pgStr, ops]) => [Math.floor(Number(pgStr)), Array.isArray(ops) ? ops : []])
      .filter(([pg, ops]) => Number.isFinite(pg) && pg >= 1 && ops.length > 0);

    if (pageEntries.length === 0) {
      return res.status(400).json({ error: '没有任何擦除操作可保存' });
    }

    const srcBytes = fs.readFileSync(oldAbsPath);
    const pdfDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const totalPages = pdfDoc.getPageCount();
    let totalOpsApplied = 0;

    for (const [pageNum, ops] of pageEntries) {
      if (pageNum < 1 || pageNum > totalPages) continue;
      const page = pdfDoc.getPage(pageNum - 1);
      const rawCrop = page.getCropBox();
      const rawMedia = page.getMediaBox();
      const box = (rawCrop && rawCrop.width > 0 && rawCrop.height > 0) ? rawCrop : rawMedia;
      const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const maxDim = Math.max(box.width, box.height);

      for (const op of ops) {
        if (!op || typeof op !== 'object') continue;
        const fillColor = parseHexToRgb(op.color || '#ffffff');
        if (op.type === 'rect') {
          const rectBox = visualCropToPdfBox(box, rot, {
            x: Number(op.x) || 0,
            y: Number(op.y) || 0,
            w: Number(op.w) || 0,
            h: Number(op.h) || 0
          });
          const rw = rectBox.right - rectBox.left;
          const rh = rectBox.top - rectBox.bottom;
          if (rw > 0.2 && rh > 0.2) {
            page.drawRectangle({
              x: rectBox.left,
              y: rectBox.bottom,
              width: rw,
              height: rh,
              color: fillColor,
              borderWidth: 0
            });
            totalOpsApplied++;
          }
        } else if (op.type === 'brush' && Array.isArray(op.pts) && op.pts.length > 0) {
          const rPt = Math.max(0.8, (Number(op.r) || 0.01) * maxDim);
          const pts = op.pts
            .filter(pt => Array.isArray(pt) && pt.length >= 2)
            .map(pt => visualPointToPdf(box, rot, pt[0], pt[1]));
          if (pts.length === 1) {
            page.drawCircle({
              x: pts[0].x,
              y: pts[0].y,
              size: rPt,
              color: fillColor,
              borderWidth: 0
            });
            totalOpsApplied++;
          } else if (pts.length > 1) {
            for (let k = 0; k < pts.length - 1; k++) {
              page.drawLine({
                start: pts[k],
                end: pts[k + 1],
                thickness: rPt * 2,
                color: fillColor,
                lineCap: LineCapStyle.Round
              });
            }
            totalOpsApplied++;
          }
        }
      }
    }

    if (totalOpsApplied === 0) {
      return res.status(400).json({ error: '未检测到有效的擦除区域' });
    }

    const outBuf = Buffer.from(await pdfDoc.save({ useObjectStreams: false }));
    const newFileName = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(GENERATED_DIR, newFileName);
    fs.writeFileSync(newAbsPath, outBuf);

    const nextCover = typeof b.cover_data === 'string' && b.cover_data.length > 0 && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : existing.cover_data;

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（擦除版）`;
      const info = db.prepare(`
        INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        totalPages,
        outBuf.length,
        newFileName,
        nextCover,
        existing.source_summary,
        existing.source_items,
        existing.export_opts,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(info.lastInsertRowid);
      saveVisionDraftMerge('generated', info.lastInsertRowid, b.markdownByPage || {}, b.assetsByPage || {});
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        item: {
          ...created,
          source_items: safeParse(created.source_items, []),
          export_opts: safeParse(created.export_opts, {})
        },
        mode: 'copy',
        editedPages: pageEntries.length,
        totalOpsApplied
      });
    }

    db.prepare(`
      UPDATE eb_generated
      SET file_path = ?, file_size = ?, cover_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, outBuf.length, nextCover, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    triggerAutoPushIfEnabled();
    return res.json({
      item: {
        ...updated,
        source_items: safeParse(updated.source_items, []),
        export_opts: safeParse(updated.export_opts, {})
      },
      mode: 'overwrite',
      editedPages: pageEntries.length,
      totalOpsApplied
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '保存 PDF 擦除效果失败' });
  }
});

// 新书库 PDF 删除指定页码（与原书编辑删页功能一致：支持覆盖原 PDF 或另存副本，无损重打包并同步更新封面）
router.post('/generated/:id/delete-pages', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: 'PDF 记录不存在' });
    }
    const oldAbsPath = path.join(GENERATED_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
    }

    const b = req.body || {};
    const rawDel = Array.isArray(b.deletePages) ? b.deletePages : [];
    const delSet = new Set(rawDel.map(n => Math.floor(Number(n))).filter(n => Number.isFinite(n) && n >= 1));
    if (delSet.size === 0) {
      return res.status(400).json({ error: '请至少选择 1 个要删除的页码' });
    }

    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const totalPages = srcDoc.getPageCount();

    const keepIndices = [];
    let actualDeleted = 0;
    for (let i = 0; i < totalPages; i++) {
      if (delSet.has(i + 1)) {
        actualDeleted++;
      } else {
        keepIndices.push(i);
      }
    }

    if (actualDeleted === 0) {
      return res.status(400).json({ error: '所选页码超出该 PDF 总页数范围' });
    }
    if (keepIndices.length === 0) {
      return res.status(400).json({ error: '不能删除全部页面，请至少保留 1 页' });
    }

    const outPdf = await PDFDocument.create();
    const copied = await outPdf.copyPages(srcDoc, keepIndices);
    copied.forEach(p => outPdf.addPage(p));
    const outBuf = Buffer.from(await outPdf.save({ useObjectStreams: false }));

    const newFileName = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(GENERATED_DIR, newFileName);
    fs.writeFileSync(newAbsPath, outBuf);

    const nextCover = typeof b.cover_data === 'string' && b.cover_data.length > 0 && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : existing.cover_data;

    // 若 source_items 与原页数一一对应，则同步删去对应项，便于后续载入工作台再编辑
    const oldSourceItems = safeParse(existing.source_items, []);
    let nextSourceItemsStr = existing.source_items;
    let nextSourceSummary = existing.source_summary;
    if (Array.isArray(oldSourceItems) && oldSourceItems.length === totalPages) {
      const keptItems = keepIndices.map(idx => oldSourceItems[idx]).filter(Boolean);
      nextSourceItemsStr = JSON.stringify(keptItems);
      nextSourceSummary = summarizeSourceItems(keptItems);
    }

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（删页精简版）`;
      const info = db.prepare(`
        INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        keepIndices.length,
        outBuf.length,
        newFileName,
        nextCover,
        nextSourceSummary,
        nextSourceItemsStr,
        existing.export_opts,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(info.lastInsertRowid);
      saveVisionDraftMerge('generated', info.lastInsertRowid, b.markdownByPage || {}, b.assetsByPage || {});
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        item: {
          ...created,
          source_items: safeParse(created.source_items, []),
          export_opts: safeParse(created.export_opts, {})
        },
        mode: 'copy',
        deletedCount: actualDeleted,
        keptCount: keepIndices.length
      });
    }

    db.prepare(`
      UPDATE eb_generated
      SET file_path = ?, page_count = ?, file_size = ?, cover_data = ?, source_summary = ?, source_items = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, keepIndices.length, outBuf.length, nextCover, nextSourceSummary, nextSourceItemsStr, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    shiftVisionDraftAfterDelete('generated', id, delSet);
    triggerAutoPushIfEnabled();
    return res.json({
      item: {
        ...updated,
        source_items: safeParse(updated.source_items, []),
        export_opts: safeParse(updated.export_opts, {})
      },
      mode: 'overwrite',
      deletedCount: actualDeleted,
      keptCount: keepIndices.length
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '删除页面失败' });
  }
});

// ==================== 2.5 PDF 清晰度增强：离线 OCR 识别 + 矢量文字重绘 ====================
router.get('/ocr/fonts', (req, res) => {
  try {
    const fonts = getAvailableFonts().map(f => ({ id: f.id, label: f.label }));
    res.json({ fonts });
  } catch (err) {
    res.status(500).json({ error: err.message || '获取字体列表失败' });
  }
});

router.post('/ocr', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.imageDataUrl) {
      return res.status(400).json({ error: '缺少待识别的页面图像数据' });
    }
    const result = await recognizeImageDataUrl(b.imageDataUrl, {
      region: b.region || null,
      lang: b.lang || 'zh-Hans-CN',
      splitGapRatio: b.splitGapRatio
    });
    if (b.useVisionLlm && Array.isArray(result.blocks) && result.blocks.length > 0) {
      const refined = await visionRefineOcrBlocks(b.imageDataUrl, result.blocks, b.visionConfig || null);
      return res.json({
        ...result,
        engine: `vision-llm (${refined.model})`,
        blocks: refined.blocks,
        correctedCount: refined.correctedCount,
        removedCount: refined.removedCount
      });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || '文字识别失败' });
  }
});

// ==================== 2.6 大模型视觉识图配置、图片转文字与纯矢量 PDF 重排 ====================
router.get('/vision/config', (req, res) => {
  res.json({ config: getPublicVisionConfig() });
});

router.put('/vision/config', (req, res) => {
  try {
    saveVisionConfig(req.body || {});
    res.json({ config: getPublicVisionConfig() });
  } catch (err) {
    res.status(500).json({ error: err.message || '保存大模型配置失败' });
  }
});

router.post('/vision/test', async (req, res) => {
  try {
    const result = await testVisionConnection(req.body || null);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || '大模型连接测试失败' });
  }
});

router.post('/vision/transcribe', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.imageDataUrl) {
      return res.status(400).json({ error: '缺少待识别的页面图像数据' });
    }
    const result = await visionTranscribePageToMarkdown(b.imageDataUrl, b.visionConfig || null);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || '大模型识图转文字失败' });
  }
});

// 新书库 PDF：大模型转文字/表格 -> 纯矢量高清 PDF 重排保存
router.post('/generated/:id/rebuild-vector', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: 'PDF 记录不存在' });
    }
    const oldAbsPath = path.join(GENERATED_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    // 首次覆盖前自动保留一份原始底稿备份，方便后续随时切回原稿框选截取流程图/配图
    if (saveMode === 'overwrite') {
      const origBackupPath = path.join(GENERATED_DIR, `orig-${id}.pdf`);
      if (!fs.existsSync(origBackupPath)) {
        try { fs.copyFileSync(oldAbsPath, origBackupPath); } catch (_) {}
      }
    }
    const applied = await renderMarkdownPagesToVectorPdf(srcBytes, b.markdownByPage || {}, {
      fontId: b.fontId || '',
      baseFontSize: b.baseFontSize || 10.8,
      assetsByPage: b.assetsByPage || {}
    });

    if (applied.editedPages === 0) {
      return res.status(400).json({ error: '没有任何可重排的页面文字内容' });
    }

    const newFileName = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(GENERATED_DIR, newFileName);
    fs.writeFileSync(newAbsPath, applied.pdfBytes);

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（大模型纯矢量重排版）`;
      const info = db.prepare(`
        INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        applied.totalPages,
        applied.pdfBytes.length,
        newFileName,
        existing.cover_data,
        existing.source_summary,
        existing.source_items,
        existing.export_opts,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(info.lastInsertRowid);
      saveVisionDraftMerge('generated', info.lastInsertRowid, b.markdownByPage || {}, b.assetsByPage || {});
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        item: {
          ...created,
          source_items: safeParse(created.source_items, []),
          export_opts: safeParse(created.export_opts, {})
        },
        mode: 'copy',
        editedPages: applied.editedPages,
        totalPages: applied.totalPages
      });
    }

    db.prepare(`
      UPDATE eb_generated
      SET file_path = ?, page_count = ?, file_size = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, applied.totalPages, applied.pdfBytes.length, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    saveVisionDraftMerge('generated', id, b.markdownByPage || {}, b.assetsByPage || {});
    triggerAutoPushIfEnabled();
    return res.json({
      item: {
        ...updated,
        source_items: safeParse(updated.source_items, []),
        export_opts: safeParse(updated.export_opts, {})
      },
      mode: 'overwrite',
      editedPages: applied.editedPages,
      totalPages: applied.totalPages
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '纯矢量 PDF 重排保存失败' });
  }
});

// 原课本 PDF：大模型转文字/表格 -> 纯矢量高清 PDF 重排保存
router.post('/books/:id/rebuild-vector', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: '电子课本不存在' });
    }
    const oldAbsPath = path.join(BOOKS_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的电子课本 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    // 首次覆盖前自动保留一份原始底稿备份，方便后续随时切回原稿框选截取配图
    if (saveMode === 'overwrite') {
      const origBackupPath = path.join(BOOKS_DIR, `orig-${id}.pdf`);
      if (!fs.existsSync(origBackupPath)) {
        try { fs.copyFileSync(oldAbsPath, origBackupPath); } catch (_) {}
      }
    }
    const applied = await renderMarkdownPagesToVectorPdf(srcBytes, b.markdownByPage || {}, {
      fontId: b.fontId || '',
      baseFontSize: b.baseFontSize || 10.8,
      assetsByPage: b.assetsByPage || {}
    });

    if (applied.editedPages === 0) {
      return res.status(400).json({ error: '没有任何可重排的页面文字内容' });
    }

    const newFileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(BOOKS_DIR, newFileName);
    fs.writeFileSync(newAbsPath, applied.pdfBytes);

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（大模型纯矢量重排版）`;
      const info = db.prepare(`
        INSERT INTO eb_books (title, subject, grade, publisher, year, page_count, file_size, source_name, file_path, cover_data, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        existing.publisher,
        existing.year,
        applied.totalPages,
        applied.pdfBytes.length,
        existing.source_name,
        newFileName,
        existing.cover_data,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(info.lastInsertRowid);
      saveVisionDraftMerge('book', info.lastInsertRowid, b.markdownByPage || {}, b.assetsByPage || {});
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        book: created,
        mode: 'copy',
        editedPages: applied.editedPages,
        totalPages: applied.totalPages
      });
    }

    db.prepare(`
      UPDATE eb_books
      SET file_path = ?, page_count = ?, file_size = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, applied.totalPages, applied.pdfBytes.length, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    saveVisionDraftMerge('book', id, b.markdownByPage || {}, b.assetsByPage || {});
    triggerAutoPushIfEnabled();
    return res.json({
      book: updated,
      mode: 'overwrite',
      editedPages: applied.editedPages,
      totalPages: applied.totalPages
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '纯矢量 PDF 重排保存失败' });
  }
});

function getVisionDraft(kind, id) {
  const key = `vision_draft:${kind}:${id}`;
  const row = db.prepare('SELECT value FROM eb_settings WHERE key = ?').get(key);
  const parsed = row ? safeParse(row.value, {}) : {};
  return {
    markdownByPage: (parsed.markdownByPage && typeof parsed.markdownByPage === 'object') ? parsed.markdownByPage : {},
    assetsByPage: (parsed.assetsByPage && typeof parsed.assetsByPage === 'object') ? parsed.assetsByPage : {}
  };
}

function saveVisionDraftMerge(kind, id, mdPatch = {}, assetsPatch = {}) {
  try {
    const cur = getVisionDraft(kind, id);
    for (const [k, v] of Object.entries(mdPatch || {})) {
      if (typeof v === 'string' && v.trim()) cur.markdownByPage[String(k)] = v;
    }
    for (const [k, v] of Object.entries(assetsPatch || {})) {
      if (v && typeof v === 'object') cur.assetsByPage[String(k)] = v;
    }
    const key = `vision_draft:${kind}:${id}`;
    db.prepare(`
      INSERT INTO eb_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, JSON.stringify(cur));
  } catch (_) {}
}

function shiftVisionDraftAfterDelete(kind, id, delSet) {
  try {
    const cur = getVisionDraft(kind, id);
    const shiftObj = (obj) => {
      const next = {};
      for (const [k, v] of Object.entries(obj || {})) {
        const p = Math.floor(Number(k));
        if (!Number.isFinite(p) || p < 1 || delSet.has(p)) continue;
        let removedBefore = 0;
        for (const d of delSet) {
          if (d < p) removedBefore++;
        }
        next[String(p - removedBefore)] = v;
      }
      return next;
    };
    const nextDraft = {
      markdownByPage: shiftObj(cur.markdownByPage),
      assetsByPage: shiftObj(cur.assetsByPage)
    };
    const key = `vision_draft:${kind}:${id}`;
    db.prepare(`
      INSERT INTO eb_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, JSON.stringify(nextDraft));
  } catch (_) {}
}

// 获取新书库 PDF 保留的原稿底页（用于大模型识图与框选截取配图；若早期已被覆盖且保留了 source_items，则自动从原课本还原原稿缓存）
router.get('/generated/:id/original-file', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'PDF 记录不存在' });

    const origBackupPath = path.join(GENERATED_DIR, `orig-${id}.pdf`);
    if (fs.existsSync(origBackupPath)) {
      return sendPdfAttachment(res, origBackupPath, `${existing.title}_原稿`, true);
    }

    const srcItems = safeParse(existing.source_items, []);
    if (Array.isArray(srcItems) && srcItems.length > 0) {
      const exportOpts = safeParse(existing.export_opts, {});
      const pdfBuf = await buildPdfFromItems(srcItems, { ...exportOpts, title: existing.title });
      fs.writeFileSync(origBackupPath, pdfBuf);
      return sendPdfAttachment(res, origBackupPath, `${existing.title}_原稿`, true);
    }

    return res.status(404).json({ error: '暂无单独保存的原稿备份' });
  } catch (err) {
    res.status(500).json({ error: err.message || '读取原稿失败' });
  }
});

// 获取原课本 PDF 保留的原稿底页
router.get('/books/:id/original-file', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '电子课本不存在' });
  const origBackupPath = path.join(BOOKS_DIR, `orig-${id}.pdf`);
  if (!fs.existsSync(origBackupPath)) {
    return res.status(404).json({ error: '暂无单独保存的原稿备份' });
  }
  return sendPdfAttachment(res, origBackupPath, `${existing.title}_原稿`, true);
});

function replaceVisionDraftRange(kind, id, startPage, endPage, rangePages = [], baseDraft = null) {
  try {
    const cur = baseDraft || getVisionDraft(kind, id);
    const oldCount = endPage - startPage + 1;
    const newCount = rangePages.length;
    const delta = newCount - oldCount;

    const rebuildObj = (obj) => {
      const next = {};
      for (const [k, v] of Object.entries(obj || {})) {
        const p = Math.floor(Number(k));
        if (!Number.isFinite(p) || p < 1) continue;
        if (p < startPage) {
          next[String(p)] = v;
        } else if (p > endPage) {
          next[String(p + delta)] = v;
        }
      }
      return next;
    };

    const nextMd = rebuildObj(cur.markdownByPage);
    const nextAssets = rebuildObj(cur.assetsByPage);
    for (const rp of rangePages) {
      if (rp.markdown && rp.markdown.trim()) {
        nextMd[String(rp.pageNum)] = rp.markdown;
      }
      if (rp.assets && Object.keys(rp.assets).length > 0) {
        nextAssets[String(rp.pageNum)] = rp.assets;
      }
    }

    const nextDraft = { markdownByPage: nextMd, assetsByPage: nextAssets };
    const key = `vision_draft:${kind}:${id}`;
    db.prepare(`
      INSERT INTO eb_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, JSON.stringify(nextDraft));
    return nextDraft;
  } catch (_) {
    return getVisionDraft(kind, id);
  }
}

// 新书库 PDF：页面智能整理（将后页内容前移消除空行，尽量让同一道题与代码完整在同一页内）
router.post('/generated/:id/reflow-pages', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: 'PDF 记录不存在' });
    }
    const oldAbsPath = path.join(GENERATED_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    if (saveMode === 'overwrite') {
      const origBackupPath = path.join(GENERATED_DIR, `orig-${id}.pdf`);
      if (!fs.existsSync(origBackupPath)) {
        try { fs.copyFileSync(oldAbsPath, origBackupPath); } catch (_) {}
      }
    }

    const result = await reflowMarkdownPagesToVectorPdf(srcBytes, {
      startPage: b.startPage,
      endPage: b.endPage,
      markdownByPage: b.markdownByPage || {},
      assetsByPage: b.assetsByPage || {},
      fontId: b.fontId || '',
      baseFontSize: b.baseFontSize || 13.5,
      keepQuestionTogether: b.keepQuestionTogether !== false,
      mergeSplitCode: b.mergeSplitCode !== false,
      keepFigureHints: b.keepFigureHints !== false,
      maxImageWidthPct: b.maxImageWidthPct || 0
    });

    const newFileName = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(GENERATED_DIR, newFileName);
    fs.writeFileSync(newAbsPath, result.pdfBytes);

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（页面整理版）`;
      const info = db.prepare(`
        INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        result.totalPages,
        result.pdfBytes.length,
        newFileName,
        existing.cover_data,
        existing.source_summary,
        existing.source_items,
        existing.export_opts,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(info.lastInsertRowid);
      const baseDraft = getVisionDraft('generated', id);
      const nextDraft = replaceVisionDraftRange('generated', info.lastInsertRowid, result.startPage, result.endPage, result.rangePages, baseDraft);
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        item: {
          ...created,
          source_items: safeParse(created.source_items, []),
          export_opts: safeParse(created.export_opts, {})
        },
        mode: 'copy',
        startPage: result.startPage,
        endPage: result.endPage,
        oldRangeCount: result.oldRangeCount,
        newRangeCount: result.newRangeCount,
        totalPages: result.totalPages,
        pendingFigures: result.pendingFigures || [],
        draft: nextDraft
      });
    }

    db.prepare(`
      UPDATE eb_generated
      SET file_path = ?, page_count = ?, file_size = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, result.totalPages, result.pdfBytes.length, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    const nextDraft = replaceVisionDraftRange('generated', id, result.startPage, result.endPage, result.rangePages);
    triggerAutoPushIfEnabled();
    return res.json({
      item: {
        ...updated,
        source_items: safeParse(updated.source_items, []),
        export_opts: safeParse(updated.export_opts, {})
      },
      mode: 'overwrite',
      startPage: result.startPage,
      endPage: result.endPage,
      oldRangeCount: result.oldRangeCount,
      newRangeCount: result.newRangeCount,
      totalPages: result.totalPages,
      pendingFigures: result.pendingFigures || [],
      draft: nextDraft
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '页面整理失败' });
  }
});

// 原课本 PDF：页面智能整理
router.post('/books/:id/reflow-pages', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: '电子课本不存在' });
    }
    const oldAbsPath = path.join(BOOKS_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    if (saveMode === 'overwrite') {
      const origBackupPath = path.join(BOOKS_DIR, `orig-${id}.pdf`);
      if (!fs.existsSync(origBackupPath)) {
        try { fs.copyFileSync(oldAbsPath, origBackupPath); } catch (_) {}
      }
    }

    const result = await reflowMarkdownPagesToVectorPdf(srcBytes, {
      startPage: b.startPage,
      endPage: b.endPage,
      markdownByPage: b.markdownByPage || {},
      assetsByPage: b.assetsByPage || {},
      fontId: b.fontId || '',
      baseFontSize: b.baseFontSize || 13.5,
      keepQuestionTogether: b.keepQuestionTogether !== false,
      mergeSplitCode: b.mergeSplitCode !== false,
      keepFigureHints: b.keepFigureHints !== false,
      maxImageWidthPct: b.maxImageWidthPct || 0
    });

    const newFileName = `book-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(BOOKS_DIR, newFileName);
    fs.writeFileSync(newAbsPath, result.pdfBytes);

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（页面整理版）`;
      const info = db.prepare(`
        INSERT INTO eb_books (title, subject, grade, page_count, file_size, file_path, cover_data, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        result.totalPages,
        result.pdfBytes.length,
        newFileName,
        existing.cover_data,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(info.lastInsertRowid);
      const baseDraft = getVisionDraft('book', id);
      const nextDraft = replaceVisionDraftRange('book', info.lastInsertRowid, result.startPage, result.endPage, result.rangePages, baseDraft);
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        book: created,
        mode: 'copy',
        startPage: result.startPage,
        endPage: result.endPage,
        oldRangeCount: result.oldRangeCount,
        newRangeCount: result.newRangeCount,
        totalPages: result.totalPages,
        pendingFigures: result.pendingFigures || [],
        draft: nextDraft
      });
    }

    db.prepare(`
      UPDATE eb_books
      SET file_path = ?, page_count = ?, file_size = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, result.totalPages, result.pdfBytes.length, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    const nextDraft = replaceVisionDraftRange('book', id, result.startPage, result.endPage, result.rangePages);
    triggerAutoPushIfEnabled();
    return res.json({
      book: updated,
      mode: 'overwrite',
      startPage: result.startPage,
      endPage: result.endPage,
      oldRangeCount: result.oldRangeCount,
      newRangeCount: result.newRangeCount,
      totalPages: result.totalPages,
      pendingFigures: result.pendingFigures || [],
      draft: nextDraft
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '页面整理失败' });
  }
});

// 读取已保存的大模型转写草稿（文字与配图），方便二次编辑
router.get('/generated/:id/vision-draft', (req, res) => {
  res.json(getVisionDraft('generated', Number(req.params.id)));
});

router.get('/books/:id/vision-draft', (req, res) => {
  res.json(getVisionDraft('book', Number(req.params.id)));
});

// 新书库 PDF 写入高清矢量文字（OCR 重绘后写回原 PDF 或另存副本）
router.post('/generated/:id/enhance-text', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: 'PDF 记录不存在' });
    }
    const oldAbsPath = path.join(GENERATED_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    const applied = await applyVectorTextToPdf(srcBytes, {
      pages: b.pages || {},
      fontId: b.fontId || '',
      globalFontScale: b.globalFontScale || 1.0,
      bgImagesByPage: b.bgImagesByPage || {}
    });

    if (applied.editedPages === 0) {
      return res.status(400).json({ error: '没有任何矢量文字或清晰度增强内容可保存' });
    }

    const newFileName = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(GENERATED_DIR, newFileName);
    fs.writeFileSync(newAbsPath, applied.pdfBytes);

    const nextCover = typeof b.cover_data === 'string' && b.cover_data.length > 0 && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : existing.cover_data;

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（矢量高清版）`;
      const info = db.prepare(`
        INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        applied.totalPages,
        applied.pdfBytes.length,
        newFileName,
        nextCover,
        existing.source_summary,
        existing.source_items,
        existing.export_opts,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(info.lastInsertRowid);
      saveVisionDraftMerge('generated', info.lastInsertRowid, b.markdownByPage || {}, b.assetsByPage || {});
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        item: {
          ...created,
          source_items: safeParse(created.source_items, []),
          export_opts: safeParse(created.export_opts, {})
        },
        mode: 'copy',
        editedPages: applied.editedPages,
        totalBlocksApplied: applied.totalBlocksApplied
      });
    }

    db.prepare(`
      UPDATE eb_generated
      SET file_path = ?, file_size = ?, cover_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, applied.pdfBytes.length, nextCover, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    triggerAutoPushIfEnabled();
    return res.json({
      item: {
        ...updated,
        source_items: safeParse(updated.source_items, []),
        export_opts: safeParse(updated.export_opts, {})
      },
      mode: 'overwrite',
      editedPages: applied.editedPages,
      totalBlocksApplied: applied.totalBlocksApplied
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '写入矢量文字失败' });
  }
});

// 原课本 PDF 写入高清矢量文字（支持覆盖原课本或另存副本）
router.post('/books/:id/enhance-text', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: '电子课本不存在' });
    }
    const oldAbsPath = path.join(BOOKS_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的电子课本 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    const applied = await applyVectorTextToPdf(srcBytes, {
      pages: b.pages || {},
      fontId: b.fontId || '',
      globalFontScale: b.globalFontScale || 1.0,
      bgImagesByPage: b.bgImagesByPage || {}
    });

    if (applied.editedPages === 0) {
      return res.status(400).json({ error: '没有任何矢量文字或清晰度增强内容可保存' });
    }

    const newFileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(BOOKS_DIR, newFileName);
    fs.writeFileSync(newAbsPath, applied.pdfBytes);

    const nextCover = typeof b.cover_data === 'string' && b.cover_data.length > 0 && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : existing.cover_data;

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（矢量高清版）`;
      const info = db.prepare(`
        INSERT INTO eb_books (title, subject, grade, publisher, year, page_count, file_size, source_name, file_path, cover_data, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        existing.publisher,
        existing.year,
        applied.totalPages,
        applied.pdfBytes.length,
        existing.source_name,
        newFileName,
        nextCover,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(info.lastInsertRowid);
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        book: created,
        mode: 'copy',
        editedPages: applied.editedPages,
        totalBlocksApplied: applied.totalBlocksApplied
      });
    }

    db.prepare(`
      UPDATE eb_books
      SET file_path = ?, file_size = ?, cover_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, applied.pdfBytes.length, nextCover, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    triggerAutoPushIfEnabled();
    return res.json({
      book: updated,
      mode: 'overwrite',
      editedPages: applied.editedPages,
      totalBlocksApplied: applied.totalBlocksApplied
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '写入矢量文字失败' });
  }
});

// 新书库 PDF 直接高清增强（去底灰/锐化/文字笔画加黑，零错字，不留旧模糊图）
router.post('/generated/:id/enhance-clarity', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: 'PDF 记录不存在' });
    }
    const oldAbsPath = path.join(GENERATED_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    const applied = await replacePagesWithEnhancedImages(srcBytes, b.imagesByPage || {});

    if (applied.editedPages === 0) {
      return res.status(400).json({ error: '没有收到任何增强后的页面数据' });
    }

    const newFileName = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(GENERATED_DIR, newFileName);
    fs.writeFileSync(newAbsPath, applied.pdfBytes);

    const nextCover = typeof b.cover_data === 'string' && b.cover_data.length > 0 && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : existing.cover_data;

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（高清增强版）`;
      const info = db.prepare(`
        INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        applied.totalPages,
        applied.pdfBytes.length,
        newFileName,
        nextCover,
        existing.source_summary,
        existing.source_items,
        existing.export_opts,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(info.lastInsertRowid);
      saveVisionDraftMerge('generated', info.lastInsertRowid, b.markdownByPage || {}, b.assetsByPage || {});
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        item: {
          ...created,
          source_items: safeParse(created.source_items, []),
          export_opts: safeParse(created.export_opts, {})
        },
        mode: 'copy',
        editedPages: applied.editedPages
      });
    }

    db.prepare(`
      UPDATE eb_generated
      SET file_path = ?, file_size = ?, cover_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, applied.pdfBytes.length, nextCover, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_generated WHERE id = ?').get(id);
    triggerAutoPushIfEnabled();
    return res.json({
      item: {
        ...updated,
        source_items: safeParse(updated.source_items, []),
        export_opts: safeParse(updated.export_opts, {})
      },
      mode: 'overwrite',
      editedPages: applied.editedPages
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '保存高清增强 PDF 失败' });
  }
});

// 原课本 PDF 直接高清增强
router.post('/books/:id/enhance-clarity', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    if (!existing || !existing.file_path) {
      return res.status(404).json({ error: '电子课本不存在' });
    }
    const oldAbsPath = path.join(BOOKS_DIR, existing.file_path);
    if (!fs.existsSync(oldAbsPath)) {
      return res.status(404).json({ error: '磁盘上的电子课本 PDF 文件不存在' });
    }

    const b = req.body || {};
    const saveMode = b.saveMode === 'copy' ? 'copy' : 'overwrite';
    const srcBytes = fs.readFileSync(oldAbsPath);
    const applied = await replacePagesWithEnhancedImages(srcBytes, b.imagesByPage || {});

    if (applied.editedPages === 0) {
      return res.status(400).json({ error: '没有收到任何增强后的页面数据' });
    }

    const newFileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`;
    const newAbsPath = path.join(BOOKS_DIR, newFileName);
    fs.writeFileSync(newAbsPath, applied.pdfBytes);

    const nextCover = typeof b.cover_data === 'string' && b.cover_data.length > 0 && b.cover_data.length < 2 * 1024 * 1024
      ? b.cover_data
      : existing.cover_data;

    if (saveMode === 'copy') {
      const nextTitle = (typeof b.newTitle === 'string' && b.newTitle.trim())
        ? b.newTitle.trim()
        : `${existing.title}（高清增强版）`;
      const info = db.prepare(`
        INSERT INTO eb_books (title, subject, grade, publisher, year, page_count, file_size, source_name, file_path, cover_data, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nextTitle,
        existing.subject,
        existing.grade,
        existing.publisher,
        existing.year,
        applied.totalPages,
        applied.pdfBytes.length,
        existing.source_name,
        newFileName,
        nextCover,
        existing.notes
      );
      const created = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(info.lastInsertRowid);
      triggerAutoPushIfEnabled();
      return res.status(201).json({
        book: created,
        mode: 'copy',
        editedPages: applied.editedPages
      });
    }

    db.prepare(`
      UPDATE eb_books
      SET file_path = ?, file_size = ?, cover_data = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newFileName, applied.pdfBytes.length, nextCover, id);

    try {
      if (fs.existsSync(oldAbsPath)) fs.unlinkSync(oldAbsPath);
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM eb_books WHERE id = ?').get(id);
    triggerAutoPushIfEnabled();
    return res.json({
      book: updated,
      mode: 'overwrite',
      editedPages: applied.editedPages
    });
  } catch (err) {
    res.status(500).json({ error: err.message || '保存高清增强 PDF 失败' });
  }
});

// ==================== 3. 合成队列持久化（刷新不丢失） ====================
router.get('/queue', (req, res) => {
  const row = db.prepare('SELECT value FROM eb_settings WHERE key = ?').get('queue');
  const data = row ? safeParse(row.value, {}) : {};
  res.json({
    items: Array.isArray(data.items) ? data.items : [],
    exportOpts: data.exportOpts && typeof data.exportOpts === 'object' ? data.exportOpts : {},
    activePresetId: data.activePresetId || null
  });
});

router.put('/queue', (req, res) => {
  const b = req.body || {};
  const payload = {
    items: Array.isArray(b.items) ? b.items : [],
    exportOpts: b.exportOpts && typeof b.exportOpts === 'object' ? b.exportOpts : {},
    activePresetId: b.activePresetId ? Number(b.activePresetId) : null
  };
  db.prepare(`
    INSERT INTO eb_settings (key, value) VALUES ('queue', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(payload));
  res.json({ saved: true });
});

// ==================== 4. 已保存合成方案（类似题库题单） ====================
router.get('/presets', (req, res) => {
  const presets = db.prepare('SELECT * FROM eb_presets ORDER BY updated_at DESC, id DESC').all().map(p => {
    const items = safeParse(p.items, []);
    return {
      ...p,
      items,
      pageCount: items.length,
      export_opts: safeParse(p.export_opts, {})
    };
  });
  res.json({ presets });
});

router.post('/presets', (req, res) => {
  const b = req.body || {};
  const name = (b.name || '').trim();
  if (!name) return res.status(400).json({ error: '方案名称不能为空' });
  const items = Array.isArray(b.items) ? b.items : [];
  const exportOpts = b.export_opts && typeof b.export_opts === 'object' ? b.export_opts : {};

  const info = db.prepare(`
    INSERT INTO eb_presets (name, items, export_opts) VALUES (?, ?, ?)
  `).run(name, JSON.stringify(items), JSON.stringify(exportOpts));

  const row = db.prepare('SELECT * FROM eb_presets WHERE id = ?').get(info.lastInsertRowid);
  const parsedItems = safeParse(row.items, []);
  res.status(201).json({
    preset: {
      ...row,
      items: parsedItems,
      pageCount: parsedItems.length,
      export_opts: safeParse(row.export_opts, {})
    }
  });
});

router.patch('/presets/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM eb_presets WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: '方案不存在' });
  const b = req.body || {};
  const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : existing.name;
  const items = Array.isArray(b.items) ? JSON.stringify(b.items) : existing.items;
  const exportOpts = b.export_opts && typeof b.export_opts === 'object' ? JSON.stringify(b.export_opts) : existing.export_opts;

  db.prepare(`
    UPDATE eb_presets SET name = ?, items = ?, export_opts = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(name, items, exportOpts, id);

  const row = db.prepare('SELECT * FROM eb_presets WHERE id = ?').get(id);
  const parsedItems = safeParse(row.items, []);
  res.json({
    preset: {
      ...row,
      items: parsedItems,
      pageCount: parsedItems.length,
      export_opts: safeParse(row.export_opts, {})
    }
  });
});

router.delete('/presets/:id', (req, res) => {
  db.prepare('DELETE FROM eb_presets WHERE id = ?').run(Number(req.params.id));
  res.json({ deleted: true });
});

// ==================== 5. 概览统计 ====================
router.get('/stats', (req, res) => {
  const booksCount = db.prepare('SELECT COUNT(*) AS c FROM eb_books').get().c;
  const totalBookPages = db.prepare('SELECT COALESCE(SUM(page_count), 0) AS s FROM eb_books').get().s;
  const generatedCount = db.prepare('SELECT COUNT(*) AS c FROM eb_generated').get().c;
  const totalGeneratedPages = db.prepare('SELECT COALESCE(SUM(page_count), 0) AS s FROM eb_generated').get().s;
  const presetsCount = db.prepare('SELECT COUNT(*) AS c FROM eb_presets').get().c;
  res.json({
    booksCount,
    totalBookPages,
    generatedCount,
    totalGeneratedPages,
    presetsCount
  });
});

// ==================== 6. 百度网盘跨电脑同步 ====================
router.get('/sync/config', (req, res) => {
  res.json({
    config: getPublicSyncConfig(),
    detectedDirs: detectLocalBaiduDirs()
  });
});

router.put('/sync/config', (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.mode === 'local' || b.mode === 'openapi') patch.mode = b.mode;
  if (typeof b.localDir === 'string') patch.localDir = b.localDir.trim();
  if (typeof b.includeGenerated === 'boolean') patch.includeGenerated = b.includeGenerated;
  if (typeof b.includeBooks === 'boolean') patch.includeBooks = b.includeBooks;
  if (typeof b.autoPushOnChange === 'boolean') patch.autoPushOnChange = b.autoPushOnChange;
  if (typeof b.autoPullOnStartup === 'boolean') patch.autoPullOnStartup = b.autoPullOnStartup;
  if (typeof b.appKey === 'string') patch.appKey = b.appKey.trim();
  if (typeof b.secretKey === 'string' && b.secretKey.trim() && !/^\*+$/.test(b.secretKey.trim())) {
    patch.secretKey = b.secretKey.trim();
  }
  if (typeof b.accessToken === 'string' && b.accessToken.trim() && !b.accessToken.includes('...')) {
    patch.accessToken = b.accessToken.trim();
  }
  if (typeof b.remoteDir === 'string' && b.remoteDir.trim()) {
    patch.remoteDir = b.remoteDir.trim();
  }
  saveSyncConfig(patch);
  res.json({ config: getPublicSyncConfig() });
});

router.post('/sync/oauth-url', (req, res) => {
  try {
    const appKey = (req.body && req.body.appKey) || getSyncConfig().appKey;
    const url = buildOAuthAuthorizeUrl(appKey);
    res.json({ url });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/sync/oauth-exchange', async (req, res) => {
  try {
    const b = req.body || {};
    const cur = getSyncConfig();
    const appKey = (b.appKey || cur.appKey || '').trim();
    const secretKey = (b.secretKey && !/^\*+$/.test(b.secretKey.trim()) ? b.secretKey : cur.secretKey || '').trim();
    const code = (b.code || '').trim();
    if (!appKey || !secretKey || !code) {
      return res.status(400).json({ error: '请填写完整的 AppKey、SecretKey 与授权码 code' });
    }
    const result = await exchangeOAuthCode(appKey, secretKey, code);
    res.json({ ok: true, ...result, config: getPublicSyncConfig() });
  } catch (err) {
    res.status(400).json({ error: err.message || '授权码换取失败' });
  }
});

router.post('/sync/test', async (req, res) => {
  try {
    const cfg = getSyncConfig();
    if (cfg.mode === 'openapi') {
      if (!cfg.accessToken) return res.status(400).json({ error: '请先填写或授权获取 Access Token' });
      const info = await openApiGetUserInfo(cfg.accessToken);
      return res.json({
        ok: true,
        mode: 'openapi',
        message: `已连接百度网盘账号：${info.baidu_name || info.netdisk_name || '已授权用户'}`
      });
    }
    if (!cfg.localDir) {
      return res.status(400).json({ error: '请先填写本机百度网盘同步空间目录路径' });
    }
    const abs = path.resolve(cfg.localDir);
    fs.mkdirSync(abs, { recursive: true });
    const hasSnap = fs.existsSync(path.join(abs, 'snapshot.json'));
    return res.json({
      ok: true,
      mode: 'local',
      hasSnapshot: hasSnap,
      message: hasSnap
        ? `目录可用，且已检测到云端数据快照 snapshot.json，可直接点击「从网盘拉取」`
        : `目录可用（${abs}），尚未推送过快照，可点击「推送到网盘」初始化同步`
    });
  } catch (err) {
    res.status(400).json({ error: err.message || '连接测试失败' });
  }
});

router.post('/sync/push', async (req, res) => {
  try {
    const result = await pushToBaidu();
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message || '推送到百度网盘失败' });
  }
});

router.post('/sync/pull', async (req, res) => {
  try {
    const result = await pullFromBaidu();
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message || '从百度网盘拉取失败' });
  }
});

module.exports = router;
