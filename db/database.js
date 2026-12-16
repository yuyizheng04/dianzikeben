const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const BOOKS_DIR = path.join(DATA_DIR, 'books');
const GENERATED_DIR = path.join(DATA_DIR, 'generated');

for (const dir of [DATA_DIR, BOOKS_DIR, GENERATED_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

const DB_PATH = path.join(DATA_DIR, 'ebooks.db');
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function initSchema() {
  db.exec(`
    -- 已导入的原始 PDF 电子课本
    CREATE TABLE IF NOT EXISTS eb_books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '信息技术',
      grade TEXT NOT NULL DEFAULT '必修1',
      publisher TEXT NOT NULL DEFAULT '',
      year INTEGER NOT NULL DEFAULT 2026,
      page_count INTEGER NOT NULL DEFAULT 1,
      file_size INTEGER NOT NULL DEFAULT 0,
      source_name TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL DEFAULT '',
      cover_data TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- 截取合成后的新 PDF 电子书 / 章节讲义
    CREATE TABLE IF NOT EXISTS eb_generated (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '信息技术',
      grade TEXT NOT NULL DEFAULT '',
      page_count INTEGER NOT NULL DEFAULT 0,
      file_size INTEGER NOT NULL DEFAULT 0,
      file_path TEXT NOT NULL DEFAULT '',
      cover_data TEXT NOT NULL DEFAULT '',
      source_summary TEXT NOT NULL DEFAULT '',
      source_items TEXT NOT NULL DEFAULT '[]',
      export_opts TEXT NOT NULL DEFAULT '{}',
      notes TEXT NOT NULL DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- 已保存的截页合成方案（可随时读取、复制、改名）
    CREATE TABLE IF NOT EXISTS eb_presets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      items TEXT NOT NULL DEFAULT '[]',
      export_opts TEXT NOT NULL DEFAULT '{}',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- 系统配置与当前合成队列状态持久化
    CREATE TABLE IF NOT EXISTS eb_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

initSchema();

module.exports = { db, initSchema, DB_PATH, DATA_DIR, BOOKS_DIR, GENERATED_DIR };
