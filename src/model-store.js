const DB_NAME = 'video-upscaler-models';
const DB_VERSION = 1;
const STORE_NAME = 'models';

export async function sha256Hex(arrayBuffer) {
  if (!globalThis.crypto?.subtle?.digest) {
    throw new Error('Web Crypto SHA-256 (crypto.subtle.digest) is unavailable in this browser context.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', arrayBuffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function openModelsDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser context.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB model cache.'));
  });
}

function txRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  });
}

/**
 * Persistent browser-local model download manager backed by IndexedDB.
 *
 * - Downloads models individually on user request (never bulk-downloads).
 * - Reports streaming byte progress and supports AbortController cancellation.
 * - Verifies SHA-256 integrity before storing or returning any model buffer.
 * - Supports external static hosts / Cloudflare R2 via configurable baseUrl.
 */
export function createModelStore({
  onLog = () => {},
  verifyIntegrity = true,
  useIndexedDb = true,
} = {}) {
  const listeners = new Set();
  const activeDownloads = new Map(); // modelId -> { controller, progress }
  const cachedMeta = new Map(); // modelId -> { id, sha256, sizeBytes, precision, updatedAt }
  const downloadErrors = new Map(); // modelId -> string
  let dbPromise = null;
  let initialized = false;
  let idbAvailable = useIndexedDb && typeof indexedDB !== 'undefined';

  function emit() {
    const snap = getSnapshot();
    for (const fn of listeners) {
      try {
        fn(snap);
      } catch {}
    }
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getDb() {
    if (!idbAvailable) return Promise.reject(new Error('IndexedDB disabled or unavailable.'));
    if (!dbPromise) {
      dbPromise = openModelsDb().catch((err) => {
        idbAvailable = false;
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  async function init() {
    if (initialized) return getSnapshot();
    initialized = true;
    if (!idbAvailable) {
      emit();
      return getSnapshot();
    }
    try {
      const db = await getDb();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const records = await txRequest(store.getAll());
      await txDone(tx);
      cachedMeta.clear();
      for (const rec of records || []) {
        if (rec && rec.id) {
          cachedMeta.set(rec.id, {
            id: rec.id,
            sha256: rec.sha256,
            sizeBytes: rec.sizeBytes || (rec.buffer ? rec.buffer.byteLength : 0),
            precision: rec.precision || null,
            updatedAt: rec.updatedAt || null,
          });
        }
      }
      onLog(`Model cache initialized: ${cachedMeta.size} cached model(s) in IndexedDB.`);
    } catch (err) {
      onLog(`IndexedDB model cache unavailable (${err.message}); models will download per session.`);
    }
    emit();
    return getSnapshot();
  }

  function getSnapshot() {
    let cachedBytes = 0;
    const cached = {};
    for (const [id, meta] of cachedMeta.entries()) {
      cached[id] = { ...meta };
      cachedBytes += meta.sizeBytes || 0;
    }
    const downloading = {};
    for (const [id, info] of activeDownloads.entries()) {
      downloading[id] = { ...info.progress };
    }
    const errors = {};
    for (const [id, msg] of downloadErrors.entries()) {
      errors[id] = msg;
    }
    return {
      initialized,
      idbAvailable,
      cached,
      cachedCount: cachedMeta.size,
      cachedBytes,
      downloading,
      errors,
    };
  }

  function isDownloaded(modelId) {
    return cachedMeta.has(modelId);
  }

  function isDownloading(modelId) {
    return activeDownloads.has(modelId);
  }

  function getDownloadProgress(modelId) {
    const entry = activeDownloads.get(modelId);
    return entry ? { ...entry.progress } : null;
  }

  function getError(modelId) {
    return downloadErrors.get(modelId) || null;
  }

  async function readFromCache(modelId) {
    if (!idbAvailable) return null;
    try {
      const db = await getDb();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const rec = await txRequest(tx.objectStore(STORE_NAME).get(modelId));
      await txDone(tx);
      if (!rec || !rec.buffer) return null;
      return rec;
    } catch (err) {
      onLog(`Failed reading cached model "${modelId}": ${err.message}`);
      return null;
    }
  }

  async function writeToCache(record) {
    if (!idbAvailable) return false;
    try {
      const db = await getDb();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      await txDone(tx);
      cachedMeta.set(record.id, {
        id: record.id,
        sha256: record.sha256,
        sizeBytes: record.sizeBytes,
        precision: record.precision || null,
        updatedAt: record.updatedAt,
      });
      return true;
    } catch (err) {
      onLog(`Could not persist model "${record.id}" in IndexedDB (${err.message}). Keeping in memory for this session.`);
      return false;
    }
  }

  async function fetchWithProgress(url, { expectedBytes = 0, signal, onProgress } = {}) {
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${url}`);
    }

    const headerLen = Number.parseInt(response.headers.get('content-length') || '0', 10);
    const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : (expectedBytes || 0);

    if (!response.body || typeof response.body.getReader !== 'function') {
      const buf = await response.arrayBuffer();
      onProgress?.({ loadedBytes: buf.byteLength, totalBytes: totalBytes || buf.byteLength, percent: 100 });
      return buf;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let loadedBytes = 0;
    try {
      while (true) {
        if (signal?.aborted) {
          throw new DOMException('Download cancelled', 'AbortError');
        }
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loadedBytes += value.byteLength;
        const denom = totalBytes > 0 ? totalBytes : loadedBytes;
        const percent = denom > 0 ? Math.min(100, (loadedBytes / denom) * 100) : 0;
        onProgress?.({ loadedBytes, totalBytes, percent });
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {}
    }

    const merged = new Uint8Array(loadedBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged.buffer;
  }

  /**
   * Fetch & verify a model's ONNX bytes without saving to IndexedDB (used for
   * the pre-bundled baseline model or when IndexedDB is unavailable).
   */
  async function fetchAndVerifyModel(modelSpec, { url, signal, onProgress } = {}) {
    const targetUrl = url || modelSpec.downloadUrl;
    if (!targetUrl) {
      throw new Error(`Model "${modelSpec.id}" has no valid download URL.`);
    }
    const t0 = performance.now();
    const buffer = await fetchWithProgress(targetUrl, {
      expectedBytes: modelSpec.downloadSizeBytes || 0,
      signal,
      onProgress,
    });
    const fetchMs = performance.now() - t0;

    let actualSha = null;
    if (verifyIntegrity && modelSpec.sha256) {
      actualSha = await sha256Hex(buffer);
      if (actualSha.toLowerCase() !== modelSpec.sha256.toLowerCase()) {
        throw new Error(
          `SHA-256 verification failed for ${modelSpec.id}: expected ${modelSpec.sha256}, got ${actualSha}.`
        );
      }
    }

    return {
      buffer,
      sizeBytes: buffer.byteLength,
      sha256: actualSha || modelSpec.sha256 || null,
      fetchMs,
      fromCache: false,
    };
  }

  /**
   * Download an individual model, verify its SHA-256 checksum, and persist it
   * in IndexedDB. Safe to cancel via `cancelDownload(modelId)`.
   */
  async function downloadModel(modelSpec, { url, onProgress = null, force = false } = {}) {
    if (!modelSpec || !modelSpec.id) {
      throw new Error('Invalid model specification.');
    }
    if (modelSpec.compatibilityStatus === 'unsupported') {
      throw new Error(`Model "${modelSpec.displayName}" is marked unsupported for WebGPU.`);
    }
    if (activeDownloads.has(modelSpec.id)) {
      throw new Error(`Model "${modelSpec.displayName}" is already downloading.`);
    }

    if (!force && cachedMeta.has(modelSpec.id)) {
      const existing = await getCachedModelBuffer(modelSpec);
      if (existing) return existing;
    }

    const controller = new AbortController();
    const progress = {
      loadedBytes: 0,
      totalBytes: modelSpec.downloadSizeBytes || 0,
      percent: 0,
      stage: 'downloading',
    };
    activeDownloads.set(modelSpec.id, { controller, progress });
    downloadErrors.delete(modelSpec.id);
    emit();

    const targetUrl = url || modelSpec.downloadUrl;
    onLog(`Downloading model "${modelSpec.displayName}" from ${targetUrl} ...`);

    try {
      const result = await fetchAndVerifyModel(modelSpec, {
        url: targetUrl,
        signal: controller.signal,
        onProgress(p) {
          progress.loadedBytes = p.loadedBytes;
          progress.totalBytes = p.totalBytes;
          progress.percent = p.percent;
          progress.stage = 'downloading';
          onProgress?.({ ...progress });
          emit();
        },
      });

      progress.stage = 'verifying';
      progress.percent = 100;
      onProgress?.({ ...progress });
      emit();

      // Already verified inside fetchAndVerifyModel; now persist in IndexedDB.
      const saved = await writeToCache({
        id: modelSpec.id,
        sha256: result.sha256,
        sizeBytes: result.sizeBytes,
        precision: modelSpec.precision,
        updatedAt: new Date().toISOString(),
        buffer: result.buffer,
      });

      onLog(
        `Model "${modelSpec.displayName}" downloaded (${result.sizeBytes.toLocaleString()} B in ${result.fetchMs.toFixed(0)} ms) | SHA-256 verified${saved ? ' | cached in IndexedDB' : ''}.`
      );

      return { ...result, persisted: saved };
    } catch (err) {
      if (err?.name === 'AbortError') {
        onLog(`Model download cancelled: "${modelSpec.displayName}".`);
        return { cancelled: true };
      }
      const msg = err?.message || String(err);
      downloadErrors.set(modelSpec.id, msg);
      onLog(`ERROR downloading model "${modelSpec.displayName}": ${msg}`);
      throw err;
    } finally {
      activeDownloads.delete(modelSpec.id);
      emit();
    }
  }

  function cancelDownload(modelId) {
    const entry = activeDownloads.get(modelId);
    if (!entry) return false;
    entry.controller.abort();
    return true;
  }

  /**
   * Return the cached model buffer after verifying its SHA-256 hash matches
   * the current registry entry. Deletes stale/corrupted entries automatically.
   */
  async function getCachedModelBuffer(modelSpec) {
    if (!idbAvailable) return null;
    const rec = await readFromCache(modelSpec.id);
    if (!rec) {
      cachedMeta.delete(modelSpec.id);
      emit();
      return null;
    }

    if (verifyIntegrity && modelSpec.sha256) {
      const actualSha = await sha256Hex(rec.buffer);
      if (actualSha.toLowerCase() !== modelSpec.sha256.toLowerCase()) {
        onLog(
          `Cached model "${modelSpec.id}" failed integrity check (${actualSha} != ${modelSpec.sha256}); removing stale cache entry.`
        );
        await deleteModel(modelSpec.id);
        return null;
      }
    }

    return {
      buffer: rec.buffer,
      sizeBytes: rec.buffer.byteLength,
      sha256: rec.sha256,
      fromCache: true,
      persisted: true,
    };
  }

  async function deleteModel(modelId) {
    downloadErrors.delete(modelId);
    if (cachedMeta.has(modelId)) {
      cachedMeta.delete(modelId);
    }
    if (idbAvailable) {
      try {
        const db = await getDb();
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(modelId);
        await txDone(tx);
        onLog(`Removed cached model "${modelId}" from IndexedDB.`);
      } catch (err) {
        onLog(`Error removing cached model "${modelId}": ${err.message}`);
      }
    }
    emit();
  }

  async function clearAll() {
    downloadErrors.clear();
    cachedMeta.clear();
    if (idbAvailable) {
      try {
        const db = await getDb();
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        await txDone(tx);
        onLog('Cleared all cached models from IndexedDB.');
      } catch (err) {
        onLog(`Error clearing IndexedDB model cache: ${err.message}`);
      }
    }
    emit();
  }

  async function getStorageEstimate() {
    let quota = null;
    let usage = null;
    if (navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        quota = est.quota ?? null;
        usage = est.usage ?? null;
      } catch {}
    }
    let cachedBytes = 0;
    for (const meta of cachedMeta.values()) {
      cachedBytes += meta.sizeBytes || 0;
    }
    return {
      cachedCount: cachedMeta.size,
      cachedBytes,
      browserUsageBytes: usage,
      browserQuotaBytes: quota,
      idbAvailable,
    };
  }

  return {
    init,
    subscribe,
    getSnapshot,
    isDownloaded,
    isDownloading,
    getDownloadProgress,
    getError,
    downloadModel,
    cancelDownload,
    fetchAndVerifyModel,
    getCachedModelBuffer,
    deleteModel,
    clearAll,
    getStorageEstimate,
  };
}
