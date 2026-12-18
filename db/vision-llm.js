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
    '3. 严格还原所有代码运算符与符号（如 **、//、%、>=、<=、!=、==、True、False、x**y 等），直接输出原字符，不要给 *、_、<、> 加反斜杠转义（例如直接写 7**2，不要写成 7\\*\\*2），表格内也无需加反引号。严禁使用 LaTeX 数学语法（不要写 $...$、$$...$$、\\le、\\ge、\\times 等）与任何 HTML 标签/实体（不要写 <div>、<span>、<u>、&nbsp;、&ensp;、&lt;、&gt; 等；仅允许 Markdown 表格单元格内换行用 <br>，选项之间直接用普通空格）。',
    '4. 只要页面中出现 Python 程序段（哪怕只有 2~3 行，含赋值、for/while/if/elif/else/def/print/input 等语句），必须用 ```python ... ``` 独立代码块包裹，并严格按 Python 语法逻辑使用 4 空格缩进（例如 for/while 下的 if 缩进 4 格，if/elif/else 内部语句缩进 8 格），不要把代码当普通段落平铺。区分两种填空样式：① 只有原图是四边闭合的【长方形空心方框】（题目常说“方框中”）时，才用 `[[BLANK]]` 占位（不要写 `[方框]` 中文）；② 如果原图是【水平下划线/横线】（题目常说“划线处”“横线处”），请直接输出 `________`（8个连续下划线），带圈号时写 `____①____`（或 `①________`），不要写成 `[[BLANK]]`。',
    '5. 选择题选项（A. B. C. D.）排版：若 4 个选项较短（如数字、短词或短表达式），必须合并写在同一行，选项间用 4~6 个空格隔开（例如 `A. 22    B. 28    C. 46    D. 47`）；若中等长度，尽量两两排在一行（A、B 一行，C、D 一行）；仅当单个选项很长时才逐行排列。',
    '6. 若原图中有带方框边框的解析、注释或提示文字（例如用矩形框框起来的中文说明文字），请用 Markdown 引用块 `> ` 包裹（框内每行以 `> ` 开头；两个独立文字框之间空一行），系统会将其渲染为带实线边框的文字框。',
    '7. 若页面中包含流程图、电路图、结构示意图等无法用纯文字表达的配图，请在对应位置插入一行提示注释：`<!-- 配图位置：流程图/示意图（请将光标放在此处后点击“框选原页配图”或“上传配图”） -->`。',
    '8. 只输出转录后的 Markdown 正文，不要输出“以下是识别结果”等任何前后说明文字，也不要用外层 ```markdown 包裹全文。'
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
  // 清理模型多余的 Markdown 转义、HTML 实体与 LaTeX 数学包裹，并将中文“[方框]”等统一转为长方形填空符 [[BLANK]]
  let inCode = false;
  md = md.split('\n').map(line => {
    if (line.trim().startsWith('```')) {
      inCode = !inCode;
      return line;
    }
    const normBlank = normalizeBlankBoxTokens(line);
    if (inCode) return normBlank;
    return decodeHtmlEntities(cleanLatexMath(normBlank)).replace(/\\([*_~<>[\]#`])/g, '$1');
  }).join('\n');
  md = mergeShortChoiceOptions(autoFormatPythonBlocks(md));
  return { markdown: md, model: res.model };
}

/** 将模型偶尔输出的中文“[方框]”“【方框】”“[空框]”“[填空框]”等统一规范为长方形填空标记 [[BLANK]] */
function normalizeBlankBoxTokens(str) {
  return String(str || '').replace(
    /[\[【]\s*(?:空白?|填空|长方形|矩形|代码)?(?:方框|空框|框)\s*[\]】]/g,
    '[[BLANK]]'
  );
}

// ==================== Python 纯代码自动识别、加框与逻辑缩进 ====================

function isPythonCodeLine(rawLine) {
  const s = String(rawLine || '').trim();
  if (!s) return false;
  // 排除 Markdown 标题、表格、图片、注释占位、中文选项行、题目描述行
  if (/^(#{1,6}\s|\||!\[|<!--|[A-D]\s*[.．、])/.test(s)) return false;
  if (/^(例\s*\d+|第[一二三四五六七八九十\d]+[讲章节]|[一二三四五六七八九十]+[、.．]|\d+[、.．]\s*[\u4e00-\u9fff]|解析[:：]|执行该程序段|下列|答案[:：]|说明[:：])/.test(s)) {
    return false;
  }
  // 以纯中文开头（非 # 注释）通常是正文说明，不是 Python 代码
  if (/^[\u4e00-\u9fff（(【]/.test(s)) return false;
  // 典型 Python 关键字/控制流（兼容 OCR 漏空格如 if"0"<=...）
  if (/^(?:if(?:\s|["'(])|elif(?:\s|["'(])|else\s*:|for\s+\w|while(?:\s|["'(])|def\s+\w|class\s+\w|try\s*:|except(?:\s|:)|finally\s*:|return\b|break\b|continue\b|pass\b|import\s+\w|from\s+\w+\s+import\b|with\s+)/.test(s)) {
    return true;
  }
  // 典型 Python 函数调用或注释
  if (/^(?:print\s*\(|input\s*\(|#)/.test(s)) return true;
  // 典型变量/下标赋值语句：x = ..., st += ..., a[i] = ..., a, b = ...
  if (/^[A-Za-z_][A-Za-z0-9_.\[\],\s]*\s*(?:\+=|-=|\*=|\/=|\/\/=|%=|=)\s*.+/.test(s)) {
    // 排除中文句子里夹带等号的情况（中文字符占比高且不含代码符号）
    const noComment = s.split('#')[0];
    const noStr = noComment.replace(/(["'“”])(?:\\.|[^"'“”])*\1/g, '');
    if (/[\u4e00-\u9fff]/.test(noStr)) return false;
    return true;
  }
  // 对象方法调用（如 list.append(x)）
  if (/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\s*\(.*\)\s*(?:#.*)?$/.test(s)) return true;
  return false;
}

function normalizePyLineSyntax(line) {
  let s = String(line || '').trim();
  // 修复 OCR/提取常见漏空格：if"0" -> if "0"，elif"a" -> elif "a"，while( -> while (
  s = s.replace(/^(if|elif|while)(["'(])/g, '$1 $2');
  // 中文冒号结尾修复为英文冒号（仅针对控制流语句）
  if (/^(if|elif|else|for|while|def|class|try|except|finally)\b/.test(s) && s.endsWith('：')) {
    s = s.slice(0, -1) + ':';
  }
  return s;
}

/** 按 Python 语法逻辑自动计算 4 空格缩进（若原代码已有缩进则保留其层级并规范化） */
function indentPythonLines(rawLines) {
  const lines = rawLines.map(l => String(l || '').replace(/\t/g, '    '));
  const nonEmpty = lines.filter(l => l.trim().length > 0);
  if (!nonEmpty.length) return lines;

  // 若代码本身已经有有效缩进（至少有一行以 >=2 空格开头），保留原有逻辑缩进，仅修正常见语法漏空格
  const alreadyIndented = nonEmpty.some(l => /^ {2,}\S/.test(l));
  if (alreadyIndented) {
    return lines.map(l => {
      const m = l.match(/^(\s*)(.*)$/);
      const lead = m ? m[1] : '';
      const body = normalizePyLineSyntax(m ? m[2] : l);
      return body ? lead + body : '';
    });
  }

  // 平铺无缩进的代码：按 Python 控制流栈（for/while/def/class/if/elif/else/try/except）自动恢复 4 空格逻辑缩进
  const stack = []; // 元素为 { kind: 'if'|'try'|'loop'|'def'|'else'|'finally', level: number, bodyCount: number }
  const out = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const body = normalizePyLineSyntax(lines[idx]);
    if (!body) {
      out.push('');
      continue;
    }

    let level = stack.length;

    if (/^elif\b/.test(body) || /^else\s*:/.test(body)) {
      let found = -1;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].kind === 'if') { found = i; break; }
      }
      if (found >= 0) {
        level = stack[found].level;
        stack.length = found;
      } else {
        level = Math.max(0, stack.length - 1);
      }
      out.push('    '.repeat(level) + body);
      stack.push({ kind: /^elif\b/.test(body) ? 'if' : 'else', level, bodyCount: 0 });
      continue;
    }

    if (/^(except\b|finally\s*:)/.test(body)) {
      let found = -1;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].kind === 'try') { found = i; break; }
      }
      if (found >= 0) {
        level = stack[found].level;
        stack.length = found;
      } else {
        level = Math.max(0, stack.length - 1);
      }
      out.push('    '.repeat(level) + body);
      stack.push({ kind: /^except\b/.test(body) ? 'try' : 'finally', level, bodyCount: 0 });
      continue;
    }

    // 若在 def 函数内的循环（while/for）末尾遇到 return（且循环体内已有语句），通常属于函数返回，自动退回 def 体同级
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
}

/** 自动检测 Markdown 中未加框的连续 Python 代码段，加 ```python 框并按逻辑缩进 */
function autoFormatPythonBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    // 已在代码块内的代码：仅对平铺无缩进的 python 代码块补充逻辑缩进
    if (trimmed.startsWith('```')) {
      const fence = lines[i];
      const isPy = /^```(?:python|py)?\s*$/i.test(trimmed);
      i++;
      const block = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        block.push(lines[i]);
        i++;
      }
      const closeFence = i < lines.length ? lines[i++] : '```';
      out.push(fence);
      const formatted = isPy ? indentPythonLines(block) : block;
      out.push(...formatted);
      out.push(closeFence);
      continue;
    }

    // 扫描连续的 Python 纯代码行（允许代码段内部夹 1 个空行）
    if (isPythonCodeLine(lines[i])) {
      const collected = [];
      let j = i;
      while (j < lines.length) {
        if (isPythonCodeLine(lines[j])) {
          collected.push(lines[j]);
          j++;
        } else if (!lines[j].trim() && j + 1 < lines.length && isPythonCodeLine(lines[j + 1])) {
          j++;
        } else {
          break;
        }
      }
      // 至少 2 行 Python 代码，或包含明确控制流语句，才自动加代码框
      const hasControl = collected.some(l => /^(if|elif|else|for|while|def|class)\b/.test(normalizePyLineSyntax(l)));
      if (collected.length >= 2 || hasControl) {
        out.push('```python');
        out.push(...indentPythonLines(collected));
        out.push('```');
        i = j;
        continue;
      }
    }

    out.push(lines[i]);
    i++;
  }

  return out.join('\n');
}

/** 估算字符串在教材排版中的视觉宽度（全角/中文计 2，半角/ASCII 计 1） */
function calcVisualTextWidth(str) {
  let w = 0;
  for (const ch of Array.from(String(str || ''))) {
    w += ch.charCodeAt(0) > 127 ? 2 : 1;
  }
  return w;
}

/**
 * 将连续独立成行的短选择题选项（A. / B. / C. / D.）智能合并到同一行（或两两同行），
 * 还原教材紧凑排版，跳过代码块、表格与引用框。
 */
function mergeShortChoiceOptions(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inCode = false;
  let i = 0;

  const parseChoiceLine = (raw) => {
    const t = String(raw || '').trim();
    if (!t || t.includes('|') || t.startsWith('>') || t.startsWith('#') || t.startsWith('![')) return null;
    // 排除本行已经包含多个选项（例如 "A. 1  B. 2"）的情况
    if (/(?:^|\s)[A-D]\s*[.．、].+\s+[B-D]\s*[.．、]/.test(t)) return null;
    const m = t.match(/^([A-D])\s*[.．、]\s*(.+)$/);
    if (!m) return null;
    return { letter: m[1], text: `${m[1]}. ${m[2].trim()}` };
  };

  while (i < lines.length) {
    const t = lines[i].trim();
    if (t.startsWith('```')) {
      inCode = !inCode;
      out.push(lines[i]);
      i++;
      continue;
    }
    if (!inCode) {
      const first = parseChoiceLine(lines[i]);
      if (first && first.letter === 'A') {
        const expected = ['A', 'B', 'C', 'D'];
        const found = [first];
        let j = i + 1;
        while (j < lines.length && found.length < 4) {
          let k = j;
          // 允许选项间夹杂至多 1 个空行
          if (k < lines.length && !lines[k].trim()) k++;
          if (k >= lines.length) break;
          const nextOpt = parseChoiceLine(lines[k]);
          if (nextOpt && nextOpt.letter === expected[found.length]) {
            found.push(nextOpt);
            j = k + 1;
          } else {
            break;
          }
        }
        if (found.length === 4) {
          const ws = found.map(o => calcVisualTextWidth(o.text));
          const sum4 = ws.reduce((a, b) => a + b, 0);
          if (sum4 + 9 <= 66) {
            const sep = sum4 <= 38 ? '      ' : (sum4 <= 52 ? '    ' : '   ');
            out.push(found.map(o => o.text).join(sep));
            i = j;
            continue;
          }
          if (ws[0] + ws[1] + 4 <= 64 && ws[2] + ws[3] + 4 <= 64) {
            const sep1 = ws[0] + ws[1] <= 44 ? '      ' : '    ';
            const sep2 = ws[2] + ws[3] <= 44 ? '      ' : '    ';
            out.push(`${found[0].text}${sep1}${found[1].text}`);
            out.push(`${found[2].text}${sep2}${found[3].text}`);
            i = j;
            continue;
          }
        }
      }
    }
    out.push(lines[i]);
    i++;
  }

  return out.join('\n');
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

const INLINE_BLANK_TOKEN_RE = /(\[\[BLANK\]\]|(?<![A-Za-z0-9_])_{2,}\s*[①-⑩]\s*_{2,}(?![A-Za-z0-9_])|[①-⑩]\s*(?<![A-Za-z0-9_])_{3,}(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])_{3,}(?![A-Za-z0-9_])\s*[①-⑩]|(?<![A-Za-z0-9_])_{4,}(?![A-Za-z0-9_]))/g;

function measureInlineWidth(font, str, fontSize) {
  const norm = normalizeBlankBoxTokens(str);
  const parts = norm.split(INLINE_BLANK_TOKEN_RE);
  let total = 0;
  for (const part of parts) {
    if (!part) continue;
    if (part === '[[BLANK]]') {
      total += Math.max(48, fontSize * 6.4) + 5;
    } else if (/[①-⑩]/.test(part) && /_{2,}/.test(part)) {
      total += Math.max(54, Math.min(fontSize * 7.2, fontSize * 6.0)) + 4;
    } else if (/^_{4,}$/.test(part)) {
      total += Math.max(42, Math.min(fontSize * 10, part.length * fontSize * 0.65)) + 4;
    } else {
      try {
        total += font.widthOfTextAtSize(part, fontSize);
      } catch {
        total += part.length * fontSize * 0.6;
      }
    }
  }
  return total;
}

function wrapTextToWidth(font, text, fontSize, maxWidth) {
  const safe = sanitizeForFont(font, text);
  if (!safe) return [''];
  if (maxWidth <= fontSize) return [safe];
  // 将 [[BLANK]] / ①________ / ____①____ / ________ 视为不可拆分的原子单元，避免在编号与横线之间折行
  const atoms = [];
  for (const seg of safe.split(INLINE_BLANK_TOKEN_RE)) {
    if (!seg) continue;
    if (seg === '[[BLANK]]' || (/[①-⑩]/.test(seg) && /_{2,}/.test(seg)) || /^_{4,}$/.test(seg)) {
      atoms.push(seg);
    } else {
      atoms.push(...Array.from(seg));
    }
  }
  const lines = [];
  let cur = '';
  for (const ch of atoms) {
    const next = cur + ch;
    const w = measureInlineWidth(font, next, fontSize);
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

/** 清理大模型偶尔输出的 LaTeX 数学定界符与常见符号命令（$20<=x<50$ -> 20<=x<50，\le -> ≤） */
function cleanLatexMath(str) {
  let s = String(str || '');
  const convertExpr = (expr) => String(expr || '')
    .replace(/\\text\{([^{}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^{}]*)\}/g, '$1')
    .replace(/\\mathbf\{([^{}]*)\}/g, '$1')
    .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2')
    .replace(/\\leq\b|\\le\b/g, '≤')
    .replace(/\\geq\b|\\ge\b/g, '≥')
    .replace(/\\neq\b|\\ne\b/g, '≠')
    .replace(/\\times\b/g, '×')
    .replace(/\\div\b/g, '÷')
    .replace(/\\pm\b/g, '±')
    .replace(/\\cdot\b/g, '·')
    .replace(/\\approx\b/g, '≈')
    .replace(/\\infty\b/g, '∞')
    .replace(/\\leftarrow\b|\\gets\b/g, '←')
    .replace(/\\rightarrow\b|\\to\b/g, '→')
    .replace(/\\circ\b/g, '°')
    .replace(/\\,/g, ' ')
    .replace(/\\;/g, ' ')
    .replace(/\\!/g, '')
    .replace(/\\([%&_#{}])/g, '$1')
    .trim();

  s = s.replace(/\$\$([^$\n]+?)\$\$/g, (_, e) => convertExpr(e));
  s = s.replace(/\\\((.+?)\\\)/g, (_, e) => convertExpr(e));
  s = s.replace(/\\\[(.+?)\\\]/g, (_, e) => convertExpr(e));
  s = s.replace(/\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (_, e) => convertExpr(e));
  return s;
}

/** 解码大模型偶尔输出的 HTML 实体并剥离多余的 HTML 布局标签（如 <div>、<span>、<u>，保留 <br> 与 <!-- 注释 -->） */
function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/<\/?(?:div|span|p|u|b|strong|em|i|font|center|section|pre|code)\b[^>]*>/gi, '')
    .replace(/&nbsp;|&#160;|&ensp;|&emsp;|&thinsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function stripInlineMd(str) {
  return normalizeBlankBoxTokens(decodeHtmlEntities(cleanLatexMath(str)))
    .replace(/\\([*_~<>[\]|#`])/g, '$1')
    .replace(/(^|[\s（(，。；：、])\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*(?=$|[\s）)，。；：、])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

/** 在 PDF 单行内绘制支持 [[BLANK]] 空白长方形方框、带圈号居中横线（①________/____①____）与 ____ 连续实线划线的矢量文字 */
function drawTextWithBlankBoxes(page, font, text, x, y, size, color) {
  const norm = normalizeBlankBoxTokens(text);
  INLINE_BLANK_TOKEN_RE.lastIndex = 0;
  if (!INLINE_BLANK_TOKEN_RE.test(norm)) {
    page.drawText(norm, { x, y, size, font, color });
    return;
  }
  INLINE_BLANK_TOKEN_RE.lastIndex = 0;
  const parts = norm.split(INLINE_BLANK_TOKEN_RE);
  const boxW = Math.max(48, size * 6.4);
  const boxH = size * 1.15;
  let curX = x;
  for (const part of parts) {
    if (!part) continue;
    if (part === '[[BLANK]]') {
      curX += 2;
      page.drawRectangle({
        x: curX,
        y: y - size * 0.18,
        width: boxW,
        height: boxH,
        color: rgb(1, 1, 1),
        borderColor: rgb(0.15, 0.18, 0.22),
        borderWidth: 0.85
      });
      curX += boxW + 3;
    } else if (/[①-⑩]/.test(part) && /_{2,}/.test(part)) {
      // 带编号横线填空（如 ①________ 或 ____①____）：将 ①②③④ 放大并居中写在横线上方
      const num = part.match(/[①-⑩]/)[0];
      const lineW = Math.max(54, Math.min(size * 7.2, size * 6.0));
      const numSize = size * 1.32;
      curX += 2;
      page.drawLine({
        start: { x: curX, y: y - size * 0.16 },
        end: { x: curX + lineW, y: y - size * 0.16 },
        thickness: 0.9,
        color: rgb(0.15, 0.18, 0.22)
      });
      let numW = numSize;
      try {
        numW = font.widthOfTextAtSize(num, numSize);
      } catch {}
      const numX = curX + Math.max(0, (lineW - numW) / 2);
      page.drawText(num, { x: numX, y: y - size * 0.04, size: numSize, font, color });
      curX += lineW + 2;
    } else if (/^_{4,}$/.test(part)) {
      const lineW = Math.max(42, Math.min(size * 10, part.length * size * 0.65));
      curX += 2;
      page.drawLine({
        start: { x: curX, y: y - size * 0.12 },
        end: { x: curX + lineW, y: y - size * 0.12 },
        thickness: 0.85,
        color: rgb(0.15, 0.18, 0.22)
      });
      curX += lineW + 2;
    } else {
      page.drawText(part, { x: curX, y, size, font, color });
      try {
        curX += font.widthOfTextAtSize(part, size);
      } catch {
        curX += part.length * size * 0.6;
      }
    }
  }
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

function parseMarkdownBlocks(markdown, options = {}) {
  const preserveFigureHints = Boolean(options.preserveFigureHints);
  const sourcePage = Number(options.sourcePage) || 0;
  const rawLines = mergeShortChoiceOptions(String(markdown || '')).replace(/\r\n/g, '\n').split('\n');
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

    // 带框文字块（Markdown 引用块 > ...，对应原图带实线边框的解析/提示框）
    if (/^>\s?/.test(trimmed)) {
      const boxLines = [];
      while (i < rawLines.length && /^>\s?/.test(rawLines[i].trim())) {
        const content = stripInlineMd(rawLines[i].trim().replace(/^>\s?/, ''));
        if (content) boxLines.push(content);
        i++;
      }
      if (boxLines.length > 0) {
        blocks.push({ type: 'textbox', lines: boxLines });
      }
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

    // HTML 注释行（例如配图占位提示）：默认导出忽略；页面整理模式保留并标注原稿页码，提醒用户手动补全配图
    if (/^<!--[\s\S]*-->$/.test(trimmed)) {
      if (preserveFigureHints) {
        const inner = trimmed.replace(/^<!--\s*/, '').replace(/\s*-->$/, '').trim();
        if (inner && /(?:配图|流程图|示意图|插图|图形|图片)/.test(inner)) {
          const alreadyHasOrig = /原稿第\s*\d+\s*页/.test(inner);
          const tagText = (!alreadyHasOrig && sourcePage > 0)
            ? `原稿第 ${sourcePage} 页 · ${inner}`
            : inner;
          const rawComment = (!alreadyHasOrig && sourcePage > 0)
            ? `<!-- 配图位置（原稿第 ${sourcePage} 页）：${inner.replace(/^配图位置[:：]?\s*/, '')} -->`
            : trimmed;
          blocks.push({
            type: 'figure_hint',
            text: tagText,
            rawComment,
            sourcePage: sourcePage || (Number((inner.match(/原稿第\s*(\d+)\s*页/) || [])[1]) || 0)
          });
        }
      }
      i++;
      continue;
    }

    // 图片/配图行：![配图1](asset:fig_1) 或 ![配图1|65%](asset:fig_1) 或 data:image/...
    const imgM = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgM) {
      const rawAlt = imgM[1].trim();
      const rawSrc = imgM[2].trim();
      let alt = rawAlt;
      let widthPct = 42;
      const wm = rawAlt.match(/^(.*?)\|\s*(\d{1,3})%?$/);
      if (wm) {
        alt = wm[1].trim();
        widthPct = Math.max(15, Math.min(100, Number(wm[2]) || 42));
      }
      blocks.push({ type: 'image', alt, src: rawSrc, widthPct });
      i++;
      continue;
    }

    // 标题（支持 1~6 级 Markdown 标题 # ~ ######）
    const hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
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

  return mergeBrokenProseBlocks(blocks);
}

/**
 * 合并因 PDF 折行提取或跨行粘贴产生的碎裂正文段落（如 "用变量 status\n表示运\n动状态" 或 "“绿\n”"），
 * 严格跳过标题、新题目、选项、代码块与短小节名。
 */
function mergeBrokenProseBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 2) return blocks;
  const out = [];

  const joinProse = (a, b) => {
    const left = String(a || '').trimEnd();
    const right = String(b || '').trimStart();
    if (!left) return right;
    if (!right) return left;
    const lastCh = left[left.length - 1];
    const firstCh = right[0];
    // 孤立标点直接贴合；中英文交界在 ASCII 字母数字后加 1 空格，纯中文无缝衔接
    if (/^[”’"）)》】、，。！？；：]/.test(firstCh)) return left + right;
    if (/[A-Za-z0-9]/.test(lastCh) && /[A-Za-z0-9\u4e00-\u9fff]/.test(firstCh)) return `${left} ${right}`;
    if (/[\u4e00-\u9fff]/.test(lastCh) && /[A-Za-z0-9]/.test(firstCh)) return `${left} ${right}`;
    return left + right;
  };

  const isNewUnitStart = (s) =>
    /^(?:例\s*\d+|变式\s*\d*|练习\s*\d*|习题\s*\d*|思考\s*\d*|训练\s*\d*|真题\s*\d*|解析\s*[:：]|答案\s*[:：]|说明\s*[:：]|注意\s*[:：]|提示\s*[:：]|考点\s*[:：]|第[一二三四五六七八九十\d]+[讲章节题]|[一二三四五六七八九十]+[、.．]|\d+\s*[.．、]|[A-D]\s*[.．、]|[①-⑩]\s*[\u4e00-\u9fff]|[-*•]\s+)/.test(s);

  for (const blk of blocks) {
    const prev = out[out.length - 1];
    if (prev && prev.type === 'paragraph' && blk.type === 'paragraph') {
      const pt = String(prev.text || '').trim();
      const ct = String(blk.text || '').trim();
      // 1) 孤立收尾引号/标点（如“绿”后面的孤立 ”）始终并回上一行
      if (/^[”’"）)》】、，。！？；：]+$/.test(ct)) {
        prev.text = joinProse(pt, ct);
        continue;
      }
      // 2) 上一段在句中意外折断（非句末标点、非多选项同行、非短小节标题、非代码行），且下一段为续接正文
      const prevEndsTerminal = /[。！？：:）)》】]$/.test(pt);
      const prevIsMultiChoice = /(?:^|\s)A\s*[.．、].+\s+B\s*[.．、]/.test(pt);
      const prevIsShortHeading = /^(?:\d+\s*[.．、]|[一二三四五六七八九十]+[、.．])/.test(pt) && calcVisualTextWidth(pt) <= 44 && !/[，,；;。！？]/.test(pt);
      const prevLooksWrapped = calcVisualTextWidth(pt) >= 24 || /[，,、；“（(]$/.test(pt);
      if (
        !prevEndsTerminal &&
        !prevIsMultiChoice &&
        !prevIsShortHeading &&
        prevLooksWrapped &&
        !isNewUnitStart(ct) &&
        !isPythonCodeLine(pt) &&
        !isPythonCodeLine(ct)
      ) {
        prev.text = joinProse(pt, ct);
        continue;
      }
    }
    out.push(blk);
  }
  return out;
}

/** 计算给定缩放因子下整页排版所需总高度，用于自动适配页面不裁切 */
function layoutMarkdownForPage(blocks, font, pageW, marginX, baseFontSize, embeddedImagesMap = null, availH = 700, imgScale = 1.0) {
  const contentW = pageW - marginX * 2;
  const items = [];
  let totalH = 0;

  for (const blk of blocks) {
    if (blk.type === 'heading') {
      const size = blk.level === 1 ? baseFontSize * 1.48 : (blk.level === 2 ? baseFontSize * 1.18 : (blk.level === 3 ? baseFontSize * 1.08 : baseFontSize * 1.03));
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
      const size = Math.max(8, baseFontSize * 0.94);
      const lh = size * 1.48;
      const pad = 9;
      const indentUnit = size * 1.45; // 每 4 空格缩进约 1.45 倍字高，在仿宋/等线字体下层次非常清晰
      const wrapped = [];
      for (const cl of blk.lines) {
        const expanded = String(cl || '').replace(/\t/g, '    ');
        const lm = expanded.match(/^( *)(.*)$/);
        const leadSpaces = lm ? lm[1].length : 0;
        const body = lm ? lm[2] : expanded;
        const indentX = Math.min(contentW * 0.45, (leadSpaces / 4) * indentUnit);
        if (!body) {
          wrapped.push({ text: '', indentX: 0 });
        } else {
          const parts = wrapTextToWidth(font, body, size, Math.max(size * 4, contentW - pad * 2 - indentX));
          parts.forEach((pt, idx) => wrapped.push({ text: pt, indentX: idx === 0 ? indentX : indentX + indentUnit * 0.5 }));
        }
      }
      const boxH = Math.max(lh, wrapped.length * lh) + pad * 2;
      const gapTop = baseFontSize * 0.25;
      const gapBot = baseFontSize * 0.45;
      const h = gapTop + boxH + gapBot;
      items.push({ ...blk, size, lh, pad, wrapped, boxH, gapTop, gapBot, h });
      totalH += h;
    } else if (blk.type === 'textbox') {
      const size = Math.max(8, baseFontSize * 0.96);
      const lh = size * 1.48;
      const padX = 10;
      const padY = 8;
      const wrapped = [];
      for (const tl of blk.lines) {
        wrapped.push(...wrapTextToWidth(font, tl, size, Math.max(size * 4, contentW - padX * 2)));
      }
      const boxH = Math.max(lh, wrapped.length * lh) + padY * 2;
      const gapTop = baseFontSize * 0.25;
      const gapBot = baseFontSize * 0.42;
      const h = gapTop + boxH + gapBot;
      items.push({ ...blk, size, lh, padX, padY, wrapped, boxH, gapTop, gapBot, h });
      totalH += h;
    } else if (blk.type === 'table') {
      const size = Math.max(7.5, baseFontSize * 0.92);
      const lh = size * 1.38;
      const padX = 5;
      const padY = 4;

      // 按各列实际文本最大宽度智能分配列宽；若有多列代码单元格则均衡分配列宽，避免一列过窄折行
      const maxColNeed = new Array(blk.colCount).fill(size * 2.5);
      const allRows = [blk.headers, ...blk.rows];
      let codeColCount = 0;
      for (let c = 0; c < blk.colCount; c++) {
        const colHasCode = allRows.some(r => {
          const parts = String(r[c] || '').split(/<br\s*\/?>|\n/i);
          return parts.length >= 2 && parts.filter(sl => isPythonCodeLine(sl)).length >= 2;
        });
        if (colHasCode) codeColCount++;
      }
      for (const row of allRows) {
        for (let c = 0; c < blk.colCount; c++) {
          const cellLines = String(row[c] || '').split(/<br\s*\/?>|\n/i);
          for (const cl of cellLines) {
            const cellText = sanitizeForFont(font, cl.trim());
            let tw = size * 2;
            try {
              tw = font.widthOfTextAtSize(cellText, size);
            } catch (_) {}
            maxColNeed[c] = Math.max(maxColNeed[c], Math.min(contentW * 0.5, tw + padX * 2 + 12));
          }
        }
      }
      const sumNeed = maxColNeed.reduce((a, b) => a + b, 0) || 1;
      const colWidths = (codeColCount >= 2 && codeColCount === blk.colCount)
        ? new Array(blk.colCount).fill(contentW / blk.colCount)
        : maxColNeed.map(v => (v / sumNeed) * contentW);

      const indentUnit = size * 0.95;
      const layoutRows = allRows.map((row, rIdx) => {
        const wrappedCells = row.map((cell, c) => {
          const maxCellW = Math.max(size, colWidths[c] - padX * 2);
          const rawSub = String(cell || '').split(/<br\s*\/?>|\n/i);
          const pyHits = rawSub.filter(sl => isPythonCodeLine(sl)).length;
          const isCodeCell = rawSub.length >= 2 && pyHits >= Math.max(2, Math.ceil(rawSub.length * 0.6));
          const subLines = isCodeCell ? indentPythonLines(rawSub) : rawSub;
          const outLines = [];
          for (const sl of subLines) {
            if (isCodeCell) {
              const expanded = String(sl || '').replace(/\t/g, '    ');
              const lm = expanded.match(/^( *)(.*)$/);
              const leadSpaces = lm ? lm[1].length : 0;
              const body = lm ? lm[2].trim() : expanded.trim();
              const indentX = Math.min(maxCellW * 0.45, (leadSpaces / 4) * indentUnit);
              if (!body) continue;
              const parts = wrapTextToWidth(font, body, size, Math.max(size * 3, maxCellW - indentX));
              parts.forEach((pt, idx) => outLines.push({ text: pt, indentX: idx === 0 ? indentX : indentX + indentUnit * 0.4, isCode: true }));
            } else {
              const parts = wrapTextToWidth(font, sl.trim(), size, maxCellW);
              parts.forEach(pt => outLines.push({ text: pt, indentX: 0, isCode: false }));
            }
          }
          return outLines.length ? outLines : [{ text: '', indentX: 0, isCode: false }];
        });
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
        const safeImgScale = Math.max(0.5, Math.min(1.0, Number(imgScale) || 1.0));
        const natW = Math.max(1, imgObj.width);
        const natH = Math.max(1, imgObj.height);
        const aspect = natW / natH;

        // 按宽高比自适应尺寸：竖/方形流程图保持紧凑不占半页；横向宽图（如 4 栏 A/B/C/D 代码选项图）保证足够宽度清晰可读
        let effectivePct = Math.max(15, Math.min(100, Number(blk.widthPct) || 42));
        if (effectivePct >= 34) {
          if (aspect >= 2.2) effectivePct = Math.max(effectivePct, 84);
          else if (aspect >= 1.6) effectivePct = Math.max(effectivePct, 66);
        }

        const maxW = contentW * (effectivePct / 100) * safeImgScale;
        const heightFactor = aspect >= 1.6
          ? Math.min(0.36, Math.max(0.24, (effectivePct / 100) * 0.40))
          : Math.min(0.38, Math.max(0.22, (effectivePct / 100) * 0.46));
        const maxH = Math.max(95, availH * heightFactor * safeImgScale);
        const maxScaleCap = aspect >= 2.0 ? 1.15 : 0.92;
        const ratio = Math.min(maxW / natW, maxH / natH, maxScaleCap * safeImgScale);
        const drawW = natW * ratio;
        const drawH = natH * ratio;
        const gapTop = baseFontSize * 0.3;
        const gapBot = baseFontSize * 0.4;
        const h = gapTop + drawH + gapBot;
        items.push({ ...blk, imgObj, drawW, drawH, gapTop, gapBot, h });
        totalH += h;
      }
    } else if (blk.type === 'figure_hint') {
      const size = Math.max(8.5, baseFontSize * 0.86);
      const lh = size * 1.42;
      const padX = 10;
      const padY = 6;
      const label = `【待补配图】${blk.text || '请切换到“保留原稿”框选补图'}`;
      const wrapped = wrapTextToWidth(font, label, size, Math.max(size * 6, contentW - padX * 2));
      const boxH = Math.max(lh, wrapped.length * lh) + padY * 2;
      const gapTop = baseFontSize * 0.25;
      const gapBot = baseFontSize * 0.4;
      const h = gapTop + boxH + gapBot;
      items.push({ ...blk, size, lh, padX, padY, wrapped, boxH, gapTop, gapBot, h });
      totalH += h;
    } else if (blk.type === 'hr') {
      const h = baseFontSize * 0.9;
      items.push({ ...blk, h });
      totalH += h;
    }
  }

  return { items, totalH };
}

/** 将单页/连续流的排版结果绘制到 PDF 页面（返回新增页数） */
function drawLaidItemsToDoc(outDoc, laidItems, font, pageW, pageH, marginX, marginY) {
  const createBlankPage = () => {
    const p = outDoc.addPage([pageW, pageH]);
    p.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(1, 1, 1) });
    return p;
  };

  let pagesAdded = 1;
  let page = createBlankPage();
  let cursorY = pageH - marginY;
  const textColor = rgb(0.06, 0.06, 0.07);
  const borderColor = rgb(0.25, 0.27, 0.31);
  const headerBg = rgb(0.955, 0.965, 0.98);

  const ensureSpace = (neededH) => {
    if (cursorY - neededH < marginY && cursorY < pageH - marginY - 10) {
      page = createBlankPage();
      cursorY = pageH - marginY;
      pagesAdded++;
    }
  };

  for (const item of laidItems) {
    if (item.type === 'heading') {
      ensureSpace(item.h);
      if (cursorY < pageH - marginY - 2) cursorY -= item.gapTop;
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
        drawTextWithBlankBoxes(page, font, line, marginX, cursorY - item.size * 0.9, item.size, textColor);
        cursorY -= item.lh;
      }
      cursorY -= item.gapBot;
    } else if (item.type === 'code') {
      ensureSpace(item.h);
      if (cursorY < pageH - marginY - 2) cursorY -= item.gapTop;
      page.drawRectangle({
        x: marginX,
        y: cursorY - item.boxH,
        width: pageW - marginX * 2,
        height: item.boxH,
        color: rgb(0.975, 0.982, 0.992),
        borderColor: rgb(0.32, 0.36, 0.44),
        borderWidth: 0.85
      });
      let cy = cursorY - item.pad;
      for (const lineObj of item.wrapped) {
        const txt = typeof lineObj === 'string' ? lineObj : lineObj.text;
        const ind = typeof lineObj === 'string' ? 0 : (lineObj.indentX || 0);
        if (txt) {
          drawTextWithBlankBoxes(page, font, txt, marginX + item.pad + ind, cy - item.size * 0.9, item.size, rgb(0.08, 0.12, 0.2));
        }
        cy -= item.lh;
      }
      cursorY -= item.boxH + item.gapBot;
    } else if (item.type === 'textbox') {
      ensureSpace(item.h);
      if (cursorY < pageH - marginY - 2) cursorY -= item.gapTop;
      page.drawRectangle({
        x: marginX,
        y: cursorY - item.boxH,
        width: pageW - marginX * 2,
        height: item.boxH,
        color: rgb(1, 1, 1),
        borderColor: rgb(0.22, 0.25, 0.3),
        borderWidth: 0.85
      });
      let cy = cursorY - item.padY;
      for (const line of item.wrapped) {
        if (line) {
          drawTextWithBlankBoxes(page, font, line, marginX + item.padX, cy - item.size * 0.9, item.size, textColor);
        }
        cy -= item.lh;
      }
      cursorY -= item.boxH + item.gapBot;
    } else if (item.type === 'table') {
      if (cursorY < pageH - marginY - 2) cursorY -= item.gapTop;
      const tableW = pageW - marginX * 2;

      for (const row of item.layoutRows) {
        if (cursorY - row.rowH < marginY && cursorY < pageH - marginY - 10) {
          page = createBlankPage();
          cursorY = pageH - marginY;
          pagesAdded++;
        }
        const rowTop = cursorY;
        const rowBot = cursorY - row.rowH;

        if (row.isHeader) {
          page.drawRectangle({
            x: marginX,
            y: rowBot,
            width: tableW,
            height: row.rowH,
            color: headerBg
          });
        }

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
          const lines = row.wrappedCells[c] || [{ text: '', indentX: 0, isCode: false }];
          const textBlockH = lines.length * item.lh;
          const isCodeCell = lines.some(l => l && l.isCode);
          let ty = isCodeCell ? (rowTop - item.padY) : (rowTop - (row.rowH - textBlockH) / 2);
          for (const lObj of lines) {
            const l = typeof lObj === 'string' ? lObj : (lObj.text || '');
            const ind = typeof lObj === 'string' ? 0 : (lObj.indentX || 0);
            if (l) {
              let tw = 0;
              try { tw = font.widthOfTextAtSize(l.replace(/\[\[BLANK\]\]/g, '      '), item.size); } catch (_) {}
              const centerCell = !isCodeCell && (row.isHeader || (lines.length === 1 && tw < cw * 0.72));
              const tx = centerCell ? cx + (cw - tw) / 2 : cx + item.padX + ind;
              drawTextWithBlankBoxes(page, font, l, tx, ty - item.size * 0.88, item.size, textColor);
            }
            ty -= item.lh;
          }
          cx += cw;
        }

        cursorY = rowBot;
      }
      cursorY -= item.gapBot;
    } else if (item.type === 'image' && item.imgObj) {
      ensureSpace(item.h);
      if (cursorY < pageH - marginY - 2) cursorY -= item.gapTop;
      const imgX = marginX + Math.max(0, (pageW - marginX * 2 - item.drawW) / 2);
      page.drawImage(item.imgObj, {
        x: imgX,
        y: cursorY - item.drawH,
        width: item.drawW,
        height: item.drawH
      });
      cursorY -= item.drawH + item.gapBot;
    } else if (item.type === 'figure_hint') {
      ensureSpace(item.h);
      if (cursorY < pageH - marginY - 2) cursorY -= item.gapTop;
      page.drawRectangle({
        x: marginX,
        y: cursorY - item.boxH,
        width: pageW - marginX * 2,
        height: item.boxH,
        color: rgb(1, 0.972, 0.925),
        borderColor: rgb(0.91, 0.56, 0.24),
        borderWidth: 0.9,
        borderDashArray: [4, 3]
      });
      let cy = cursorY - item.padY;
      for (const line of item.wrapped) {
        if (line) {
          drawTextWithBlankBoxes(page, font, line, marginX + item.padX, cy - item.size * 0.88, item.size, rgb(0.62, 0.26, 0.06));
        }
        cy -= item.lh;
      }
      cursorY -= item.boxH + item.gapBot;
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

  return pagesAdded;
}

/** 将结构化块数组还原为标准 Markdown（供页面整理后回写可编辑草稿） */
function serializeBlocksToMarkdown(blocks, mergedAssets = {}) {
  const pageAssets = {};
  let figIdx = 0;
  const assetKeyMap = new Map();
  const out = [];

  for (const blk of blocks) {
    if (blk.type === 'heading') {
      out.push(`${'#'.repeat(Math.max(1, Math.min(6, blk.level || 2)))} ${blk.text}`);
    } else if (blk.type === 'paragraph') {
      out.push(blk.text);
    } else if (blk.type === 'code') {
      out.push('```python\n' + (blk.lines || []).join('\n') + '\n```');
    } else if (blk.type === 'textbox') {
      out.push((blk.lines || []).map(l => `> ${l}`).join('\n'));
    } else if (blk.type === 'table') {
      const headers = blk.headers || [];
      const colCount = Math.max(1, blk.colCount || headers.length);
      const escCell = (c) => String(c || '').replace(/\|/g, '\\|');
      const headLine = `| ${Array.from({ length: colCount }, (_, i) => escCell(headers[i])).join(' | ')} |`;
      const sepLine = `| ${Array(colCount).fill('---').join(' | ')} |`;
      const rowLines = (blk.rows || []).map(r => `| ${Array.from({ length: colCount }, (_, i) => escCell(r[i])).join(' | ')} |`);
      out.push([headLine, sepLine, ...rowLines].join('\n'));
    } else if (blk.type === 'image') {
      let src = blk.src || '';
      if (src.startsWith('asset:')) {
        const origKey = src.slice(6).trim();
        let localKey = assetKeyMap.get(origKey);
        if (!localKey) {
          figIdx++;
          localKey = `fig_${figIdx}`;
          assetKeyMap.set(origKey, localKey);
          if (mergedAssets[origKey]) pageAssets[localKey] = mergedAssets[origKey];
        }
        src = `asset:${localKey}`;
      }
      const alt = blk.alt || `配图${figIdx || 1}`;
      const wPct = Math.max(15, Math.min(100, Number(blk.widthPct) || 42));
      out.push(`![${alt}|${wPct}%](${src})`);
    } else if (blk.type === 'figure_hint') {
      out.push(blk.rawComment || `<!-- ${blk.text || '配图位置：请手动框选或上传配图'} -->`);
    } else if (blk.type === 'hr') {
      out.push('---');
    }
  }

  return { markdown: out.join('\n\n'), assets: pageAssets };
}

/** 合并跨页截断的相邻 Python 代码块（自动补齐跨页续接缩进） */
function mergeSplitCodeBlocks(prevLines, nextLines) {
  const prev = (prevLines || []).map(l => String(l || '').replace(/\t/g, '    '));
  const next = (nextLines || []).map(l => String(l || '').replace(/\t/g, '    '));
  const prevNonEmpty = prev.filter(l => l.trim().length > 0);
  const nextNonEmpty = next.filter(l => l.trim().length > 0);
  if (!prevNonEmpty.length) return next;
  if (!nextNonEmpty.length) return prev;

  const lastPrev = prevNonEmpty[prevNonEmpty.length - 1];
  const lastPrevIndent = (lastPrev.match(/^ */) || [''])[0].length;
  const firstNext = nextNonEmpty[0];
  const firstNextIndent = (firstNext.match(/^ */) || [''])[0].length;

  // 若上一页代码以冒号（如 else: / if ...: / while ...:）结束，且下一页首行未缩进，则整体按块层级向右补齐缩进
  if (lastPrev.trim().endsWith(':') && firstNextIndent <= lastPrevIndent) {
    const needShift = (lastPrevIndent + 4) - firstNextIndent;
    const shiftedNext = next.map(l => {
      if (!l.trim()) return '';
      const trimmed = l.trim();
      // 若已回到顶级语句（如 print / def / 主流程赋值且原缩进为 0 且不是首行）保持合理缩进，交给缩进器微调
      if (/^(?:def |class )/.test(trimmed)) return trimmed;
      return ' '.repeat(needShift) + l;
    });
    return [...prev, ...shiftedNext];
  }
  return [...prev, ...next];
}

/** 判断某排版项是否为新题目/新小节起点 */
function isQuestionOrSectionStart(item) {
  if (!item) return false;
  if (item.type === 'heading') return true;
  if (item.type === 'paragraph') {
    const t = String(item.text || '').trim();
    if (/^(?:例\s*\d+|变式\s*\d*|练习\s*\d*|习题\s*\d*|思考\s*\d*|训练\s*\d*|真题\s*\d*|第[一二三四五六七八九十\d]+[讲章节题]|[一二三四五六七八九十]+[、.．]|\d+\s*[.．、]\s*[\u4e00-\u9fff【\[（(])/.test(t)) {
      return true;
    }
  }
  return false;
}

/**
 * 页面智能整理（跨页前移填补空白 + 整题与代码尽量不拆页）
 * - 将 [startPage, endPage] 范围内的内容合并为连续流，自动拼接跨页截断的 Python 代码块
 * - 按“题目/小节”打包成逻辑单元，尽量让同一道题的题干、代码、配图、选项完整留在同一页内
 * - 范围之外的页面原封不动复制保留，同时返回重排后每页最新的 Markdown 与配图草稿
 */
async function reflowMarkdownPagesToVectorPdf(srcBytes, options = {}) {
  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const srcTotalPages = srcDoc.getPageCount();
  const startPage = Math.max(1, Math.min(srcTotalPages, Math.floor(Number(options.startPage) || 1)));
  const endPage = Math.max(startPage, Math.min(srcTotalPages, Math.floor(Number(options.endPage) || srcTotalPages)));
  const markdownByPage = (options.markdownByPage && typeof options.markdownByPage === 'object') ? options.markdownByPage : {};
  const assetsByPage = (options.assetsByPage && typeof options.assetsByPage === 'object') ? options.assetsByPage : {};
  const keepQuestionTogether = options.keepQuestionTogether !== false;
  const mergeSplitCode = options.mergeSplitCode !== false;
  const keepFigureHints = options.keepFigureHints !== false;
  const maxImageWidthPct = Number(options.maxImageWidthPct) > 0
    ? Math.max(20, Math.min(85, Math.round(Number(options.maxImageWidthPct))))
    : 0;

  const outDoc = await PDFDocument.create();
  outDoc.registerFontkit(fontkit);
  const { bytes: fontBytes } = getFontBytes(options.fontId || '');
  const font = await outDoc.embedFont(fontBytes, { subset: true });
  const userBaseFontSize = Math.max(8, Math.min(18, Number(options.baseFontSize) || 13.5));

  // 1) 复制 startPage 之前未参与整理的页面
  for (let i = 0; i < startPage - 1; i++) {
    const [copied] = await outDoc.copyPages(srcDoc, [i]);
    outDoc.addPage(copied);
  }

  // 2) 以 startPage 的纸张尺寸为基准（常见 A4 纵向）
  const refPage = srcDoc.getPage(startPage - 1);
  const rawCrop = refPage.getCropBox();
  const rawMedia = refPage.getMediaBox();
  const box = (rawCrop && rawCrop.width > 0 && rawCrop.height > 0) ? rawCrop : rawMedia;
  const rot = ((refPage.getRotation().angle % 360) + 360) % 360;
  const pageW = (rot === 90 || rot === 270) ? box.height : box.width;
  const pageH = (rot === 90 || rot === 270) ? box.width : box.height;
  const marginX = Math.max(32, Math.round(pageW * 0.085));
  const marginY = Math.max(34, Math.round(pageH * 0.06));
  const availH = pageH - marginY * 2;

  // 3) 收集并合并 [startPage, endPage] 的全部块与配图（按来源页命名空间防配图 ID 冲突）
  const mergedAssets = {};
  const allBlocks = [];

  for (let p = startPage; p <= endPage; p++) {
    let md = String(markdownByPage[String(p)] || markdownByPage[p] || '').trim();
    if (!md) continue;
    const pAssets = assetsByPage[String(p)] || assetsByPage[p] || {};
    md = md.replace(/\(asset:([^)]+)\)/g, (_, rawKey) => {
      const k = rawKey.trim();
      const nsKey = `r${p}_${k}`;
      if (pAssets[k]) mergedAssets[nsKey] = pAssets[k];
      return `(asset:${nsKey})`;
    });

    const pageBlocks = parseMarkdownBlocks(autoFormatPythonBlocks(md), {
      preserveFigureHints: keepFigureHints,
      sourcePage: p
    });
    if (!pageBlocks.length) continue;

    if (mergeSplitCode && allBlocks.length > 0 && allBlocks[allBlocks.length - 1].type === 'code' && pageBlocks[0].type === 'code') {
      allBlocks[allBlocks.length - 1].lines = mergeSplitCodeBlocks(allBlocks[allBlocks.length - 1].lines, pageBlocks[0].lines);
      allBlocks.push(...pageBlocks.slice(1));
    } else {
      allBlocks.push(...pageBlocks);
    }
  }

  if (allBlocks.length === 0) {
    throw new Error('选定页码范围内没有可整理的文字内容');
  }

  // 4) 预嵌入所有配图
  const embeddedImagesMap = new Map();
  for (const blk of allBlocks) {
    if (blk.type !== 'image' || embeddedImagesMap.has(blk.src)) continue;
    let dataUrl = '';
    if (blk.src.startsWith('asset:')) {
      dataUrl = mergedAssets[blk.src.slice(6).trim()] || '';
    } else if (blk.src.startsWith('data:image/')) {
      dataUrl = blk.src;
    }
    const m = typeof dataUrl === 'string' ? dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i) : null;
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

  // 合并跨页可能碎裂的正文段落，并按每张图片的真实宽高比智能设定宽度（竖/方流程图紧凑、横向宽图自动保持清晰宽度）
  const healedBlocks = mergeBrokenProseBlocks(allBlocks);
  if (maxImageWidthPct > 0) {
    for (const blk of healedBlocks) {
      if (blk.type !== 'image') continue;
      const imgObj = embeddedImagesMap.get(blk.src);
      const aspect = imgObj ? (Math.max(1, imgObj.width) / Math.max(1, imgObj.height)) : 1.0;
      if (aspect >= 2.2) {
        blk.widthPct = Math.max(Number(blk.widthPct) || 84, 84);
      } else if (aspect >= 1.6) {
        blk.widthPct = Math.max(Math.min(Number(blk.widthPct) || 68, 76), 66);
      } else {
        blk.widthPct = Math.min(Number(blk.widthPct) || maxImageWidthPct, maxImageWidthPct);
      }
    }
  }

  // 5) 按统一字号测算每个块的精确排版高度
  const laid = layoutMarkdownForPage(healedBlocks, font, pageW, marginX, userBaseFontSize, embeddedImagesMap, availH, 1.0);
  const allItems = laid.items;

  // 6) 构建「整题不拆页」逻辑单元
  const units = [];
  if (keepQuestionTogether) {
    let curUnit = [];
    for (const it of allItems) {
      if (isQuestionOrSectionStart(it) && curUnit.length > 0) {
        // 若当前单元仅有小节标题（尚未跟题目内容），让标题紧贴下一道题，不孤立在页尾
        const onlyHeadings = curUnit.every(u => u.type === 'heading');
        if (!onlyHeadings) {
          units.push(curUnit);
          curUnit = [];
        }
      }
      curUnit.push(it);
    }
    if (curUnit.length > 0) units.push(curUnit);
  } else {
    // 紧凑模式：仅保证标题不孤立在页尾，其余逐块前移填满空白
    let idx = 0;
    while (idx < allItems.length) {
      if (allItems[idx].type === 'heading' && idx + 1 < allItems.length) {
        units.push([allItems[idx], allItems[idx + 1]]);
        idx += 2;
      } else {
        units.push([allItems[idx]]);
        idx++;
      }
    }
  }

  // 7) 智能分页装箱：前页放得下整题就往前挪，放不下整题且单页能放下就整题移到下一页开头
  const pageBuckets = [];
  let curBucket = [];
  let curUsedH = 0;

  const flushBucket = () => {
    if (curBucket.length > 0) {
      pageBuckets.push(curBucket);
      curBucket = [];
      curUsedH = 0;
    }
  };

  const itemEffectiveH = (it, isFirstOnPage) => {
    const gt = (isFirstOnPage && it.gapTop) ? it.gapTop : 0;
    return Math.max(0, (it.h || 0) - gt);
  };

  const pushSingleItem = (it) => {
    const effH = itemEffectiveH(it, curBucket.length === 0);
    if (curBucket.length > 0 && curUsedH + effH > availH) {
      flushBucket();
    }
    const finalH = itemEffectiveH(it, curBucket.length === 0);
    curBucket.push(it);
    curUsedH += finalH;
  };

  for (const unit of units) {
    const unitRawH = unit.reduce((acc, it) => acc + (it.h || 0), 0);
    const unitFirstPageH = unitRawH - ((unit[0] && unit[0].gapTop) ? unit[0].gapTop : 0);
    const unitCurPageH = curBucket.length === 0 ? unitFirstPageH : unitRawH;

    if (curUsedH + unitCurPageH <= availH) {
      // 当前页剩余空间足够放下整道题 -> 直接前移填充当前页空白
      for (const it of unit) {
        curBucket.push(it);
      }
      curUsedH += unitCurPageH;
    } else if (unitFirstPageH <= availH) {
      // 当前页放不下整题，但下一页能完整放下整题 -> 整题移到下一页，绝不把代码劈成两半
      flushBucket();
      for (const it of unit) {
        curBucket.push(it);
      }
      curUsedH = unitFirstPageH;
    } else {
      // 超长单题（整题超过一整页）：逐块放置，但尽量让题干行与紧随的代码块/表格/配图待在一起
      for (let k = 0; k < unit.length; k++) {
        const it = unit[k];
        const nextIt = unit[k + 1];
        if ((it.type === 'paragraph' || it.type === 'heading') && nextIt && (nextIt.type === 'code' || nextIt.type === 'table' || nextIt.type === 'image' || nextIt.type === 'textbox')) {
          const pairH = itemEffectiveH(it, curBucket.length === 0) + (nextIt.h || 0);
          const pairFreshH = itemEffectiveH(it, true) + (nextIt.h || 0);
          if (curBucket.length > 0 && curUsedH + pairH > availH && pairFreshH <= availH) {
            flushBucket();
          }
        }
        pushSingleItem(it);
      }
    }
  }
  flushBucket();

  // 8) 逐页绘制整理后的矢量页面，并同步生成每页对应的可编辑 Markdown 与配图草稿，统计待补配图清单
  const rangePages = [];
  const pendingFigures = [];
  let outRangePageCount = 0;
  for (const bucket of pageBuckets) {
    const pageNum = startPage + outRangePageCount;
    const added = drawLaidItemsToDoc(outDoc, bucket, font, pageW, pageH, marginX, marginY);
    const serialized = serializeBlocksToMarkdown(bucket, mergedAssets);
    for (const it of bucket) {
      if (it.type === 'figure_hint') {
        pendingFigures.push({
          pageNum,
          sourcePage: it.sourcePage || 0,
          hint: it.text || '待补配图'
        });
      }
    }
    rangePages.push({
      pageNum,
      markdown: serialized.markdown,
      assets: serialized.assets
    });
    // 若个别超大表格意外跨出额外页，补空占位确保页码严格对齐
    for (let extra = 1; extra < added; extra++) {
      rangePages.push({
        pageNum: pageNum + extra,
        markdown: '',
        assets: {}
      });
    }
    outRangePageCount += added;
  }

  // 9) 复制 endPage 之后未参与整理的页面
  for (let i = endPage; i < srcTotalPages; i++) {
    const [copied] = await outDoc.copyPages(srcDoc, [i]);
    outDoc.addPage(copied);
  }

  const outBytes = Buffer.from(await outDoc.save({ useObjectStreams: false }));
  return {
    pdfBytes: outBytes,
    startPage,
    endPage,
    oldRangeCount: endPage - startPage + 1,
    newRangeCount: outRangePageCount,
    totalPages: outDoc.getPageCount(),
    rangePages,
    pendingFigures
  };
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
    const blocks = parseMarkdownBlocks(autoFormatPythonBlocks(md));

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

    // 优先保证用户所选字号清晰统一：
    // 1) 若略微超出单页高度，先适度缩放配图（最低 0.78），再极轻微收紧字号（最多缩小 1.5pt，绝不压成极小字）
    // 2) 若内容本身确实超过一页，则恢复用户原定大字号自然顺延下一页，保证各页字号一致美观
    const hasImages = embeddedImagesMap.size > 0;
    const minFontSize = Math.max(9.5, +(userBaseFontSize - 1.5).toFixed(2));
    let fontSize = userBaseFontSize;
    let imgScale = 1.0;
    let laid = layoutMarkdownForPage(blocks, font, pageW, marginX, fontSize, embeddedImagesMap, availH, imgScale);

    if (laid.totalH > availH && hasImages) {
      while (laid.totalH > availH && imgScale > 0.78) {
        imgScale = +(imgScale - 0.06).toFixed(2);
        laid = layoutMarkdownForPage(blocks, font, pageW, marginX, fontSize, embeddedImagesMap, availH, imgScale);
      }
    }
    while (laid.totalH > availH && fontSize > minFontSize) {
      fontSize = +(fontSize - 0.5).toFixed(2);
      laid = layoutMarkdownForPage(blocks, font, pageW, marginX, fontSize, embeddedImagesMap, availH, imgScale);
    }
    // 若即便微调后仍需分页，则恢复用户设定的原字号自然分页，避免文字被白白压小
    if (laid.totalH > availH) {
      fontSize = userBaseFontSize;
      imgScale = hasImages ? 0.92 : 1.0;
      laid = layoutMarkdownForPage(blocks, font, pageW, marginX, fontSize, embeddedImagesMap, availH, imgScale);
    }

    drawLaidItemsToDoc(outDoc, laid.items, font, pageW, pageH, marginX, marginY);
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
  renderMarkdownPagesToVectorPdf,
  reflowMarkdownPagesToVectorPdf
};
