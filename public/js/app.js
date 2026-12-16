/**
 * 电子书管理系统 - 前端入口与路由模块（与题库系统同框架）
 */
(function () {
  const root = document.getElementById('app-root');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2800);
  }

  function updateNavHighlight() {
    document.querySelectorAll('.top-nav .nav-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.route === 'books');
    });
  }

  function navigate(path, push = true) {
    if (push && window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    handleRoute(path);
  }

  async function handleRoute(pathname) {
    const parts = String(pathname || '').split('/').filter(Boolean);
    const validSubTabs = new Set(['import', 'extract', 'library', 'export', 'sync']);
    let subTab = 'import';

    if (parts[0] === 'books' && parts[1] && validSubTabs.has(parts[1])) {
      subTab = parts[1];
    } else if (pathname !== '/books' && pathname !== '/') {
      window.history.replaceState({}, '', '/books/import');
    }

    updateNavHighlight();
    await window.EbookApp.mount(root, subTab, showToast);
  }

  const brandHome = document.getElementById('brand-home');
  if (brandHome) {
    brandHome.addEventListener('click', (e) => {
      e.preventDefault();
      navigate('/books/import');
    });
  }

  document.querySelectorAll('.top-nav .nav-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      navigate('/books/import');
    });
  });

  window.addEventListener('popstate', () => {
    handleRoute(window.location.pathname);
  });

  SVGKit.renderBrandLogo(document.getElementById('brand-logo-svg'));
  SVGKit.renderBlueprintBg(document.getElementById('bg-svg-layer'));

  handleRoute(window.location.pathname);
})();
