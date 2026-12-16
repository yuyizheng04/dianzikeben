const express = require('express');
const path = require('path');
require('./db/database');
const { syncLibraryOnStartup } = require('./db/library-sync');
const ebooksRouter = require('./routes/ebooks');

syncLibraryOnStartup();

const app = express();
const PORT = process.env.PORT || 3001;

app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// 离线挂载 PDF.js（含 WASM / CMap / 标准字体 / ICC）与 pdf-lib
app.use('/vendor/pdfjs', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/build')));
app.use('/vendor/pdfjs-wasm', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/wasm')));
app.use('/vendor/pdfjs-cmaps', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/cmaps')));
app.use('/vendor/pdfjs-fonts', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/standard_fonts')));
app.use('/vendor/pdfjs-iccs', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/iccs')));
app.use('/vendor/pdf-lib', express.static(path.join(__dirname, 'node_modules/pdf-lib/dist')));

app.use('/api/ebooks', ebooksRouter);

// Multer 与全局 JSON 错误处理
app.use((err, req, res, next) => {
  if (err) {
    return res.status(400).json({ error: err.message || '请求处理失败' });
  }
  next();
});

// SPA 路由回退
app.get(['/', '/books', '/books/:subtab'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`电子书管理系统已启动：http://localhost:${PORT}`);
  });
  server.requestTimeout = 10 * 60 * 1000;
  server.headersTimeout = 10 * 60 * 1000;
}

module.exports = app;
