import * as ort from 'onnxruntime-web/webgpu';

export const DEFAULT_MODEL_URL = '/models/rife/rife-v4.9-ensemble.onnx';
export const DEFAULT_FALLBACK_DOWNLOAD_URL =
  'https://huggingface.co/yuvraj108c/rife-onnx/resolve/main/rife49_ensemble_True_scale_1_sim.onnx?download=true';
export const DEFAULT_EXPECTED_SHA256 =
  '76e4cef9ab42fa7dd4e8f6e4aba47462051e3faa969e4bca6479784fbab0ac6f';

export const EXPECTED_INPUT_NAMES = ['img0', 'img1', 'timestep'];
export const EXPECTED_OUTPUT_NAME = 'output';

export const RIFE_ERROR_CODE = {
  WEBGPU_UNAVAILABLE: 'WEBGPU_UNAVAILABLE',
  MODEL_DOWNLOAD_REQUIRED: 'MODEL_DOWNLOAD_REQUIRED',
  HASH_MISMATCH: 'HASH_MISMATCH',
  GRAPH_INCOMPATIBLE: 'GRAPH_INCOMPATIBLE',
  DEVICE_LOST: 'DEVICE_LOST',
  LOAD_FAILED: 'LOAD_FAILED',
  RUN_FAILED: 'RUN_FAILED',
  INVALID_INPUT: 'INVALID_INPUT',
};

export class RifeEngineError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'RifeEngineError';
    this.code = code;
  }
}

// Reuse existing ONNX Runtime configuration when already set by engine.js;
// only populate defaults if this module is initialized standalone (e.g. unit tests).
const ortBaseUrl = (import.meta.env?.VITE_ORT_BASE_URL || '').replace(/\/+$/, '');
if (!ort.env.wasm.wasmPaths) {
  ort.env.wasm.wasmPaths = ortBaseUrl ? `${ortBaseUrl}/ort/` : '/ort/';
}
if (!ort.env.wasm.numThreads || ort.env.wasm.numThreads < 1) {
  ort.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1;
}

const DEFAULT_SESSION_CONFIG = {
  powerPreference: 'high-performance',
  validationMode: 'basic',
  preferredLayout: 'NCHW',
  outputLocation: 'cpu',
};

const MAX_REUSABLE_INPUT_ELEMS = 3 * 2048 * 2048;

const CACHE_DB_NAME = 'RVE';
const CACHE_STORE_NAME = 'rifeModels';
const CACHE_DB_VERSION = 1;
let idbDbPromise = null;

function openModelCache() {
  if (idbDbPromise) return idbDbPromise;
  idbDbPromise = (async () => {
    if (typeof indexedDB === 'undefined') return null;
    try {
      return await new Promise((resolve, reject) => {
        const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
        req.onupgradeneeded = () => {
          req.result.createObjectStore(CACHE_STORE_NAME, { keyPath: 'url' });
        };
      });
    } catch {
      idbDbPromise = null;
      return null;
    }
  })();
  return idbDbPromise;
}

async function cacheModelGet(url) {
  try {
    const db = await openModelCache();
    if (!db) return null;
    return await new Promise((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
      const req = tx.objectStore(CACHE_STORE_NAME).get(url);
      req.onsuccess = () => resolve(req.result?.bytes || null);
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function cacheModelPut({ url, sha256, bytes }) {
  try {
    const db = await openModelCache();
    if (!db) return;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const req = tx.objectStore(CACHE_STORE_NAME).put({
        url,
        sha256,
        size: bytes.byteLength,
        savedAt: Date.now(),
        bytes,
      });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Cache is a best-effort optimization; never fail a load because of it.
  }
}

async function cacheModelDelete(url) {
  try {
    const db = await openModelCache();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const req = tx.objectStore(CACHE_STORE_NAME).delete(url);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch {}
}

async function readSha256(buffer) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function createAbortError(message = 'RIFE inference aborted.') {
  return new DOMException(message, 'AbortError');
}

function makeAbortRace(signal) {
  if (!signal) {
    return { promise: null, cleanup: () => {} };
  }
  let onAbort = null;
  const promise = new Promise((_, reject) => {
    if (signal.aborted) {
      reject(createAbortError());
      return;
    }
    onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return {
    promise,
    cleanup: () => {
      if (onAbort) {
        signal.removeEventListener('abort', onAbort);
        onAbort = null;
      }
    },
  };
}

function fillFloat32NchwPlanar(buffer, rgba, width, height) {
  const spatialSize = width * height;
  const inv255 = 1.0 / 255.0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const px = row + x;
      const src = px * 4;
      buffer[px] = rgba[src] * inv255;
      buffer[spatialSize + px] = rgba[src + 1] * inv255;
      buffer[2 * spatialSize + px] = rgba[src + 2] * inv255;
    }
  }
}

function convertFloat32OutputToRgba(outputData, width, height) {
  const spatialSize = width * height;
  const total = 3 * spatialSize;
  const rgba = new Uint8ClampedArray(spatialSize * 4);
  let minVal = Infinity;
  let maxVal = -Infinity;
  let nanCount = 0;
  let infCount = 0;

  for (let i = 0; i < total; i += 1) {
    const v = outputData[i];
    if (Number.isNaN(v)) {
      nanCount += 1;
    } else if (!Number.isFinite(v)) {
      infCount += 1;
    } else {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const px = row + x;
      const rRaw = outputData[px];
      const gRaw = outputData[spatialSize + px];
      const bRaw = outputData[2 * spatialSize + px];

      const r = Number.isFinite(rRaw) ? Math.min(1, Math.max(0, rRaw)) : 0;
      const g = Number.isFinite(gRaw) ? Math.min(1, Math.max(0, gRaw)) : 0;
      const b = Number.isFinite(bRaw) ? Math.min(1, Math.max(0, bRaw)) : 0;

      const dst = px * 4;
      rgba[dst] = Math.round(r * 255);
      rgba[dst + 1] = Math.round(g * 255);
      rgba[dst + 2] = Math.round(b * 255);
      rgba[dst + 3] = 255;
    }
  }

  return {
    rgba,
    width,
    height,
    minVal: minVal === Infinity ? 0 : minVal,
    maxVal: maxVal === -Infinity ? 0 : maxVal,
    nanCount,
    infCount,
  };
}

function disposeResultTensors(results) {
  if (!results || typeof results !== 'object') return;
  for (const key of Object.keys(results)) {
    try {
      results[key]?.dispose?.();
    } catch {}
  }
}

async function readResponseBytesWithProgress(response, onProgress, signal) {
  const totalHeader = Number(response.headers?.get?.('content-length') || 0);
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null;

  if (!response.body || typeof response.body.getReader !== 'function' || !onProgress) {
    const buf = await response.arrayBuffer();
    if (signal?.aborted) throw createAbortError('RIFE model download aborted.');
    if (onProgress) onProgress({ loaded: buf.byteLength, total: total ?? buf.byteLength });
    return buf;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw createAbortError('RIFE model download aborted.');
      }
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress({ loaded, total });
    }
  } finally {
    reader.releaseLock?.();
  }

  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/**
 * RIFE v4.9 frame-interpolation engine.
 *
 * Creates a single dedicated ONNX Runtime Web InferenceSession bound strictly
 * to the WebGPU execution provider (no CPU / WASM fallback) with graph capture
 * disabled. Reuses the existing onnxruntime-web module singleton and accepts
 * an externally created GPUDevice so no second GPU adapter is initialized when
 * one already exists.
 */
export function createRifeEngine({
  onLog = () => {},
  modelUrl = DEFAULT_MODEL_URL,
  expectedSha256 = DEFAULT_EXPECTED_SHA256,
  fallbackDownloadUrl = DEFAULT_FALLBACK_DOWNLOAD_URL,
  sessionConfig = { ...DEFAULT_SESSION_CONFIG },
  externalGpuDevice = null,
  externalAdapterInfo = null,
  powerPreference = null,
} = {}) {
  const listeners = new Set();
  let loadPromise = null;
  let firstSessionCreated = false;
  let gpuDevice = externalGpuDevice || null;
  let attachedLostDevice = null;
  let rejectDeviceLost = null;
  let deviceLostPromise = null;
  let activeRunPromise = null;

  // Reusable FLOAT32 NCHW input buffers (safe because run() serializes via inferenceChain).
  let reusableInputBuf0 = null;
  let reusableInputBuf1 = null;

  const state = {
    modelUrl,
    expectedSha256: expectedSha256 ? String(expectedSha256).toLowerCase() : null,
    fallbackDownloadUrl,
    executionProvider: 'webgpu',
    graphCaptureEnabled: false,
    modelBuffer: null,
    modelBytes: 0,
    modelLoadMs: null,
    sha256Verified: false,
    verifiedSha256: null,
    loadedFromCache: false,
    downloadRequired: false,
    session: null,
    sessionLoading: false,
    sessionInitMs: null,
    sessionConfig: { ...DEFAULT_SESSION_CONFIG, ...sessionConfig },
    inputName0: 'img0',
    inputName1: 'img1',
    timestepName: 'timestep',
    outputName: EXPECTED_OUTPUT_NAME,
    inputNames: [],
    outputNames: [],
    runCount: 0,
    lastInferMs: null,
    webgpuSupported: false,
    adapterInfoText: externalAdapterInfo || 'Unavailable',
    hasShaderF16: false,
    deviceLost: false,
    deviceLostInfo: null,
    loadError: null,
    probeError: null,
    inferenceChain: Promise.resolve(),
  };

  function emit() {
    const snap = getState();
    for (const fn of listeners) fn(snap);
  }

  function getState() {
    return { ...state };
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getGpuDevice() {
    return gpuDevice;
  }

  function attachDeviceLostListener(device) {
    if (!device || !device.lost || attachedLostDevice === device) return;
    attachedLostDevice = device;
    deviceLostPromise = new Promise((_, reject) => {
      rejectDeviceLost = reject;
    });
    // Prevent unhandled rejection when no inference is actively racing deviceLostPromise.
    deviceLostPromise.catch(() => {});

    device.lost.then((info) => {
      const reason = info?.reason || 'unknown';
      const message = info?.message || '';
      state.deviceLost = true;
      state.deviceLostInfo = message ? `${reason} (${message})` : reason;
      const err = new RifeEngineError(
        `WebGPU device lost: ${state.deviceLostInfo}.`,
        RIFE_ERROR_CODE.DEVICE_LOST,
      );
      state.loadError = err;
      onLog(`WARNING — RIFE WebGPU device lost: ${state.deviceLostInfo}`);
      if (rejectDeviceLost) {
        rejectDeviceLost(err);
        rejectDeviceLost = null;
      }
      emit();
    });
  }

  if (gpuDevice) {
    attachDeviceLostListener(gpuDevice);
  }

  function acquireInputBuffers(length) {
    if (length <= MAX_REUSABLE_INPUT_ELEMS) {
      if (!reusableInputBuf0 || reusableInputBuf0.length !== length) {
        reusableInputBuf0 = new Float32Array(length);
        reusableInputBuf1 = new Float32Array(length);
      }
      return { buf0: reusableInputBuf0, buf1: reusableInputBuf1 };
    }
    return { buf0: new Float32Array(length), buf1: new Float32Array(length) };
  }

  function releaseBuffers() {
    reusableInputBuf0 = null;
    reusableInputBuf1 = null;
  }

  function readAdapterDiagnostics(adapter) {
    if (!adapter) return 'Unavailable';
    const info = adapter.info || {};
    const parts = [info.vendor, info.architecture, info.device, info.description].filter(Boolean);
    return parts.length > 0 ? parts.join(' / ') : 'Present (no metadata strings exposed)';
  }

  async function probeWebGPU({ powerPreference: pref } = {}) {
    state.probeError = null;

    // When sharing an externally initialized GPUDevice (e.g. from engine.js),
    // reuse it directly without initializing another GPU adapter.
    if (externalGpuDevice) {
      state.webgpuSupported = true;
      state.hasShaderF16 = Boolean(externalGpuDevice.features?.has?.('shader-f16'));
      if (externalAdapterInfo) {
        state.adapterInfoText = externalAdapterInfo;
      } else if (state.adapterInfoText === 'Unavailable') {
        state.adapterInfoText = 'Shared external GPUDevice';
      }
      attachDeviceLostListener(externalGpuDevice);
      onLog(
        `RIFE reusing external GPUDevice (${state.adapterInfoText}) | shader-f16: ${state.hasShaderF16}`,
      );
      emit();
      return getState();
    }

    if (typeof navigator === 'undefined' || !navigator.gpu) {
      state.webgpuSupported = false;
      state.probeError = {
        title: 'WebGPU Not Available',
        message: 'navigator.gpu is undefined; RIFE requires WebGPU. No CPU/WASM fallback will be used.',
        err: null,
      };
      emit();
      return getState();
    }

    state.webgpuSupported = true;
    let adapter = null;
    const requestedPref = pref ?? powerPreference ?? state.sessionConfig.powerPreference;
    try {
      if (requestedPref === 'high-performance' || requestedPref === 'low-power') {
        try {
          adapter = await navigator.gpu.requestAdapter({ powerPreference: requestedPref });
        } catch (prefErr) {
          onLog(`Adapter request with powerPreference="${requestedPref}" failed (${prefErr.message}); retrying default.`);
        }
      }
      if (!adapter) adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        state.hasShaderF16 = Boolean(adapter.features.has('shader-f16'));
        state.adapterInfoText = readAdapterDiagnostics(adapter);
        onLog(`WebGPU adapter ready: ${state.adapterInfoText} | shader-f16: ${state.hasShaderF16}`);
      } else {
        state.webgpuSupported = false;
        state.probeError = {
          title: 'WebGPU Adapter Unavailable',
          message: 'requestAdapter() returned null. No CPU/WASM fallback will be used.',
          err: null,
        };
      }
    } catch (err) {
      state.webgpuSupported = false;
      state.probeError = {
        title: 'WebGPU Adapter Request Failed',
        message: 'Calling navigator.gpu.requestAdapter() threw an error. No CPU/WASM fallback will be used.',
        err,
      };
    }
    emit();
    return getState();
  }

  async function waitForIdle() {
    if (!activeRunPromise || state.deviceLost) return;
    const pending = activeRunPromise;
    await Promise.race(
      deviceLostPromise ? [pending, deviceLostPromise] : [pending],
    ).catch(() => {});
  }

  async function releaseSession() {
    await waitForIdle();
    if (state.session) {
      const s = state.session;
      state.session = null;
      try {
        await s.release?.();
      } catch (err) {
        onLog(`Note releasing RIFE session: ${err.message}`);
      }
      state.runCount = 0;
      state.lastInferMs = null;
    }
    releaseBuffers();
    emit();
  }

  async function verifyBufferSha256(buffer, { deleteCacheOnMismatch = true } = {}) {
    if (!state.expectedSha256) {
      state.sha256Verified = false;
      state.verifiedSha256 = null;
      const err = new RifeEngineError(
        'Expected SHA-256 checksum is required to verify the RIFE model.',
        RIFE_ERROR_CODE.HASH_MISMATCH,
      );
      state.loadError = err;
      emit();
      throw err;
    }
    const tHash0 = performance.now();
    const hash = await readSha256(buffer);
    const tHash1 = performance.now();
    if (hash !== state.expectedSha256) {
      if (deleteCacheOnMismatch) {
        await cacheModelDelete(state.modelUrl);
      }
      state.modelBuffer = null;
      state.sha256Verified = false;
      state.verifiedSha256 = null;
      const err = new RifeEngineError(
        `RIFE model SHA-256 verification failed (got ${hash}, expected ${state.expectedSha256}). The model is rejected and will not be used.`,
        RIFE_ERROR_CODE.HASH_MISMATCH,
      );
      state.loadError = err;
      emit();
      throw err;
    }
    state.sha256Verified = true;
    state.verifiedSha256 = hash;
    onLog(`RIFE model SHA-256 verified in ${(tHash1 - tHash0).toFixed(2)} ms: ${hash}`);
    return hash;
  }

  async function fetchAndCacheFallbackModel({ signal, onProgress } = {}) {
    if (signal?.aborted) throw createAbortError('RIFE model download aborted.');
    onLog(`Downloading RIFE model (user-approved) from ${state.fallbackDownloadUrl} ...`);
    const t0 = performance.now();
    const response = await fetch(state.fallbackDownloadUrl, { cache: 'no-store', signal });
    if (!response.ok) {
      const err = new RifeEngineError(
        `Failed to download RIFE model: HTTP ${response.status} ${response.statusText}`,
        RIFE_ERROR_CODE.LOAD_FAILED,
      );
      state.loadError = err;
      emit();
      throw err;
    }
    const buffer = await readResponseBytesWithProgress(response, onProgress, signal);
    const hash = await verifyBufferSha256(buffer, { deleteCacheOnMismatch: false });
    await cacheModelPut({ url: state.modelUrl, sha256: hash, bytes: buffer });
    const t1 = performance.now();
    state.modelBuffer = buffer;
    state.modelBytes = buffer.byteLength;
    state.modelLoadMs = t1 - t0;
    state.loadedFromCache = false;
    state.downloadRequired = false;
    onLog(`User-approved RIFE model downloaded, verified, and cached in ${state.modelLoadMs.toFixed(2)} ms.`);
    return buffer;
  }

  async function loadModel({
    forceReload = false,
    userApprovedDownload = false,
    signal,
    onProgress,
  } = {}) {
    if (signal?.aborted) {
      throw createAbortError('RIFE model load aborted.');
    }
    if (state.deviceLost) {
      const err = new RifeEngineError(
        `WebGPU device lost: ${state.deviceLostInfo || 'unknown reason'}.`,
        RIFE_ERROR_CODE.DEVICE_LOST,
      );
      state.loadError = err;
      emit();
      throw err;
    }
    if (!state.webgpuSupported) {
      const err = new RifeEngineError(
        'WebGPU is unavailable. RIFE requires the WebGPU execution provider.',
        RIFE_ERROR_CODE.WEBGPU_UNAVAILABLE,
      );
      state.loadError = err;
      emit();
      throw err;
    }
    if (state.session && !forceReload) {
      onLog('RIFE session already loaded; reusing existing WebGPU InferenceSession.');
      return {
        modelBytes: state.modelBytes,
        modelLoadMs: state.modelLoadMs,
        sessionInitMs: state.sessionInitMs,
        inputNames: state.inputNames,
        outputNames: state.outputNames,
        reused: true,
        sha256Verified: state.sha256Verified,
        loadedFromCache: state.loadedFromCache,
        downloadRequired: false,
      };
    }
    if (loadPromise) return loadPromise;

    state.sessionLoading = true;
    state.downloadRequired = false;
    emit();

    loadPromise = (async () => {
      let buffer = null;
      try {
        if (forceReload && state.session) {
          await releaseSession();
        }

        if (state.modelBuffer && state.sha256Verified && !forceReload) {
          buffer = state.modelBuffer;
          onLog('RIFE model bytes already verified in memory; reusing.');
        } else {
          state.sha256Verified = false;
          state.verifiedSha256 = null;
          let fromCache = false;
          let downloadedViaFallback = false;

          // 1. Check local IndexedDB cache first unless forceReload is requested.
          if (!forceReload) {
            const cached = await cacheModelGet(state.modelUrl);
            if (cached && cached.byteLength > 0) {
              buffer = cached;
              fromCache = true;
              onLog(`RIFE model read from local cache (${buffer.byteLength.toLocaleString()} bytes).`);
            }
          }

          // 2. Otherwise fetch from locally hosted model URL.
          if (!buffer) {
            onLog(`Fetching RIFE model from ${state.modelUrl} ...`);
            const tLoad0 = performance.now();
            const response = await fetch(state.modelUrl, { cache: 'no-store', signal });
            if (!response.ok) {
              if (userApprovedDownload) {
                buffer = await fetchAndCacheFallbackModel({ signal, onProgress });
                downloadedViaFallback = true;
              } else {
                // Local model not hosted: surface download-required state instead of silently downloading.
                state.downloadRequired = true;
                const err = new RifeEngineError(
                  `RIFE model not available at ${state.modelUrl} (HTTP ${response.status}). Call downloadModel() with user approval to fetch it from the fallback URL.`,
                  RIFE_ERROR_CODE.MODEL_DOWNLOAD_REQUIRED,
                );
                state.loadError = err;
                emit();
                throw err;
              }
            } else {
              buffer = await readResponseBytesWithProgress(response, onProgress, signal);
              const tLoad1 = performance.now();
              state.modelLoadMs = tLoad1 - tLoad0;
              onLog(
                `RIFE model fetched: ${buffer.byteLength.toLocaleString()} bytes (${(buffer.byteLength / 1024).toFixed(1)} KiB) in ${state.modelLoadMs.toFixed(2)} ms`,
              );
            }
          }

          // 3. Verify SHA-256 BEFORE caching or creating any session.
          if (!downloadedViaFallback) {
            const hash = await verifyBufferSha256(buffer, { deleteCacheOnMismatch: true });
            if (!fromCache) {
              await cacheModelPut({ url: state.modelUrl, sha256: hash, bytes: buffer });
            }
            state.loadedFromCache = fromCache;
            state.modelBuffer = buffer;
            state.modelBytes = buffer.byteLength;
          }
        }

        if (signal?.aborted) {
          throw createAbortError('RIFE model load aborted before session creation.');
        }

        // 4. Create a dedicated WebGPU InferenceSession. Reuse the externally supplied
        // GPUDevice (or existing ORT WebGPU device) so no second GPU adapter is initialized.
        const requestedConfig = {
          powerPreference: state.sessionConfig.powerPreference,
          validationMode: state.sessionConfig.validationMode,
          preferredLayout: state.sessionConfig.preferredLayout,
          outputLocation: state.sessionConfig.outputLocation,
        };
        if (
          !externalGpuDevice &&
          !firstSessionCreated &&
          (requestedConfig.powerPreference === 'high-performance' ||
            requestedConfig.powerPreference === 'low-power') &&
          !ort.env.webgpu.powerPreference
        ) {
          ort.env.webgpu.powerPreference = requestedConfig.powerPreference;
        }

        if (!gpuDevice) {
          gpuDevice = await Promise.resolve(ort.env.webgpu.device).catch(() => null);
        }

        const epConfig = {
          name: 'webgpu',
          preferredLayout: requestedConfig.preferredLayout,
          validationMode: requestedConfig.validationMode,
        };
        if (gpuDevice) {
          epConfig.device = gpuDevice;
        }
        const sOpts = {
          executionProviders: [epConfig],
          graphOptimizationLevel: 'all',
          enableGraphCapture: false,
          preferredOutputLocation: requestedConfig.outputLocation,
        };

        onLog(
          `Creating RIFE InferenceSession with webgpu (layout=${requestedConfig.preferredLayout}, validation=${requestedConfig.validationMode}, graphCapture=false, out=${requestedConfig.outputLocation}, sharedDevice=${Boolean(gpuDevice)}) ...`,
        );
        const tInit0 = performance.now();
        const session = await ort.InferenceSession.create(state.modelBuffer.slice(0), sOpts);
        const tInit1 = performance.now();
        firstSessionCreated = true;

        // Re-read ORT's active GPUDevice after standalone session creation so device-loss
        // monitoring is always attached even when no externalGpuDevice was supplied.
        const activeDevice = await Promise.resolve(ort.env.webgpu.device).catch(() => null);
        if (!gpuDevice && activeDevice) {
          gpuDevice = activeDevice;
        }
        attachDeviceLostListener(gpuDevice || activeDevice);

        if (signal?.aborted) {
          try {
            await session.release?.();
          } catch {}
          throw createAbortError('RIFE model load aborted after session creation.');
        }

        const inputNames = Array.from(session.inputNames);
        const outputNames = Array.from(session.outputNames);
        const missingInputs = EXPECTED_INPUT_NAMES.filter((n) => !inputNames.includes(n));
        if (missingInputs.length > 0 || !outputNames.includes(EXPECTED_OUTPUT_NAME)) {
          try {
            await session.release?.();
          } catch {}
          const err = new RifeEngineError(
            `RIFE model graph is incompatible with this engine. Expected inputs [${EXPECTED_INPUT_NAMES.join(', ')}] and output [${EXPECTED_OUTPUT_NAME}]; got inputs [${inputNames.join(', ')}] outputs [${outputNames.join(', ')}].`,
            RIFE_ERROR_CODE.GRAPH_INCOMPATIBLE,
          );
          state.loadError = err;
          emit();
          throw err;
        }

        state.session = session;
        state.sessionConfig = { ...requestedConfig };
        state.sessionInitMs = tInit1 - tInit0;
        state.inputNames = inputNames;
        state.outputNames = outputNames;
        state.downloadRequired = false;
        state.loadError = null;

        onLog(
          `RIFE session initialized in ${state.sessionInitMs.toFixed(2)} ms | inputs=[${inputNames.join(', ')}] outputs=[${outputNames.join(', ')}] | graphCapture disabled`,
        );

        return {
          modelBytes: state.modelBytes,
          modelLoadMs: state.modelLoadMs,
          sessionInitMs: state.sessionInitMs,
          inputNames: state.inputNames,
          outputNames: state.outputNames,
          reused: false,
          sha256Verified: state.sha256Verified,
          loadedFromCache: state.loadedFromCache,
          downloadRequired: false,
        };
      } finally {
        state.sessionLoading = false;
        loadPromise = null;
        emit();
      }
    })();

    return loadPromise;
  }

  /**
   * Download the RIFE model from the fallback URL. Intended to be invoked only
   * after explicit user approval (e.g. a button click). Verifies SHA-256 and
   * caches locally under state.modelUrl before creating the session.
   */
  async function downloadModel({ signal, onProgress } = {}) {
    if (!state.webgpuSupported) {
      const err = new RifeEngineError(
        'WebGPU is unavailable. RIFE requires the WebGPU execution provider.',
        RIFE_ERROR_CODE.WEBGPU_UNAVAILABLE,
      );
      state.loadError = err;
      emit();
      throw err;
    }
    if (state.deviceLost) {
      const err = new RifeEngineError(
        `WebGPU device lost: ${state.deviceLostInfo || 'unknown reason'}.`,
        RIFE_ERROR_CODE.DEVICE_LOST,
      );
      state.loadError = err;
      emit();
      throw err;
    }
    state.downloadRequired = false;
    state.loadError = null;
    emit();

    await fetchAndCacheFallbackModel({ signal, onProgress });
    return loadModel({ userApprovedDownload: true, signal, onProgress });
  }

  /**
   * Low-level inference execution. Separate from `run()` so unit tests can
   * inject a stub InferenceSession without needing a WebGPU adapter.
   */
  async function runInference({
    session,
    inputName0 = 'img0',
    inputName1 = 'img1',
    timestepName = 'timestep',
    outputName = 'output',
    rgba0,
    rgba1,
    width,
    height,
    timestep,
    signal,
    inputBuf0 = null,
    inputBuf1 = null,
    activeDeviceLostPromise = null,
    onRunPromise = null,
  }) {
    if (!session) {
      throw new RifeEngineError('RIFE session is required for inference.', RIFE_ERROR_CODE.LOAD_FAILED);
    }
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (!Number.isInteger(width) || width < 1 || width > 8192 || !Number.isInteger(height) || height < 1 || height > 8192) {
      throw new RifeEngineError(`Invalid RIFE resolution ${width}×${height}.`, RIFE_ERROR_CODE.INVALID_INPUT);
    }
    if (!Number.isFinite(timestep) || timestep <= 0 || timestep >= 1) {
      throw new RifeEngineError(
        `RIFE timestep must be strictly between 0 and 1 (got ${timestep}); timestep 0 and 1 are reserved for the original frames.`,
        RIFE_ERROR_CODE.INVALID_INPUT,
      );
    }
    const expectedRgbaLen = width * height * 4;
    if (!rgba0 || !rgba1 || rgba0.length !== expectedRgbaLen || rgba1.length !== expectedRgbaLen) {
      throw new RifeEngineError(
        `RGBA buffer size ${rgba0?.length}/${rgba1?.length} does not match ${width}×${height}×4 (${expectedRgbaLen}).`,
        RIFE_ERROR_CODE.INVALID_INPUT,
      );
    }

    const spatialSize = width * height;
    const tensorElemCount = 3 * spatialSize;
    const buf0 = inputBuf0 && inputBuf0.length === tensorElemCount ? inputBuf0 : new Float32Array(tensorElemCount);
    const buf1 = inputBuf1 && inputBuf1.length === tensorElemCount ? inputBuf1 : new Float32Array(tensorElemCount);
    fillFloat32NchwPlanar(buf0, rgba0, width, height);
    fillFloat32NchwPlanar(buf1, rgba1, width, height);
    const timestepBuf = Float32Array.from([timestep]);

    let inputTensor0 = null;
    let inputTensor1 = null;
    let timestepTensor = null;
    let results = null;
    let outputTensor = null;
    let runPromise = null;
    let runSettled = false;

    const disposeInputs = () => {
      try { inputTensor0?.dispose?.(); } catch {}
      try { inputTensor1?.dispose?.(); } catch {}
      try { timestepTensor?.dispose?.(); } catch {}
      inputTensor0 = null;
      inputTensor1 = null;
      timestepTensor = null;
    };

    const abortRace = makeAbortRace(signal);
    try {
      inputTensor0 = new ort.Tensor('float32', buf0, [1, 3, height, width]);
      inputTensor1 = new ort.Tensor('float32', buf1, [1, 3, height, width]);
      timestepTensor = new ort.Tensor('float32', timestepBuf, [1]);

      const feeds = {
        [inputName0]: inputTensor0,
        [inputName1]: inputTensor1,
        [timestepName]: timestepTensor,
      };

      const tInfer0 = performance.now();
      runPromise = Promise.resolve(session.run(feeds));
      if (onRunPromise) onRunPromise(runPromise);
      const raceParticipants = [runPromise];
      if (abortRace.promise) raceParticipants.push(abortRace.promise);
      if (activeDeviceLostPromise) raceParticipants.push(activeDeviceLostPromise);

      results = await Promise.race(raceParticipants);
      runSettled = true;
      const tInfer1 = performance.now();

      outputTensor = results?.[outputName];
      if (!outputTensor) {
        throw new RifeEngineError(
          `Missing expected output "${outputName}". Returned: [${Object.keys(results || {}).join(', ')}]`,
          RIFE_ERROR_CODE.RUN_FAILED,
        );
      }
      if (outputTensor.type !== 'float32') {
        throw new RifeEngineError(
          `Expected output tensor dtype "float32", got "${outputTensor.type}".`,
          RIFE_ERROR_CODE.RUN_FAILED,
        );
      }

      const outDims = Array.from(outputTensor.dims || []);
      if (
        outDims.length !== 4 ||
        outDims[0] !== 1 ||
        outDims[1] !== 3 ||
        outDims[2] !== height ||
        outDims[3] !== width
      ) {
        throw new RifeEngineError(
          `Unexpected output tensor dims [${outDims.join(', ')}]; expected [1, 3, ${height}, ${width}].`,
          RIFE_ERROR_CODE.RUN_FAILED,
        );
      }

      const outputData = await outputTensor.getData();
      if (!outputData || outputData.length !== tensorElemCount) {
        throw new RifeEngineError(
          `Unexpected output tensor element count ${outputData?.length}; expected ${tensorElemCount}.`,
          RIFE_ERROR_CODE.RUN_FAILED,
        );
      }

      const inferMs = tInfer1 - tInfer0;
      const decoded = convertFloat32OutputToRgba(outputData, width, height);

      return {
        rgba: decoded.rgba,
        width: decoded.width,
        height: decoded.height,
        timestep,
        inferMs,
        outDims,
        stats: {
          minVal: decoded.minVal,
          maxVal: decoded.maxVal,
          nanCount: decoded.nanCount,
          infCount: decoded.infCount,
        },
      };
    } finally {
      abortRace.cleanup();
      if (runPromise && !runSettled) {
        // Detached cleanup: return AbortError / DEVICE_LOST immediately while still
        // guaranteeing all input and output tensors are disposed once session.run settles.
        runPromise
          .then(
            (lateResults) => disposeResultTensors(lateResults),
            () => {},
          )
          .finally(() => {
            disposeInputs();
          });
      } else {
        disposeResultTensors(results);
        outputTensor = null;
        disposeInputs();
      }
    }
  }

  /**
   * Run one serialized RIFE interpolation pass through the loaded dedicated session.
   *   rgba0, rgba1: Uint8ClampedArray/Uint8Array RGBA source frames (values 0..255).
   *   timestep: strictly between 0 and 1 (0 and 1 are rejected by design).
   *   signal: optional AbortSignal for cooperative cancellation.
   */
  function run({ rgba0, rgba1, width, height, timestep, signal }) {
    const task = async () => {
      if (signal?.aborted) {
        throw createAbortError();
      }
      if (state.deviceLost) {
        throw new RifeEngineError(
          `WebGPU device lost: ${state.deviceLostInfo || 'unknown reason'}.`,
          RIFE_ERROR_CODE.DEVICE_LOST,
        );
      }
      if (!state.session) {
        throw new RifeEngineError(
          'RIFE model session is not loaded. Call loadModel() first.',
          RIFE_ERROR_CODE.LOAD_FAILED,
        );
      }
      // Wait for any previously aborted ORT WebGPU pass to leave the shared WASM
      // compute encoder before submitting another run.
      await waitForIdle();
      if (signal?.aborted) {
        throw createAbortError();
      }
      if (state.deviceLost) {
        throw new RifeEngineError(
          `WebGPU device lost: ${state.deviceLostInfo || 'unknown reason'}.`,
          RIFE_ERROR_CODE.DEVICE_LOST,
        );
      }
      const { buf0, buf1 } = acquireInputBuffers(3 * width * height);
      const result = await runInference({
        session: state.session,
        inputName0: state.inputName0,
        inputName1: state.inputName1,
        timestepName: state.timestepName,
        outputName: state.outputName,
        rgba0,
        rgba1,
        width,
        height,
        timestep,
        signal,
        inputBuf0: buf0,
        inputBuf1: buf1,
        activeDeviceLostPromise: deviceLostPromise,
        onRunPromise: (p) => {
          const tracked = p.then(() => {}, () => {}).finally(() => {
            if (activeRunPromise === tracked) {
              activeRunPromise = null;
            }
          });
          activeRunPromise = tracked;
        },
      });
      state.runCount += 1;
      state.lastInferMs = result.inferMs;
      emit();
      return { ...result, runCount: state.runCount };
    };

    const next = state.inferenceChain.then(task, task);
    // Keep serialization chain alive even if an individual call rejects.
    state.inferenceChain = next.catch(() => {});
    return next;
  }

  return {
    probeWebGPU,
    loadModel,
    downloadModel,
    run,
    runInference,
    releaseSession,
    releaseBuffers,
    waitForIdle,
    getGpuDevice,
    getState,
    subscribe,
    RIFE_ERROR_CODE,
  };
}
