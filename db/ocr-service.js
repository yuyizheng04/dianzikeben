const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { PDFDocument, rgb, degrees } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');

const PS_SCRIPT_PATH = path.join(__dirname, 'ocr-winrt.ps1');

// 候选本地矢量中文字体（仅使用静态单字体 .ttf，避免 .ttc 与 Variable Font *-VF.ttf 在 fontkit 子集化时丢字）
const FONT_CANDIDATES = [
  { id: 'simfang', label: '仿宋（推荐·教材讲义清晰印刷）', paths: ['C:\\Windows\\Fonts\\simfang.ttf'] },
  { id: 'deng', label: '等线（推荐·Office 现代无衬线）', paths: ['C:\\Windows\\Fonts\\Deng.ttf'] },
  { id: 'simhei', label: '黑体（醒目清晰）', paths: ['C:\\Windows\\Fonts\\simhei.ttf'] },
  { id: 'simkai', label: '楷体（手写教学感）', paths: ['C:\\Windows\\Fonts\\simkai.ttf'] },
  { id: 'deng-bold', label: '等线粗体（加粗强调）', paths: ['C:\\Windows\\Fonts\\Dengb.ttf'] }
];

const fontBytesCache = new Map();

function getAvailableFonts() {
  const result = [];
  for (const cand of FONT_CANDIDATES) {
    const foundPath = cand.paths.find(p => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    });
    if (foundPath) {
      result.push({ id: cand.id, label: cand.label, filePath: foundPath });
    }
  }
  return result;
}

function getFontBytes(fontId) {
  const avail = getAvailableFonts();
  if (!avail.length) {
    throw new Error('未在本机检测到可用的中文 TrueType (.ttf) 字体，无法写入矢量中文文字');
  }
  const picked = avail.find(f => f.id === fontId) || avail[0];
  if (!fontBytesCache.has(picked.id)) {
    fontBytesCache.set(picked.id, fs.readFileSync(picked.filePath));
  }
  return { fontMeta: picked, bytes: fontBytesCache.get(picked.id) };
}

/** 清理 Windows OCR 在相邻中文字符之间自动插入的多余空格，保留英文单词空格 */
function normalizeOcrText(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // 相邻中文字符或全角标点之间去掉多余空格
  s = s.replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])\s+(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, '$1');
  // 中文与常见中文标点（含半角括号/逗号/句号紧贴中文）之间清理
  s = s.replace(/([\u4e00-\u9fff])\s+([，。、；：！？）》】])/g, '$1$2');
  s = s.replace(/([（《【])\s+([\u4e00-\u9fff])/g, '$1$2');
  // 连续多个空格收敛为一个
  s = s.replace(/\s{2,}/g, ' ').trim();
  return s;
}

/** 按水平间距拆分同一行中跨表格列的文字片段，避免遮挡表格竖线 */
function splitLineIntoSegments(line, splitGapRatio = 1.25) {
  const words = Array.isArray(line.words) ? line.words : [];
  if (words.length <= 1) {
    const txt = normalizeOcrText(line.text);
    if (!txt) return [];
    return [{
      text: txt,
      x: Number(line.x) || 0,
      y: Number(line.y) || 0,
      w: Math.max(1, Number(line.w) || 1),
      h: Math.max(1, Number(line.h) || 1)
    }];
  }

  // 按 x 坐标排序
  const sorted = [...words].sort((a, b) => (a.x || 0) - (b.x || 0));
  const avgH = sorted.reduce((acc, w) => acc + Math.max(4, Number(w.h) || 12), 0) / sorted.length;
  const gapThreshold = Math.max(avgH * splitGapRatio, 18);

  const groups = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = groups[groups.length - 1][groups[groups.length - 1].length - 1];
    const cur = sorted[i];
    const gap = (cur.x || 0) - ((prev.x || 0) + (prev.w || 0));
    if (gap > gapThreshold) {
      groups.push([cur]);
    } else {
      groups[groups.length - 1].push(cur);
    }
  }

  return groups.map(grp => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = 0;
    let maxY = 0;
    for (const w of grp) {
      minX = Math.min(minX, w.x || 0);
      minY = Math.min(minY, w.y || 0);
      maxX = Math.max(maxX, (w.x || 0) + (w.w || 0));
      maxY = Math.max(maxY, (w.y || 0) + (w.h || 0));
    }
    const joined = grp.map(w => w.text || '').join(' ');
    const text = normalizeOcrText(joined);
    return {
      text,
      x: minX,
      y: minY,
      w: Math.max(1, maxX - minX),
      h: Math.max(1, maxY - minY)
    };
  }).filter(seg => seg.text.length > 0);
}

/** 调用 Windows 内置离线神经 OCR（Windows.Media.Ocr.OcrEngine） */
function runWinRtOcr(imagePath, lang = 'zh-Hans-CN') {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      return reject(new Error('当前内置离线 OCR 依赖 Windows 系统 OCR 引擎（仅支持 Windows 10/11）'));
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS_SCRIPT_PATH, '-ImagePath', imagePath, '-Lang', lang],
      { maxBuffer: 20 * 1024 * 1024, timeout: 60000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || 'Windows OCR 执行失败').trim();
          return reject(new Error(msg));
        }
        try {
          const raw = String(stdout || '').trim();
          const jsonStart = raw.indexOf('{');
          const parsed = JSON.parse(jsonStart >= 0 ? raw.slice(jsonStart) : raw);
          resolve(parsed);
        } catch (parseErr) {
          reject(new Error(`解析 OCR 返回结果失败：${parseErr.message}`));
        }
      }
    );
  });
}

/**
 * 对 base64 图片执行 OCR，返回归一化（0..1 相对于整页）的文字块数组
 * opts.region 可选 { x, y, w, h }（若传入的是框选裁剪图，则自动映射回整页坐标系）
 */
async function recognizeImageDataUrl(imageDataUrl, opts = {}) {
  const str = String(imageDataUrl || '');
  const m = str.match(/^data:image\/(png|jpeg|jpg|webp|bmp);base64,(.+)$/i);
  if (!m) {
    throw new Error('无效的图像数据格式（需要 base64 DataURL）');
  }
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 100) {
    throw new Error('图像数据过小，无法进行文字识别');
  }

  const tmpPath = path.join(os.tmpdir(), `eb-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
  fs.writeFileSync(tmpPath, buf);

  try {
    const raw = await runWinRtOcr(tmpPath, opts.lang || 'zh-Hans-CN');
    const imgW = Math.max(1, Number(raw.width) || 1);
    const imgH = Math.max(1, Number(raw.height) || 1);
    const region = (opts.region && typeof opts.region === 'object')
      ? {
        x: Math.max(0, Math.min(1, Number(opts.region.x) || 0)),
        y: Math.max(0, Math.min(1, Number(opts.region.y) || 0)),
        w: Math.max(0.005, Math.min(1, Number(opts.region.w) || 1)),
        h: Math.max(0.005, Math.min(1, Number(opts.region.h) || 1))
      }
      : { x: 0, y: 0, w: 1, h: 1 };

    const splitGapRatio = Number(opts.splitGapRatio) > 0 ? Number(opts.splitGapRatio) : 1.25;
    const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
    const blocks = [];

    for (const line of rawLines) {
      const segs = splitLineIntoSegments(line, splitGapRatio);
      for (const seg of segs) {
        const nx = region.x + (seg.x / imgW) * region.w;
        const ny = region.y + (seg.y / imgH) * region.h;
        const nw = (seg.w / imgW) * region.w;
        const nh = (seg.h / imgH) * region.h;
        blocks.push({
          id: `tb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: seg.text,
          x: +Math.max(0, Math.min(0.995, nx)).toFixed(5),
          y: +Math.max(0, Math.min(0.995, ny)).toFixed(5),
          w: +Math.max(0.005, Math.min(1 - nx, nw)).toFixed(5),
          h: +Math.max(0.004, Math.min(1 - ny, nh)).toFixed(5),
          fontScale: 1.0,
          align: 'left',
          color: '#111111',
          bgColor: '#ffffff',
          bgEnabled: true,
          bold: false
        });
      }
    }

    // 按从上到下（同一行容差 0.012）、从左到右排序，便于校对
    blocks.sort((a, b) => {
      if (Math.abs(a.y - b.y) > 0.012) return a.y - b.y;
      return a.x - b.x;
    });

    return {
      engine: 'windows-ocr',
      language: raw.language || 'zh-Hans-CN',
      width: imgW,
      height: imgH,
      textAngle: raw.textAngle ?? 0,
      blocks
    };
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
  }
}

function parseHexToRgb(hex, fallback = [0.067, 0.067, 0.067]) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return rgb(
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255
    );
  }
  return rgb(fallback[0], fallback[1], fallback[2]);
}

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

function visualRectToPdfBox(box, rotAngle, rect) {
  const p1 = visualPointToPdf(box, rotAngle, rect.x, rect.y);
  const p2 = visualPointToPdf(box, rotAngle, rect.x + rect.w, rect.y + rect.h);
  return {
    left: Math.min(p1.x, p2.x),
    right: Math.max(p1.x, p2.x),
    bottom: Math.min(p1.y, p2.y),
    top: Math.max(p1.y, p2.y)
  };
}

/**
 * 将校对后的矢量文字块（及可选底图漂白层）无损写入 PDF
 * - 使用 @pdf-lib/fontkit 嵌入子集化中文 TrueType 矢量字体，文字可缩放、可选中、可复制
 * - 默认保留原 PDF 底层（不把整页转图片），仅在文字块位置覆盖底色并绘制清晰矢量字
 */
async function applyVectorTextToPdf(srcBytes, options = {}) {
  const pagesMap = (options.pages && typeof options.pages === 'object') ? options.pages : {};
  const defaultFontId = options.fontId || '';
  const globalFontScale = Math.max(0.5, Math.min(2.0, Number(options.globalFontScale) || 1.0));
  const bgImagesByPage = (options.bgImagesByPage && typeof options.bgImagesByPage === 'object')
    ? options.bgImagesByPage
    : {};

  const pdfDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  pdfDoc.registerFontkit(fontkit);

  const embeddedFonts = new Map();
  async function getEmbeddedFont(fontId) {
    const key = fontId || defaultFontId || '__default__';
    if (!embeddedFonts.has(key)) {
      const { bytes } = getFontBytes(fontId || defaultFontId);
      const font = await pdfDoc.embedFont(bytes, { subset: true });
      embeddedFonts.set(key, font);
    }
    return embeddedFonts.get(key);
  }

  const totalPages = pdfDoc.getPageCount();
  let totalBlocksApplied = 0;
  let editedPagesCount = 0;

  const pageNumbers = new Set([
    ...Object.keys(pagesMap).map(k => Math.floor(Number(k))),
    ...Object.keys(bgImagesByPage).map(k => Math.floor(Number(k)))
  ]);

  for (const pageNum of pageNumbers) {
    if (!Number.isFinite(pageNum) || pageNum < 1 || pageNum > totalPages) continue;
    const blocks = Array.isArray(pagesMap[String(pageNum)] || pagesMap[pageNum])
      ? (pagesMap[String(pageNum)] || pagesMap[pageNum])
      : [];
    const bgDataUrl = bgImagesByPage[String(pageNum)] || bgImagesByPage[pageNum] || '';
    const validBlocks = blocks.filter(b => b && typeof b === 'object' && String(b.text || '').trim().length > 0);
    if (validBlocks.length === 0 && !bgDataUrl) continue;

    const page = pdfDoc.getPage(pageNum - 1);
    const rawCrop = page.getCropBox();
    const rawMedia = page.getMediaBox();
    const box = (rawCrop && rawCrop.width > 0 && rawCrop.height > 0) ? rawCrop : rawMedia;
    const rot = ((page.getRotation().angle % 360) + 360) % 360;
    const visW = (rot === 90 || rot === 270) ? box.height : box.width;
    const visH = (rot === 90 || rot === 270) ? box.width : box.height;

    // 可选：用户勾选“同时漂白去灰底图”时，先绘制高清去灰底图，再在其上叠加纯矢量文字
    if (bgDataUrl && typeof bgDataUrl === 'string') {
      const m = bgDataUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i);
      if (m) {
        const imgBuf = Buffer.from(m[2], 'base64');
        const img = m[1].toLowerCase() === 'png'
          ? await pdfDoc.embedPng(imgBuf)
          : await pdfDoc.embedJpg(imgBuf);
        if (rot === 0) {
          page.drawImage(img, { x: box.x, y: box.y, width: box.width, height: box.height });
        } else if (rot === 90) {
          page.drawImage(img, { x: box.x + box.width, y: box.y, width: box.height, height: box.width, rotate: degrees(90) });
        } else if (rot === 180) {
          page.drawImage(img, { x: box.x + box.width, y: box.y + box.height, width: box.width, height: box.height, rotate: degrees(180) });
        } else if (rot === 270) {
          page.drawImage(img, { x: box.x, y: box.y + box.height, width: box.height, height: box.width, rotate: degrees(270) });
        }
      }
    }

    // 绘制每一个矢量文字块：先背景色遮盖模糊旧字，再绘制高清矢量字
    for (const blk of validBlocks) {
      const text = String(blk.text || '').replace(/\r\n/g, '\n').trim();
      if (!text) continue;

      const x = Math.max(0, Math.min(0.995, Number(blk.x) || 0));
      const y = Math.max(0, Math.min(0.995, Number(blk.y) || 0));
      const w = Math.max(0.005, Math.min(1 - x, Number(blk.w) || 0.1));
      const h = Math.max(0.004, Math.min(1 - y, Number(blk.h) || 0.02));
      const font = await getEmbeddedFont(blk.fontId || defaultFontId);
      const textColor = parseHexToRgb(blk.color || '#111111', [0.067, 0.067, 0.067]);
      const bgColor = parseHexToRgb(blk.bgColor || '#ffffff', [1, 1, 1]);
      const bgEnabled = blk.bgEnabled !== false;
      const align = blk.align === 'center' ? 'center' : (blk.align === 'right' ? 'right' : 'left');
      const blockScale = Math.max(0.4, Math.min(3.0, Number(blk.fontScale) || 1.0));

      const wPt = w * visW;
      const hPt = h * visH;

      // 1. 背景色矢量遮罩（轻微外扩 0.8pt 覆盖原文字边缘锯齿，不破坏表格线）
      if (bgEnabled) {
        const padU = Math.min(0.0018, 0.8 / visW);
        const padV = Math.min(0.0018, 0.8 / visH);
        const maskRect = {
          x: Math.max(0, x - padU),
          y: Math.max(0, y - padV),
          w: Math.min(1 - Math.max(0, x - padU), w + padU * 2),
          h: Math.min(1 - Math.max(0, y - padV), h + padV * 2)
        };
        const pdfMask = visualRectToPdfBox(box, rot, maskRect);
        const rw = pdfMask.right - pdfMask.left;
        const rh = pdfMask.top - pdfMask.bottom;
        if (rw > 0.2 && rh > 0.2) {
          page.drawRectangle({
            x: pdfMask.left,
            y: pdfMask.bottom,
            width: rw,
            height: rh,
            color: bgColor,
            borderWidth: 0
          });
        }
      }

      // 2. 支持单行与多行矢量文字绘制
      const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
      const lineCount = Math.max(1, lines.length);
      const lineBoxH = hPt / lineCount;
      // 根据框高估算自然字号，并结合用户缩放；同时防止单行过宽溢出框边界
      let fontSize = Math.max(5.5, Math.min(72, lineBoxH * 0.84 * globalFontScale * blockScale));

      for (let li = 0; li < lines.length; li++) {
        const lineText = lines[li];
        let drawSize = fontSize;
        try {
          const measuredW = font.widthOfTextAtSize(lineText, drawSize);
          // 若文字明显超出框宽（超过 1.15 倍），自动适度收敛字号以免压到表格竖线
          if (measuredW > wPt * 1.12 && wPt > 8) {
            drawSize = Math.max(5.0, drawSize * ((wPt * 1.06) / measuredW));
          }
        } catch (_) {
          // 遇到字体缺失的极冷僻字符时做安全过滤
        }

        // 过滤当前字体无法编码的极少数控制符，避免 drawText 抛错
        let safeText = lineText;
        let textW = 0;
        try {
          textW = font.widthOfTextAtSize(safeText, drawSize);
        } catch (_) {
          safeText = Array.from(lineText).filter(ch => {
            try {
              font.encodeText(ch);
              return true;
            } catch {
              return false;
            }
          }).join('');
          if (!safeText) continue;
          textW = font.widthOfTextAtSize(safeText, drawSize);
        }

        let offsetXPt = 0;
        if (align === 'center') {
          offsetXPt = (wPt - textW) / 2;
        } else if (align === 'right') {
          offsetXPt = wPt - textW;
        }
        const uStart = Math.max(0, Math.min(0.995, x + offsetXPt / visW));
        // 垂直居中基线：中文字体视觉中心大约在基线上方 0.36 * fontSize 处
        const lineTopPt = y * visH + li * lineBoxH;
        const baselinePtFromTop = lineTopPt + lineBoxH / 2 + drawSize * 0.35;
        const vBaseline = Math.max(0, Math.min(0.998, baselinePtFromTop / visH));
        const pt = visualPointToPdf(box, rot, uStart, vBaseline);

        page.drawText(safeText, {
          x: pt.x,
          y: pt.y,
          size: drawSize,
          font,
          color: textColor,
          rotate: degrees(rot)
        });
      }

      totalBlocksApplied++;
    }

    editedPagesCount++;
  }

  const outBytes = Buffer.from(await pdfDoc.save({ useObjectStreams: false }));
  return {
    pdfBytes: outBytes,
    totalPages,
    editedPages: editedPagesCount,
    totalBlocksApplied
  };
}

/**
 * 直接高清替换 PDF 指定页面（去除旧模糊底图避免体积翻倍，保留未处理原页无损拷贝）
 * imagesByPage: { "1": "data:image/png;base64,...", ... }
 */
async function replacePagesWithEnhancedImages(srcBytes, imagesByPage = {}) {
  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const outDoc = await PDFDocument.create();
  let editedPages = 0;

  for (let i = 0; i < totalPages; i++) {
    const pageNum = i + 1;
    const dataUrl = imagesByPage[String(pageNum)] || imagesByPage[pageNum] || '';
    const m = typeof dataUrl === 'string'
      ? dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i)
      : null;

    if (!m) {
      const [copied] = await outDoc.copyPages(srcDoc, [i]);
      outDoc.addPage(copied);
      continue;
    }

    const srcPage = srcDoc.getPage(i);
    const rawCrop = srcPage.getCropBox();
    const rawMedia = srcPage.getMediaBox();
    const box = (rawCrop && rawCrop.width > 0 && rawCrop.height > 0) ? rawCrop : rawMedia;
    const rot = ((srcPage.getRotation().angle % 360) + 360) % 360;
    const visW = (rot === 90 || rot === 270) ? box.height : box.width;
    const visH = (rot === 90 || rot === 270) ? box.width : box.height;

    const imgBuf = Buffer.from(m[2], 'base64');
    const embeddedImg = m[1].toLowerCase() === 'png'
      ? await outDoc.embedPng(imgBuf)
      : await outDoc.embedJpg(imgBuf);

    const newPage = outDoc.addPage([visW, visH]);
    newPage.drawImage(embeddedImg, {
      x: 0,
      y: 0,
      width: visW,
      height: visH
    });
    editedPages++;
  }

  const outBytes = Buffer.from(await outDoc.save({ useObjectStreams: false }));
  return {
    pdfBytes: outBytes,
    totalPages,
    editedPages
  };
}

module.exports = {
  getAvailableFonts,
  getFontBytes,
  recognizeImageDataUrl,
  applyVectorTextToPdf,
  replacePagesWithEnhancedImages
};
