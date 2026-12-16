const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { db, BOOKS_DIR, GENERATED_DIR } = require('./database');

const SETTINGS_KEY = 'baidu_sync';
const CHUNK_SIZE = 4 * 1024 * 1024; // 百度网盘开放平台标准分片大小 4MB

const DEFAULT_CONFIG = {
  mode: 'local', // 'local' (百度网盘同步空间本地目录) | 'openapi' (百度网盘开放平台 API)
  localDir: '',
  includeGenerated: true,
  includeBooks: true,
  autoPushOnChange: false,
  autoPullOnStartup: false,
  // Open API 参数（仅存本地 SQLite，不上传 GitHub）
  appKey: '',
  secretKey: '',
  accessToken: '',
  refreshToken: '',
  tokenExpiresAt: 0,
  remoteDir: '/apps/dianzikeben'
};

function safeParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function getSyncConfig() {
  const row = db.prepare('SELECT value FROM eb_settings WHERE key = ?').get(SETTINGS_KEY);
  const saved = row ? safeParse(row.value, {}) : {};
  const merged = { ...DEFAULT_CONFIG, ...saved };
  // 允许通过环境变量覆盖本地同步目录或 Token（方便换电脑/脚本部署）
  if (!merged.localDir && process.env.BAIDU_SYNC_DIR) {
    merged.localDir = process.env.BAIDU_SYNC_DIR;
  }
  if (!merged.accessToken && process.env.BAIDU_ACCESS_TOKEN) {
    merged.accessToken = process.env.BAIDU_ACCESS_TOKEN;
  }
  return merged;
}

function saveSyncConfig(patch = {}) {
  const cur = getSyncConfig();
  const next = {
    ...cur,
    ...patch,
    mode: patch.mode === 'openapi' ? 'openapi' : (patch.mode === 'local' ? 'local' : cur.mode),
    localDir: typeof patch.localDir === 'string' ? patch.localDir.trim() : cur.localDir,
    remoteDir: typeof patch.remoteDir === 'string' && patch.remoteDir.trim()
      ? '/' + patch.remoteDir.trim().replace(/^\/+|\/+$/g, '')
      : cur.remoteDir
  };
  db.prepare(`
    INSERT INTO eb_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function getPublicSyncConfig() {
  const cfg = getSyncConfig();
  return {
    ...cfg,
    hasSecretKey: Boolean(cfg.secretKey),
    hasAccessToken: Boolean(cfg.accessToken),
    hasRefreshToken: Boolean(cfg.refreshToken),
    secretKey: cfg.secretKey ? '********' : '',
    accessToken: cfg.accessToken ? `${cfg.accessToken.slice(0, 8)}...${cfg.accessToken.slice(-6)}` : '',
    refreshToken: cfg.refreshToken ? '********' : ''
  };
}

/** 自动探测本机常见的百度网盘同步空间目录 */
function detectLocalBaiduDirs() {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'BaiduSyncdisk'),
    path.join(home, '百度网盘同步空间'),
    path.join(home, 'Documents', 'BaiduSyncdisk'),
    path.join(home, 'Desktop', 'BaiduSyncdisk')
  ];
  for (const drive of ['C:', 'D:', 'E:', 'F:']) {
    candidates.push(
      path.join(drive + path.sep, 'BaiduSyncdisk'),
      path.join(drive + path.sep, '百度网盘同步空间'),
      path.join(drive + path.sep, 'BaiduNetdisk', 'sync')
    );
  }
  const found = [];
  const seen = new Set();
  for (const p of candidates) {
    const norm = path.resolve(p);
    if (seen.has(norm)) continue;
    seen.add(norm);
    try {
      if (fs.existsSync(norm) && fs.statSync(norm).isDirectory()) {
        found.push(path.join(norm, '电子课本同步'));
      }
    } catch (_) {}
  }
  return found;
}

function copyFileIfChanged(src, dst) {
  if (!fs.existsSync(src)) return false;
  const srcStat = fs.statSync(src);
  if (fs.existsSync(dst)) {
    const dstStat = fs.statSync(dst);
    if (dstStat.size === srcStat.size && Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 1500) {
      return false;
    }
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  try {
    fs.utimesSync(dst, srcStat.atime, srcStat.mtime);
  } catch (_) {}
  return true;
}

/** 构造当前本地数据库快照数据 */
function buildLocalSnapshot(cfg) {
  const generated = cfg.includeGenerated
    ? db.prepare('SELECT * FROM eb_generated ORDER BY id ASC').all().map(r => ({
      title: r.title,
      subject: r.subject,
      grade: r.grade,
      page_count: r.page_count,
      file_size: r.file_size,
      file_path: r.file_path,
      cover_data: r.cover_data || '',
      source_summary: r.source_summary || '',
      source_items: safeParse(r.source_items, []),
      export_opts: safeParse(r.export_opts, {}),
      notes: r.notes || '',
      created_at: r.created_at,
      updated_at: r.updated_at
    }))
    : [];

  const presets = cfg.includeGenerated
    ? db.prepare('SELECT * FROM eb_presets ORDER BY id ASC').all().map(p => ({
      name: p.name,
      items: safeParse(p.items, []),
      export_opts: safeParse(p.export_opts, {}),
      created_at: p.created_at,
      updated_at: p.updated_at
    }))
    : [];

  const books = cfg.includeBooks
    ? db.prepare('SELECT * FROM eb_books ORDER BY id ASC').all().map(b => ({
      title: b.title,
      subject: b.subject,
      grade: b.grade,
      publisher: b.publisher,
      year: b.year,
      page_count: b.page_count,
      file_size: b.file_size,
      source_name: b.source_name,
      file_path: b.file_path,
      cover_data: b.cover_data || '',
      notes: b.notes || '',
      created_at: b.created_at,
      updated_at: b.updated_at
    }))
    : [];

  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    machine: os.hostname(),
    includeGenerated: Boolean(cfg.includeGenerated),
    includeBooks: Boolean(cfg.includeBooks),
    generated,
    presets,
    books
  };
}

/** 将快照元数据无损合并进本地 SQLite（支持识别跨电脑编辑更新） */
function mergeSnapshotIntoDb(snap, cfg) {
  let addedGenerated = 0;
  let updatedGenerated = 0;
  let addedBooks = 0;
  let updatedBooks = 0;
  let addedPresets = 0;

  if (cfg.includeGenerated && Array.isArray(snap.generated)) {
    const localGens = db.prepare('SELECT * FROM eb_generated').all();
    const byPath = new Map(localGens.filter(r => r.file_path).map(r => [r.file_path, r]));
    const byKey = new Map(localGens.map(r => [`${r.title}::${r.created_at || ''}`, r]));

    for (const item of snap.generated) {
      if (item.file_path && byPath.has(item.file_path)) continue;

      const sameDoc = byKey.get(`${item.title}::${item.created_at || ''}`);
      if (sameDoc && item.updated_at && String(item.updated_at) > String(sameDoc.updated_at || '')) {
        db.prepare(`
          UPDATE eb_generated
          SET subject = ?, grade = ?, page_count = ?, file_size = ?, file_path = ?, cover_data = ?,
              source_summary = ?, source_items = ?, export_opts = ?, notes = ?, updated_at = ?
          WHERE id = ?
        `).run(
          item.subject || sameDoc.subject,
          item.grade || '',
          Number(item.page_count) || sameDoc.page_count,
          Number(item.file_size) || sameDoc.file_size,
          item.file_path || sameDoc.file_path,
          item.cover_data || sameDoc.cover_data,
          item.source_summary || sameDoc.source_summary,
          JSON.stringify(item.source_items || []),
          JSON.stringify(item.export_opts || {}),
          item.notes || '',
          item.updated_at,
          sameDoc.id
        );
        updatedGenerated++;
        continue;
      }
      if (sameDoc) continue;

      db.prepare(`
        INSERT INTO eb_generated (title, subject, grade, page_count, file_size, file_path, cover_data, source_summary, source_items, export_opts, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))
      `).run(
        item.title || '未命名 PDF',
        item.subject || '技术',
        item.grade || '',
        Number(item.page_count) || 0,
        Number(item.file_size) || 0,
        item.file_path || '',
        item.cover_data || '',
        item.source_summary || '',
        JSON.stringify(item.source_items || []),
        JSON.stringify(item.export_opts || {}),
        item.notes || '',
        item.created_at || null,
        item.updated_at || null
      );
      addedGenerated++;
    }
  }

  if (cfg.includeBooks && Array.isArray(snap.books)) {
    const localBooks = db.prepare('SELECT * FROM eb_books').all();
    const byPath = new Map(localBooks.filter(r => r.file_path).map(r => [r.file_path, r]));
    const byKey = new Map(localBooks.map(r => [`${r.title}::${r.created_at || ''}`, r]));

    for (const b of snap.books) {
      if (b.file_path && byPath.has(b.file_path)) continue;

      const sameBook = byKey.get(`${b.title}::${b.created_at || ''}`);
      if (sameBook && b.updated_at && String(b.updated_at) > String(sameBook.updated_at || '')) {
        db.prepare(`
          UPDATE eb_books
          SET subject = ?, grade = ?, publisher = ?, year = ?, page_count = ?, file_size = ?,
              file_path = ?, cover_data = ?, notes = ?, updated_at = ?
          WHERE id = ?
        `).run(
          b.subject || sameBook.subject,
          b.grade || '',
          b.publisher || '',
          Number(b.year) || sameBook.year,
          Number(b.page_count) || sameBook.page_count,
          Number(b.file_size) || sameBook.file_size,
          b.file_path || sameBook.file_path,
          b.cover_data || sameBook.cover_data,
          b.notes || '',
          b.updated_at,
          sameBook.id
        );
        updatedBooks++;
        continue;
      }
      if (sameBook) continue;

      db.prepare(`
        INSERT INTO eb_books (title, subject, grade, publisher, year, page_count, file_size, source_name, file_path, cover_data, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))
      `).run(
        b.title || '未命名电子课本',
        b.subject || '技术',
        b.grade || '必修1',
        b.publisher || '',
        Number(b.year) || new Date().getFullYear(),
        Number(b.page_count) || 1,
        Number(b.file_size) || 0,
        b.source_name || '',
        b.file_path || '',
        b.cover_data || '',
        b.notes || '',
        b.created_at || null,
        b.updated_at || null
      );
      addedBooks++;
    }
  }

  if (cfg.includeGenerated && Array.isArray(snap.presets)) {
    const existingNames = new Set(db.prepare('SELECT name FROM eb_presets').all().map(r => r.name));
    for (const p of snap.presets) {
      if (!p.name || existingNames.has(p.name)) continue;
      db.prepare(`
        INSERT INTO eb_presets (name, items, export_opts, created_at, updated_at)
        VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))
      `).run(
        p.name,
        JSON.stringify(p.items || []),
        JSON.stringify(p.export_opts || {}),
        p.created_at || null,
        p.updated_at || null
      );
      addedPresets++;
    }
  }

  return { addedGenerated, updatedGenerated, addedBooks, updatedBooks, addedPresets };
}

// ==================== 模式 A：百度网盘本地同步空间目录双向同步 ====================
function pushToLocalDir(cfg) {
  if (!cfg.localDir) {
    throw new Error('请先设置本机「百度网盘同步空间」文件夹路径');
  }
  const syncRoot = path.resolve(cfg.localDir);
  const dstGenDir = path.join(syncRoot, 'generated');
  const dstBookDir = path.join(syncRoot, 'books');
  fs.mkdirSync(syncRoot, { recursive: true });
  if (cfg.includeGenerated) fs.mkdirSync(dstGenDir, { recursive: true });
  if (cfg.includeBooks) fs.mkdirSync(dstBookDir, { recursive: true });

  const snap = buildLocalSnapshot(cfg);
  let copiedGenerated = 0;
  let skippedGenerated = 0;
  let copiedBooks = 0;
  let skippedBooks = 0;

  if (cfg.includeGenerated) {
    for (const item of snap.generated) {
      if (!item.file_path) continue;
      const src = path.join(GENERATED_DIR, item.file_path);
      const dst = path.join(dstGenDir, item.file_path);
      if (fs.existsSync(src)) {
        if (copyFileIfChanged(src, dst)) copiedGenerated++;
        else skippedGenerated++;
      }
    }
  }

  if (cfg.includeBooks) {
    for (const book of snap.books) {
      if (!book.file_path) continue;
      const src = path.join(BOOKS_DIR, book.file_path);
      const dst = path.join(dstBookDir, book.file_path);
      if (fs.existsSync(src)) {
        if (copyFileIfChanged(src, dst)) copiedBooks++;
        else skippedBooks++;
      }
    }
  }

  fs.writeFileSync(path.join(syncRoot, 'snapshot.json'), JSON.stringify(snap, null, 2), 'utf8');

  return {
    mode: 'local',
    syncRoot,
    generatedTotal: snap.generated.length,
    booksTotal: snap.books.length,
    presetsTotal: snap.presets.length,
    copiedGenerated,
    skippedGenerated,
    copiedBooks,
    skippedBooks
  };
}

function pullFromLocalDir(cfg) {
  if (!cfg.localDir) {
    throw new Error('请先设置本机「百度网盘同步空间」文件夹路径');
  }
  const syncRoot = path.resolve(cfg.localDir);
  const snapPath = path.join(syncRoot, 'snapshot.json');
  if (!fs.existsSync(snapPath)) {
    throw new Error(`在同步目录中未找到 snapshot.json：${syncRoot}（请先在另一台电脑执行“推送到网盘”）`);
  }
  const snap = safeParse(fs.readFileSync(snapPath, 'utf8'), null);
  if (!snap || typeof snap !== 'object') {
    throw new Error('同步目录中的 snapshot.json 格式损坏');
  }

  let copiedGenerated = 0;
  let copiedBooks = 0;
  const srcGenDir = path.join(syncRoot, 'generated');
  const srcBookDir = path.join(syncRoot, 'books');

  if (cfg.includeGenerated && Array.isArray(snap.generated)) {
    for (const item of snap.generated) {
      if (!item.file_path) continue;
      const src = path.join(srcGenDir, item.file_path);
      const dst = path.join(GENERATED_DIR, item.file_path);
      if (fs.existsSync(src) && copyFileIfChanged(src, dst)) {
        copiedGenerated++;
      }
    }
  }

  if (cfg.includeBooks && Array.isArray(snap.books)) {
    for (const book of snap.books) {
      if (!book.file_path) continue;
      const src = path.join(srcBookDir, book.file_path);
      const dst = path.join(BOOKS_DIR, book.file_path);
      if (fs.existsSync(src) && copyFileIfChanged(src, dst)) {
        copiedBooks++;
      }
    }
  }

  const dbRes = mergeSnapshotIntoDb(snap, cfg);
  return {
    mode: 'local',
    syncRoot,
    copiedGenerated,
    copiedBooks,
    ...dbRes
  };
}

// ==================== 模式 B：百度网盘开放平台 Open API 直连双向同步 ====================
function buildOAuthAuthorizeUrl(appKey) {
  const key = String(appKey || '').trim();
  if (!key) throw new Error('请先填写百度网盘开放平台的 AppKey');
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: key,
    redirect_uri: 'oob',
    scope: 'basic,netdisk'
  });
  return `https://openapi.baidu.com/oauth/2.0/authorize?${qs.toString()}`;
}

async function exchangeOAuthCode(appKey, secretKey, code) {
  const qs = new URLSearchParams({
    grant_type: 'authorization_code',
    code: String(code || '').trim(),
    client_id: String(appKey || '').trim(),
    client_secret: String(secretKey || '').trim(),
    redirect_uri: 'oob'
  });
  const res = await fetch(`https://openapi.baidu.com/oauth/2.0/token?${qs.toString()}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'OAuth 授权码换取 Token 失败');
  }
  const expiresAt = Date.now() + (Number(data.expires_in) || 2592000) * 1000;
  saveSyncConfig({
    appKey: String(appKey).trim(),
    secretKey: String(secretKey).trim(),
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    tokenExpiresAt: expiresAt
  });
  return { expiresAt };
}

async function ensureValidAccessToken(cfg) {
  if (!cfg.accessToken) {
    throw new Error('尚未配置百度网盘 Open API Access Token，请先完成授权或粘贴 Token');
  }
  // 距离过期不足 1 小时且有 refreshToken 时自动续期
  if (cfg.refreshToken && cfg.appKey && cfg.secretKey && cfg.tokenExpiresAt && Date.now() > cfg.tokenExpiresAt - 3600 * 1000) {
    const qs = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: cfg.refreshToken,
      client_id: cfg.appKey,
      client_secret: cfg.secretKey
    });
    const res = await fetch(`https://openapi.baidu.com/oauth/2.0/token?${qs.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.access_token) {
      const expiresAt = Date.now() + (Number(data.expires_in) || 2592000) * 1000;
      saveSyncConfig({
        accessToken: data.access_token,
        refreshToken: data.refresh_token || cfg.refreshToken,
        tokenExpiresAt: expiresAt
      });
      return data.access_token;
    }
  }
  return cfg.accessToken;
}

async function openApiGetUserInfo(token) {
  const res = await fetch(`https://pan.baidu.com/rest/2.0/xpan/nas?method=uinfo&access_token=${encodeURIComponent(token)}`, {
    headers: { 'User-Agent': 'pan.baidu.com' }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.errno && data.errno !== 0)) {
    throw new Error(`百度网盘 Token 校验失败 (errno=${data.errno ?? res.status})`);
  }
  return data;
}

async function openApiListDir(token, remoteDir) {
  const qs = new URLSearchParams({
    method: 'list',
    dir: remoteDir,
    limit: '1000',
    access_token: token
  });
  const res = await fetch(`https://pan.baidu.com/rest/2.0/xpan/file?${qs.toString()}`, {
    headers: { 'User-Agent': 'pan.baidu.com' }
  });
  const data = await res.json().catch(() => ({}));
  if (data.errno === -9) return []; // 目录尚不存在
  if (!res.ok || (data.errno && data.errno !== 0)) {
    throw new Error(`读取网盘目录 ${remoteDir} 失败 (errno=${data.errno ?? res.status})`);
  }
  return Array.isArray(data.list) ? data.list : [];
}

async function openApiEnsureDir(token, remoteDir) {
  const parts = String(remoteDir).split('/').filter(Boolean);
  let cur = '';
  for (const seg of parts) {
    cur += '/' + seg;
    const body = new URLSearchParams({ path: cur, isdir: '1', rtype: '0' });
    await fetch(`https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'pan.baidu.com' },
      body: body.toString()
    }).catch(() => {});
  }
}

/** 百度网盘官方三步分片上传（支持任意大文件，4MB/片） */
async function openApiUploadFile(token, localFilePath, remoteFilePath) {
  const stat = fs.statSync(localFilePath);
  const size = stat.size;
  const fd = fs.openSync(localFilePath, 'r');
  const blockList = [];
  try {
    let offset = 0;
    while (offset < size) {
      const len = Math.min(CHUNK_SIZE, size - offset);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, offset);
      blockList.push(crypto.createHash('md5').update(buf).digest('hex'));
      offset += len;
    }
    if (blockList.length === 0) {
      blockList.push(crypto.createHash('md5').update(Buffer.alloc(0)).digest('hex'));
    }

    // Step 1: precreate
    const preBody = new URLSearchParams({
      path: remoteFilePath,
      size: String(size),
      isdir: '0',
      autoinit: '1',
      rtype: '3',
      block_list: JSON.stringify(blockList)
    });
    const preRes = await fetch(`https://pan.baidu.com/rest/2.0/xpan/file?method=precreate&access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'pan.baidu.com' },
      body: preBody.toString()
    });
    const preData = await preRes.json().catch(() => ({}));
    if (!preRes.ok || (preData.errno && preData.errno !== 0)) {
      throw new Error(`precreate 失败 (${path.basename(localFilePath)}, errno=${preData.errno ?? preRes.status})`);
    }
    const uploadId = preData.uploadid;
    const needSlices = Array.isArray(preData.block_list) ? preData.block_list : blockList.map((_, i) => i);

    // Step 2: upload each 4MB slice
    for (const partSeq of needSlices) {
      const sliceOffset = partSeq * CHUNK_SIZE;
      const len = Math.min(CHUNK_SIZE, size - sliceOffset);
      const buf = Buffer.alloc(len);
      if (len > 0) fs.readSync(fd, buf, 0, len, sliceOffset);

      const form = new FormData();
      form.append('file', new Blob([buf], { type: 'application/octet-stream' }), path.basename(localFilePath));
      const upQs = new URLSearchParams({
        method: 'upload',
        access_token: token,
        type: 'tmpfile',
        path: remoteFilePath,
        uploadid: uploadId,
        partseq: String(partSeq)
      });
      const upRes = await fetch(`https://d.pcs.baidu.com/rest/2.0/pcs/superfile2?${upQs.toString()}`, {
        method: 'POST',
        headers: { 'User-Agent': 'pan.baidu.com' },
        body: form
      });
      const upData = await upRes.json().catch(() => ({}));
      if (!upRes.ok || upData.error_code) {
        throw new Error(`分片 #${partSeq} 上传失败 (${upData.error_msg || upRes.status})`);
      }
    }

    // Step 3: create (merge slices)
    const createBody = new URLSearchParams({
      path: remoteFilePath,
      size: String(size),
      isdir: '0',
      rtype: '3',
      uploadid: uploadId,
      block_list: JSON.stringify(blockList)
    });
    const createRes = await fetch(`https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'pan.baidu.com' },
      body: createBody.toString()
    });
    const createData = await createRes.json().catch(() => ({}));
    if (!createRes.ok || (createData.errno && createData.errno !== 0)) {
      throw new Error(`合并文件失败 (${path.basename(localFilePath)}, errno=${createData.errno ?? createRes.status})`);
    }
    return createData;
  } finally {
    fs.closeSync(fd);
  }
}

async function openApiDownloadFile(token, fsId, destPath) {
  const qs = new URLSearchParams({
    method: 'filemetas',
    fsids: JSON.stringify([fsId]),
    dlink: '1',
    access_token: token
  });
  const metaRes = await fetch(`https://pan.baidu.com/rest/2.0/xpan/multimedia?${qs.toString()}`, {
    headers: { 'User-Agent': 'pan.baidu.com' }
  });
  const metaData = await metaRes.json().catch(() => ({}));
  const dlink = metaData?.list?.[0]?.dlink;
  if (!dlink) {
    throw new Error(`获取网盘下载链接失败 (fs_id=${fsId}, errno=${metaData.errno ?? metaRes.status})`);
  }
  const dlRes = await fetch(`${dlink}&access_token=${encodeURIComponent(token)}`, {
    headers: { 'User-Agent': 'pan.baidu.com' },
    redirect: 'follow'
  });
  if (!dlRes.ok) {
    throw new Error(`下载网盘文件失败 (HTTP ${dlRes.status})`);
  }
  const arrBuf = await dlRes.arrayBuffer();
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, Buffer.from(arrBuf));
}

async function pushToOpenApi(cfg) {
  const token = await ensureValidAccessToken(cfg);
  const remoteRoot = '/' + String(cfg.remoteDir || '/apps/dianzikeben').replace(/^\/+|\/+$/g, '');
  const remoteGenDir = `${remoteRoot}/generated`;
  const remoteBookDir = `${remoteRoot}/books`;

  await openApiEnsureDir(token, remoteRoot);
  if (cfg.includeGenerated) await openApiEnsureDir(token, remoteGenDir);
  if (cfg.includeBooks) await openApiEnsureDir(token, remoteBookDir);

  const snap = buildLocalSnapshot(cfg);
  let uploadedGenerated = 0;
  let skippedGenerated = 0;
  let uploadedBooks = 0;
  let skippedBooks = 0;

  if (cfg.includeGenerated) {
    const existing = new Map((await openApiListDir(token, remoteGenDir)).map(f => [f.server_filename, f.size]));
    for (const item of snap.generated) {
      if (!item.file_path) continue;
      const src = path.join(GENERATED_DIR, item.file_path);
      if (!fs.existsSync(src)) continue;
      const size = fs.statSync(src).size;
      if (existing.get(item.file_path) === size) {
        skippedGenerated++;
        continue;
      }
      await openApiUploadFile(token, src, `${remoteGenDir}/${item.file_path}`);
      uploadedGenerated++;
    }
  }

  if (cfg.includeBooks) {
    const existing = new Map((await openApiListDir(token, remoteBookDir)).map(f => [f.server_filename, f.size]));
    for (const book of snap.books) {
      if (!book.file_path) continue;
      const src = path.join(BOOKS_DIR, book.file_path);
      if (!fs.existsSync(src)) continue;
      const size = fs.statSync(src).size;
      if (existing.get(book.file_path) === size) {
        skippedBooks++;
        continue;
      }
      await openApiUploadFile(token, src, `${remoteBookDir}/${book.file_path}`);
      uploadedBooks++;
    }
  }

  const tmpSnap = path.join(os.tmpdir(), `eb-baidu-snap-${Date.now()}.json`);
  fs.writeFileSync(tmpSnap, JSON.stringify(snap, null, 2), 'utf8');
  try {
    await openApiUploadFile(token, tmpSnap, `${remoteRoot}/snapshot.json`);
  } finally {
    try { fs.unlinkSync(tmpSnap); } catch (_) {}
  }

  return {
    mode: 'openapi',
    remoteRoot,
    generatedTotal: snap.generated.length,
    booksTotal: snap.books.length,
    presetsTotal: snap.presets.length,
    copiedGenerated: uploadedGenerated,
    skippedGenerated,
    copiedBooks: uploadedBooks,
    skippedBooks
  };
}

async function pullFromOpenApi(cfg) {
  const token = await ensureValidAccessToken(cfg);
  const remoteRoot = '/' + String(cfg.remoteDir || '/apps/dianzikeben').replace(/^\/+|\/+$/g, '');
  const rootFiles = await openApiListDir(token, remoteRoot);
  const snapFile = rootFiles.find(f => f.server_filename === 'snapshot.json');
  if (!snapFile) {
    throw new Error(`百度网盘目录 ${remoteRoot} 下未找到 snapshot.json，请先在源电脑执行“推送到百度网盘”`);
  }

  const tmpSnap = path.join(os.tmpdir(), `eb-baidu-pull-${Date.now()}.json`);
  let snap = null;
  try {
    await openApiDownloadFile(token, snapFile.fs_id, tmpSnap);
    snap = safeParse(fs.readFileSync(tmpSnap, 'utf8'), null);
  } finally {
    try { fs.unlinkSync(tmpSnap); } catch (_) {}
  }
  if (!snap || typeof snap !== 'object') {
    throw new Error('从百度网盘下载的 snapshot.json 无效');
  }

  let copiedGenerated = 0;
  let copiedBooks = 0;

  if (cfg.includeGenerated && Array.isArray(snap.generated)) {
    const remoteList = new Map((await openApiListDir(token, `${remoteRoot}/generated`)).map(f => [f.server_filename, f]));
    for (const item of snap.generated) {
      if (!item.file_path) continue;
      const dst = path.join(GENERATED_DIR, item.file_path);
      const rf = remoteList.get(item.file_path);
      if (!rf) continue;
      if (fs.existsSync(dst) && fs.statSync(dst).size === rf.size) continue;
      await openApiDownloadFile(token, rf.fs_id, dst);
      copiedGenerated++;
    }
  }

  if (cfg.includeBooks && Array.isArray(snap.books)) {
    const remoteList = new Map((await openApiListDir(token, `${remoteRoot}/books`)).map(f => [f.server_filename, f]));
    for (const book of snap.books) {
      if (!book.file_path) continue;
      const dst = path.join(BOOKS_DIR, book.file_path);
      const rf = remoteList.get(book.file_path);
      if (!rf) continue;
      if (fs.existsSync(dst) && fs.statSync(dst).size === rf.size) continue;
      await openApiDownloadFile(token, rf.fs_id, dst);
      copiedBooks++;
    }
  }

  const dbRes = mergeSnapshotIntoDb(snap, cfg);
  return {
    mode: 'openapi',
    remoteRoot,
    copiedGenerated,
    copiedBooks,
    ...dbRes
  };
}

// ==================== 统一入口 ====================
async function pushToBaidu(overrideCfg = null) {
  const cfg = overrideCfg ? { ...getSyncConfig(), ...overrideCfg } : getSyncConfig();
  if (cfg.mode === 'openapi') return pushToOpenApi(cfg);
  return pushToLocalDir(cfg);
}

async function pullFromBaidu(overrideCfg = null) {
  const cfg = overrideCfg ? { ...getSyncConfig(), ...overrideCfg } : getSyncConfig();
  if (cfg.mode === 'openapi') return pullFromOpenApi(cfg);
  return pullFromLocalDir(cfg);
}

function triggerAutoPushIfEnabled() {
  try {
    const cfg = getSyncConfig();
    if (cfg.autoPushOnChange && cfg.mode === 'local' && cfg.localDir) {
      pushToLocalDir(cfg);
    }
  } catch (err) {
    console.warn('[BaiduSync] Auto-push warning:', err.message);
  }
}

function runStartupAutoPull() {
  try {
    const cfg = getSyncConfig();
    if (cfg.autoPullOnStartup && cfg.mode === 'local' && cfg.localDir && fs.existsSync(path.join(cfg.localDir, 'snapshot.json'))) {
      const res = pullFromLocalDir(cfg);
      if (res.addedGenerated || res.updatedGenerated || res.addedBooks || res.updatedBooks || res.addedPresets) {
        console.log('[BaiduSync] Startup auto-pull:', JSON.stringify(res));
      }
    }
  } catch (err) {
    console.warn('[BaiduSync] Startup auto-pull warning:', err.message);
  }
}

if (require.main === module) {
  const cmd = process.argv[2] || 'status';
  (async () => {
    if (cmd === 'push') {
      const res = await pushToBaidu();
      console.log('[BaiduSync] Push completed:', JSON.stringify(res, null, 2));
    } else if (cmd === 'pull') {
      const res = await pullFromBaidu();
      console.log('[BaiduSync] Pull completed:', JSON.stringify(res, null, 2));
    } else if (cmd === 'detect') {
      console.log('[BaiduSync] Detected local sync dirs:', JSON.stringify(detectLocalBaiduDirs(), null, 2));
    } else {
      console.log('[BaiduSync] Current config:', JSON.stringify(getPublicSyncConfig(), null, 2));
    }
  })().catch(err => {
    console.error('[BaiduSync] Error:', err.message);
    process.exit(1);
  });
}

module.exports = {
  getSyncConfig,
  saveSyncConfig,
  getPublicSyncConfig,
  detectLocalBaiduDirs,
  buildOAuthAuthorizeUrl,
  exchangeOAuthCode,
  openApiGetUserInfo,
  pushToBaidu,
  pullFromBaidu,
  triggerAutoPushIfEnabled,
  runStartupAutoPull
};
