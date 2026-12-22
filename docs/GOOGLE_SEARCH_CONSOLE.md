# Google Search Console Setup — VideoUpscaler

Production canonical URL: `https://v2-main.videoupscaler.pages.dev/`

> Note: Deploying the site does **not** mean it is automatically indexed by Google. Complete the steps below once the redesign is live.

## 1. Verify Property Ownership

1. Open [Google Search Console](https://search.google.com/search-console/).
2. Choose **URL prefix** and enter: `https://v2-main.videoupscaler.pages.dev/`
3. Verify ownership using **HTML tag** (add the `<meta name="google-site-verification" ...>` tag to `renderDocument()` in `web/scripts/build-pages.mjs` and rebuild/deploy) or **HTML file upload** (save Google's verification file in `web/public/` and rebuild/deploy).

## 2. Submit Sitemap

1. In Search Console, go to **Indexing → Sitemaps**.
2. Enter: `sitemap.xml`
3. Submit so Google discovers `https://v2-main.videoupscaler.pages.dev/sitemap.xml`.

## 3. Request Initial Indexing

Use **URL Inspection** on key pages after deployment:
- `/`
- `/features`
- `/models`
- `/how-it-works`
- `/tutorials`
- `/blog`
- `/app`

## 4. Migrating to a Custom Domain Later

Update `siteUrl` in `web/src/site-config.js` and run `npx vite build`. Canonical tags, Open Graph URLs, JSON-LD, `sitemap.xml`, and `robots.txt` all regenerate from that single configuration value.
