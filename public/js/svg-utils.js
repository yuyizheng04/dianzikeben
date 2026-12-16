/**
 * Code-Drawn SVG Engine & UI Procedural Animations
 * 与题库系统保持一致的工程蓝图背景与代码绘制 SVG 图标引擎
 */
(function (global) {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs = {}, parent = null) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function txt(content, attrs = {}, parent = null) {
    const node = el('text', attrs, parent);
    node.textContent = content;
    return node;
  }

  function createSvg(viewBox, extraAttrs = {}) {
    return el('svg', {
      viewBox,
      xmlns: SVG_NS,
      preserveAspectRatio: 'xMidYMid meet',
      ...extraAttrs
    });
  }

  function addBlueprintGrid(defs, id, step = 28, stroke = 'rgba(148,163,184,0.12)') {
    const pattern = el('pattern', {
      id,
      width: step,
      height: step,
      patternUnits: 'userSpaceOnUse'
    }, defs);
    el('path', {
      d: `M ${step} 0 L 0 0 0 ${step}`,
      fill: 'none',
      stroke,
      'stroke-width': 1
    }, pattern);
    return pattern;
  }

  const activeCleanups = new Map();
  function registerCleanup(key, fn) {
    if (activeCleanups.has(key)) {
      try { activeCleanups.get(key)(); } catch (_) {}
    }
    activeCleanups.set(key, fn);
  }

  // 顶部 Brand Logo（电子书翻页 + 书签光效）
  function renderBrandLogo(container) {
    if (!container) return;
    container.innerHTML = '';
    const svg = createSvg('0 0 44 44', { width: 40, height: 40 });
    const defs = el('defs', {}, svg);
    const grad = el('linearGradient', { id: 'ebLogoGrad', x1: '0%', y1: '0%', x2: '100%', y2: '100%' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#c0562e' }, grad);
    el('stop', { offset: '100%', 'stop-color': '#f59e0b' }, grad);

    el('rect', { x: 2, y: 2, width: 40, height: 40, rx: 12, fill: '#0f172a' }, svg);
    // 左页与右页
    el('path', {
      d: 'M 10 13 C 14 12 18 12.5 22 15 L 22 31 C 18 29 14 28.5 10 29.5 Z',
      fill: 'url(#ebLogoGrad)',
      opacity: 0.94
    }, svg);
    el('path', {
      d: 'M 34 13 C 30 12 26 12.5 22 15 L 22 31 C 26 29 30 28.5 34 29.5 Z',
      fill: '#38bdf8',
      opacity: 0.88
    }, svg);
    const pageBeam = el('line', { x1: 22, y1: 14, x2: 22, y2: 32, stroke: '#fff', 'stroke-width': 1.8, 'stroke-linecap': 'round' }, svg);
    container.appendChild(svg);

    let t = 0;
    let rafId = 0;
    function tick() {
      t += 0.04;
      const op = 0.65 + 0.35 * Math.sin(t);
      pageBeam.setAttribute('opacity', op.toFixed(2));
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    registerCleanup('brand-logo', () => cancelAnimationFrame(rafId));
  }

  // 全局动态工程蓝图背景（与题库系统同款）
  function renderBlueprintBg(container) {
    if (!container) return;
    container.innerHTML = '';
    const svg = createSvg('0 0 1440 900', { width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid slice' });
    const defs = el('defs', {}, svg);
    addBlueprintGrid(defs, 'bg-grid-sm', 36, 'rgba(15, 23, 42, 0.045)');
    addBlueprintGrid(defs, 'bg-grid-lg', 144, 'rgba(192, 86, 46, 0.06)');

    el('rect', { width: 1440, height: 900, fill: 'url(#bg-grid-sm)' }, svg);
    el('rect', { width: 1440, height: 900, fill: 'url(#bg-grid-lg)' }, svg);

    const traces = [
      { d: 'M 0 180 L 220 180 L 280 240 L 520 240', color: '#2563eb' },
      { d: 'M 0 620 L 180 620 L 240 560 L 420 560', color: '#06b6d4' },
      { d: 'M 1440 200 L 1200 200 L 1140 260 L 920 260', color: '#c0562e' },
      { d: 'M 1440 680 L 1220 680 L 1160 620 L 960 620', color: '#ea580c' }
    ];

    const animatedPaths = [];
    traces.forEach((tr) => {
      el('path', { d: tr.d, fill: 'none', stroke: tr.color, 'stroke-width': 1.2, opacity: 0.14 }, svg);
      const pulse = el('path', {
        d: tr.d,
        fill: 'none',
        stroke: tr.color,
        'stroke-width': 2.2,
        'stroke-dasharray': '48 560',
        'stroke-linecap': 'round',
        opacity: 0.45
      }, svg);
      animatedPaths.push(pulse);
    });

    container.appendChild(svg);

    let offset = 0;
    let rafId = 0;
    function loop() {
      offset = (offset - 1.2) % 608;
      animatedPaths.forEach((p, idx) => {
        p.setAttribute('stroke-dashoffset', String(offset - idx * 140));
      });
      rafId = requestAnimationFrame(loop);
    }
    rafId = requestAnimationFrame(loop);
    registerCleanup('bg-svg', () => cancelAnimationFrame(rafId));
  }

  function iconMarkup(name, color = 'currentColor') {
    const paths = {
      upload: `<path d="M8 11V3M5 6l3-3 3 3M2.5 11.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
      scissors: `<circle cx="4.5" cy="4.5" r="2" stroke="${color}" stroke-width="1.5" fill="none"/><circle cx="4.5" cy="11.5" r="2" stroke="${color}" stroke-width="1.5" fill="none"/><path d="M6.2 5.7L13.5 12M6.2 10.3L13.5 4" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>`,
      book: `<path d="M3 3.2A1.7 1.7 0 0 1 4.7 1.5H13v12H4.7A1.7 1.7 0 0 0 3 15V3.2Z" stroke="${color}" stroke-width="1.5" fill="none" stroke-linejoin="round"/><path d="M3 13.2A1.7 1.7 0 0 1 4.7 11.5H13" stroke="${color}" stroke-width="1.5" fill="none"/>`,
      export: `<path d="M8 3v7M5.5 7.5L8 10l2.5-2.5M3 12.5h10" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
      eye: `<path d="M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8Z" stroke="${color}" stroke-width="1.5" fill="none"/><circle cx="8" cy="8" r="1.8" stroke="${color}" stroke-width="1.5" fill="none"/>`,
      cloud: `<path d="M4.5 12.5h7.2a2.6 2.6 0 0 0 .4-5.16A3.8 3.8 0 0 0 4.7 6.3a2.8 2.8 0 0 0-.2 6.2Z" stroke="${color}" stroke-width="1.5" fill="none" stroke-linejoin="round"/>`
    };
    return `<svg width="15" height="15" viewBox="0 0 16 16" style="vertical-align:-2px;flex-shrink:0;">${paths[name] || ''}</svg>`;
  }

  global.SVGKit = {
    SVG_NS,
    el,
    txt,
    createSvg,
    addBlueprintGrid,
    registerCleanup,
    renderBrandLogo,
    renderBlueprintBg,
    iconMarkup
  };
})(window);
