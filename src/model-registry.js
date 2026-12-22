import registryData from '../models/upscale/registry.json';

export const DEFAULT_BASELINE_MODEL_ID = registryData.defaultModelId || '2x-modernspanimation-v2';

export const MODEL_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'general', label: 'General / Realistic' },
  { id: 'anime', label: 'Anime' },
  { id: 'animation', label: 'Animation' },
  { id: 'detail-recovery', label: 'Detail Recovery' },
];

const CATEGORY_LABELS = Object.fromEntries(MODEL_CATEGORIES.map((c) => [c.id, c.label]));

const VALID_COMPATIBILITY = new Set(['verified', 'pending', 'experimental', 'unsupported']);
const VALID_ADAPTERS = new Set(['sisr-tiled', 'animesr-recurrent', 'unsupported']);
const SHA256_RE = /^[a-f0-9]{64}$/i;

// Optional external model host base URL (e.g. Cloudflare R2 bucket custom domain).
// When unset, resolves against local `/models/...`.
let configuredBaseUrl = (import.meta.env?.VITE_MODEL_BASE_URL || '').replace(/\/+$/, '');

export function setModelBaseUrl(baseUrl) {
  configuredBaseUrl = String(baseUrl || '').replace(/\/+$/, '');
}

export function getModelBaseUrl() {
  return configuredBaseUrl;
}

export function getCategoryLabel(categoryId) {
  return CATEGORY_LABELS[categoryId] || categoryId;
}

/**
 * Resolve a registry model's download URL for either local static hosting
 * (`/models/upscale/...`) or Cloudflare R2 / external CDN (`VITE_MODEL_BASE_URL`).
 * Bundled baseline stays local so first-run works offline on Cloudflare Pages.
 */
export function resolveModelDownloadUrl(entry, overrideBaseUrl = null) {
  if (!entry || !entry.relativePath) return null;
  if (entry.directDownloadUrl) return entry.directDownloadUrl;
  const base = overrideBaseUrl !== null ? String(overrideBaseUrl).replace(/\/+$/, '') : configuredBaseUrl;
  if (entry.bundled || !base) {
    return `/models/${entry.relativePath.replace(/^\/+/, '')}`;
  }
  return `${base}/models/${entry.relativePath.replace(/^\/+/, '')}`;
}

export function isModelSelectable(entry) {
  return Boolean(entry && entry.compatibilityStatus === 'verified' && entry.format === 'onnx' && entry.relativePath);
}

/**
 * Validate a single model registry entry strictly — used by automated tests
 * to guarantee no missing metadata, invalid hashes, or fake compatibility flags.
 */
export function validateRegistryEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== 'object') return ['Entry must be an object.'];
  for (const field of ['id', 'displayName', 'description', 'author', 'architecture', 'category', 'format', 'license', 'attribution', 'backend']) {
    if (!entry[field] || typeof entry[field] !== 'string') {
      errors.push(`Missing or invalid string field "${field}".`);
    }
  }
  if (!Number.isInteger(entry.scale) || entry.scale < 1 || entry.scale > 8) {
    errors.push(`Invalid scale factor: ${entry.scale}`);
  }
  if (!VALID_COMPATIBILITY.has(entry.compatibilityStatus)) {
    errors.push(`Invalid compatibilityStatus: ${entry.compatibilityStatus}`);
  }
  if (!VALID_ADAPTERS.has(entry.adapter)) {
    errors.push(`Invalid adapter: ${entry.adapter}`);
  }
  if (!Number.isFinite(entry.downloadSizeBytes) || entry.downloadSizeBytes <= 0) {
    errors.push(`Invalid downloadSizeBytes: ${entry.downloadSizeBytes}`);
  }
  if (entry.compatibilityStatus === 'verified') {
    if (entry.format !== 'onnx') errors.push('Verified browser model must have format "onnx".');
    if (entry.backend !== 'webgpu') errors.push('Verified browser model must have backend "webgpu".');
    if (!entry.relativePath) errors.push('Verified model must define relativePath.');
    if (!entry.sha256 || !SHA256_RE.test(entry.sha256)) {
      errors.push(`Verified model must have a valid 64-hex SHA-256 checksum (got ${entry.sha256}).`);
    }
    if (!Array.isArray(entry.inputs) || entry.inputs.length === 0) {
      errors.push('Verified model must declare input tensors.');
    }
    if (!Array.isArray(entry.outputs) || entry.outputs.length === 0) {
      errors.push('Verified model must declare output tensors.');
    }
  }
  return errors;
}

export function getAllModels(overrideBaseUrl = null) {
  return (registryData.models || []).map((raw) => ({
    ...raw,
    downloadUrl: resolveModelDownloadUrl(raw, overrideBaseUrl),
    url: resolveModelDownloadUrl(raw, overrideBaseUrl),
    dtype: raw.precision,
    selectable: isModelSelectable(raw),
  }));
}

export function getModelById(modelId, overrideBaseUrl = null) {
  const found = (registryData.models || []).find((m) => m.id === modelId);
  if (!found) return null;
  const downloadUrl = resolveModelDownloadUrl(found, overrideBaseUrl);
  return {
    ...found,
    downloadUrl,
    url: downloadUrl,
    dtype: found.precision,
    selectable: isModelSelectable(found),
  };
}

export function getModelsByCategory(categoryId = 'all', overrideBaseUrl = null) {
  const all = getAllModels(overrideBaseUrl);
  if (!categoryId || categoryId === 'all') return all;
  return all.filter((m) => m.category === categoryId);
}

export function getDefaultModel(overrideBaseUrl = null) {
  return getModelById(DEFAULT_BASELINE_MODEL_ID, overrideBaseUrl) || getAllModels(overrideBaseUrl)[0];
}

export function getRegistrySummary() {
  const all = getAllModels();
  return {
    schemaVersion: registryData.schemaVersion,
    total: all.length,
    verified: all.filter((m) => m.compatibilityStatus === 'verified').length,
    pending: all.filter((m) => m.compatibilityStatus === 'pending').length,
    unsupported: all.filter((m) => m.compatibilityStatus === 'unsupported').length,
  };
}
