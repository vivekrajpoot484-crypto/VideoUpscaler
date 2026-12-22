/**
 * Lightweight client script for VideoUpscaler marketing pages.
 * Zero WebGPU / ONNX / Mediabunny dependencies — keeps marketing pages fast.
 */

// Mobile navigation drawer
function initMobileNav() {
  const toggle = document.getElementById('nav-toggle');
  const menu = document.getElementById('mobile-menu');
  if (!toggle || !menu) return;

  const setOpen = (open) => {
    menu.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close navigation menu' : 'Open navigation menu');
    document.body.style.overflow = open ? 'hidden' : '';
  };

  toggle.addEventListener('click', () => {
    setOpen(!menu.classList.contains('open'));
  });

  menu.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu.classList.contains('open')) {
      setOpen(false);
    }
  });
}

// Interactive Before / After comparison slider
function initCompareSliders() {
  document.querySelectorAll('[data-compare]').forEach((root) => {
    const range = root.querySelector('.compare-range');
    const overlay = root.querySelector('.compare-overlay');
    const handle = root.querySelector('.compare-handle');
    const beforeImg = root.querySelector('.compare-img-before');
    const afterImg = root.querySelector('.compare-img-after');
    const leftBadge = root.querySelector('.compare-badge-left');
    const rightBadge = root.querySelector('.compare-badge-right');
    const captionEl = root.querySelector('[data-compare-caption]');
    const attrEl = root.querySelector('[data-compare-attribution]');
    const tabs = root.querySelectorAll('.compare-tab');

    const applyPct = (val) => {
      const pct = Math.max(0, Math.min(100, Number(val)));
      if (overlay) overlay.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
      if (handle) handle.style.left = `${pct}%`;
    };

    if (range) {
      applyPct(range.value || 50);
      range.addEventListener('input', (e) => applyPct(e.target.value));
    }

    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        tabs.forEach((t) => {
          t.classList.remove('active');
          t.setAttribute('aria-selected', 'false');
        });
        tab.classList.add('active');
        tab.setAttribute('aria-selected', 'true');

        if (beforeImg && tab.dataset.before) beforeImg.src = tab.dataset.before;
        if (beforeImg && tab.dataset.beforeAlt) beforeImg.alt = tab.dataset.beforeAlt;
        if (afterImg && tab.dataset.after) afterImg.src = tab.dataset.after;
        if (afterImg && tab.dataset.afterAlt) afterImg.alt = tab.dataset.afterAlt;
        if (leftBadge && tab.dataset.leftLabel) leftBadge.textContent = tab.dataset.leftLabel;
        if (rightBadge && tab.dataset.rightLabel) rightBadge.textContent = tab.dataset.rightLabel;
        if (captionEl && tab.dataset.caption) captionEl.innerHTML = tab.dataset.caption;
        if (attrEl && tab.dataset.attribution) attrEl.textContent = tab.dataset.attribution;
      });
    });
  });
}

// Dynamic client-side filtering on /models (data is pre-rendered in HTML from registry.json)
function initModelFilters() {
  const grid = document.getElementById('models-directory-grid');
  if (!grid) return;

  const buttons = document.querySelectorAll('[data-model-filter]');
  const countEl = document.getElementById('models-visible-count');
  const cards = Array.from(grid.querySelectorAll('[data-model-card]'));

  let activeFilter = 'all';

  const applyFilter = (filter) => {
    activeFilter = filter;
    let visible = 0;

    cards.forEach((card) => {
      const cat = card.dataset.category || '';
      const scale = card.dataset.scale || '';
      const tags = (card.dataset.tags || '').split(',');

      let match = false;
      if (filter === 'all') match = true;
      else if (filter === '2x') match = scale === '2';
      else if (filter === '4x') match = scale === '4';
      else if (filter === 'realistic') match = cat === 'general' || tags.includes('realistic');
      else if (filter === 'general') match = cat === 'general';
      else if (filter === 'anime') match = cat === 'anime' || tags.includes('anime');
      else if (filter === 'animation') match = cat === 'animation' || tags.includes('animation');
      else if (filter === 'detail-recovery') match = cat === 'detail-recovery';

      card.hidden = !match;
      if (match) visible++;
    });

    buttons.forEach((btn) => {
      const isAct = btn.dataset.modelFilter === activeFilter;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', String(isAct));
    });

    if (countEl) {
      countEl.textContent = `${visible} of ${cards.length} verified models`;
    }
  };

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => applyFilter(btn.dataset.modelFilter || 'all'));
  });

  // Honor ?filter=... query param for deep links from homepage/blog
  const params = new URLSearchParams(window.location.search);
  const initial = params.get('filter');
  if (initial) {
    applyFilter(initial);
  }
}

initMobileNav();
initCompareSliders();
initModelFilters();
