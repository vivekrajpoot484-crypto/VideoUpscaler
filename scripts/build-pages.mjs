import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_CONFIG, absoluteUrl } from '../src/site-config.js';
import { PUBLISHED_DATE, TUTORIALS, BLOG_POSTS } from './site-content.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(WEB_ROOT, 'public');
const REGISTRY_PATH = path.join(WEB_ROOT, 'models', 'upscale', 'registry.json');

const CATEGORY_LABELS = {
  general: 'General / Realistic',
  anime: 'Anime',
  animation: 'Animation',
  'detail-recovery': 'Detail Recovery',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function loadVerifiedModels() {
  const raw = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  return (raw.models || []).filter(
    (m) => m.compatibilityStatus === 'verified' && m.format === 'onnx' && m.relativePath
  );
}

function writeFileEnsureDir(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function jsonLdScript(objects) {
  const list = Array.isArray(objects) ? objects : [objects];
  return list
    .map(
      (obj) =>
        `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`
    )
    .join('\n    ');
}

function breadcrumbLd(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: absoluteUrl(item.href),
    })),
  };
}

const NAV_ITEMS = [
  { key: 'home', label: 'Home', href: '/' },
  { key: 'features', label: 'Features', href: '/features' },
  { key: 'models', label: 'Models', href: '/models' },
  { key: 'how-it-works', label: 'How It Works', href: '/how-it-works' },
  { key: 'tutorials', label: 'Tutorials', href: '/tutorials' },
  { key: 'blog', label: 'Blog', href: '/blog' },
];

function renderHeader(activeKey) {
  const linksHtml = NAV_ITEMS.map(
    (item) =>
      `<a href="${item.href}"${item.key === activeKey ? ' class="active" aria-current="page"' : ''}>${escapeHtml(item.label)}</a>`
  ).join('\n          ');

  const mobileLinksHtml = NAV_ITEMS.map(
    (item) =>
      `<a href="${item.href}"${item.key === activeKey ? ' class="active" aria-current="page"' : ''}>${escapeHtml(item.label)}</a>`
  ).join('\n      ');

  return `<a class="skip-link" href="#main-content">Skip to content</a>
    <header class="site-header">
      <div class="site-header-inner">
        <a href="/" class="brand-link" aria-label="${escapeHtml(SITE_CONFIG.siteName)} home">
          <img src="/brand/logo-64.webp" alt="${escapeHtml(SITE_CONFIG.siteName)} logo" class="brand-logo" width="28" height="28" />
          <span class="brand-wordmark">${escapeHtml(SITE_CONFIG.siteName)}</span>
        </a>
        <nav class="site-nav" aria-label="Primary navigation">
          ${linksHtml}
        </nav>
        <div class="header-cta-group">
          <a href="/donate" class="btn btn-ghost btn-sm${activeKey === 'donate' ? ' active' : ''}">Donate</a>
          <a href="/app" class="btn btn-primary btn-sm">Start Upscaling</a>
        </div>
        <button id="nav-toggle" type="button" class="nav-toggle" aria-expanded="false" aria-controls="mobile-menu" aria-label="Open navigation menu">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <line x1="3" y1="7" x2="21" y2="7"></line>
            <line x1="3" y1="12" x2="21" y2="12"></line>
            <line x1="3" y1="17" x2="21" y2="17"></line>
          </svg>
        </button>
      </div>
    </header>
    <nav id="mobile-menu" class="mobile-menu" aria-label="Mobile navigation">
      ${mobileLinksHtml}
      <div class="mobile-cta-row">
        <a href="/donate" class="btn btn-secondary">Donate</a>
        <a href="/app" class="btn btn-primary">Start Upscaling</a>
      </div>
    </nav>`;
}

function renderFooter() {
  const socialLinks = SITE_CONFIG.socials
    .map(
      (s) =>
        `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.label)}</a>`
    )
    .join('\n            ');

  return `<footer class="site-footer">
      <div class="container">
        <div class="footer-grid">
          <div class="footer-brand">
            <a href="/" class="brand-link">
              <img src="/brand/logo-64.webp" alt="${escapeHtml(SITE_CONFIG.siteName)} logo" class="brand-logo" width="28" height="28" loading="lazy" />
              <span class="brand-wordmark">${escapeHtml(SITE_CONFIG.siteName)}</span>
            </a>
            <p>AI-powered video upscaling that runs locally in your browser via WebGPU. Your videos never leave your device.</p>
          </div>
          <div>
            <h2 class="footer-col-title">Product</h2>
            <ul class="footer-links">
              <li><a href="/features">Features</a></li>
              <li><a href="/models">Models</a></li>
              <li><a href="/how-it-works">How It Works</a></li>
              <li><a href="/tutorials">Tutorials</a></li>
              <li><a href="/app">Launch App</a></li>
            </ul>
          </div>
          <div>
            <h2 class="footer-col-title">Resources</h2>
            <ul class="footer-links">
              <li><a href="/blog">Blog</a></li>
              <li><a href="/about">About</a></li>
              <li><a href="${escapeHtml(SITE_CONFIG.modelLicensesUrl)}" target="_blank" rel="noopener noreferrer">Model Licenses</a></li>
              <li><a href="${escapeHtml(SITE_CONFIG.githubUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a></li>
            </ul>
          </div>
          <div>
            <h2 class="footer-col-title">Support</h2>
            <ul class="footer-links">
              <li><a href="/contact">Contact</a></li>
              <li><a href="mailto:${escapeHtml(SITE_CONFIG.contactEmail)}">${escapeHtml(SITE_CONFIG.contactEmail)}</a></li>
              <li><a href="${escapeHtml(SITE_CONFIG.issuesUrl)}" target="_blank" rel="noopener noreferrer">Report a Bug</a></li>
              <li><a href="/donate">Donate</a></li>
              <li><a href="${escapeHtml(SITE_CONFIG.donations.kofiUrl)}" target="_blank" rel="noopener noreferrer">Support on Ko-fi</a></li>
            </ul>
          </div>
        </div>
        <div class="footer-bottom">
          <span>© 2026 ${escapeHtml(SITE_CONFIG.siteName)} · Made by ${escapeHtml(SITE_CONFIG.creatorName)}. Videos are processed locally on your device.</span>
          <div class="footer-legal-links">
            <a href="${escapeHtml(SITE_CONFIG.licenseUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(SITE_CONFIG.licenseName)} License</a>
            <a href="${escapeHtml(SITE_CONFIG.upstreamProject.url)}" target="_blank" rel="noopener noreferrer">Based on ${escapeHtml(SITE_CONFIG.upstreamProject.name)}</a>
            ${socialLinks}
          </div>
        </div>
      </div>
    </footer>`;
}

function renderDocument({ route, activeNav, title, description, ogImage, jsonLd, robots = 'index, follow', bodyHtml }) {
  const canonical = absoluteUrl(route);
  const ogImgAbs = absoluteUrl(ogImage || SITE_CONFIG.defaultOgImage);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <meta name="robots" content="${escapeHtml(robots)}" />
    <link rel="canonical" href="${escapeHtml(canonical)}" />
    <meta property="og:type" content="${route.startsWith('/blog/') && route !== '/blog' ? 'article' : 'website'}" />
    <meta property="og:site_name" content="${escapeHtml(SITE_CONFIG.siteName)}" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta property="og:image" content="${escapeHtml(ogImgAbs)}" />
    <meta name="twitter:card" content="${escapeHtml(SITE_CONFIG.twitterCard)}" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <meta name="twitter:image" content="${escapeHtml(ogImgAbs)}" />
    <meta name="theme-color" content="${escapeHtml(SITE_CONFIG.themeColor)}" />
    <link rel="icon" href="/brand/favicon.ico" sizes="any" />
    <link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32x32.png" />
    <link rel="icon" type="image/png" sizes="16x16" href="/brand/favicon-16x16.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="/brand/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="preload" href="/fonts/Satoshi-Variable.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="stylesheet" href="/src/tokens.css" />
    <link rel="stylesheet" href="/src/site.css" />
    ${jsonLd ? jsonLdScript(jsonLd) : ''}
  </head>
  <body>
    ${renderHeader(activeNav)}
    <main id="main-content">
      ${bodyHtml}
    </main>
    ${renderFooter()}
    <script type="module" src="/src/site-ui.js"></script>
  </body>
</html>
`;
}

function renderBreadcrumb(items) {
  return `<nav class="breadcrumb" aria-label="Breadcrumb">
        ${items
          .map((item, idx) => {
            if (idx === items.length - 1) {
              return `<span aria-current="page">${escapeHtml(item.name)}</span>`;
            }
            return `<a href="${item.href}">${escapeHtml(item.name)}</a><span class="breadcrumb-sep" aria-hidden="true">/</span>`;
          })
          .join('')}
      </nav>`;
}

function renderCtaBand() {
  return `<section class="cta-band">
        <div class="container">
          <div class="cta-box">
            <div>
              <h2 class="cta-title">Ready to Enhance Your Videos?</h2>
              <p class="cta-sub">Launch the WebGPU upscaler directly in your browser. No uploads, no mandatory account.</p>
            </div>
            <div class="hero-actions">
              <a href="/app" class="btn btn-primary btn-lg">Start Upscaling</a>
              <a href="/models" class="btn btn-secondary btn-lg">Browse Models</a>
            </div>
          </div>
        </div>
      </section>`;
}

function renderModelCard(m) {
  const catLabel = CATEGORY_LABELS[m.category] || m.category;
  const tagsCsv = (m.tags || []).join(',');
  return `<article class="model-card-site" data-model-card data-category="${escapeHtml(m.category)}" data-scale="${escapeHtml(m.scale)}" data-tags="${escapeHtml(tagsCsv)}">
              <div class="model-card-header">
                <div>
                  <h3 class="model-card-name">${escapeHtml(m.displayName)}</h3>
                  <div class="model-card-author">by ${escapeHtml(m.author)}</div>
                </div>
                <span class="tag tag-accent">${escapeHtml(m.scale)}×</span>
              </div>
              <p class="card-desc">${escapeHtml(m.description)}</p>
              <div class="model-specs">
                <div class="model-spec">
                  <span class="model-spec-label">Architecture</span>
                  <span class="model-spec-value">${escapeHtml(m.architecture)}</span>
                </div>
                <div class="model-spec">
                  <span class="model-spec-label">Category</span>
                  <span class="model-spec-value">${escapeHtml(catLabel)}</span>
                </div>
                <div class="model-spec">
                  <span class="model-spec-label">Model Size (FP16)</span>
                  <span class="model-spec-value">${escapeHtml(formatBytes(m.downloadSizeBytes))}</span>
                </div>
                <div class="model-spec">
                  <span class="model-spec-label">License</span>
                  <span class="model-spec-value">${escapeHtml(m.license)}</span>
                </div>
              </div>
              <div class="model-card-footer">
                <span class="tag tag-ok">${m.bundled ? 'Bundled Baseline' : 'Verified · On-Demand'}</span>
                <a href="/app" class="text-link">Use in App →</a>
              </div>
            </article>`;
}

function buildHomepage(models) {
  const featuredIds = [
    '2x-modernspanimation-v2',
    '4x-nomos8k-span-otf-medium',
    '2x-openproteus-compact',
    '2x-animejanai-hd-v3-sharp1-compact',
    '4x-spankendata',
    '4x-animesr-v2',
  ];
  const featured = featuredIds.map((id) => models.find((m) => m.id === id)).filter(Boolean);

  const highlights = [
    { num: '01', title: 'AI Video Upscaling', desc: 'Enhance low-resolution clips locally using verified neural networks.' },
    { num: '02', title: '2× and 4× Enhancement', desc: 'Scale 1080p to 4K or restore SD clips up to 4× linear resolution.' },
    { num: '03', title: 'Multiple AI Models', desc: `${models.length} verified FP16 WebGPU models tuned for live-action and animation.` },
    { num: '04', title: 'Anime Enhancement', desc: 'Dedicated ModernSpanimation, AnimeJaNai, AniSD, and AnimeSR v2 models.' },
    { num: '05', title: 'Local WebGPU Processing', desc: 'Runs straight on your GPU via ONNX Runtime Web and shader-f16.' },
    { num: '06', title: 'MP4 and WebM Export', desc: 'Encode H.264 MP4, VP9 WebM, or VP8 WebM with audio checks.' },
    { num: '07', title: 'No Mandatory Registration', desc: 'Open the app, load a model, and start upscaling immediately.' },
    { num: '08', title: 'Free Browser-Based Usage', desc: 'Open-source software running on your own hardware with no credits.' },
  ];

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE_CONFIG.siteName,
      url: absoluteUrl('/'),
      description: 'Free browser-based AI video upscaling powered by WebGPU and verified 2× and 4× models.',
    },
    {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: SITE_CONFIG.siteName,
      applicationCategory: 'MultimediaApplication',
      operatingSystem: 'Web browser (WebGPU & WebCodecs)',
      url: absoluteUrl('/'),
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      featureList: [
        'Local AI video upscaling with WebGPU',
        '2× and 4× super-resolution models',
        'SPAN, Compact (SRVGGNet), and AnimeSR v2 architectures',
        'Tiled inference with overlap blending',
        'IndexedDB model caching with SHA-256 verification',
        'MP4 (H.264) and WebM (VP9/VP8) export via WebCodecs',
        'Audio packet-copy compatibility checks',
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Person',
      name: SITE_CONFIG.creatorName,
      url: SITE_CONFIG.githubUrl,
    },
  ];

  const bodyHtml = `
      <section class="hero">
        <div class="container">
          <div class="hero-top">
            <span class="eyebrow">Local WebGPU AI Video Enhancement</span>
            <h1 class="hero-headline">Upscale Videos.<br /><span class="accent-word">Enhance Every Detail.</span></h1>
            <p class="hero-subtext">AI-powered video upscaling that runs locally in your browser. Improve video quality without uploading your videos to a server.</p>
            <div class="hero-actions">
              <a href="/app" class="btn btn-primary btn-lg">Start Upscaling</a>
              <a href="/features" class="btn btn-secondary btn-lg">Explore Features</a>
            </div>
            <div class="hero-meta-strip">
              <span class="hero-meta-item"><span class="hero-meta-dot" aria-hidden="true"></span>${models.length} Verified WebGPU Models</span>
              <span class="hero-meta-item"><span class="hero-meta-dot" aria-hidden="true"></span>2× &amp; 4× Scaling</span>
              <span class="hero-meta-item"><span class="hero-meta-dot" aria-hidden="true"></span>Zero Server Uploads</span>
            </div>
          </div>

          <div class="product-frame">
            <div class="product-frame-bar">
              <span class="product-frame-title">
                <img src="/brand/logo-64.webp" alt="" width="16" height="16" aria-hidden="true" />
                VideoUpscaler Studio — Live Browser Workspace
              </span>
              <span>/app · WebGPU + WebCodecs</span>
            </div>
            <img
              src="/images/app-workspace.webp"
              alt="VideoUpscaler browser workspace showing video preview, model selection, processing controls, and export settings"
              class="product-frame-img"
              width="1280"
              height="720"
              fetchpriority="high"
            />
            <div class="product-frame-footer">
              <div class="frame-stat">
                <span class="frame-stat-label">Inference</span>
                <span class="frame-stat-value">WebGPU FP16</span>
              </div>
              <div class="frame-stat">
                <span class="frame-stat-label">Pipelines</span>
                <span class="frame-stat-value">CPU &amp; GPU-Buffer Tiled</span>
              </div>
              <div class="frame-stat">
                <span class="frame-stat-label">Export Formats</span>
                <span class="frame-stat-value">MP4 · WebM</span>
              </div>
              <div class="frame-stat">
                <span class="frame-stat-label">Data Privacy</span>
                <span class="frame-stat-value">100% On-Device</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="section section-alt" aria-labelledby="highlights-heading">
        <div class="container">
          <div class="section-header">
            <span class="eyebrow">Capabilities</span>
            <h2 class="section-title" id="highlights-heading">Built for practical local video enhancement.</h2>
          </div>
          <div class="highlights-grid">
            ${highlights
              .map(
                (h) => `<div class="highlight-cell">
              <span class="highlight-index">${h.num}</span>
              <h3 class="highlight-title">${escapeHtml(h.title)}</h3>
              <p class="highlight-desc">${escapeHtml(h.desc)}</p>
            </div>`
              )
              .join('\n            ')}
          </div>
        </div>
      </section>

      <section class="section" aria-labelledby="compare-heading">
        <div class="container">
          <div class="section-header">
            <span class="eyebrow">Real Model Outputs</span>
            <h2 class="section-title" id="compare-heading">Original vs. Enhanced Comparison</h2>
            <p class="section-lead">Drag the slider to inspect actual frame outputs generated locally by VideoUpscaler’s WebGPU models from downscaled source inputs.</p>
          </div>

          <div data-compare>
            <div class="compare-tabs" role="tablist" aria-label="Sample comparison selector">
              <button
                type="button"
                class="compare-tab active"
                role="tab"
                aria-selected="true"
                data-before="/images/compare-live-before.webp"
                data-before-alt="Downscaled Tokyo Tower night cityscape source frame (320×180 bicubic preview) before AI upscaling"
                data-after="/images/compare-live-after.webp"
                data-after-alt="Tokyo Tower night cityscape frame upscaled 4× to 1280×720 with 4x-Nomos8k SPAN (Medium) WebGPU model"
                data-left-label="Source · 320×180"
                data-right-label="4x-Nomos8k SPAN · 1280×720"
                data-caption="<strong>Live-Action Test:</strong> 320×180 downscaled input vs. genuine 4× output (1280×720) from <code>4x-nomos8k-span-otf-medium</code> running in WebGPU."
                data-attribution="Source: &quot;Tokyo Tower, Minato City&quot; by David Kernan (CC BY 4.0, Wikimedia Commons)."
              >Live-Action (4× SPAN)</button>
              <button
                type="button"
                class="compare-tab"
                role="tab"
                aria-selected="false"
                data-before="/images/compare-anime-before.webp"
                data-before-alt="Downscaled Big Buck Bunny animation source frame (640×360 bicubic preview) before AI upscaling"
                data-after="/images/compare-anime-after.webp"
                data-after-alt="Big Buck Bunny animation frame upscaled 2× to 1280×720 with ModernSpanimationV2 WebGPU model"
                data-left-label="Source · 640×360"
                data-right-label="ModernSpanimationV2 · 1280×720"
                data-caption="<strong>Animation Test:</strong> 640×360 downscaled input vs. genuine 2× output (1280×720) from bundled <code>2x-modernspanimation-v2</code> running in WebGPU."
                data-attribution="Source: &quot;Big Buck Bunny&quot; © Blender Foundation, www.bigbuckbunny.org (CC BY 3.0, Wikimedia Commons)."
              >Animation (2× SPAN)</button>
            </div>

            <div class="compare-stage">
              <img
                src="/images/compare-live-after.webp"
                alt="Tokyo Tower night cityscape frame upscaled 4× to 1280×720 with 4x-Nomos8k SPAN (Medium) WebGPU model"
                class="compare-img compare-img-after"
                width="1280"
                height="720"
                loading="lazy"
              />
              <div class="compare-overlay">
                <img
                  src="/images/compare-live-before.webp"
                  alt="Downscaled Tokyo Tower night cityscape source frame (320×180 bicubic preview) before AI upscaling"
                  class="compare-img compare-img-before"
                  width="1280"
                  height="720"
                  loading="lazy"
                />
              </div>
              <span class="compare-badge compare-badge-left">Source · 320×180</span>
              <span class="compare-badge compare-badge-right">4x-Nomos8k SPAN · 1280×720</span>
              <div class="compare-handle" aria-hidden="true">
                <div class="compare-knob">&lt;|&gt;</div>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                value="50"
                class="compare-range"
                aria-label="Drag to compare original and enhanced frames"
              />
            </div>

            <div class="compare-caption">
              <span data-compare-caption><strong>Live-Action Test:</strong> 320×180 downscaled input vs. genuine 4× output (1280×720) from <code>4x-nomos8k-span-otf-medium</code> running in WebGPU.</span>
              <span data-compare-attribution id="compare-attribution">Source: "Tokyo Tower, Minato City" by David Kernan (CC BY 4.0, Wikimedia Commons).</span>
            </div>
          </div>
        </div>
      </section>

      <section class="section section-alt" aria-labelledby="steps-heading">
        <div class="container">
          <div class="section-header-row">
            <div class="section-header">
              <span class="eyebrow">Simple Workflow</span>
              <h2 class="section-title" id="steps-heading">How It Works</h2>
              <p class="section-lead">Three steps from source clip to enhanced download.</p>
            </div>
            <a href="/how-it-works" class="text-link">See full workflow →</a>
          </div>
          <div class="steps-grid">
            <div class="step-card">
              <span class="step-num">01</span>
              <h3 class="step-title">Choose a Model</h3>
              <p class="step-desc">Select an AI model based on your footage.</p>
              <div class="step-visual">
                <span>SPAN · Compact · AnimeSR</span>
                <span>2× / 4×</span>
              </div>
            </div>
            <div class="step-card">
              <span class="step-num">02</span>
              <h3 class="step-title">Upload Your Video</h3>
              <p class="step-desc">Choose an MP4 or WebM video.</p>
              <div class="step-visual">
                <span>Local File Access</span>
                <span>No Upload</span>
              </div>
            </div>
            <div class="step-card">
              <span class="step-num">03</span>
              <h3 class="step-title">Upscale and Export</h3>
              <p class="step-desc">Process locally and download your enhanced video.</p>
              <div class="step-visual">
                <span>WebGPU + WebCodecs</span>
                <span>MP4 / WebM</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="section" aria-labelledby="models-heading">
        <div class="container">
          <div class="section-header-row">
            <div class="section-header">
              <span class="eyebrow">Model Registry</span>
              <h2 class="section-title" id="models-heading">Supported AI Models</h2>
              <p class="section-lead">Every model listed below is verified for browser WebGPU execution and SHA-256 checked on download.</p>
            </div>
            <a href="/models" class="btn btn-secondary">Explore All ${models.length} Models →</a>
          </div>
          <div class="grid-3">
            ${featured.map(renderModelCard).join('\n            ')}
          </div>
        </div>
      </section>

      <section class="section section-alt" aria-labelledby="privacy-heading">
        <div class="container">
          <div class="privacy-layout">
            <div>
              <span class="eyebrow">Local-First Privacy</span>
              <h2 class="section-title" id="privacy-heading">Your Videos Stay Yours.</h2>
              <p class="section-lead" style="margin-bottom: 24px;">Your video never leaves your device. Processing happens locally using WebGPU. Only model files are downloaded from our hosting infrastructure.</p>
              <div class="hero-actions">
                <a href="/blog/upscale-videos-without-uploading" class="btn btn-secondary">Read How Privacy Works</a>
                <a href="/app" class="text-link">Launch local app →</a>
              </div>
            </div>
            <div class="privacy-diagram" aria-label="Local processing data flow diagram">
              <div class="privacy-node local">
                <div>
                  <div class="privacy-node-title">Your Video File (MP4 / WebM)</div>
                  <div class="privacy-node-sub">Read locally in browser memory</div>
                </div>
                <span class="tag tag-accent">Stays Local</span>
              </div>
              <div class="privacy-node local">
                <div>
                  <div class="privacy-node-title">WebGPU Inference &amp; WebCodecs Export</div>
                  <div class="privacy-node-sub">Runs on your GPU · zero cloud queue</div>
                </div>
                <span class="tag tag-ok">On-Device</span>
              </div>
              <div class="privacy-node">
                <div>
                  <div class="privacy-node-title">AI Model Weights (.onnx)</div>
                  <div class="privacy-node-sub">Downloaded once, SHA-256 verified, cached in IndexedDB</div>
                </div>
                <span class="tag">Read-Only Fetch</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      ${renderCtaBand()}`;

  return renderDocument({
    route: '/',
    activeNav: 'home',
    title: 'VideoUpscaler – Free AI Video Upscaling Online',
    description: 'Upscale videos with AI using 2× and 4× enhancement models. Process videos locally in your browser with WebGPU. No video uploads required.',
    jsonLd,
  bodyHtml,
  });
}

function buildFeaturesPage(models) {
  const features = [
    { num: '01', title: 'AI Video Upscaling', desc: 'Neural super-resolution enhances edges, textures, and fine detail directly from decoded video frames.' },
    { num: '02', title: '2× and 4× Enhancement', desc: 'Double 1080p footage to 4K UHD or upscale lower-resolution clips by 4× linear resolution.' },
    { num: '03', title: 'Multiple Model Architectures', desc: `Choose among ${models.length} verified FP16 models across SPAN, Compact (SRVGGNet), and AnimeSR v2.` },
    { num: '04', title: 'Anime and Animation Enhancement', desc: 'Specialized models preserve crisp ink lines, flat cel shading, and SD/DVD anime restoration quality.' },
    { num: '05', title: 'SPAN Models', desc: 'Lightweight Swift Parameter-free Attention Network models (~0.8–0.9 MiB FP16) for realistic and anime footage.' },
    { num: '06', title: 'AnimeSR Temporal Enhancement', desc: 'AnimeSR v2 propagates hidden latent state across consecutive frames for 4× multi-frame anime super-resolution.' },
    { num: '07', title: 'WebGPU Acceleration', desc: 'Strict WebGPU execution via ONNX Runtime Web with FP16 (shader-f16) detection and GPU power preferences.' },
    { num: '08', title: 'Tiled Inference', desc: 'Processes frames in configurable tiles (128–512 px) with overlap and linear feathering to keep GPU memory bounded.' },
    { num: '09', title: 'Local Video Processing', desc: 'Decoding, inference, previewing, and encoding run strictly inside your browser tab. No server uploads.' },
    { num: '10', title: 'MP4 / WebM Export', desc: 'Export H.264 (AVC) MP4, VP9 WebM, or VP8 WebM with Compact (0.6×), Balanced (1.0×), and High (1.8×) quality presets.' },
    { num: '11', title: 'Audio Preservation', desc: 'Checks source audio packet-copy compatibility before export and warns clearly instead of dropping audio silently.' },
    { num: '12', title: 'Model Download Management', desc: 'Download individual models on demand with live progress and SHA-256 checksum verification.' },
    { num: '13', title: 'IndexedDB Caching', desc: 'Downloaded models are cached locally in IndexedDB with storage usage readout and one-click cache clearing.' },
  ];

  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'Features', href: '/features' }])}
          <span class="eyebrow">Capabilities</span>
          <h1 class="page-title">Built for Local Browser Video Enhancement.</h1>
          <p class="page-subtitle">Every feature listed here is implemented in the current VideoUpscaler WebGPU application.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="grid-2" style="margin-bottom: 40px;">
            <figure class="prose-figure" style="margin: 0;">
              <img src="/images/app-workspace.webp" alt="VideoUpscaler studio workspace with upload zone, model controls, and export panel" width="1280" height="720" loading="lazy" />
              <figcaption>VideoUpscaler Studio — Video Workspace, Processing controls, and Export pipeline.</figcaption>
            </figure>
            <figure class="prose-figure" style="margin: 0;">
              <img src="/images/app-model-browser.webp" alt="VideoUpscaler Model Browser modal showing category filters and verified FP16 models" width="1280" height="720" loading="lazy" />
              <figcaption>On-demand Model Browser — SHA-256 verification and IndexedDB cache management.</figcaption>
            </figure>
          </div>
          <div class="grid-2">
            ${features
              .map(
                (f) => `<div class="feature-row">
              <div class="feature-num">${f.num}</div>
              <div>
                <h3>${escapeHtml(f.title)}</h3>
                <p>${escapeHtml(f.desc)}</p>
              </div>
            </div>`
              )
              .join('\n            ')}
          </div>
        </div>
      </section>

      ${renderCtaBand()}`;

  return renderDocument({
    route: '/features',
    activeNav: 'features',
    title: 'Features – VideoUpscaler AI Video Enhancement',
    description: 'Explore VideoUpscaler features: 2× and 4× AI upscaling, SPAN and AnimeSR v2 models, WebGPU acceleration, tiled inference, IndexedDB caching, and MP4/WebM export.',
    jsonLd: breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'Features', href: '/features' }]),
    bodyHtml,
  });
}

function buildHowItWorksPage() {
  const steps = [
    { num: '01', title: 'Choose an AI Model', desc: 'Pick a verified 2× or 4× model matched to your video—live-action, anime, animation, or compressed detail recovery.' },
    { num: '02', title: 'Download the Model', desc: 'The baseline model ships ready to load. Optional models download once (~0.8–3.0 MiB), pass SHA-256 verification, and cache in IndexedDB.' },
    { num: '03', title: 'Upload Your Video', desc: 'Select a local MP4 or WebM file. Mediabunny and WebCodecs inspect resolution, frame rate, codec, and audio compatibility locally.' },
    { num: '04', title: 'Run Local Inference', desc: 'Frames pass through your chosen tiled pipeline (CPU Tiled or GPU-Buffer Tiled) on WebGPU using FP16 compute.' },
    { num: '05', title: 'Export the Enhanced Video', desc: 'Encode to H.264 MP4, VP9 WebM, or VP8 WebM with your chosen quality preset and download the result straight to disk.' },
  ];

  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'How It Works', href: '/how-it-works' }])}
          <span class="eyebrow">Pipeline Architecture</span>
          <h1 class="page-title">How VideoUpscaler Processes Video Locally.</h1>
          <p class="page-subtitle">Your video file is never transmitted over the network. Only read-only model weights are fetched when you choose them.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="section-header">
            <span class="eyebrow">Architecture</span>
            <h2 class="section-title">Browser → AI Model → WebGPU → Enhanced Frames → Video Export</h2>
          </div>
          <div class="arch-flow" aria-label="Local processing pipeline diagram">
            <div class="arch-step">
              <span class="arch-step-num">STAGE 01</span>
              <span class="arch-step-title">Browser</span>
              <span class="arch-step-desc">Reads local MP4/WebM via Mediabunny &amp; WebCodecs.</span>
            </div>
            <div class="arch-step">
              <span class="arch-step-num">STAGE 02</span>
              <span class="arch-step-title">AI Model</span>
              <span class="arch-step-desc">Loads cached FP16 ONNX weights from IndexedDB.</span>
            </div>
            <div class="arch-step">
              <span class="arch-step-num">STAGE 03</span>
              <span class="arch-step-title">WebGPU</span>
              <span class="arch-step-desc">Runs tiled inference locally using shader-f16.</span>
            </div>
            <div class="arch-step">
              <span class="arch-step-num">STAGE 04</span>
              <span class="arch-step-title">Enhanced Frames</span>
              <span class="arch-step-desc">Stitches overlapping tiles smoothly with live preview.</span>
            </div>
            <div class="arch-step">
              <span class="arch-step-num">STAGE 05</span>
              <span class="arch-step-title">Video Export</span>
              <span class="arch-step-desc">Muxes MP4/WebM with audio check and saves to disk.</span>
            </div>
          </div>
        </div>
      </section>

      <section class="section section-alt">
        <div class="container">
          <div class="section-header">
            <span class="eyebrow">Step by Step</span>
            <h2 class="section-title">From Input File to Enhanced Download</h2>
          </div>
          <div class="grid-2">
            ${steps
              .map(
                (s) => `<div class="feature-row">
              <div class="feature-num">${s.num}</div>
              <div>
                <h3>${escapeHtml(s.title)}</h3>
                <p>${escapeHtml(s.desc)}</p>
              </div>
            </div>`
              )
              .join('\n            ')}
          </div>
          <div class="prose-callout" style="margin-top: 32px;">
            <strong>Privacy guarantee:</strong> Cross-origin isolation (COOP/COEP) runs only to support ONNX Runtime Web’s threaded WASM runtime inside <code>/app</code>. No video frames, filenames, or audio packets are uploaded anywhere.
          </div>
        </div>
      </section>

      ${renderCtaBand()}`;

  return renderDocument({
    route: '/how-it-works',
    activeNav: 'how-it-works',
    title: 'How It Works – VideoUpscaler Local WebGPU Pipeline',
    description: 'See how VideoUpscaler runs AI video upscaling locally in your browser: model download, WebCodecs decoding, tiled WebGPU inference, and MP4/WebM export.',
    jsonLd: breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'How It Works', href: '/how-it-works' }]),
    bodyHtml,
  });
}

function buildModelsPage(models) {
  const filters = [
    { key: 'all', label: 'All' },
    { key: 'general', label: 'General' },
    { key: 'realistic', label: 'Realistic' },
    { key: 'anime', label: 'Anime' },
    { key: 'animation', label: 'Animation' },
    { key: 'detail-recovery', label: 'Detail Recovery' },
    { key: '2x', label: '2×' },
    { key: '4x', label: '4×' },
  ];

  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'Models', href: '/models' }])}
          <span class="eyebrow">Verified Registry</span>
          <h1 class="page-title">Supported AI Upscaling Models.</h1>
          <p class="page-subtitle">Generated directly from the VideoUpscaler model registry. Only models verified for browser WebGPU FP16 execution are listed as available.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="filter-toolbar" role="region" aria-label="Filter models">
            <div class="filter-group">
              ${filters
                .map(
                  (f, idx) =>
                    `<button type="button" class="filter-btn${idx === 0 ? ' active' : ''}" data-model-filter="${f.key}" aria-pressed="${idx === 0}">${escapeHtml(f.label)}</button>`
                )
                .join('\n              ')}
            </div>
            <span id="models-visible-count" class="filter-count">${models.length} of ${models.length} verified models</span>
          </div>

          <div id="models-directory-grid" class="grid-3">
            ${models.map(renderModelCard).join('\n            ')}
          </div>

          <div class="notice-box" style="margin-top: 32px;">
            <h3>Model Licensing &amp; Attribution</h3>
            <p>Each model remains licensed by its original author. Models marked <code>CC-BY-NC</code> are for non-commercial use only. See the full <a href="${escapeHtml(SITE_CONFIG.modelLicensesUrl)}" target="_blank" rel="noopener noreferrer" class="text-link">MODEL_LICENSES.md</a> documentation for attribution and redistribution terms.</p>
          </div>
        </div>
      </section>

      ${renderCtaBand()}`;

  return renderDocument({
    route: '/models',
    activeNav: 'models',
    title: 'AI Models – VideoUpscaler Verified WebGPU Registry',
    description: `Browse ${models.length} verified 2× and 4× AI video upscaling models including ModernSpanimationV2, Nomos8k SPAN, OpenProteus, AnimeJaNai, AniSD, and AnimeSR v2.`,
    jsonLd: breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'Models', href: '/models' }]),
    bodyHtml,
  });
}

function buildTutorialsIndex() {
  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'Tutorials', href: '/tutorials' }])}
          <span class="eyebrow">Step-by-Step Guides</span>
          <h1 class="page-title">Tutorials</h1>
          <p class="page-subtitle">Short, practical walkthroughs covering every workflow inside VideoUpscaler.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="grid-3">
            ${TUTORIALS.map(
              (t, idx) => `<a href="/tutorials/${t.slug}" class="card card-link">
              <img src="${escapeHtml(t.image)}" alt="${escapeHtml(t.imageAlt)}" class="card-thumb" width="640" height="360" loading="lazy" />
              <span class="eyebrow" style="margin-bottom: 4px;">${String(idx + 1).padStart(2, '0')} · ${escapeHtml(t.category)}</span>
              <h2 class="card-title">${escapeHtml(t.title)}</h2>
              <p class="card-desc">${escapeHtml(t.description)}</p>
              <div class="card-meta-row">
                <span>${escapeHtml(t.readTime)}</span>
                <span style="margin-left: auto; color: var(--accent-hover);">Read guide →</span>
              </div>
            </a>`
            ).join('\n            ')}
          </div>
        </div>
      </section>

      ${renderCtaBand()}`;

  return renderDocument({
    route: '/tutorials',
    activeNav: 'tutorials',
    title: 'Tutorials – VideoUpscaler Guides & Walkthroughs',
    description: 'Step-by-step VideoUpscaler tutorials: how to upscale videos, pick AI models, enhance anime, run 4× upscaling, optimize WebGPU, manage models, and export MP4/WebM.',
    jsonLd: breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'Tutorials', href: '/tutorials' }]),
    bodyHtml,
  });
}

function buildTutorialDetail(tut) {
  const relatedPosts = (tut.relatedBlog || [])
    .map((slug) => BLOG_POSTS.find((p) => p.slug === slug))
    .filter(Boolean);
  const otherTuts = TUTORIALS.filter((t) => t.slug !== tut.slug).slice(0, 4);

  const jsonLd = [
    breadcrumbLd([
      { name: 'Home', href: '/' },
      { name: 'Tutorials', href: '/tutorials' },
      { name: tut.title, href: `/tutorials/${tut.slug}` },
    ]),
    {
      '@context': 'https://schema.org',
      '@type': 'TechArticle',
      headline: tut.title,
      description: tut.description,
      image: absoluteUrl(tut.image),
      datePublished: PUBLISHED_DATE,
      dateModified: PUBLISHED_DATE,
      author: { '@type': 'Person', name: SITE_CONFIG.creatorName },
      publisher: { '@type': 'Organization', name: SITE_CONFIG.siteName, url: absoluteUrl('/') },
      mainEntityOfPage: absoluteUrl(`/tutorials/${tut.slug}`),
    },
  ];

  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([
            { name: 'Home', href: '/' },
            { name: 'Tutorials', href: '/tutorials' },
            { name: tut.title, href: `/tutorials/${tut.slug}` },
          ])}
          <span class="eyebrow">${escapeHtml(tut.category)} · ${escapeHtml(tut.readTime)}</span>
          <h1 class="page-title">${escapeHtml(tut.title)}</h1>
          <p class="page-subtitle">${escapeHtml(tut.description)}</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="article-layout">
            <article class="prose">
              <figure class="prose-figure" style="margin-top: 0;">
                <img src="${escapeHtml(tut.image)}" alt="${escapeHtml(tut.imageAlt)}" width="1280" height="720" />
                <figcaption>${escapeHtml(tut.imageAlt)}</figcaption>
              </figure>
              ${tut.steps
                .map(
                  (step, idx) => `<h2>${String(idx + 1).padStart(2, '0')} — ${escapeHtml(step.heading)}</h2>
              <p>${escapeHtml(step.body)}</p>`
                )
                .join('\n              ')}
              <div class="prose-callout">
                <strong>Try it now:</strong> Open <a href="/app">VideoUpscaler Studio</a> to follow these steps locally in your browser.
              </div>
            </article>

            <aside class="article-sidebar">
              <div class="sidebar-box">
                <h2 class="sidebar-title">More Tutorials</h2>
                <div class="sidebar-list">
                  ${otherTuts.map((o) => `<a href="/tutorials/${o.slug}">${escapeHtml(o.title)}</a>`).join('\n                  ')}
                </div>
              </div>
              ${
                relatedPosts.length
                  ? `<div class="sidebar-box">
                <h2 class="sidebar-title">Related Reading</h2>
                <div class="sidebar-list">
                  ${relatedPosts.map((p) => `<a href="/blog/${p.slug}">${escapeHtml(p.title)}</a>`).join('\n                  ')}
                </div>
              </div>`
                  : ''
              }
              <a href="/app" class="btn btn-primary">Start Upscaling</a>
            </aside>
          </div>
        </div>
      </section>`;

  return renderDocument({
    route: `/tutorials/${tut.slug}`,
    activeNav: 'tutorials',
    title: tut.seoTitle,
    description: tut.description,
    ogImage: tut.image,
    jsonLd,
    bodyHtml,
  });
}

function buildBlogIndex() {
  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'Blog', href: '/blog' }])}
          <span class="eyebrow">Resources</span>
          <h1 class="page-title">Blog &amp; Guides</h1>
          <p class="page-subtitle">Practical articles on AI video upscaling, model architectures, WebGPU performance, and local-first media processing.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="grid-2">
            ${BLOG_POSTS.map(
              (post) => `<a href="/blog/${post.slug}" class="card card-link">
              <img src="${escapeHtml(post.image)}" alt="${escapeHtml(post.imageAlt)}" class="card-thumb" width="640" height="360" loading="lazy" />
              <span class="eyebrow" style="margin-bottom: 4px;">${escapeHtml(post.category)} · ${escapeHtml(post.date)}</span>
              <h2 class="card-title">${escapeHtml(post.title)}</h2>
              <p class="card-desc">${escapeHtml(post.description)}</p>
              <div class="card-meta-row">
                <span>${escapeHtml(post.readTime)}</span>
                <span style="margin-left: auto; color: var(--accent-hover);">Read article →</span>
              </div>
            </a>`
            ).join('\n            ')}
          </div>
        </div>
      </section>

      ${renderCtaBand()}`;

  return renderDocument({
    route: '/blog',
    activeNav: 'blog',
    title: 'Blog – AI Video Upscaling Articles & Guides | VideoUpscaler',
    description: 'Learn how AI video upscaling works, compare 2× vs 4× scaling, explore SPAN vs Compact architectures, and upscale videos locally with WebGPU.',
    jsonLd: breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'Blog', href: '/blog' }]),
    bodyHtml,
  });
}

function buildBlogPost(post) {
  const relatedPosts = (post.related || [])
    .map((slug) => BLOG_POSTS.find((p) => p.slug === slug))
    .filter(Boolean);

  const jsonLd = [
    breadcrumbLd([
      { name: 'Home', href: '/' },
      { name: 'Blog', href: '/blog' },
      { name: post.title, href: `/blog/${post.slug}` },
    ]),
    {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: post.title,
      description: post.description,
      image: absoluteUrl(post.image),
      datePublished: post.date,
      dateModified: post.date,
      author: { '@type': 'Person', name: SITE_CONFIG.creatorName },
      publisher: { '@type': 'Organization', name: SITE_CONFIG.siteName, url: absoluteUrl('/') },
      mainEntityOfPage: absoluteUrl(`/blog/${post.slug}`),
    },
  ];

  const sectionsHtml = post.sections
    .map((sec) => {
      const pHtml = (sec.paragraphs || []).map((p) => `<p>${escapeHtml(p)}</p>`).join('\n              ');
      let tableHtml = '';
      if (sec.table) {
        tableHtml = `<table>
                <thead><tr>${sec.table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
                <tbody>${sec.table.rows
                  .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
                  .join('')}</tbody>
              </table>`;
      }
      return `<h2>${escapeHtml(sec.heading)}</h2>
              ${pHtml}
              ${tableHtml}`;
    })
    .join('\n              ');

  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([
            { name: 'Home', href: '/' },
            { name: 'Blog', href: '/blog' },
            { name: post.title, href: `/blog/${post.slug}` },
          ])}
          <span class="eyebrow">${escapeHtml(post.category)} · Updated ${escapeHtml(post.date)} · ${escapeHtml(post.readTime)}</span>
          <h1 class="page-title">${escapeHtml(post.title)}</h1>
          <p class="page-subtitle">${escapeHtml(post.description)}</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="article-layout">
            <article class="prose">
              <figure class="prose-figure" style="margin-top: 0;">
                <img src="${escapeHtml(post.image)}" alt="${escapeHtml(post.imageAlt)}" width="1280" height="720" />
                <figcaption>${escapeHtml(post.imageAlt)}</figcaption>
              </figure>
              ${sectionsHtml}
              ${
                post.links?.length
                  ? `<div class="prose-callout">
                <strong>Next steps:</strong> ${post.links
                  .map((l) => `<a href="${l.href}">${escapeHtml(l.label)}</a>`)
                  .join(' · ')}
              </div>`
                  : ''
              }
            </article>

            <aside class="article-sidebar">
              <div class="sidebar-box">
                <h2 class="sidebar-title">Related Articles</h2>
                <div class="sidebar-list">
                  ${relatedPosts.map((r) => `<a href="/blog/${r.slug}">${escapeHtml(r.title)}</a>`).join('\n                  ')}
                </div>
              </div>
              <a href="/app" class="btn btn-primary">Start Upscaling</a>
              <a href="/models" class="btn btn-secondary">Browse Models</a>
            </aside>
          </div>
        </div>
      </section>`;

  return renderDocument({
    route: `/blog/${post.slug}`,
    activeNav: 'blog',
    title: post.seoTitle,
    description: post.description,
    ogImage: post.image,
    jsonLd,
    bodyHtml,
  });
}

function buildAboutPage() {
  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'About', href: '/about' }])}
          <span class="eyebrow">Independent Software</span>
          <h1 class="page-title">About VideoUpscaler</h1>
          <p class="page-subtitle">A local-first, open-source browser application for AI video upscaling powered by WebGPU and WebCodecs.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="grid-2">
            <div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">What It Is</span>
              <h2 class="card-title">Browser-based AI video enhancement</h2>
              <p class="card-desc">VideoUpscaler brings verified 2× and 4× super-resolution models directly into modern desktop browsers using ONNX Runtime Web, WebGPU, and Mediabunny.</p>
            </div>
            <div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">Why It Was Built</span>
              <h2 class="card-title">Simple access without heavy setup</h2>
              <p class="card-desc">Many AI enhancers require large desktop installs or uploading footage to paid cloud queues. VideoUpscaler lets you upscale clips directly in a browser tab with no registration.</p>
            </div>
            <div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">Local-First Approach</span>
              <h2 class="card-title">Your files stay on your machine</h2>
              <p class="card-desc">Video decoding, inference, and encoding execute locally on your GPU. Only the read-only ONNX model weights you choose are fetched and cached in IndexedDB.</p>
            </div>
            <div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">Open Source</span>
              <h2 class="card-title">Licensed under ${escapeHtml(SITE_CONFIG.licenseName)}</h2>
              <p class="card-desc">Source code is available on GitHub under the <a href="${escapeHtml(SITE_CONFIG.licenseUrl)}" target="_blank" rel="noopener noreferrer" class="text-link">GNU AGPL-3.0 license</a>. This web project builds upon the upstream <a href="${escapeHtml(SITE_CONFIG.upstreamProject.url)}" target="_blank" rel="noopener noreferrer" class="text-link">${escapeHtml(SITE_CONFIG.upstreamProject.name)}</a> repository by ${escapeHtml(SITE_CONFIG.upstreamProject.author)}.</p>
            </div>
          </div>

          <div class="cta-box" style="margin-top: 40px;">
            <div>
              <span class="eyebrow" style="margin-bottom: 6px;">Creator</span>
              <h2 class="cta-title">Made by ${escapeHtml(SITE_CONFIG.creatorName)}</h2>
              <p class="cta-sub">Independent software project built and maintained in the open. Contributions, bug reports, and model compatibility feedback are welcome on GitHub.</p>
            </div>
            <div class="hero-actions">
              <a href="${escapeHtml(SITE_CONFIG.githubUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">View GitHub</a>
              <a href="${escapeHtml(SITE_CONFIG.donations.kofiUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">Support the Project on Ko-fi</a>
            </div>
          </div>
        </div>
      </section>`;

  return renderDocument({
    route: '/about',
    activeNav: 'about',
    title: 'About – VideoUpscaler (Made by Silen)',
    description: 'Learn about VideoUpscaler, an independent open-source AI video upscaling project built by Silen under AGPL-3.0 with a local-first WebGPU architecture.',
    jsonLd: [
      breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'About', href: '/about' }]),
      {
        '@context': 'https://schema.org',
        '@type': 'Person',
        name: SITE_CONFIG.creatorName,
        url: SITE_CONFIG.githubUrl,
      },
    ],
    bodyHtml,
  });
}

function buildContactPage() {
  const emailCard = SITE_CONFIG.contactEmail
    ? `<div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">Email</span>
              <h2 class="card-title">Direct Contact</h2>
              <p class="card-desc">Reach out directly via email for project inquiries.</p>
              <div class="card-meta-row">
                <a href="mailto:${escapeHtml(SITE_CONFIG.contactEmail)}" class="text-link">${escapeHtml(SITE_CONFIG.contactEmail)} →</a>
              </div>
            </div>`
    : `<div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">Direct Contact</span>
              <h2 class="card-title">GitHub First Support</h2>
              <p class="card-desc">No public contact email is configured yet. Use GitHub Issues for bug reports, feature suggestions, or questions so everything stays tracked publicly.</p>
              <div class="card-meta-row">
                <span class="tag">Email not configured</span>
              </div>
            </div>`;

  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'Contact', href: '/contact' }])}
          <span class="eyebrow">Support &amp; Feedback</span>
          <h1 class="page-title">Contact</h1>
          <p class="page-subtitle">Report bugs, browse source code, or follow development directly through GitHub.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          <div class="grid-3">
            <div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">Bug Reports</span>
              <h2 class="card-title">Report a Bug</h2>
              <p class="card-desc">Include your browser version, GPU model, selected AI model, video codec/resolution, and any diagnostic log text from the app.</p>
              <div class="card-meta-row">
                <a href="${escapeHtml(SITE_CONFIG.issuesUrl)}" target="_blank" rel="noopener noreferrer" class="text-link">Open GitHub Issues →</a>
              </div>
            </div>
            <div class="card">
              <span class="eyebrow" style="margin-bottom: 4px;">Repository</span>
              <h2 class="card-title">GitHub Project</h2>
              <p class="card-desc">Inspect the source code, review model license documentation, or submit improvements via pull request.</p>
              <div class="card-meta-row">
                <a href="${escapeHtml(SITE_CONFIG.githubUrl)}" target="_blank" rel="noopener noreferrer" class="text-link">Visit Repository →</a>
              </div>
            </div>
            ${emailCard}
          </div>
          ${
            SITE_CONFIG.socials.length
              ? `<div class="notice-box" style="margin-top: 28px;">
            <h3>Creator Links</h3>
            <p>${SITE_CONFIG.socials
              .map(
                (s) =>
                  `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" class="text-link">${escapeHtml(s.label)}</a>`
              )
              .join(' · ')}</p>
          </div>`
              : ''
          }
        </div>
      </section>`;

  return renderDocument({
    route: '/contact',
    activeNav: 'contact',
    title: 'Contact & Bug Reports – VideoUpscaler',
    description: 'Contact VideoUpscaler, access the GitHub repository, and submit bug reports with WebGPU diagnostics.',
    jsonLd: breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'Contact', href: '/contact' }]),
    bodyHtml,
  });
}

function buildDonatePage() {
  const hasKofi = Boolean(SITE_CONFIG.donations?.kofiUrl);
  const otherDonations = SITE_CONFIG.donations?.other || [];

  const kofiBlock = hasKofi
    ? `<div class="cta-box">
            <div>
              <span class="eyebrow" style="margin-bottom: 6px;">Ko-fi</span>
              <h2 class="cta-title">Buy a Coffee via Ko-fi</h2>
              <p class="cta-sub">Every contribution helps cover model hosting, storage, and ongoing development of VideoUpscaler.</p>
            </div>
            <a href="${escapeHtml(SITE_CONFIG.donations.kofiUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-lg">Support on Ko-fi</a>
          </div>`
    : `<div class="notice-box">
            <h3>Donation Link Pending Configuration</h3>
            <p>No owner-verified Ko-fi link has been configured for this project yet (<code>SITE_CONFIG.donations.kofiUrl</code> in <code>web/src/site-config.js</code>). Once added by ${escapeHtml(SITE_CONFIG.creatorName)}, the live Ko-fi button will appear here automatically. You can also support development by starring or contributing on <a href="${escapeHtml(SITE_CONFIG.githubUrl)}" target="_blank" rel="noopener noreferrer" class="text-link">GitHub</a>.</p>
          </div>`;

  const otherHtml = otherDonations.length
    ? `<div class="grid-2" style="margin-top: 24px;">
        ${otherDonations
          .map(
            (d) => `<div class="card">
          <h3 class="card-title">${escapeHtml(d.label)}</h3>
          <p class="card-desc">${escapeHtml(d.description || '')}</p>
          <div class="card-meta-row">
            <a href="${escapeHtml(d.url)}" target="_blank" rel="noopener noreferrer" class="text-link">Open ${escapeHtml(d.label)} →</a>
          </div>
        </div>`
          )
          .join('\n        ')}
      </div>`
    : '';

  const bodyHtml = `
      <section class="page-hero">
        <div class="container">
          ${renderBreadcrumb([{ name: 'Home', href: '/' }, { name: 'Donate', href: '/donate' }])}
          <span class="eyebrow">Community Support</span>
          <h1 class="page-title">Support Independent Development</h1>
          <p class="page-subtitle">VideoUpscaler is built independently. Your support helps maintain the project, improve performance and add new features.</p>
        </div>
      </section>

      <section class="section">
        <div class="container">
          ${kofiBlock}
          ${otherHtml}
          <div class="grid-3" style="margin-top: 32px;">
            <div class="card">
              <h3 class="card-title">Model Hosting &amp; Bandwidth</h3>
              <p class="card-desc">Helps keep verified FP16 ONNX model weights fast and accessible for browser downloads.</p>
            </div>
            <div class="card">
              <h3 class="card-title">Performance Tuning</h3>
              <p class="card-desc">Supports ongoing WebGPU pipeline work, compatibility testing, and WebCodecs export reliability.</p>
            </div>
            <div class="card">
              <h3 class="card-title">Free Without Accounts</h3>
              <p class="card-desc">Keeps core browser-based upscaling free to use with no mandatory sign-up or upload credits.</p>
            </div>
          </div>
        </div>
      </section>`;

  return renderDocument({
    route: '/donate',
    activeNav: 'donate',
    title: 'Support Independent Development – VideoUpscaler',
    description: 'Support independent development of VideoUpscaler to help maintain model hosting, improve WebGPU performance, and add new features.',
    jsonLd: breadcrumbLd([{ name: 'Home', href: '/' }, { name: 'Donate', href: '/donate' }]),
    bodyHtml,
  });
}

function build404Page() {
  const bodyHtml = `
      <section class="section">
        <div class="container" style="max-width: 680px; padding: 64px 0;">
          <span class="eyebrow">404</span>
          <h1 class="page-title">Page Not Found</h1>
          <p class="page-subtitle" style="margin-bottom: 28px;">The page you requested does not exist or may have moved.</p>
          <div class="hero-actions">
            <a href="/" class="btn btn-primary">Back to Home</a>
            <a href="/app" class="btn btn-secondary">Launch App</a>
            <a href="/models" class="btn btn-ghost">Browse Models</a>
          </div>
        </div>
      </section>`;

  return renderDocument({
    route: '/404',
    activeNav: '',
    title: 'Page Not Found – VideoUpscaler',
    description: 'The requested page could not be found on VideoUpscaler.',
    robots: 'noindex, follow',
    bodyHtml,
  });
}

function buildSitemapXml(routes) {
  const entries = routes
    .map(
      (r) => `  <url>
    <loc>${escapeHtml(absoluteUrl(r.route))}</loc>
    <lastmod>${r.lastmod || PUBLISHED_DATE}</lastmod>
    <priority>${r.priority || '0.7'}</priority>
  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>
`;
}

function buildRobotsTxt() {
  return `User-agent: *
Allow: /
Disallow: /test/

Sitemap: ${absoluteUrl('/sitemap.xml')}
`;
}

function buildManifest() {
  return JSON.stringify(
    {
      name: SITE_CONFIG.siteName,
      short_name: SITE_CONFIG.siteName,
      description: 'Free local browser-based AI video upscaling powered by WebGPU.',
      start_url: '/app',
      display: 'standalone',
      background_color: SITE_CONFIG.themeColor,
      theme_color: SITE_CONFIG.themeColor,
      icons: [
        { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    },
    null,
    2
  );
}

function buildHeadersFile() {
  return `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: SAMEORIGIN

/app
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: credentialless
  Cross-Origin-Resource-Policy: same-origin

/app/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: credentialless
  Cross-Origin-Resource-Policy: same-origin

/ort/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  Cache-Control: public, max-age=31536000, immutable

/models/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin

/fonts/*
  Cache-Control: public, max-age=31536000, immutable

/brand/*
  Cache-Control: public, max-age=86400

/images/*
  Cache-Control: public, max-age=86400
`;
}

export function generateAllPages() {
  const models = loadVerifiedModels();

  const pages = [
    { key: 'index', file: 'index.html', route: '/', priority: '1.0', html: buildHomepage(models) },
    { key: 'features', file: 'features/index.html', route: '/features', priority: '0.9', html: buildFeaturesPage(models) },
    { key: 'how-it-works', file: 'how-it-works/index.html', route: '/how-it-works', priority: '0.9', html: buildHowItWorksPage() },
    { key: 'models', file: 'models/index.html', route: '/models', priority: '0.9', html: buildModelsPage(models) },
    { key: 'tutorials', file: 'tutorials/index.html', route: '/tutorials', priority: '0.8', html: buildTutorialsIndex() },
    { key: 'about', file: 'about/index.html', route: '/about', priority: '0.6', html: buildAboutPage() },
    { key: 'contact', file: 'contact/index.html', route: '/contact', priority: '0.5', html: buildContactPage() },
    { key: 'donate', file: 'donate/index.html', route: '/donate', priority: '0.6', html: buildDonatePage() },
    { key: 'blog', file: 'blog/index.html', route: '/blog', priority: '0.8', html: buildBlogIndex() },
  ];

  for (const tut of TUTORIALS) {
    pages.push({
      key: `tutorial-${tut.slug}`,
      file: `tutorials/${tut.slug}/index.html`,
      route: `/tutorials/${tut.slug}`,
      priority: '0.7',
      html: buildTutorialDetail(tut),
    });
  }

  for (const post of BLOG_POSTS) {
    pages.push({
      key: `blog-${post.slug}`,
      file: `blog/${post.slug}/index.html`,
      route: `/blog/${post.slug}`,
      priority: '0.7',
      lastmod: post.date,
      html: buildBlogPost(post),
    });
  }

  for (const p of pages) {
    writeFileEnsureDir(path.join(WEB_ROOT, p.file), p.html);
  }

  // Non-indexed 404 fallback page
  writeFileEnsureDir(path.join(WEB_ROOT, '404.html'), build404Page());

  // Sitemap includes all indexable pages + /app
  const sitemapEntries = [
    ...pages.map((p) => ({ route: p.route, lastmod: p.lastmod || PUBLISHED_DATE, priority: p.priority })),
    { route: '/app', lastmod: PUBLISHED_DATE, priority: '0.9' },
  ];
  writeFileEnsureDir(path.join(PUBLIC_DIR, 'sitemap.xml'), buildSitemapXml(sitemapEntries));
  writeFileEnsureDir(path.join(PUBLIC_DIR, 'robots.txt'), buildRobotsTxt());
  writeFileEnsureDir(path.join(PUBLIC_DIR, 'manifest.webmanifest'), buildManifest());
  writeFileEnsureDir(path.join(PUBLIC_DIR, '_headers'), buildHeadersFile());

  // Build Rollup input map (including /app/index.html and /404.html)
  const inputs = {
    app: 'app/index.html',
    '404': '404.html',
  };
  for (const p of pages) {
    inputs[p.key] = p.file;
  }

  writeFileEnsureDir(path.join(__dirname, 'routes-manifest.json'), JSON.stringify(inputs, null, 2));

  return { pageCount: pages.length + 2, sitemapCount: sitemapEntries.length, modelCount: models.length, inputs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = generateAllPages();
  console.log(`Generated ${result.pageCount} HTML pages, ${result.sitemapCount} sitemap URLs, ${result.modelCount} verified models.`);
}
