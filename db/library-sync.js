const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, GENERATED_DIR } = require('./database');

const SYNC_DIR = path.join(__dirname, '..', 'library-data');
const SYNC_GEN_DIR = path.join(SYNC_DIR, 'generated');
const SNAPSHOT_PATH = path.join(SYNC_DIR, 'snapshot.json');

function ensureSyncDirs() {
  if (!fs.existsSync(SYNC_DIR)) fs.mkdirSync(SYNC_DIR, { recursive: true });
  if (!fs.existsSync(SYNC_GEN_DIR)) fs.mkdirSync(SYNC_GEN_DIR, { recursive: true });
}

function safeParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function copyFileIfChanged(src, dst) {
  if (!fs.existsSync(src)) return false;
  const srcStat = fs.statSync(src);
  if (fs.existsSync(dst)) {
    const dstStat = fs.statSync(dst);
    if (dstStat.size === srcStat.size && Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 1000) {
      return false;
    }
  }
  fs.copyFileSync(src, dst);
  try {
    fs.utimesSync(dst, srcStat.atime, srcStat.mtime);
  } catch (_) {}
  return true;
}

/**
 * 导出「新书库」(eb_generated + generated PDFs) 与「已保存合成方案」(eb_presets) 到 library-data/
 * 严格不包含任何原始电子课本 (eb_books / data/books)
 */
function exportLibrarySnapshot() {
  ensureSyncDirs();

  const generatedRows = db.prepare('SELECT * FROM eb_generated ORDER BY id ASC').all();
  const presetRows = db.prepare('SELECT * FROM eb_presets ORDER BY id ASC').all();

  const activeFiles = new Set();
  const oversized = [];
  const generated = [];

  for (const row of generatedRows) {
    let copied = false;
    if (row.file_path) {
      const srcPath = path.join(GENERATED_DIR, row.file_path);
      const dstPath = path.join(SYNC_GEN_DIR, row.file_path);
      if (fs.existsSync(srcPath)) {
        const size = fs.statSync(srcPath).size;
        if (size > 95 * 1024 * 1024) {
          oversized.push({ title: row.title, file: row.file_path, sizeMB: +(size / 1024 / 1024).toFixed(2) });
        }
        copyFileIfChanged(srcPath, dstPath);
        activeFiles.add(row.file_path);
        copied = true;
      }
    }
    generated.push({
      title: row.title,
      subject: row.subject,
      grade: row.grade,
      page_count: row.page_count,
      file_size: row.file_size,
      file_path: copied ? row.file_path : '',
      cover_data: row.cover_data || '',
      source_summary: row.source_summary || '',
      source_items: safeParse(row.source_items, []),
      export_opts: safeParse(row.export_opts, {}),
      notes: row.notes || '',
      created_at: row.created_at,
      updated_at: row.updated_at
    });
  }

  // 清理 library-data/generated 中已被删除的旧 PDF 文件
  if (fs.existsSync(SYNC_GEN_DIR)) {
    for (const f of fs.readdirSync(SYNC_GEN_DIR)) {
      if (!activeFiles.has(f)) {
        try { fs.unlinkSync(path.join(SYNC_GEN_DIR, f)); } catch (_) {}
      }
    }
  }

  const presets = presetRows.map(p => ({
    name: p.name,
    items: safeParse(p.items, []),
    export_opts: safeParse(p.export_opts, {}),
    created_at: p.created_at,
    updated_at: p.updated_at
  }));

  const payload = {
    version: 1,
    scope: 'generated-library-only',
    generated,
    presets
  };
  const jsonText = JSON.stringify(payload, null, 2);
  const contentHash = crypto.createHash('sha256').update(jsonText).digest('hex');

  let prevHash = '';
  if (fs.existsSync(SNAPSHOT_PATH)) {
    prevHash = crypto.createHash('sha256').update(fs.readFileSync(SNAPSHOT_PATH, 'utf8')).digest('hex');
  }
  const unchanged = prevHash === contentHash;
  if (!unchanged) {
    fs.writeFileSync(SNAPSHOT_PATH, jsonText, 'utf8');
  }

  return {
    exported: !unchanged,
    unchanged,
    contentHash,
    generatedCount: generated.length,
    pdfFilesCount: activeFiles.size,
    presetsCount: presets.length,
    oversized
  };
}

function safeExportLibrarySnapshot() {
  try {
    return exportLibrarySnapshot();
  } catch (err) {
    console.warn('[LibrarySync] Export warning:', err.message);
    return null;
  }
}

/**
 * 启动或手动导入：将 library-data/ 中的新书库 PDF 与元数据合并进本地 SQLite 与 data/generated/
 */
function importLibrarySnapshot() {
  if (!fs.existsSync(SNAPSHOT_PATH)) {
    return { imported: false, reason: 'no-snapshot' };
  }
  const snap = safeParse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'), null);
  if (!snap || typeof snap !== 'object') {
    return { imported: false, reason: 'invalid-snapshot' };
  }

  let addedGenerated = 0;
  let addedPresets = 0;

  const existingFiles = new Set(
    db.prepare('SELECT file_path FROM eb_generated WHERE file_path != ""').all().map(r => r.file_path)
  );
  const existingTitles = new Set(
    db.prepare('SELECT title, page_count FROM eb_generated').all().map(r => `${r.title}::${r.page_count}`)
  );

  for (const item of (snap.generated || [])) {
    if (item.file_path) {
      const srcPdf = path.join(SYNC_GEN_DIR, item.file_path);
      const dstPdf = path.join(GENERATED_DIR, item.file_path);
      if (fs.existsSync(srcPdf)) {
        copyFileIfChanged(srcPdf, dstPdf);
      }
      if (existingFiles.has(item.file_path)) continue;
    } else if (existingTitles.has(`${item.title}::${item.page_count}`)) {
      continue;
    }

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

  const existingPresetNames = new Set(
    db.prepare('SELECT name FROM eb_presets').all().map(r => r.name)
  );
  for (const p of (snap.presets || [])) {
    if (!p.name || existingPresetNames.has(p.name)) continue;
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

  return { imported: true, addedGenerated, addedPresets };
}

function syncLibraryOnStartup() {
  try {
    const res = importLibrarySnapshot();
    if (res.imported && (res.addedGenerated > 0 || res.addedPresets > 0)) {
      console.log(`[LibrarySync] Restored from library-data: +${res.addedGenerated} PDFs, +${res.addedPresets} presets`);
    }
  } catch (err) {
    console.warn('[LibrarySync] Startup import warning:', err.message);
  }
}

if (require.main === module) {
  const cmd = process.argv[2] || 'export';
  if (cmd === 'export') {
    const res = exportLibrarySnapshot();
    console.log('[LibrarySync] Export done:', JSON.stringify(res));
  } else if (cmd === 'import') {
    const res = importLibrarySnapshot();
    console.log('[LibrarySync] Import done:', JSON.stringify(res));
  } else {
    console.error('Usage: node db/library-sync.js [export|import]');
    process.exit(1);
  }
}

module.exports = {
  exportLibrarySnapshot,
  safeExportLibrarySnapshot,
  importLibrarySnapshot,
  syncLibraryOnStartup,
  SYNC_DIR,
  SYNC_GEN_DIR,
  SNAPSHOT_PATH
};
