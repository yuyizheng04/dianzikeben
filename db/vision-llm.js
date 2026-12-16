const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { db } = require('./database');
const { getFontBytes } = require('./ocr-service');

// 轻量读取项目根目录 .env（如存在），不依赖第三方 dotenv
function loadDotEnvIfExists() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch (_) {}
}
loadDotEnvIfExists();

const SETTINGS_KEY = 'vision_llm';

const DEFAULT_VISION_CONFIG = {
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model: 'qwen3.8-flash',
  apiKey: ''
};

function safeParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function getVisionConfig() {
  const row = db.prepare('SELECT value FROM eb_settings WHERE key = ?').get(SETTINGS_KEY);
  const saved = row ? safeParse(row.value, {}) : {};
  const merged = {
    baseUrl: (saved.baseUrl || process.env.DASHSCOPE_BASE_URL || process.env.VISION_BASE_URL || DEFAULT_VISION_CONFIG.baseUrl).trim(),
    model: (saved.model || process.env.VISION_MODEL || DEFAULT_VISION_CONFIG.model).trim(),
    apiKey: (saved.apiKey || process.env.DASHSCOPE_API_KEY || process.env.VISION_API_KEY || '').trim()
  };
  return merged;
}

function saveVisionConfig(patch = {}) {
  const cur = getVisionConfig();
  const next = {
    baseUrl: typeof patch.baseUrl === 'string' && patch.baseUrl.trim() ? patch.baseUrl.trim() : cur.baseUrl,
    model: typeof patch.model === 'string' && patch.model.trim() ? patch.model.trim() : cur.model,
    apiKey: typeof patch.apiKey === 'string'
      ? (patch.apiKey.includes('...') || patch.apiKey === '********' ? cur.apiKey : patch.apiKey.trim())
      : cur.apiKey
  };
  db.prepare(`
    INSERT INTO eb_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function getPublicVisionConfig() {
  const cfg = getVisionConfig();
  const masked = cfg.apiKey
    ? (cfg.apiKey.length > 12 ? `${cfg.apiKey.slice(0, 6)}...${cfg.apiKey.slice(-4)}` : '********')
    : '';
  return {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: Boolean(cfg.apiKey),
    apiKey: masked
  };
}

function buildEffectiveConfig(override = null) {
  const cur = getVisionConfig();
  if (!override || typeof override !== 'object') return cur;
  return {
    baseUrl: (typeof override.baseUrl === 'string' && override.baseUrl.trim()) ? override.baseUrl.trim() : cur.baseUrl,
    model: (typeof override.model === 'string' && override.model.trim()) ? override.model.trim() : cur.model,
    apiKey: (typeof override.apiKey === 'string' && override.apiKey.trim() && !override.apiKey.includes('...') && override.apiKey !== '********')
      ? override.apiKey.trim()
      : cur.apiKey
  };
}

/** 统一调用 OpenAI 兼容视觉大模型接口（支持阿里云百炼 qwen3.8-flash / qwen-vl-max 等） */
async function callVisionChat(messages, opts = {}) {
  const cfg = buildEffectiveConfig(opts.config);
  if (!cfg.apiKey) {
    throw new Error('请先点击「⚙️ 大模型 API 设置」填入 API Key（如阿里云百炼 DASHSCOPE_API_KEY），或配置到项目 .env 中');
  }
  let endpoint;
  try {
    const u = new URL(cfg.baseUrl);
    u.pathname = u.pathname.replace(/\/+$/, '') + '/chat/completions';
    u.search = '';
    endpoint = u.toString();
  } catch {
    throw new Error(`无效的 API 接口地址：${cfg.baseUrl}`);
  }

  const isDashscope = /dashscope|aliyuncs\.com/i.test(cfg.baseUrl);
  const body = {
    model: cfg.model || 'qwen3.8-flash',
    messages,
    temperature: 0.05,
    max_tokens: opts.maxTokens || 4096
  };
  if (isDashscope) {
    body.enable_thinking = false;
  }
  if (opts.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(opts.timeoutMs || 120000),
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
  } catch (err) {
    throw new Error(`连接视觉大模型失败或超时：${err.message}`);
  }

  if (!response.ok) {
    let detail = '';
    try {
      const errJson = await response.json();
      detail = errJson?.error?.message || errJson?.message || '';
    } catch (_) {}
    throw new Error(`大模型请求失败（HTTP ${response.status}${detail ? '：' + detail : ''}），请检查 API Key、模型名或余额`);
  }

  const data = await response.json();
  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  const text = typeof content === 'string'
    ? content.trim()
    : (Array.isArray(content) ? content.map(c => c.text || '').join('').trim() : '');

  if (!text) {
    throw new Error('大模型未返回有效内容，请重试');
  }
  return { text, model: data?.model || cfg.model };
}

async function testVisionConnection(overrideCfg = null) {
  const res = await callVisionChat([
    { role: 'user', content: '请只回复 OK 两个字母。' }
  ], { config: overrideCfg, maxTokens: 16, timeoutMs: 30000 });
  return { ok: true, model: res.model, reply: res.text.slice(0, 30) };
}

function extractJsonObject(raw) {
  const s = String(raw || '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : s;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return JSON.parse(body.slice(start, end + 1));
  }
  return JSON.parse(body);
}

/**
 * 方式 1：视觉大模型对照原图，精准校对/修正每个定位框里的文字（并自动剔除噪点/误检框）
 */
async function visionRefineOcrBlocks(imageDataUrl, rawBlocks, overrideCfg = null) {
  if (!Array.isArray(rawBlocks) || rawBlocks.length === 0) {
    return { blocks: [], model: '' };
  }

  const compactInput = rawBlocks.map((b, idx) => ({
    i: idx + 1,
    x: Number((b.x * 100).toFixed(1)),
    y: Number((b.y * 100).toFixed(1)),
    t: String(b.text || '')
  }));

  const systemPrompt = [
    '你是专精于中国高中教材与信息/通用技术讲义（含 Python 代码、运算符、数学公式、表格）的高精度图像文字识别与校对专家。',
    '用户提供了一张清晰扫描页图片，以及初步定位出的文字框列表（每项含编号 i、左上角百分比坐标 x/y、以及可能存在识别错误的初稿文字 t）。',
    '请务必以【原图中的真实字迹】为准，逐一校正每个编号框的准确文字：',
    '1. 严格还原中文、英文大小写、数字、标点与代码符号（如 **、//、%、>=、<=、!=、==、True、False 等），不要遗漏或臆造。',
    '2. 若某个框只是表格边框线、噪点、污渍或重复误检（原图该位置并非独立文字），请将其 text 设为 ""（空字符串）。',
    '3. 仅返回合法 JSON 对象，格式为：{"items":[{"i":1,"text":"第一讲"},{"i":2,"text":"python 程序设计基础"}]}，不要输出其他任何解释。'
  ].join('\n');

  const userPrompt = `待对照原图精准识别的 ${compactInput.length} 个文字框列表如下（x, y 为页面左上角 0~100 百分比位置）：\n${JSON.stringify(compactInput)}`;

  const res = await callVisionChat([
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: imageDataUrl } },
        { type: 'text', text: userPrompt }
      ]
    }
  ], { config: overrideCfg, jsonMode: true, maxTokens: 4096 });

  const parsed = extractJsonObject(res.text);
  const items = Array.isArray(parsed?.items) ? parsed.items : [];
  const byIdx = new Map();
  for (const it of items) {
    const idx = Number(it?.i);
    if (Number.isFinite(idx) && idx >= 1) {
      byIdx.set(idx, typeof it.text === 'string' ? it.text.trim() : '');
    }
  }

  const refined = [];
  let correctedCount = 0;
  let removedCount = 0;
  for (let k = 0; k < rawBlocks.length; k++) {
    const orig = rawBlocks[k];
    const idx = k + 1;
    if (byIdx.has(idx)) {
      const nextText = byIdx.get(idx);
      if (!nextText) {
        removedCount++;
        continue;
      }
      if (nextText !== orig.text) correctedCount++;
      refined.push({ ...orig, text: nextText });
    } else {
      refined.push(orig);
    }
  }

  return {
    blocks: refined,
    model: res.model,
    correctedCount,
    removedCount
  };
}

/**
 * 方式 2：纯大模型整页识图 -> 精准转为结构化 Markdown 文字与表格（类似题库识图，零模糊）
 */
async function visionTranscribePageToMarkdown(imageDataUrl, overrideCfg = null) {
  const systemPrompt = [
    '你是专精于中国高中教材与技术学科讲义（含 Python 程序代码、数学公式、表格、试题）的高精度文档转写专家。',
    '请把图片中的所有文字和表格内容，100% 忠实、完整、准确地转录为结构清晰的 Markdown 文本：',
    '1. 居中主标题用 `# 标题`，一级大项（如“一、”“一.”）用 `## `，二级小节（如“1.”“2.”）用 `### `。',
    '2. 表格必须完整还原为标准 Markdown 表格（`| 列1 | 列2 | ... |` 加分隔行 `| --- | --- |`），保持原有行列与单元格内容完整不遗漏。',
    '3. 严格还原所有代码运算符与符号（如 **、//、%、>=、<=、!=、==、True、False、x**y 等），直接输出原字符，不要给 *、_、<、> 加反斜杠转义（例如直接写 7**2，不要写成 7\\*\\*2），表格内也无需加反引号。',
    '4. 独立代码块使用 ```python ... ``` 包裹；普通段落和列表按原顺序逐行输出。',
    '5. 若页面中包含流程图、电路图、结构示意图等无法用纯文字表达的配图，请在对应位置插入一行提示注释：`<!-- 配图位置：流程图/示意图（请将光标放在此处后点击“框选原页配图”或“上传配图”） -->`。',
    '6. 只输出转录后的 Markdown 正文，不要输出“以下是识别结果”等任何前后说明文字，也不要用外层 ```markdown 包裹全文。'
  ].join('\n');

  const res = await callVisionChat([
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: imageDataUrl } },
        { type: 'text', text: '请完整、精准地把这页讲义/课本图片转录为 Markdown 文本和表格。' }
      ]
    }
  ], { config: overrideCfg, maxTokens: 4096 });

  let md = res.text.trim();
  const outerFence = md.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (outerFence) md = outerFence[1].trim();
  // 清理模型为避免 Markdown 加粗而给运算符添加的多余反斜杠转义（如 7\*\*2 -> 7**2），跳过代码块内部
  let inCode = false;
  md = md.split('\n').map(line => {
    if (line.trim().startsWith('```')) {
      inCode = !inCode;
      return line;
    }
    if (inCode) return line;
    return line.replace(/\\([*_~<>[\]#`])/g, '$1');
  }).join('\n');
  return { markdown: md, model: res.model };
}

// ==================== 结构化 Markdown -> 100% 纯矢量高清 PDF 渲染引擎 ====================

function sanitizeForFont(font, text) {
  const s = String(text || '');
  try {
    font.encodeText(s);
    return s;
  } catch {
    return Array.from(s).filter(ch => {
      try {
        font.encodeText(ch);
        return true;
      } catch {
        return false;
      }
    }).join('');
  }
}

function wrapTextToWidth(font, text, fontSize, maxWidth) {
  const safe = sanitizeForFont(font, text);
  if (!safe) return [''];
  if (maxWidth <= fontSize) return [safe];
  const lines = [];
  let cur = '';
  for (const ch of Array.from(safe)) {
    const next = cur + ch;
    let w = 0;
    try {
      w = font.widthOfTextAtSize(next, fontSize);
    } catch {
      w = next.length * fontSize;
    }
    if (w > maxWidth && cur.length > 0) {
      lines.push(cur);
      cur = ch === ' ' ? '' : ch;
    } else {
      cur = next;
    }
  }
  if (cur.length > 0 || lines.length === 0) lines.push(cur);
  return lines;
}

function stripInlineMd(str) {
  return String(str || '')
    .replace(/\\([*_~<>[\]|#`])/g, '$1')
    .replace(/(^|[\s（(，。；：、])\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*(?=$|[\s）)，。；：、])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function isTableSeparatorLine(line) {
  const t = line.trim();
  if (!t.includes('|')) return false;
  const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  return cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c));
}

function parseTableRow(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map(c => stripInlineMd(c));
}

function parseMarkdownBlocks(markdown) {
  const rawLines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 代码块
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < rawLines.length && !rawLines[i].trim().startsWith('```')) {
        codeLines.push(rawLines[i]);
        i++;
      }
      if (i < rawLines.length) i++;
      blocks.push({ type: 'code', lines: codeLines });
      continue;
    }

    // 表格（当前行含 | 且下一行是 --- 分隔行）
    if (trimmed.includes('|') && i + 1 < rawLines.length && isTableSeparatorLine(rawLines[i + 1])) {
      const headers = parseTableRow(rawLines[i]);
      i += 2;
      const rows = [];
      while (i < rawLines.length && rawLines[i].trim().includes('|') && rawLines[i].trim().length > 0) {
        if (isTableSeparatorLine(rawLines[i])) {
          i++;
          continue;
        }
        rows.push(parseTableRow(rawLines[i]));
        i++;
      }
      const colCount = Math.max(headers.length, ...rows.map(r => r.length), 1);
      const normHeaders = Array.from({ length: colCount }, (_, c) => headers[c] || '');
      const normRows = rows.map(r => Array.from({ length: colCount }, (_, c) => r[c] || ''));
      blocks.push({ type: 'table', headers: normHeaders, rows: normRows, colCount });
      continue;
    }

    // 忽略纯 HTML 注释行（例如配图占位提示）
    if (/^<!--[\s\S]*-->$/.test(trimmed)) {
      i++;
      continue;
    }

    // 图片/配图行：![配图1](asset:fig_1) 或 ![配图1|65%](asset:fig_1) 或 data:image/...
    const imgM = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgM) {
      const rawAlt = imgM[1].trim();
      const rawSrc = imgM[2].trim();
      let alt = rawAlt;
      let widthPct = 70;
      const wm = rawAlt.match(/^(.*?)\|\s*(\d{1,3})%?$/);
      if (wm) {
        alt = wm[1].trim();
        widthPct = Math.max(15, Math.min(100, Number(wm[2]) || 70));
      }
      blocks.push({ type: 'image', alt, src: rawSrc, widthPct });
      i++;
      continue;
    }

    // 标题
    const hm = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hm) {
      blocks.push({ type: 'heading', level: hm[1].length, text: stripInlineMd(hm[2]) });
      i++;
      continue;
    }

    // 水平分割线
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 普通段落/列表行
    blocks.push({ type: 'paragraph', text: stripInlineMd(trimmed) });
    i++;
  }

  return blocks;
}

/** 计算给定缩放因子下整页排版所需总高度，用于自动适配页面不裁切 */
function layoutMarkdownForPage(blocks, font, pageW, marginX, baseFontSize, embeddedImagesMap = null, availH = 700) {
  const contentW = pageW - marginX * 2;
  const items = [];
  let totalH = 0;

  for (const blk of blocks) {
    if (blk.type === 'heading') {
      const size = blk.level === 1 ? baseFontSize * 1.48 : (blk.level === 2 ? baseFontSize * 1.18 : baseFontSize * 1.08);
      const lh = size * 1.45;
      const lines = wrapTextToWidth(font, blk.text, size, contentW);
      const gapTop = items.length === 0 ? 0 : (blk.level === 1 ? baseFontSize * 0.6 : baseFontSize * 0.55);
      const gapBot = blk.level === 1 ? baseFontSize * 0.55 : baseFontSize * 0.3;
      const h = gapTop + lines.length * lh + gapBot;
      items.push({ ...blk, size, lh, lines, gapTop, gapBot, h });
      totalH += h;
    } else if (blk.type === 'paragraph') {
      const size = baseFontSize;
      const lh = size * 1.5;
      const lines = wrapTextToWidth(font, blk.text, size, contentW);
      const gapBot = baseFontSize * 0.25;
      const h = lines.length * lh + gapBot;
      items.push({ ...blk, size, lh, lines, gapBot, h });
      totalH += h;
    } else if (blk.type === 'code') {
      const size = Math.max(7.5, baseFontSize * 0.92);
      const lh = size * 1.42;
      const pad = 7;
      const wrapped = [];
      for (const cl of blk.lines) {
        wrapped.push(...wrapTextToWidth(font, cl || ' ', size, contentW - pad * 2));
      }
      const boxH = Math.max(lh, wrapped.length * lh) + pad * 2;
      const gapTop = baseFontSize * 0.2;
      const gapBot = baseFontSize * 0.4;
      const h = gapTop + boxH + gapBot;
      items.push({ ...blk, size, lh, pad, wrapped, boxH, gapTop, gapBot, h });
      totalH += h;
    } else if (blk.type === 'table') {
      const size = Math.max(7.5, baseFontSize * 0.92);
      const lh = size * 1.38;
      const padX = 5;
      const padY = 4;

      // 按各列实际文本最大宽度智能分配列宽，避免宽列挤压或窄列过宽
      const maxColNeed = new Array(blk.colCount).fill(size * 2.5);
      const allRows = [blk.headers, ...blk.rows];
      for (const row of allRows) {
        for (let c = 0; c < blk.colCount; c++) {
          const cellText = sanitizeForFont(font, row[c] || '');
          let tw = size * 2;
          try {
            tw = font.widthOfTextAtSize(cellText, size);
          } catch (_) {}
          maxColNeed[c] = Math.max(maxColNeed[c], Math.min(contentW * 0.48, tw + padX * 2 + 8));
        }
      }
      const sumNeed = maxColNeed.reduce((a, b) => a + b, 0) || 1;
      const colWidths = maxColNeed.map(v => (v / sumNeed) * contentW);

      const layoutRows = allRows.map((row, rIdx) => {
        const wrappedCells = row.map((cell, c) =>
          wrapTextToWidth(font, cell || '', size, Math.max(size, colWidths[c] - padX * 2))
        );
        const maxLines = Math.max(1, ...wrappedCells.map(arr => arr.length));
        const rowH = maxLines * lh + padY * 2;
        return { isHeader: rIdx === 0, wrappedCells, rowH };
      });

      const tableH = layoutRows.reduce((acc, r) => acc + r.rowH, 0);
      const gapTop = baseFontSize * 0.25;
      const gapBot = baseFontSize * 0.5;
      const h = gapTop + tableH + gapBot;
      items.push({ ...blk, size, lh, padX, padY, colWidths, layoutRows, tableH, gapTop, gapBot, h });
      totalH += h;
    } else if (blk.type === 'image') {
      const imgObj = embeddedImagesMap ? embeddedImagesMap.get(blk.src) : null;
      if (imgObj) {
        const maxW = contentW * (Math.max(15, Math.min(100, Number(blk.widthPct) || 70)) / 100);
        const maxH = Math.max(100, availH * 0.56);
        const natW = Math.max(1, imgObj.width);
        const natH = Math.max(1, imgObj.height);
        const ratio = Math.min(maxW / natW, maxH / natH, 1.5);
        const drawW = natW * ratio;
        const drawH = natH * ratio;
        const gapTop = baseFontSize * 0.35;
        const gapBot = baseFontSize * 0.45;
        const h = gapTop + drawH + gapBot;
        items.push({ ...blk, imgObj, drawW, drawH, gapTop, gapBot, h });
        totalH += h;
      }
    } else if (blk.type === 'hr') {
      const h = baseFontSize * 0.9;
      items.push({ ...blk, h });
      totalH += h;
    }
  }

  return { items, totalH };
}

/**
 * 将大模型转录并校对后的 Markdown 文本/表格，直接渲染为 100% 纯矢量高清 PDF 页面
 * - 彻底丢弃原模糊扫描图片，文字/表格全部为 PDF 矢量对象（无限放大不失真、可选中、体积仅几十 KB）
 */
async function renderMarkdownPagesToVectorPdf(srcBytes, markdownByPage = {}, options = {}) {
  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const outDoc = await PDFDocument.create();
  outDoc.registerFontkit(fontkit);

  const { bytes: fontBytes } = getFontBytes(options.fontId || '');
  const font = await outDoc.embedFont(fontBytes, { subset: true });
  const userBaseFontSize = Math.max(8, Math.min(18, Number(options.baseFontSize) || 10.8));
  const assetsByPage = (options.assetsByPage && typeof options.assetsByPage === 'object') ? options.assetsByPage : {};
  const globalAssets = (options.assets && typeof options.assets === 'object') ? options.assets : {};

  let editedPages = 0;

  for (let i = 0; i < totalPages; i++) {
    const pageNum = i + 1;
    const md = markdownByPage[String(pageNum)] || markdownByPage[pageNum];
    if (!md || !String(md).trim()) {
      const [copied] = await outDoc.copyPages(srcDoc, [i]);
      outDoc.addPage(copied);
      continue;
    }

    const srcPage = srcDoc.getPage(i);
    const rawCrop = srcPage.getCropBox();
    const rawMedia = srcPage.getMediaBox();
    const box = (rawCrop && rawCrop.width > 0 && rawCrop.height > 0) ? rawCrop : rawMedia;
    const rot = ((srcPage.getRotation().angle % 360) + 360) % 360;
    const pageW = (rot === 90 || rot === 270) ? box.height : box.width;
    const pageH = (rot === 90 || rot === 270) ? box.width : box.height;

    const marginX = Math.max(32, Math.round(pageW * 0.085));
    const marginY = Math.max(34, Math.round(pageH * 0.06));
    const availH = pageH - marginY * 2;
    const blocks = parseMarkdownBlocks(md);

    // 预嵌入本页引用的所有配图（支持 asset:fig_1 与直接 data:image/...）
    const pageAssets = { ...globalAssets, ...(assetsByPage[String(pageNum)] || assetsByPage[pageNum] || {}) };
    const embeddedImagesMap = new Map();
    for (const blk of blocks) {
      if (blk.type !== 'image' || embeddedImagesMap.has(blk.src)) continue;
      let dataUrl = '';
      if (blk.src.startsWith('asset:')) {
        const key = blk.src.slice(6).trim();
        dataUrl = pageAssets[key] || '';
      } else if (blk.src.startsWith('data:image/')) {
        dataUrl = blk.src;
      }
      const m = typeof dataUrl === 'string'
        ? dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i)
        : null;
      if (m) {
        try {
          const buf = Buffer.from(m[2], 'base64');
          const imgObj = m[1].toLowerCase() === 'png'
            ? await outDoc.embedPng(buf)
            : await outDoc.embedJpg(buf);
          embeddedImagesMap.set(blk.src, imgObj);
        } catch (_) {}
      }
    }

    // 若内容在默认字号下超出单页高度，自动平滑微调字号，尽量在一页内完整优雅排版；超长时自动顺延新页
    let fontSize = userBaseFontSize;
    let laid = layoutMarkdownForPage(blocks, font, pageW, marginX, fontSize, embeddedImagesMap, availH);
    while (laid.totalH > availH && fontSize > 7.8) {
      fontSize = +(fontSize - 0.5).toFixed(2);
      laid = layoutMarkdownForPage(blocks, font, pageW, marginX, fontSize, embeddedImagesMap, availH);
    }

    const createBlankPage = () => {
      const p = outDoc.addPage([pageW, pageH]);
      p.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(1, 1, 1) });
      return p;
    };

    let page = createBlankPage();
    let cursorY = pageH - marginY;
    const textColor = rgb(0.06, 0.06, 0.07);
    const borderColor = rgb(0.25, 0.27, 0.31);
    const headerBg = rgb(0.955, 0.965, 0.98);
    const codeBg = rgb(0.96, 0.965, 0.975);

    const ensureSpace = (neededH) => {
      if (cursorY - neededH < marginY && cursorY < pageH - marginY - 10) {
        page = createBlankPage();
        cursorY = pageH - marginY;
      }
    };

    for (const item of laid.items) {
      if (item.type === 'heading') {
        ensureSpace(item.h);
        cursorY -= item.gapTop;
        for (const line of item.lines) {
          let tx = marginX;
          if (item.level === 1) {
            const tw = font.widthOfTextAtSize(line, item.size);
            tx = Math.max(marginX, (pageW - tw) / 2);
          }
          page.drawText(line, {
            x: tx,
            y: cursorY - item.size * 0.9,
            size: item.size,
            font,
            color: textColor
          });
          cursorY -= item.lh;
        }
        cursorY -= item.gapBot;
      } else if (item.type === 'paragraph') {
        ensureSpace(item.lh);
        for (const line of item.lines) {
          ensureSpace(item.lh);
          page.drawText(line, {
            x: marginX,
            y: cursorY - item.size * 0.9,
            size: item.size,
            font,
            color: textColor
          });
          cursorY -= item.lh;
        }
        cursorY -= item.gapBot;
      } else if (item.type === 'code') {
        ensureSpace(item.h);
        cursorY -= item.gapTop;
        page.drawRectangle({
          x: marginX,
          y: cursorY - item.boxH,
          width: pageW - marginX * 2,
          height: item.boxH,
          color: codeBg,
          borderColor: rgb(0.84, 0.86, 0.9),
          borderWidth: 0.6
        });
        let cy = cursorY - item.pad;
        for (const line of item.wrapped) {
          page.drawText(line, {
            x: marginX + item.pad,
            y: cy - item.size * 0.9,
            size: item.size,
            font,
            color: rgb(0.1, 0.14, 0.22)
          });
          cy -= item.lh;
        }
        cursorY -= item.boxH + item.gapBot;
      } else if (item.type === 'table') {
        cursorY -= item.gapTop;
        const tableW = pageW - marginX * 2;

        for (const row of item.layoutRows) {
          if (cursorY - row.rowH < marginY && cursorY < pageH - marginY - 10) {
            page = createBlankPage();
            cursorY = pageH - marginY;
          }
          const rowTop = cursorY;
          const rowBot = cursorY - row.rowH;

          // 表头浅底色
          if (row.isHeader) {
            page.drawRectangle({
              x: marginX,
              y: rowBot,
              width: tableW,
              height: row.rowH,
              color: headerBg
            });
          }

          // 绘制单元格外框与内容
          let cx = marginX;
          for (let c = 0; c < item.colCount; c++) {
            const cw = item.colWidths[c];
            page.drawRectangle({
              x: cx,
              y: rowBot,
              width: cw,
              height: row.rowH,
              borderColor,
              borderWidth: 0.65
            });
            const lines = row.wrappedCells[c] || [''];
            const textBlockH = lines.length * item.lh;
            let ty = rowTop - (row.rowH - textBlockH) / 2;
            for (const l of lines) {
              const tw = font.widthOfTextAtSize(l, item.size);
              // 短单元格或表头居中，长描述文本左对齐
              const centerCell = row.isHeader || lines.length === 1 && tw < cw * 0.72;
              const tx = centerCell ? cx + (cw - tw) / 2 : cx + item.padX;
              page.drawText(l, {
                x: tx,
                y: ty - item.size * 0.88,
                size: item.size,
                font,
                color: textColor
              });
              ty -= item.lh;
            }
            cx += cw;
          }

          cursorY = rowBot;
        }
        cursorY -= item.gapBot;
      } else if (item.type === 'image' && item.imgObj) {
        ensureSpace(item.h);
        cursorY -= item.gapTop;
        const imgX = marginX + Math.max(0, (pageW - marginX * 2 - item.drawW) / 2);
        page.drawImage(item.imgObj, {
          x: imgX,
          y: cursorY - item.drawH,
          width: item.drawW,
          height: item.drawH
        });
        cursorY -= item.drawH + item.gapBot;
      } else if (item.type === 'hr') {
        ensureSpace(item.h);
        const ly = cursorY - item.h / 2;
        page.drawLine({
          start: { x: marginX, y: ly },
          end: { x: pageW - marginX, y: ly },
          thickness: 0.6,
          color: rgb(0.75, 0.78, 0.82)
        });
        cursorY -= item.h;
      }
    }

    editedPages++;
  }

  const outBytes = Buffer.from(await outDoc.save({ useObjectStreams: false }));
  return {
    pdfBytes: outBytes,
    totalPages: outDoc.getPageCount(),
    editedPages
  };
}

module.exports = {
  getVisionConfig,
  saveVisionConfig,
  getPublicVisionConfig,
  testVisionConnection,
  visionRefineOcrBlocks,
  visionTranscribePageToMarkdown,
  renderMarkdownPagesToVectorPdf
};
