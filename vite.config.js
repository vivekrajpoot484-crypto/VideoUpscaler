import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(__dirname, 'models');
const ORT_DIST_DIR = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');

const MIME_TYPES = {
  '.onnx': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

function createStaticDirMiddleware(urlPrefix, baseDir) {
  return (req, res, next) => {
    const rawUrl = (req.url || '').split('?')[0];
    if (!rawUrl.startsWith(urlPrefix)) {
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

function rveStaticAssetsPlugin() {
  const modelsMiddleware = createStaticDirMiddleware('/models/', MODELS_DIR);
  const ortMiddleware = createStaticDirMiddleware('/ort/', ORT_DIST_DIR);
  const ortWasmUrlPattern = /new URL\("ort-wasm-simd-threaded\.asyncify\.wasm",\s*import\.meta\.url\)\.href/g;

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
        code: code.replace(ortWasmUrlPattern, '"/ort/ort-wasm-simd-threaded.asyncify.wasm"'),
        map: null,
      };
    },
    configureServer(server) {
      server.middlewares.use(modelsMiddleware);
      server.middlewares.use(ortMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(modelsMiddleware);
      server.middlewares.use(ortMiddleware);
    },
    writeBundle(options) {
      const outDir = options.dir || path.resolve(__dirname, 'dist');

      // Copy existing models read-only into dist/models so static builds work too.
      const distModelsDir = path.resolve(outDir, 'models');
      if (fs.existsSync(MODELS_DIR)) {
        fs.cpSync(MODELS_DIR, distModelsDir, { recursive: true, force: true });
      }

      // Copy ORT WebGPU JSEP runtime artifacts into dist/ort.
      const distOrtDir = path.resolve(outDir, 'ort');
      fs.mkdirSync(distOrtDir, { recursive: true });
      const ortFiles = [
        'ort-wasm-simd-threaded.asyncify.mjs',
        'ort-wasm-simd-threaded.asyncify.wasm',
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
  publicDir: false,
  optimizeDeps: {
    exclude: ['onnxruntime-web', 'onnxruntime-web/webgpu'],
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
