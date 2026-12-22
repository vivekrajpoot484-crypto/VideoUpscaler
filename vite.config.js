import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { generateAllPages } from './scripts/build-pages.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(__dirname, 'models');
const ORT_DIST_DIR = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');

// Regenerate static SEO pages, sitemap.xml, robots.txt, manifest, and _headers
// so running `npx vite build` directly always outputs the complete website.
const { inputs: generatedInputs } = generateAllPages();
const rollupInput = Object.fromEntries(
  Object.entries(generatedInputs).map(([k, rel]) => [k, path.resolve(__dirname, rel)])
);

const MIME_TYPES = {
  '.onnx': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function createStaticDirMiddleware(urlPrefix, baseDir) {
  return (req, res, next) => {
    const rawUrl = (req.url || '').split('?')[0];
    if (!rawUrl.startsWith(urlPrefix)) {
      return next();
    }

    // Handle explicit import requests (?import): serve static files directly
    // with the correct JS MIME type instead of raw JSON/HTML. JSON files are
    // wrapped as ES modules so browser dynamic imports work.
    if (req.url.includes('?import')) {
      const relPath = decodeURIComponent(rawUrl.slice(urlPrefix.length));
      const resolved = path.resolve(baseDir, relPath);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        if (ext === '.json') {
          const json = JSON.parse(fs.readFileSync(resolved, 'utf8'));
          res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
          res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
          res.end(`export default ${JSON.stringify(json)};`);
          return;
        }
        // Serve JS/WASM/etc directly as JavaScript so dynamic imports work.
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        fs.createReadStream(resolved).pipe(res);
        return;
      }
      // Fall through to Vite for virtual/unknown modules.
      return next();
    }

    const relPath = decodeURIComponent(rawUrl.slice(urlPrefix.length));
    const resolved = path.resolve(baseDir, relPath);
    if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    fs.createReadStream(resolved).pipe(res);
  };
}

function createCleanRouteMiddleware(rootDir) {
  return (req, res, next) => {
    const raw = req.url || '/';
    const [pathname, query] = raw.split('?');
    if (
      pathname === '/' ||
      pathname.endsWith('/') ||
      path.extname(pathname) ||
      pathname.startsWith('/@') ||
      pathname.startsWith('/src/') ||
      pathname.startsWith('/node_modules/') ||
      pathname.startsWith('/models/') ||
      pathname.startsWith('/ort/')
    ) {
      return next();
    }
    const candidate = path.join(rootDir, pathname.replace(/^\/+/, ''), 'index.html');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      req.url = `${pathname}/index.html${query ? `?${query}` : ''}`;
    }
    return next();
  };
}

function rveStaticAssetsPlugin() {
  const modelsMiddleware = createStaticDirMiddleware('/models/', MODELS_DIR);
  const ortMiddleware = createStaticDirMiddleware('/ort/', ORT_DIST_DIR);
  const ortWasmUrlPattern = /new URL\("ort-wasm-simd-threaded\.asyncify\.wasm",\s*import\.meta\.url\)\.href/g;
  const ortR2Base = (process.env.VITE_ORT_BASE_URL || '').replace(/\/+$/, '');
  const ortWasmReplacement = ortR2Base ? `"${ortR2Base}/ort/ort-wasm-simd-threaded.asyncify.wasm"` : '"/ort/ort-wasm-simd-threaded.asyncify.wasm"';

  return {
    name: 'rve-static-assets',
    // Prevent Vite from emitting a duplicate 28.7 MiB hashed copy of the ORT WASM file
    // into dist/assets/ when engine.js explicitly serves the canonical copy from /ort/.
    transform(code, id) {
      if (!id.replace(/\\/g, '/').includes('onnxruntime-web/dist/ort.webgpu.bundle.min.mjs')) {
        return null;
      }
      if (!ortWasmUrlPattern.test(code)) {
        return null;
      }
      ortWasmUrlPattern.lastIndex = 0;
      return {
        code: code.replace(ortWasmUrlPattern, ortWasmReplacement),
        map: null,
      };
    },
    configureServer(server) {
      server.middlewares.use(modelsMiddleware);
      server.middlewares.use(ortMiddleware);
      server.middlewares.use(createCleanRouteMiddleware(__dirname));
    },
    configurePreviewServer(server) {
      server.middlewares.use(modelsMiddleware);
      server.middlewares.use(ortMiddleware);
      server.middlewares.use(createCleanRouteMiddleware(path.resolve(__dirname, 'dist')));
    },
    writeBundle(options) {
      const outDir = options.dir || path.resolve(__dirname, 'dist');

      // Production build keeps large optional models separate from the main app bundle
      // (ready for Cloudflare Pages + external static host / Cloudflare R2).
      // Set VITE_COPY_ALL_MODELS=1 to copy every model directory into dist/models.
      const distModelsDir = path.resolve(outDir, 'models');
      const copyAll = process.env.VITE_COPY_ALL_MODELS === '1';
      if (fs.existsSync(MODELS_DIR)) {
        if (copyAll) {
          fs.cpSync(MODELS_DIR, distModelsDir, { recursive: true, force: true });
        } else {
          const distUpscale = path.join(distModelsDir, 'upscale');
          fs.mkdirSync(distUpscale, { recursive: true });
          const baselineSrc = path.join(MODELS_DIR, 'upscale', '2x_ModernSpanimationV2.onnx');
          if (fs.existsSync(baselineSrc)) {
            fs.copyFileSync(baselineSrc, path.join(distUpscale, '2x_ModernSpanimationV2.onnx'));
          }
          const registrySrc = path.join(MODELS_DIR, 'upscale', 'registry.json');
          if (fs.existsSync(registrySrc)) {
            fs.copyFileSync(registrySrc, path.join(distUpscale, 'registry.json'));
          }
          const rifeSrc = path.join(MODELS_DIR, 'rife');
          if (fs.existsSync(rifeSrc)) {
            fs.cpSync(rifeSrc, path.join(distModelsDir, 'rife'), { recursive: true, force: true });
          }
        }
      }

      // Copy ORT WebGPU JSEP runtime artifacts into dist/ort.
      const distOrtDir = path.resolve(outDir, 'ort');
      fs.mkdirSync(distOrtDir, { recursive: true });
      const ortFiles = [
        'ort-wasm-simd-threaded.asyncify.mjs',
        ...(ortR2Base ? [] : ['ort-wasm-simd-threaded.asyncify.wasm']),
      ];
      for (const file of ortFiles) {
        const src = path.join(ORT_DIST_DIR, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(distOrtDir, file));
        }
      }
    },
  };
}

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export default defineConfig({
  publicDir: 'public',
  appType: 'mpa',
  optimizeDeps: {
    exclude: ['onnxruntime-web', 'onnxruntime-web/webgpu'],
  },
  build: {
    rollupOptions: {
      input: rollupInput,
    },
  },
  server: {
    port: 5173,
    headers: isolationHeaders,
  },
  preview: {
    port: 4173,
    headers: isolationHeaders,
  },
  plugins: [rveStaticAssetsPlugin()],
});
