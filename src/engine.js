import * as ort from 'onnxruntime-web/webgpu';
import {
  HAS_NATIVE_FLOAT16_ARRAY,
  createFloat16Buffer,
  readFloat16,
  writeFloat16,
} from './fp16.js';

export const MODEL_URL = '/models/upscale/2x_ModernSpanimationV2.onnx';
export const BASELINE_MODEL_ID = '2x-modernspanimation-v2';
export const BASELINE_MODEL_SPEC = {
  id: BASELINE_MODEL_ID,
  displayName: 'ModernSpanimationV2',
  url: MODEL_URL,
  downloadUrl: MODEL_URL,
  scale: 2,
  architecture: 'SPAN',
  dtype: 'float16',
  precision: 'float16',
  inputName: 'input',
  outputName: 'output',
  spatialAlignment: 1,
  adapter: 'sisr-tiled',
  requiresShaderF16: true,
  sha256: 'a6e047eef49ae0ad6652e67faabf70681eb96f564b0c7f7ea11b62e733feeee2',
};
const EXPECTED_INPUT_NAME = 'input';
const EXPECTED_OUTPUT_NAME = 'output';
const DEFAULT_MAX_CACHED_SESSIONS = 2;

// Serve ORT Web's asyncify WebGPU runtime locally from /ort/ (no CDN dependency).
// In production, large wasm (>25 MiB) is served from Cloudflare R2 via VITE_ORT_BASE_URL.
const ortBaseUrl = (import.meta.env?.VITE_ORT_BASE_URL || '').replace(/\/+$/, '');
ort.env.wasm.wasmPaths = ortBaseUrl ? `${ortBaseUrl}/ort/` : '/ort/';
ort.env.wasm.numThreads = globalThis.crossOriginIsolated
  ? Math.min(4, navigator.hardwareConcurrency || 1)
  : 1;

function readWebGLRendererHint() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return 'Unavailable';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      return gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || 'Unknown';
    }
    return gl.getParameter(gl.RENDERER) || 'Unknown';
  } catch {
    return 'Unavailable';
  }
}

function assessGpuVerification(adapterDetails) {
  if (!adapterDetails) {
    return {
      verified: false,
      summary: 'No WebGPU adapter available.',
      detail: 'WebGPU did not return a GPU adapter.',
    };
  }
  const hasDevice = adapterDetails.device && !adapterDetails.device.startsWith('(empty');
  const hasDesc = adapterDetails.description && !adapterDetails.description.startsWith('(empty');
  const hasVendor = adapterDetails.vendor && !adapterDetails.vendor.startsWith('(empty');
  const hasArch = adapterDetails.architecture && !adapterDetails.architecture.startsWith('(empty');

  if (hasDevice || hasDesc) {
    return {
      verified: true,
      summary: `Exposed by WebGPU: ${adapterDetails.text}`,
      detail:
        'Browser exposed device/description strings via WebGPU adapter.info. Compare directly with active ORT device limits below.',
    };
  }

  const partial = [hasVendor ? adapterDetails.vendor : null, hasArch ? adapterDetails.architecture : null]
    .filter(Boolean)
    .join(' / ');
  return {
    verified: false,
    summary: partial
      ? `Physical GPU unverified — WebGPU only exposes "${partial}" (device/description redacted)`
      : 'Physical GPU unverified — WebGPU redacted all adapter info strings',
    detail:
      'Chromium often redacts exact GPU model names in navigator.gpu adapter.info for privacy. ' +
      'A discrete GPU (such as an RTX 3050) must NOT be assumed active unless WebGPU itself exposes matching vendor/device metadata. ' +
      'WebGL renderer hints come from a separate API/context and cannot prove which physical GPU WebGPU selected.',
  };
}

function buildOrtDeviceDiagnostics(ortDevice) {
  if (!ortDevice) return null;
  const legacyInfo = ortDevice.adapterInfo || null;
  const legacyParts = legacyInfo
    ? [legacyInfo.vendor, legacyInfo.architecture, legacyInfo.device, legacyInfo.description].filter(Boolean)
    : [];
  return {
    label: ortDevice.label || '(unnamed)',
    hasShaderF16: Boolean(ortDevice.features?.has?.('shader-f16')),
    featureCount: ortDevice.features ? ortDevice.features.size : null,
    maxBufferSize: ortDevice.limits?.maxBufferSize ?? null,
    maxStorageBufferBindingSize: ortDevice.limits?.maxStorageBufferBindingSize ?? null,
    maxComputeWorkgroupStorageSize: ortDevice.limits?.maxComputeWorkgroupStorageSize ?? null,
    exposedAdapterInfo: legacyParts.length > 0 ? legacyParts.join(' / ') : 'Not exposed on GPUDevice (expected in modern WebGPU)',
    deviceLost: false,
  };
}

function buildAdapterDiagnostics(adapter) {
  const info = adapter?.info;
  const vendor = info?.vendor || '';
  const architecture = info?.architecture || '';
  const device = info?.device || '';
  const description = info?.description || '';
  const parts = [vendor, architecture, device, description].filter(Boolean);
  const text = parts.length > 0 ? parts.join(' / ') : 'Present (no metadata strings exposed)';
  const details = {
    vendor: vendor || '(empty / redacted)',
    architecture: architecture || '(empty / redacted)',
    device: device || '(empty / redacted)',
    description: description || '(empty / redacted)',
    isFallbackAdapter:
      typeof adapter?.isFallbackAdapter === 'boolean'
        ? adapter.isFallbackAdapter
        : (typeof info?.isFallbackAdapter === 'boolean' ? info.isFallbackAdapter : null),
    subgroupMinSize: info?.subgroupMinSize ?? null,
    subgroupMaxSize: info?.subgroupMaxSize ?? null,
    hasSubgroups: Boolean(adapter?.features?.has?.('subgroups')),
    hasTimestampQuery: Boolean(adapter?.features?.has?.('timestamp-query')),
    maxBufferSize: adapter?.limits?.maxBufferSize ?? null,
    maxStorageBufferBindingSize: adapter?.limits?.maxStorageBufferBindingSize ?? null,
    text,
  };
  details.verification = assessGpuVerification(details);
  return details;
}

function fillInputTensorBuffer(buffer, rgba, width, height, layoutMode, dtype = 'float16') {
  const spatialSize = width * height;
  const inv255 = 1.0 / 255.0;
  const isF16 = dtype === 'float16';

  if (layoutMode === 'NCHW_HW') {
    // Conventional NCHW: [1, 3, H, W]
    if (isF16) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const px = y * width + x;
          const srcIdx = px * 4;
          writeFloat16(buffer, px, rgba[srcIdx] * inv255);
          writeFloat16(buffer, spatialSize + px, rgba[srcIdx + 1] * inv255);
          writeFloat16(buffer, 2 * spatialSize + px, rgba[srcIdx + 2] * inv255);
        }
      }
    } else {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const px = y * width + x;
          const srcIdx = px * 4;
          buffer[px] = rgba[srcIdx] * inv255;
          buffer[spatialSize + px] = rgba[srcIdx + 1] * inv255;
          buffer[2 * spatialSize + px] = rgba[srcIdx + 2] * inv255;
        }
      }
    }
    return [1, 3, height, width];
  }

  // Alternative diagnostic layout: [1, 3, W, H] with transposed spatial axes
  if (isF16) {
    for (let x = 0; x < width; x += 1) {
      for (let y = 0; y < height; y += 1) {
        const dstPx = x * height + y;
        const srcIdx = (y * width + x) * 4;
        writeFloat16(buffer, dstPx, rgba[srcIdx] * inv255);
        writeFloat16(buffer, spatialSize + dstPx, rgba[srcIdx + 1] * inv255);
        writeFloat16(buffer, 2 * spatialSize + dstPx, rgba[srcIdx + 2] * inv255);
      }
    }
  } else {
    for (let x = 0; x < width; x += 1) {
      for (let y = 0; y < height; y += 1) {
        const dstPx = x * height + y;
        const srcIdx = (y * width + x) * 4;
        buffer[dstPx] = rgba[srcIdx] * inv255;
        buffer[spatialSize + dstPx] = rgba[srcIdx + 1] * inv255;
        buffer[2 * spatialSize + dstPx] = rgba[srcIdx + 2] * inv255;
      }
    }
  }
  return [1, 3, width, height];
}

function decodeOutputTensorToRgba(outputData, outDims, dtype = 'float16') {
  const [n, c, outH, outW] = outDims;
  if (n !== 1 || c !== 3) {
    throw new Error(`Unexpected output batch/channels: [${outDims.join(', ')}] (expected [1, 3, *, *]).`);
  }

  const spatialSize = outH * outW;
  const rgba = new Uint8ClampedArray(spatialSize * 4);
  const isF16 = dtype === 'float16';

  let minVal = Infinity;
  let maxVal = -Infinity;
  let nanCount = 0;
  let infCount = 0;

  const totalElements = 3 * spatialSize;
  for (let i = 0; i < totalElements; i += 1) {
    const v = isF16 ? readFloat16(outputData, i) : outputData[i];
    if (Number.isNaN(v)) {
      nanCount += 1;
    } else if (!Number.isFinite(v)) {
      infCount += 1;
    } else {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }

  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      const px = y * outW + x;
      const rRaw = isF16 ? readFloat16(outputData, px) : outputData[px];
      const gRaw = isF16 ? readFloat16(outputData, spatialSize + px) : outputData[spatialSize + px];
      const bRaw = isF16 ? readFloat16(outputData, 2 * spatialSize + px) : outputData[2 * spatialSize + px];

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

  return { rgba, width: outW, height: outH, minVal, maxVal, nanCount, infCount };
}

function normalizeModelSpec(spec) {
  if (!spec) return { ...BASELINE_MODEL_SPEC };
  const dtype = spec.dtype || spec.precision || 'float16';
  return {
    ...BASELINE_MODEL_SPEC,
    ...spec,
    id: spec.id || BASELINE_MODEL_ID,
    displayName: spec.displayName || spec.id || 'Model',
    url: spec.url || spec.downloadUrl || MODEL_URL,
    downloadUrl: spec.downloadUrl || spec.url || MODEL_URL,
    scale: Number(spec.scale) || 2,
    dtype,
    precision: dtype,
    requiresShaderF16: typeof spec.requiresShaderF16 === 'boolean' ? spec.requiresShaderF16 : dtype === 'float16',
    spatialAlignment: Number(spec.spatialAlignment) || 1,
    adapter: spec.adapter || 'sisr-tiled',
    inputName: spec.inputName || (spec.inputs?.[0]?.name ?? EXPECTED_INPUT_NAME),
    outputName: spec.outputName || (spec.outputs?.[0]?.name ?? EXPECTED_OUTPUT_NAME),
  };
}

function buildSessionCacheKey(modelSpec, cfg) {
  return [
    modelSpec.id,
    modelSpec.dtype,
    cfg.powerPreference,
    cfg.preferredLayout,
    cfg.validationMode,
    cfg.outputLocation,
  ].join('|');
}

/**
 * Shared single-session WebGPU ONNX Runtime engine used by both the Phase 1
 * single-image test and the Phase 2A video frame preview pipeline.
 */
export function createUpscaleEngine({ onLog = () => {}, maxCachedSessions = DEFAULT_MAX_CACHED_SESSIONS } = {}) {
  const listeners = new Set();

  // Reused offscreen canvas for VideoFrame -> RGBA extraction.
  const frameScratchCanvas = document.createElement('canvas');
  const frameScratchCtx = frameScratchCanvas.getContext('2d', { willReadFrequently: true });

  // Reusable input buffers keyed by dtype (safe because inferenceChain serializes calls).
  // Reallocated only when the element count changes; never retained above 16M elems.
  let reusableF16Buffer = null;
  let reusableF32Buffer = null;
  const MAX_REUSABLE_INPUT_ELEMS = 3 * 2048 * 2048;

  // Bounded LRU WebGPU session cache to make switching between models instant without
  // exhausting GPU VRAM.
  const sessionCache = new Map(); // cacheKey -> { session, modelSpec, sessionConfig, modelBytes, modelLoadMs, sessionInitMs, inputNames, outputNames, inputName, outputName }
  let activeCacheKey = null;

  function acquireInputBuffer(length, dtype = 'float16') {
    if (dtype === 'float32') {
      if (length <= MAX_REUSABLE_INPUT_ELEMS && reusableF32Buffer && reusableF32Buffer.length === length) {
        return reusableF32Buffer;
      }
      const buf = new Float32Array(length);
      if (length <= MAX_REUSABLE_INPUT_ELEMS) {
        reusableF32Buffer = buf;
      }
      return buf;
    }
    if (length <= MAX_REUSABLE_INPUT_ELEMS && reusableF16Buffer && reusableF16Buffer.length === length) {
      return reusableF16Buffer;
    }
    const buf = createFloat16Buffer(length);
    if (length <= MAX_REUSABLE_INPUT_ELEMS) {
      reusableF16Buffer = buf;
    }
    return buf;
  }

  function releaseScratchBuffers() {
    reusableF16Buffer = null;
    reusableF32Buffer = null;
    frameScratchCanvas.width = 0;
    frameScratchCanvas.height = 0;
  }

  let gpuDevice = null;
  let sessionConfig = {
    powerPreference: 'high-performance',
    validationMode: 'basic',
    preferredLayout: 'NCHW',
    outputLocation: 'cpu',
  };

  const state = {
    webgpuSupported: false,
    adapter: null,
    hasShaderF16: false,
    adapterInfoText: 'Unavailable',
    adapterDetails: null,
    ortDeviceDetails: null,
    requestedPowerPreference: 'high-performance',
    webglRendererHint: readWebGLRendererHint(),
    fp16Mode: HAS_NATIVE_FLOAT16_ARRAY
      ? 'Native Float16Array (ORT float16)'
      : 'Uint16Array IEEE-754 polyfill',
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
    wasmThreads: ort.env.wasm.numThreads,
    modelBuffer: null,
    modelBytes: 0,
    modelLoadMs: null,
    activeModel: { ...BASELINE_MODEL_SPEC },
    session: null,
    sessionLoading: false,
    sessionInitMs: null,
    sessionConfig: { ...sessionConfig },
    inputName: EXPECTED_INPUT_NAME,
    outputName: EXPECTED_OUTPUT_NAME,
    inputNames: [],
    outputNames: [],
    cachedSessionIds: [],
    runCount: 0,
    lastInferMs: null,
    probeError: null, // { title, message, err }
    inferenceChain: Promise.resolve(),
  };

  function emit() {
    const snap = getState();
    for (const fn of listeners) {
      fn(snap);
    }
  }

  function getState() {
    return {
      ...state,
      activeModel: state.activeModel ? { ...state.activeModel } : null,
      cachedSessionIds: Array.from(sessionCache.values()).map((e) => e.modelSpec.id),
    };
  }

  function getActiveModel() {
    return state.activeModel ? { ...state.activeModel } : null;
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function extractOrtErrorHint(err) {
    const text = String(err?.message || err || '');
    const m = state.activeModel || BASELINE_MODEL_SPEC;
    if (m.requiresShaderF16 && !state.hasShaderF16) {
      return (
        `The WebGPU adapter does not advertise shader-f16, and "${m.displayName}" requires FLOAT16 WebGPU execution. ` +
        'Select an FP32 model or use a shader-f16 capable adapter. No CPU/WASM fallback was used.'
      );
    }
    if (/float16|shader-f16|f16/i.test(text)) {
      return `ONNX Runtime reported an FP16 / shader-f16 error on WebGPU while running "${m.displayName}". No CPU/WASM fallback was used.`;
    }
    if (/out of memory|oom|device lost|allocation|createbuffer|maxbuffer|storagebuffer|failed to allocate/i.test(text)) {
      return (
        'GPU or browser memory limit exceeded during WebGPU inference. ' +
        'Try enabling tiled mode, lowering the tile size (e.g., 128×128), or switching to a lighter 2× model. ' +
        'No CPU/WASM fallback was attempted.'
      );
    }
    return 'Strict WebGPU mode is active; no CPU/WASM fallback was attempted.';
  }

  async function probeWebGPU({ powerPreference = 'high-performance' } = {}) {
    state.probeError = null;
    state.requestedPowerPreference = powerPreference;
    state.webglRendererHint = readWebGLRendererHint();

    if (typeof navigator === 'undefined' || !navigator.gpu) {
      state.webgpuSupported = false;
      state.adapter = null;
      state.hasShaderF16 = false;
      state.adapterInfoText = 'Unavailable';
      state.adapterDetails = null;
      state.probeError = {
        title: 'WebGPU Not Available',
        message:
          'navigator.gpu is undefined in this browser or context (requires a WebGPU-capable browser on HTTPS or localhost). No CPU/WASM fallback will be used.',
        err: null,
      };
      emit();
      return getState();
    }

    state.webgpuSupported = true;
    try {
      let adapter = null;
      if (powerPreference === 'high-performance' || powerPreference === 'low-power') {
        try {
          adapter = await navigator.gpu.requestAdapter({ powerPreference });
        } catch (prefErr) {
          onLog(`Adapter request with powerPreference="${powerPreference}" failed (${prefErr.message}); retrying default.`);
        }
      }
      if (!adapter) {
        adapter = await navigator.gpu.requestAdapter();
        if (powerPreference !== 'default' && adapter) {
          state.requestedPowerPreference = `${powerPreference} (fell back to default)`;
        }
      }

      if (!adapter) {
        state.adapter = null;
        state.hasShaderF16 = false;
        state.adapterInfoText = 'Unavailable';
        state.adapterDetails = null;
        state.probeError = {
          title: 'WebGPU Adapter Unavailable',
          message:
            'navigator.gpu exists, but requestAdapter() returned null. No compatible GPU adapter was found. No CPU/WASM fallback will be used.',
          err: null,
        };
        emit();
        return getState();
      }

      state.adapter = adapter;
      state.hasShaderF16 = adapter.features.has('shader-f16');
      state.adapterDetails = buildAdapterDiagnostics(adapter);
      state.adapterInfoText = state.adapterDetails.text;
      if (state.hasShaderF16) {
        onLog(
          `WebGPU adapter ready (pref=${state.requestedPowerPreference}): ${state.adapterInfoText} | shader-f16: supported`
        );
      } else {
        onLog(`DIAGNOSTIC — WebGPU adapter (${state.adapterInfoText}) lacks shader-f16.`);
      }
    } catch (err) {
      state.adapter = null;
      state.hasShaderF16 = false;
      state.adapterInfoText = 'Error';
      state.adapterDetails = null;
      state.probeError = {
        title: 'WebGPU Adapter Request Failed',
        message: 'Calling navigator.gpu.requestAdapter() threw an error. No CPU/WASM fallback will be used.',
        err,
      };
    }

    emit();
    return getState();
  }

  let loadPromise = null;
  let firstSessionCreated = false;

  async function releaseSession() {
    if (activeCacheKey && sessionCache.has(activeCacheKey)) {
      const entry = sessionCache.get(activeCacheKey);
      sessionCache.delete(activeCacheKey);
      activeCacheKey = null;
      state.session = null;
      try {
        await entry.session.release?.();
      } catch (err) {
        onLog(`Note releasing session: ${err.message}`);
      }
      state.runCount = 0;
      state.lastInferMs = null;
      emit();
      return;
    }
    if (state.session) {
      const s = state.session;
      state.session = null;
      activeCacheKey = null;
      try {
        await s.release?.();
      } catch (err) {
        onLog(`Note releasing session: ${err.message}`);
      }
      state.runCount = 0;
      state.lastInferMs = null;
      emit();
    }
  }

  async function releaseAllSessions() {
    const entries = Array.from(sessionCache.values());
    sessionCache.clear();
    activeCacheKey = null;
    state.session = null;
    state.modelBuffer = null;
    for (const entry of entries) {
      try {
        await entry.session.release?.();
      } catch (err) {
        onLog(`Note releasing cached session (${entry.modelSpec.id}): ${err.message}`);
      }
    }
    state.runCount = 0;
    state.lastInferMs = null;
    emit();
  }

  async function evictCacheIfNeeded(keepKey) {
    while (sessionCache.size >= Math.max(1, maxCachedSessions)) {
      let evictKey = null;
      for (const k of sessionCache.keys()) {
        if (k !== keepKey) {
          evictKey = k;
          break;
        }
      }
      if (!evictKey) break;
      const evicted = sessionCache.get(evictKey);
      sessionCache.delete(evictKey);
      try {
        await evicted.session.release?.();
        onLog(`Evicted cached WebGPU session: ${evicted.modelSpec.id}`);
      } catch (err) {
        onLog(`Note evicting cached session (${evicted.modelSpec.id}): ${err.message}`);
      }
    }
  }

  function activateCacheEntry(cacheKey, entry) {
    // Refresh LRU order.
    sessionCache.delete(cacheKey);
    sessionCache.set(cacheKey, entry);
    activeCacheKey = cacheKey;
    sessionConfig = { ...entry.sessionConfig };
    state.session = entry.session;
    state.activeModel = { ...entry.modelSpec };
    state.sessionConfig = { ...entry.sessionConfig };
    state.modelBytes = entry.modelBytes;
    state.modelLoadMs = entry.modelLoadMs;
    state.sessionInitMs = entry.sessionInitMs;
    state.inputNames = [...entry.inputNames];
    state.outputNames = [...entry.outputNames];
    state.inputName = entry.inputName;
    state.outputName = entry.outputName;
    state.runCount = 0;
    state.lastInferMs = null;
  }

  async function loadModel(options = {}) {
    const modelSpec = normalizeModelSpec(options.modelSpec || state.activeModel || BASELINE_MODEL_SPEC);
    const requestedConfig = {
      powerPreference: options.powerPreference ?? sessionConfig.powerPreference,
      validationMode: options.validationMode ?? sessionConfig.validationMode,
      preferredLayout: options.preferredLayout ?? sessionConfig.preferredLayout,
      outputLocation: options.outputLocation ?? sessionConfig.outputLocation,
    };
    const forceReload = Boolean(options.forceReload);
    const providedBuffer = options.modelBuffer || null;
    const cacheKey = buildSessionCacheKey(modelSpec, requestedConfig);

    if (!state.webgpuSupported || !state.adapter) {
      throw new Error('WebGPU adapter is unavailable. Strict WebGPU mode forbids switching to CPU or WASM.');
    }

    if (modelSpec.requiresShaderF16 && !state.hasShaderF16) {
      throw new Error(
        `Model "${modelSpec.displayName}" requires WebGPU shader-f16, which this adapter does not expose. Choose an FP32 model or compatible GPU.`
      );
    }

    if (state.session && !forceReload && activeCacheKey === cacheKey) {
      onLog(`Session already loaded for ${modelSpec.displayName}; reusing active WebGPU InferenceSession.`);
      return {
        modelId: modelSpec.id,
        modelBytes: state.modelBytes,
        modelLoadMs: state.modelLoadMs,
        sessionInitMs: state.sessionInitMs,
        inputNames: state.inputNames,
        outputNames: state.outputNames,
        reused: true,
        cached: true,
      };
    }

    if (!forceReload && sessionCache.has(cacheKey)) {
      const entry = sessionCache.get(cacheKey);
      activateCacheEntry(cacheKey, entry);
      onLog(`Switched to cached WebGPU session for ${modelSpec.displayName} (${modelSpec.scale}× · ${modelSpec.dtype}).`);
      emit();
      return {
        modelId: modelSpec.id,
        modelBytes: entry.modelBytes,
        modelLoadMs: entry.modelLoadMs,
        sessionInitMs: entry.sessionInitMs,
        inputNames: entry.inputNames,
        outputNames: entry.outputNames,
        reused: true,
        cached: true,
      };
    }

    if (loadPromise) {
      return loadPromise;
    }

    state.sessionLoading = true;
    emit();

    loadPromise = (async () => {
      try {
        if (forceReload && sessionCache.has(cacheKey)) {
          const old = sessionCache.get(cacheKey);
          sessionCache.delete(cacheKey);
          if (activeCacheKey === cacheKey) {
            state.session = null;
            activeCacheKey = null;
          }
          try {
            await old.session.release?.();
          } catch {}
        }

        if (requestedConfig.powerPreference !== state.requestedPowerPreference) {
          await probeWebGPU({ powerPreference: requestedConfig.powerPreference });
          if (firstSessionCreated) {
            onLog(
              'Note: ORT WebGPU locks env.webgpu.powerPreference when the first session is created; reload the page to guarantee a different adapter preference.'
            );
          }
        }

        if (!firstSessionCreated && (requestedConfig.powerPreference === 'high-performance' || requestedConfig.powerPreference === 'low-power')) {
          ort.env.webgpu.powerPreference = requestedConfig.powerPreference;
        }

        let bufferToLoad = providedBuffer;
        let modelLoadMs = 0;
        if (!bufferToLoad) {
          if (state.modelBuffer && state.activeModel?.id === modelSpec.id && state.activeModel?.dtype === modelSpec.dtype && !forceReload) {
            bufferToLoad = state.modelBuffer;
            modelLoadMs = state.modelLoadMs || 0;
          } else {
            onLog(`Fetching model "${modelSpec.displayName}" from ${modelSpec.url} ...`);
            const tLoad0 = performance.now();
            const response = await fetch(modelSpec.url, { cache: 'no-store' });
            if (!response.ok) {
              throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${modelSpec.url}`);
            }
            bufferToLoad = await response.arrayBuffer();
            modelLoadMs = performance.now() - tLoad0;
            onLog(
              `Model downloaded: ${bufferToLoad.byteLength.toLocaleString()} bytes (${(bufferToLoad.byteLength / 1024).toFixed(1)} KiB) in ${modelLoadMs.toFixed(2)} ms`
            );
          }
        }

        await evictCacheIfNeeded(cacheKey);

        const epConfig = {
          name: 'webgpu',
          preferredLayout: requestedConfig.preferredLayout,
          validationMode: requestedConfig.validationMode,
        };
        const sOpts = {
          executionProviders: [epConfig],
          graphOptimizationLevel: 'all',
        };
        if (requestedConfig.outputLocation === 'gpu-buffer') {
          sOpts.preferredOutputLocation = 'gpu-buffer';
        }

        onLog(
          `Creating InferenceSession for "${modelSpec.displayName}" (${modelSpec.scale}× ${modelSpec.architecture} ${modelSpec.dtype}) | pref=${requestedConfig.powerPreference}, layout=${requestedConfig.preferredLayout}, validation=${requestedConfig.validationMode}, out=${requestedConfig.outputLocation} ...`
        );
        const tInit0 = performance.now();
        const session = await ort.InferenceSession.create(bufferToLoad.slice(0), sOpts);
        const tInit1 = performance.now();
        firstSessionCreated = true;

        // Read ORT's active GPUDevice so WGSL shaders and fromGpuBuffer share the exact same device.
        const ortDevice = await Promise.resolve(ort.env.webgpu.device).catch(() => null);
        if (ortDevice && ortDevice !== gpuDevice) {
          gpuDevice = ortDevice;
          state.ortDeviceDetails = buildOrtDeviceDiagnostics(ortDevice);
          gpuDevice.lost?.then((info) => {
            if (state.ortDeviceDetails) {
              state.ortDeviceDetails = { ...state.ortDeviceDetails, deviceLost: true, lostReason: `${info.reason} (${info.message})` };
            }
            onLog(`WARNING — WebGPU device lost: ${info.reason} (${info.message})`);
            emit();
          });
        } else if (ortDevice) {
          state.ortDeviceDetails = buildOrtDeviceDiagnostics(ortDevice);
        }

        const inputNames = Array.from(session.inputNames);
        const outputNames = Array.from(session.outputNames);
        const resolvedInName = inputNames.includes(modelSpec.inputName) ? modelSpec.inputName : (inputNames[0] || EXPECTED_INPUT_NAME);
        const resolvedOutName = outputNames.includes(modelSpec.outputName) ? modelSpec.outputName : (outputNames[0] || EXPECTED_OUTPUT_NAME);

        // Keep only baseline buffer reference in state.modelBuffer (avoid pinning large optional buffers in RAM; IndexedDB holds them).
        state.modelBuffer = modelSpec.id === BASELINE_MODEL_ID ? bufferToLoad : null;

        const cacheEntry = {
          session,
          modelSpec: { ...modelSpec, inputName: resolvedInName, outputName: resolvedOutName },
          sessionConfig: { ...requestedConfig },
          modelBytes: bufferToLoad.byteLength,
          modelLoadMs,
          sessionInitMs: tInit1 - tInit0,
          inputNames,
          outputNames,
          inputName: resolvedInName,
          outputName: resolvedOutName,
        };
        sessionCache.set(cacheKey, cacheEntry);
        activateCacheEntry(cacheKey, cacheEntry);

        onLog(
          `Session initialized in ${cacheEntry.sessionInitMs.toFixed(2)} ms | model=${modelSpec.id} | inputs=[${inputNames.join(', ')}] outputs=[${outputNames.join(', ')}]`
        );
        if (session.inputMetadata) {
          onLog(`Input metadata: ${JSON.stringify(session.inputMetadata)}`);
        }
        if (session.outputMetadata) {
          onLog(`Output metadata: ${JSON.stringify(session.outputMetadata)}`);
        }

        return {
          modelId: modelSpec.id,
          modelBytes: cacheEntry.modelBytes,
          modelLoadMs: cacheEntry.modelLoadMs,
          sessionInitMs: cacheEntry.sessionInitMs,
          inputNames,
          outputNames,
          reused: false,
          cached: false,
        };
      } finally {
        state.sessionLoading = false;
        loadPromise = null;
        emit();
      }
    })();

    return loadPromise;
  }

  function getGpuDevice() {
    return gpuDevice;
  }

  /**
   * Run a serialized inference pass using the shared WebGPU session and invoke
   * `onOutput(outputData, meta)` synchronously while the output tensor is valid,
   * guaranteeing input & output tensor disposal right afterwards.
   *
   * Avoiding an intermediate RGBA allocation lets tiled reconstruction blend
   * raw float16 outputs directly in float32 precision with minimal memory churn.
   */
  function runWithRawOutput({ rgba, width, height, layoutMode = 'NCHW_HW', dtype: overrideDtype = null, onOutput }) {
    const task = async () => {
      if (!state.session) {
        throw new Error('Model session is not loaded. Load the WebGPU model first.');
      }

      const dtype = overrideDtype || state.activeModel?.dtype || 'float16';
      let inputTensor = null;
      let outputTensor = null;
      try {
        const sessionReused = state.runCount > 0;
        const tp0 = performance.now();
        const inputBuf = acquireInputBuffer(3 * width * height, dtype);
        const inDims = fillInputTensorBuffer(inputBuf, rgba, width, height, layoutMode, dtype);
        const tp1 = performance.now();
        inputTensor = new ort.Tensor(dtype, inputBuf, inDims);
        const tt1 = performance.now();
        const inType = inputTensor.type;

        const feeds = { [state.inputName]: inputTensor };
        const t0 = performance.now();
        const results = await state.session.run(feeds);
        const t1 = performance.now();
        const inferMs = t1 - t0;

        outputTensor = results[state.outputName];
        if (!outputTensor) {
          throw new Error(
            `Missing expected output "${state.outputName}". Returned outputs: [${Object.keys(results).join(', ')}]`
          );
        }

        const outDims = Array.from(outputTensor.dims);
        const outType = outputTensor.type;
        if (outType !== 'float16' && outType !== 'float32') {
          throw new Error(`Unsupported output tensor dtype "${outType}" (expected float16 or float32).`);
        }

        const tr0 = performance.now();
        const outputData = await outputTensor.getData();
        const tr1 = performance.now();

        state.runCount += 1;
        state.lastInferMs = inferMs;
        emit();

        const meta = {
          inDims,
          outDims,
          inType,
          outType,
          scale: state.activeModel?.scale || 2,
          inferMs,
          runCount: state.runCount,
          sessionReused,
          timing: {
            preprocessMs: tp1 - tp0,
            tensorCreateMs: tt1 - tp1,
            ortRunMs: t1 - t0,
            readbackMs: tr1 - tr0,
          },
        };
        return onOutput(outputData, meta);
      } finally {
        inputTensor?.dispose?.();
        outputTensor?.dispose?.();
      }
    };

    const next = state.inferenceChain.then(task, task);
    // Keep chain alive even if a single call rejects.
    state.inferenceChain = next.catch(() => {});
    return next;
  }

  /**
   * Run a serialized multi-input / multi-output WebGPU session call (e.g. for
   * recurrent Video Super-Resolution adapters such as AnimeSR v2).
   * Disposes all created input and output tensors before returning.
   */
  function runCustomSession({ feeds, outputNames = null, onOutputs }) {
    const task = async () => {
      if (!state.session) {
        throw new Error('Model session is not loaded. Load the WebGPU model first.');
      }

      const inTensors = [];
      let results = null;
      const outDataMap = {};
      try {
        const feedMap = {};
        for (const f of feeds) {
          const tensor = new ort.Tensor(f.dtype || state.activeModel?.dtype || 'float16', f.data, f.dims);
          inTensors.push(tensor);
          feedMap[f.name] = tensor;
        }

        const t0 = performance.now();
        results = await state.session.run(feedMap);
        const inferMs = performance.now() - t0;

        const targetNames = outputNames || state.outputNames;
        const tr0 = performance.now();
        for (const name of targetNames) {
          const t = results[name];
          if (!t) {
            throw new Error(`Missing expected output "${name}". Returned: [${Object.keys(results).join(', ')}]`);
          }
          outDataMap[name] = {
            data: await t.getData(),
            dims: Array.from(t.dims),
            type: t.type,
          };
        }
        const readbackMs = performance.now() - tr0;

        state.runCount += 1;
        state.lastInferMs = inferMs;
        emit();

        return onOutputs(outDataMap, {
          inferMs,
          readbackMs,
          runCount: state.runCount,
          scale: state.activeModel?.scale || 4,
        });
      } finally {
        for (const t of inTensors) {
          t?.dispose?.();
        }
        if (results) {
          for (const key of Object.keys(results)) {
            results[key]?.dispose?.();
          }
        }
      }
    };

    const next = state.inferenceChain.then(task, task);
    state.inferenceChain = next.catch(() => {});
    return next;
  }

  /**
   * Run serialized single-frame inference on the shared WebGPU session.
   * Serializing prevents concurrent ORT session.run() collisions when both
   * tabs exist in the same page.
   */
  function upscaleRgba({ rgba, width, height, layoutMode = 'NCHW_HW' }) {
    return runWithRawOutput({
      rgba,
      width,
      height,
      layoutMode,
      onOutput(outputData, meta) {
        const decoded = decodeOutputTensorToRgba(outputData, meta.outDims, meta.outType);
        return {
          rgba: decoded.rgba,
          width: decoded.width,
          height: decoded.height,
          ...meta,
          stats: {
            minVal: decoded.minVal,
            maxVal: decoded.maxVal,
            nanCount: decoded.nanCount,
            infCount: decoded.infCount,
          },
        };
      },
    });
  }

  /**
   * Extract RGBA pixels from a WebCodecs VideoFrame (without closing it — the
   * caller retains ownership). Caller receives `{ rgba, width, height }`.
   */
  function extractVideoFrameRgba(videoFrame) {
    const width = videoFrame.displayWidth || videoFrame.codedWidth;
    const height = videoFrame.displayHeight || videoFrame.codedHeight;
    if (!width || !height) {
      throw new Error('VideoFrame has zero display dimensions.');
    }

    if (frameScratchCanvas.width !== width || frameScratchCanvas.height !== height) {
      frameScratchCanvas.width = width;
      frameScratchCanvas.height = height;
    }
    frameScratchCtx.drawImage(videoFrame, 0, 0, width, height);
    const imageData = frameScratchCtx.getImageData(0, 0, width, height);
    return { rgba: imageData.data, width, height };
  }

  /**
   * Extract RGBA pixels from a WebCodecs VideoFrame (without closing it — the
   * caller retains ownership) and run inference using the shared session.
   */
  async function upscaleVideoFrame(videoFrame, { layoutMode = 'NCHW_HW' } = {}) {
    const { rgba, width, height } = extractVideoFrameRgba(videoFrame);
    const result = await upscaleRgba({
      rgba,
      width,
      height,
      layoutMode,
    });
    return {
      ...result,
      srcWidth: width,
      srcHeight: height,
      srcRgba: rgba,
    };
  }

  /**
   * Run a serialized GPU-resident tile inference pass using an external GPUBuffer
   * wrapped with `ort.Tensor.fromGpuBuffer`. Requires a session created with
   * `outputLocation: 'gpu-buffer'` so outputs stay on GPU until the caller runs
   * its own blend/pack compute shaders.
   */
  function runWithGpuBuffer({ inputBuffer, width, height, dtype: overrideDtype = null, onGpuOutput }) {
    const task = async () => {
      if (!state.session) {
        throw new Error('Model session is not loaded. Load the WebGPU model first.');
      }
      if (state.sessionConfig.outputLocation !== 'gpu-buffer') {
        throw new Error('Shared session must be initialized with outputLocation: "gpu-buffer" for GPU-side tiled pipeline.');
      }

      const dtype = overrideDtype || state.activeModel?.dtype || 'float16';
      let inputTensor = null;
      let outputTensor = null;
      try {
        const tt0 = performance.now();
        inputTensor = ort.Tensor.fromGpuBuffer(inputBuffer, {
          dataType: dtype,
          dims: [1, 3, height, width],
        });
        const tt1 = performance.now();

        const t0 = performance.now();
        const results = await state.session.run({ [state.inputName]: inputTensor });
        const t1 = performance.now();

        outputTensor = results[state.outputName];
        if (!outputTensor) {
          throw new Error(`Missing expected output "${state.outputName}".`);
        }
        if (outputTensor.location !== 'gpu-buffer' || !outputTensor.gpuBuffer) {
          throw new Error(`Expected gpu-buffer output tensor, got location="${outputTensor.location}".`);
        }

        const outDims = Array.from(outputTensor.dims);
        state.runCount += 1;
        state.lastInferMs = t1 - t0;
        emit();

        return await onGpuOutput(outputTensor.gpuBuffer, {
          inDims: [1, 3, height, width],
          outDims,
          inType: dtype,
          outType: outputTensor.type,
          scale: state.activeModel?.scale || 2,
          inferMs: t1 - t0,
          tensorCreateMs: tt1 - tt0,
          runCount: state.runCount,
        });
      } finally {
        inputTensor?.dispose?.();
        outputTensor?.dispose?.();
      }
    };

    const next = state.inferenceChain.then(task, task);
    state.inferenceChain = next.catch(() => {});
    return next;
  }

  return {
    probeWebGPU,
    loadModel,
    releaseSession,
    releaseAllSessions,
    getActiveModel,
    getGpuDevice,
    runWithRawOutput,
    runCustomSession,
    runWithGpuBuffer,
    upscaleRgba,
    extractVideoFrameRgba,
    upscaleVideoFrame,
    releaseScratchBuffers,
    getState,
    subscribe,
    extractOrtErrorHint,
  };
}
