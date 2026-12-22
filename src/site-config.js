/**
 * Central site configuration for VideoUpscaler.
 * Update `siteUrl` here when migrating to a custom domain so all canonical URLs,
 * Open Graph tags, JSON-LD structured data, sitemap.xml, and robots.txt update together.
 */
export const SITE_CONFIG = {
  siteName: 'VideoUpscaler',
  tagline: 'Free AI Video Upscaling in Your Browser',
  siteUrl: 'https://v2-main.videoupscaler.pages.dev',
  githubUrl: 'https://github.com/vivekrajpoot484-crypto/VideoUpscaler',
  issuesUrl: 'https://github.com/vivekrajpoot484-crypto/VideoUpscaler/issues',
  modelLicensesUrl: 'https://github.com/vivekrajpoot484-crypto/VideoUpscaler/blob/main/docs/MODEL_LICENSES.md',
  licenseName: 'AGPL-3.0',
  licenseUrl: 'https://github.com/vivekrajpoot484-crypto/VideoUpscaler/blob/main/LICENSE',
  creatorName: 'Silen',
  creatorRole: 'Independent Developer',
  upstreamProject: {
    name: 'REAL-Video-Enhancer',
    author: 'TNTwise',
    url: 'https://github.com/TNTwise/REAL-Video-Enhancer',
  },
  contactEmail: 'vivekrajpoot484@gmail.com',
  // Set verified social profiles as { label, url } when provided by the owner.
  socials: [],
  // Verified owner donation links.
  donations: {
    kofiUrl: 'https://ko-fi.com/meuto',
    other: [],
  },
  defaultOgImage: '/brand/og-image.png',
  twitterCard: 'summary_large_image',
  themeColor: '#080808',
  accentColor: '#E53935',
  publishedDate: '2026-12-22',
};

export function absoluteUrl(routePath = '/') {
  const base = SITE_CONFIG.siteUrl.replace(/\/+$/, '');
  const cleanPath = routePath === '/' ? '/' : `/${routePath.replace(/^\/+|\/+$/g, '')}`;
  return `${base}${cleanPath}`;
}
