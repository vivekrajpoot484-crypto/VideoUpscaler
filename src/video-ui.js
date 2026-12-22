import { inspectVideoFile, startVideoDecode } from './video-decoder.js';
import {
  EXPORT_PROFILES,
  checkAudioCompatibility,
  probeAllExportProfiles,
} from './video-encoder.js';
import { startVideoExport } from './export-pipeline.js';
import {
  getAllModels,
  getCategoryLabel,
  getDefaultModel,
  getModelById,
  isModelSelectable,
} from './model-registry.js';

// Verified AMD RDNA-3 RIFE v4.9 ensemble reference timings (per interpolated frame).
const RIFE_BENCHMARKS = [
  { width: 320, height: 180, pixels: 320 * 180, medianMs: 138 },
  { width: 640, height: 360, pixels: 640 * 360, medianMs: 508 },
  { width: 1280, height: 720, pixels: 1280 * 720, medianMs: 2393 },
];

const SUPPORTED_FPS_MODES = [
  { value: '24-48', src: 24, out: 48 },
  { value: '30-60', src: 30, out: 60 },
  { value: '60-120', src: 60, out: 120 },
];

const QUALITY_LABELS = {
  compact: 'Compact',
  balanced: 'Balanced',
  high: 'High',
};

const PIPELINE_LABELS = {
  'cpu-tiled': 'CPU Tiled',
  'gpu-tiled': 'GPU-Buffer Tiled',
};

const BLEND_LABELS = {
  linear: 'Linear feather',
  crop: 'Hard crop',
};

/**
 * Derive honest source/output frame-rate information for 2x interpolation.
 * Preserved export used by unit tests (web/test/ui-phase4c.html).
 */
export function computeInterpolationFpsInfo(meta, selectedPreset = 'auto') {
  if (!meta) {
    return {
      pillText: 'Source FPS: upload a video',
      pillTone: '',
      suggestedPreset: 'auto',
      note: 'Upload a video to detect source frame rate.',
      invalidFps: false,
      isVfr: false,
      outFpsForProbe: 60,
    };
  }

  const fps = meta.fps;
  if (!Number.isFinite(fps) || fps <= 0) {
    return {
      pillText: 'Source FPS: unknown (timestamps used)',
      pillTone: 'vfr',
      suggestedPreset: 'auto',
      note: 'Source frame rate could not be determined reliably. Output timing will be derived directly from actual decoded frame timestamps (no synthetic rate assumed).',
      invalidFps: false,
      isVfr: true,
      outFpsForProbe: 60,
    };
  }

  if (fps > 120) {
    return {
      pillText: `Source FPS: ${fps.toFixed(2)} (invalid/unsupported)`,
      pillTone: 'vfr',
      suggestedPreset: 'auto',
      note: `Detected frame rate (${fps.toFixed(2)} fps) exceeds the supported 60 → 120 FPS range for 2× interpolation.`,
      invalidFps: true,
      isVfr: meta.isCfr === false,
      outFpsForProbe: Math.min(240, fps),
    };
  }

  const isVfr = meta.isCfr === false;
  if (isVfr) {
    return {
      pillText: `Est. ~${fps.toFixed(2)} fps (VFR)`,
      pillTone: 'vfr',
      suggestedPreset: 'auto',
      note: `Estimated average ~${fps.toFixed(2)} fps (variable frame rate). Output preserves actual variable frame intervals by placing one midpoint frame between each valid pair — never forced CFR or metadata-only.`,
      invalidFps: false,
      isVfr: true,
      outFpsForProbe: Math.min(240, fps * 2),
    };
  }

  const roundedLabel = Math.abs(fps - Math.round(fps)) < 0.01 ? String(Math.round(fps)) : fps.toFixed(3);
  const outFps = fps * 2;
  const outLabel = Math.abs(outFps - Math.round(outFps)) < 0.02 ? String(Math.round(outFps)) : outFps.toFixed(3);
  const matched = SUPPORTED_FPS_MODES.find((m) => Math.abs(fps - m.src) <= 0.5) || null;
  const suggestedPreset = matched ? matched.value : 'auto';

  let note = `Detected ${roundedLabel} fps (CFR) → ~${outLabel} fps via 2× midpoint frames generated from actual timestamps.`;
  if (selectedPreset && selectedPreset !== 'auto') {
    const picked = SUPPORTED_FPS_MODES.find((m) => m.value === selectedPreset);
    if (picked && (!matched || matched.value !== picked.value)) {
      note = `Detected ${roundedLabel} fps (CFR). Selection "${picked.src} → ${picked.out} FPS" does not match source rate; interpolation always inserts 1 frame per valid pair (~${outLabel} fps from actual timestamps), never metadata-only.`;
    }
  }

  return {
    pillText: `Detected: ${roundedLabel} fps (CFR) → ~${outLabel} fps`,
    pillTone: 'cfr',
    suggestedPreset,
    note,
    invalidFps: false,
    isVfr: false,
    outFpsForProbe: Math.min(240, outFps),
  };
}

/**
 * Estimate RIFE-only processing duration without blocking the main thread.
 * Preserved export used by unit tests (web/test/ui-phase4c.html).
 */
export function estimateInterpolationTime(meta, lastInferMs = null, lastMeasuredRes = null) {
  const refLine = 'Verified AMD RDNA-3 reference (per interpolated frame, not real-time): 320×180 ~138 ms · 640×360 ~508 ms · 1280×720 ~2393 ms.';
  if (!meta || !Number.isFinite(meta.displayWidth) || !Number.isFinite(meta.displayHeight)) {
    return refLine;
  }

  const pixels = meta.displayWidth * meta.displayHeight;
  const resKey = `${meta.displayWidth}x${meta.displayHeight}`;
  let perFrameMs = null;
  let source = '';

  if (Number.isFinite(lastInferMs) && lastInferMs > 0 && lastMeasuredRes === resKey) {
    perFrameMs = lastInferMs;
    source = 'last measured frame inference';
  } else {
    let nearest = RIFE_BENCHMARKS[0];
    let bestRatio = Infinity;
    for (const ref of RIFE_BENCHMARKS) {
      const ratio = Math.max(pixels / ref.pixels, ref.pixels / pixels);
      if (ratio < bestRatio) {
        bestRatio = ratio;
        nearest = ref;
      }
    }
    perFrameMs = nearest.medianMs * (pixels / nearest.pixels);
    source = `AMD RDNA-3 ${nearest.width}×${nearest.height} reference (${nearest.medianMs} ms/frame)`;
  }

  if (!Number.isFinite(meta.totalFrames) || meta.totalFrames <= 1) {
    return `Estimate only (RIFE inference, ${source}): ~${perFrameMs.toFixed(0)} ms per interpolated frame. Total frame count unknown. Actual time also depends on decoding, upscaling, encoding, resolution, and hardware.`;
  }

  const pairCount = meta.totalFrames - 1;
  const totalSec = (perFrameMs * pairCount) / 1000;
  const totalText = totalSec < 60
    ? `~${totalSec.toFixed(1)} s`
    : `~${Math.floor(totalSec / 60)}m ${Math.round(totalSec % 60)}s`;
  return `Estimate only (RIFE inference, ${source}): ${totalText} for up to ${pairCount.toLocaleString()} interpolated frames (~${perFrameMs.toFixed(0)} ms/frame at ${resKey}). Actual time also depends on decoding, upscaling, encoding, scene cuts, and your hardware. Not real-time.`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes.toLocaleString()} B`;
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return 'Unknown';
  if (sec < 60) return `${sec.toFixed(2)} s`;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}m ${s.toFixed(1)}s`;
}

function setBadge(node, text, tone = 'idle') {
  if (!node) return;
  node.textContent = text;
  node.className = `panel-badge ${tone}`;
}

export function initVideoUpscaler({
  engine,
  tiledUpscaler,
  gpuPipeline,
  animeAdapter = null,
  modelStore = null,
  onLog = () => {},
  onShowError = () => {},
  onClearError = () => {},
  onShowWarning = () => {},
  onHideWarning = () => {},
  onModelStatusChip = () => {},
}) {
  const initialModel = getDefaultModel();
  const state = {
    file: null,
    objectUrl: null,
    meta: null,
    activeDecode: null,
    activeExport: null,
    activeAbort: null,
    running: false,
    exporting: false,
    processingCompleted: false,
    hasUpscaledFrame: false,
    previewMode: 'upscaled', // 'source' | 'upscaled'
    probedProfiles: [],
    exportBlobUrl: null,
    exportFilename: `output_${initialModel?.scale || 2}x.mp4`,
    lastModelError: null,
    activeModel: initialModel,
    activeCategory: 'all',
    loadingModelId: null,
    uploadToken: 0,
    config: {
      pipeline: 'cpu-tiled',
      tileSize: 256,
      overlap: 16,
      blendMode: 'linear',
      maxQueuedFrames: 4,
      pixelated: true,
    },
  };

  const el = {
    // Video workspace
    inputFile: document.getElementById('input-file'),
    dropZone: document.getElementById('drop-zone'),
    btnUpload: document.getElementById('btn-upload'),
    videoHeaderActions: document.getElementById('video-header-actions'),
    previewToggle: document.getElementById('preview-toggle'),
    btnViewSource: document.getElementById('btn-view-source'),
    btnViewUpscaled: document.getElementById('btn-view-upscaled'),
    btnReplace: document.getElementById('btn-replace'),
    btnRemove: document.getElementById('btn-remove'),
    videoState: document.getElementById('video-state'),
    vidPlayer: document.getElementById('vid-player'),
    vidCanvas: document.getElementById('vid-canvas'),
    videoName: document.getElementById('video-name'),
    videoContainer: document.getElementById('video-container'),
    videoResolution: document.getElementById('video-resolution'),
    videoFps: document.getElementById('video-fps'),
    videoDuration: document.getElementById('video-duration'),
    videoSize: document.getElementById('video-size'),
    videoCodec: document.getElementById('video-codec'),
    videoAudio: document.getElementById('video-audio'),
    videoDetails: document.getElementById('video-details'),

    // Processing workspace
    procStatusBadge: document.getElementById('proc-status-badge'),
    resOriginal: document.getElementById('res-original'),
    resOutput: document.getElementById('res-output'),
    factorValue: document.getElementById('factor-value'),
    procProgressBar: document.getElementById('proc-progress-bar'),
    procPct: document.getElementById('proc-pct'),
    procFrames: document.getElementById('proc-frames'),
    procFps: document.getElementById('proc-fps'),
    procStatus: document.getElementById('proc-status'),
    procPipeline: document.getElementById('proc-pipeline'),
    procHint: document.getElementById('proc-hint'),
    btnStart: document.getElementById('btn-start'),
    btnCancel: document.getElementById('btn-cancel'),
    procComplete: document.getElementById('proc-complete'),
    procCompleteText: document.getElementById('proc-complete-text'),

    // Model panel
    brandMark: document.getElementById('brand-mark'),
    modelThumb: document.getElementById('model-thumb'),
    modelName: document.getElementById('model-name'),
    modelFile: document.getElementById('model-file'),
    modelAuthor: document.getElementById('model-author'),
    modelStatus: document.getElementById('model-status'),
    modelScale: document.getElementById('model-scale'),
    modelArch: document.getElementById('model-arch'),
    modelRuntime: document.getElementById('model-runtime'),
    modelRuns: document.getElementById('model-runs'),
    modelNote: document.getElementById('model-note'),
    btnLoadModel: document.getElementById('btn-load-model'),
    btnUnloadModel: document.getElementById('btn-unload-model'),
    btnChangeModel: document.getElementById('btn-change-model'),
    btnSessionOptions: document.getElementById('btn-session-options'),
    modelConfigDrawer: document.getElementById('model-config-drawer'),
    modelSelect: document.getElementById('model-select'),
    modelPowerPref: document.getElementById('model-power-pref'),
    modelLayout: document.getElementById('model-layout'),
    modelValidation: document.getElementById('model-validation'),
    modelOutputLoc: document.getElementById('model-output-loc'),
    btnApplyModel: document.getElementById('btn-apply-model'),

    // Model browser modal
    browserModal: document.getElementById('model-browser-modal'),
    browserClose: document.getElementById('btn-close-browser'),
    browserClearCache: document.getElementById('btn-clear-model-cache'),
    browserStorageText: document.getElementById('model-storage-text'),
    browserFilters: document.getElementById('model-category-filters'),
    browserGrid: document.getElementById('model-browser-grid'),

    // Output settings
    expRes: document.getElementById('exp-res'),
    expSelectProfile: document.getElementById('exp-select-profile'),
    expSelectQuality: document.getElementById('exp-select-quality'),
    expAudioNote: document.getElementById('exp-audio-note'),
    expVideoOnlyWrap: document.getElementById('exp-video-only-wrap'),
    expChkVideoOnly: document.getElementById('exp-chk-video-only'),

    // Export panel
    expStatusBadge: document.getElementById('exp-status-badge'),
    expFormat: document.getElementById('exp-format'),
    expQuality: document.getElementById('exp-quality'),
    expStatus: document.getElementById('exp-status'),
    expSize: document.getElementById('exp-size'),
    expEncoder: document.getElementById('exp-encoder'),
    expProgressBar: document.getElementById('exp-progress-bar'),
    expPct: document.getElementById('exp-pct'),
    expFrames: document.getElementById('exp-frames'),
    btnExport: document.getElementById('btn-export'),
    btnExportCancel: document.getElementById('btn-export-cancel'),
    btnDownload: document.getElementById('btn-download'),
    exportComplete: document.getElementById('export-complete'),
    exportCompleteText: document.getElementById('export-complete-text'),

    // Advanced settings
    advSummary: document.getElementById('adv-summary'),
    advPipeline: document.getElementById('adv-pipeline'),
    advTileSize: document.getElementById('adv-tile-size'),
    advOverlap: document.getElementById('adv-overlap'),
    advBlend: document.getElementById('adv-blend'),
    advQueue: document.getElementById('adv-queue'),
    advPixelated: document.getElementById('adv-pixelated'),
    advStatus: document.getElementById('adv-status'),
    btnApplyAdvanced: document.getElementById('btn-apply-advanced'),
  };

  function getSelectedExportEntry() {
    const id = el.expSelectProfile?.value || 'mp4-avc';
    return state.probedProfiles.find((p) => p.profile.id === id) || null;
  }

  function getSelectedQuality() {
    return el.expSelectQuality?.value || 'balanced';
  }

  function getActiveScale() {
    return Number(state.activeModel?.scale || 2) || 2;
  }

  function getEffectiveOutputSpec() {
    const scale = getActiveScale();
    const baseW = state.meta?.displayWidth || 0;
    const baseH = state.meta?.displayHeight || 0;
    const fps = state.meta?.fps || 30;
    return { scale, outW: baseW * scale, outH: baseH * scale, outFps: fps };
  }

  function syncResolutionLabels() {
    const scale = getActiveScale();
    const scaleText = `${scale}×`;
    if (el.brandMark) el.brandMark.textContent = scaleText;
    if (el.factorValue) el.factorValue.textContent = scaleText;
    if (el.modelThumb) el.modelThumb.textContent = scaleText;
    if (el.modelScale) el.modelScale.textContent = scaleText;
    if (state.meta) {
      const outResText = `${state.meta.displayWidth * scale} × ${state.meta.displayHeight * scale}`;
      el.resOutput.textContent = outResText;
      el.expRes.textContent = `${outResText} px`;
    }
  }

  function syncPreviewView() {
    const showCanvas = state.hasUpscaledFrame && state.previewMode === 'upscaled';
    if (el.previewToggle) {
      el.previewToggle.hidden = !state.hasUpscaledFrame;
    }
    el.btnViewSource?.classList.toggle('active', !showCanvas);
    el.btnViewSource?.setAttribute('aria-pressed', String(!showCanvas));
    el.btnViewUpscaled?.classList.toggle('active', showCanvas);
    el.btnViewUpscaled?.setAttribute('aria-pressed', String(showCanvas));

    if (!state.meta) {
      el.vidPlayer.hidden = true;
      el.vidCanvas.hidden = true;
      return;
    }
    el.vidCanvas.hidden = !showCanvas;
    el.vidPlayer.hidden = showCanvas;
    el.vidCanvas.classList.toggle('pixelated', state.config.pixelated);
  }

  function syncConfigLabels() {
    const c = state.config;
    const isRecurrent = state.activeModel?.adapter === 'animesr-recurrent';
    const pipeLabel = isRecurrent ? 'Recurrent VSR Tiled' : (PIPELINE_LABELS[c.pipeline] || c.pipeline);
    const blendLabel = BLEND_LABELS[c.blendMode] || c.blendMode;
    el.procPipeline.textContent = `${pipeLabel} · ${c.tileSize}px`;
    el.advSummary.textContent = `${pipeLabel} · ${c.tileSize} px · ${c.overlap} px overlap · ${blendLabel} · Queue ${c.maxQueuedFrames}`;
    el.vidCanvas.classList.toggle('pixelated', c.pixelated);
  }

  function getModelUiStatus(spec, engState = engine.getState()) {
    if (spec.compatibilityStatus === 'unsupported' || !isModelSelectable(spec)) {
      return {
        status: 'unsupported',
        label: 'Unsupported',
        tone: 'err',
      };
    }
    if (modelStore?.isDownloading(spec.id)) {
      return {
        status: 'downloading',
        label: 'Downloading…',
        tone: 'pending',
      };
    }
    if (state.loadingModelId === spec.id || (engState.sessionLoading && state.activeModel?.id === spec.id)) {
      return {
        status: 'loading',
        label: 'Loading…',
        tone: 'pending',
      };
    }
    if (engState.session && engState.activeModel?.id === spec.id) {
      return {
        status: 'loaded',
        label: 'Loaded',
        tone: 'ok',
      };
    }
    if (modelStore?.getError(spec.id)) {
      return {
        status: 'failed',
        label: 'Failed',
        tone: 'err',
      };
    }
    if (spec.bundled || modelStore?.isDownloaded(spec.id)) {
      return {
        status: 'downloaded',
        label: spec.bundled ? 'Bundled' : 'Downloaded',
        tone: 'ok',
      };
    }
    return {
      status: 'available',
      label: 'Available',
      tone: 'idle',
    };
  }

  function syncModelSelectDropdown() {
    if (!el.modelSelect) return;
    const available = getAllModels().filter((m) => isModelSelectable(m) && (m.bundled || modelStore?.isDownloaded(m.id)));
    const prev = state.activeModel?.id || getDefaultModel()?.id;
    el.modelSelect.innerHTML = '';
    for (const m of available) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.displayName} (${m.scale}× · ${m.precision.toUpperCase()})`;
      if (m.id === prev) opt.selected = true;
      el.modelSelect.appendChild(opt);
    }
  }

  function renderModelBrowser() {
    if (!el.browserGrid) return;
    const engState = engine.getState();
    const busyAny = state.running || state.exporting;
    const snap = modelStore ? modelStore.getSnapshot() : { cachedCount: 0, cachedBytes: 0 };

    if (el.browserStorageText) {
      el.browserStorageText.textContent = `Cache: ${formatBytes(snap.cachedBytes)} · ${snap.cachedCount} downloaded`;
    }
    if (el.browserClearCache) {
      el.browserClearCache.disabled = busyAny || snap.cachedCount === 0;
    }

    const models = getAllModels().filter((m) => state.activeCategory === 'all' || m.category === state.activeCategory);
    el.browserGrid.innerHTML = '';

    for (const m of models) {
      const st = getModelUiStatus(m, engState);
      const isActive = state.activeModel?.id === m.id;
      const isCached = Boolean(modelStore?.isDownloaded(m.id));
      const dlProgress = modelStore?.getDownloadProgress(m.id);
      const dlErr = modelStore?.getError(m.id);

      const card = document.createElement('article');
      card.className = 'model-card';
      if (isActive && st.status !== 'unsupported') card.classList.add('active-model');
      if (st.status === 'unsupported') card.classList.add('unsupported-model');
      card.dataset.modelId = m.id;

      const top = document.createElement('div');
      top.className = 'model-card-top';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'model-card-title-wrap';
      const scaleTag = document.createElement('span');
      scaleTag.className = 'model-scale-tag';
      scaleTag.textContent = `${m.scale}×`;
      const title = document.createElement('h3');
      title.className = 'model-card-title';
      title.textContent = m.displayName;
      title.title = m.displayName;
      titleWrap.append(scaleTag, title);

      const badge = document.createElement('span');
      badge.className = `panel-badge ${st.tone}`;
      badge.textContent = st.label;
      top.append(titleWrap, badge);

      const desc = document.createElement('p');
      desc.className = 'model-card-desc';
      desc.textContent = m.description;

      const specs = document.createElement('div');
      specs.className = 'model-card-specs';
      const precLabel = m.precision === 'float16' ? 'FP16' : 'FP32';
      specs.textContent = `${getCategoryLabel(m.category)} · ${m.architecture} · ${precLabel} · ${formatBytes(m.downloadSizeBytes)}`;

      const attr = document.createElement('div');
      attr.className = 'model-card-attr';
      attr.textContent = `${m.author} · License: ${m.license}`;

      card.append(top, desc, specs, attr);

      if (m.adapter === 'animesr-recurrent') {
        const note = document.createElement('div');
        note.className = 'model-card-note';
        note.textContent = 'Recurrent VSR: uses per-tile temporal state (CPU-orchestrated WebGPU).';
        card.appendChild(note);
      }

      if (st.status === 'unsupported') {
        const note = document.createElement('div');
        note.className = 'model-card-note';
        note.textContent = m.compatibilityNotes || 'Not supported on WebGPU.';
        card.appendChild(note);
      }

      if (st.status === 'downloading' && dlProgress) {
        const pWrap = document.createElement('div');
        pWrap.className = 'model-card-progress';
        const metaRow = document.createElement('div');
        metaRow.className = 'progress-meta-row';
        const pct = Math.round(dlProgress.percent || 0);
        const stageText = dlProgress.stage === 'verifying' ? 'Verifying SHA-256…' : `${pct}%`;
        metaRow.innerHTML = `<span class="progress-pct">${stageText}</span><span class="progress-frames">${formatBytes(dlProgress.loadedBytes)} / ${formatBytes(dlProgress.totalBytes || m.downloadSizeBytes)}</span>`;
        const track = document.createElement('div');
        track.className = 'progress-track';
        const bar = document.createElement('div');
        bar.className = 'progress-bar';
        bar.style.width = `${Math.min(100, Math.max(0, dlProgress.percent || 0)).toFixed(1)}%`;
        track.appendChild(bar);
        pWrap.append(metaRow, track);
        card.appendChild(pWrap);
      }

      if (st.status === 'failed' && dlErr) {
        const errDiv = document.createElement('div');
        errDiv.className = 'model-card-error';
        errDiv.textContent = dlErr;
        card.appendChild(errDiv);
      }

      const actions = document.createElement('div');
      actions.className = 'model-card-actions';

      if (st.status === 'unsupported') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-ghost btn-sm';
        btn.disabled = true;
        btn.textContent = 'Unavailable on WebGPU';
        actions.appendChild(btn);
      } else if (st.status === 'downloading') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-danger btn-sm';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => modelStore?.cancelDownload(m.id));
        actions.appendChild(cancelBtn);
      } else if (st.status === 'loading') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondary btn-sm';
        btn.disabled = true;
        btn.textContent = 'Loading…';
        actions.appendChild(btn);
      } else if (st.status === 'loaded') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondary btn-sm';
        btn.disabled = true;
        btn.textContent = 'Active & Loaded';
        actions.appendChild(btn);
        if (isCached && !m.bundled) {
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'btn btn-ghost btn-sm';
          rmBtn.disabled = busyAny;
          rmBtn.textContent = 'Remove';
          rmBtn.addEventListener('click', () => removeCachedModel(m));
          actions.appendChild(rmBtn);
        }
      } else if (st.status === 'downloaded') {
        const selBtn = document.createElement('button');
        selBtn.type = 'button';
        selBtn.className = isActive ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm';
        selBtn.disabled = busyAny || !engState.adapter;
        selBtn.textContent = isActive ? 'Load Active' : 'Select & Load';
        selBtn.addEventListener('click', () => selectAndLoadModel(m.id));
        actions.appendChild(selBtn);
        if (isCached && !m.bundled) {
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'btn btn-ghost btn-sm';
          rmBtn.disabled = busyAny;
          rmBtn.textContent = 'Remove';
          rmBtn.addEventListener('click', () => removeCachedModel(m));
          actions.appendChild(rmBtn);
        }
      } else {
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-primary btn-sm';
        dlBtn.disabled = busyAny;
        dlBtn.textContent = st.status === 'failed' ? 'Retry Download' : 'Download';
        dlBtn.addEventListener('click', () => downloadModelById(m.id));
        actions.appendChild(dlBtn);
      }

      card.appendChild(actions);
      el.browserGrid.appendChild(card);
    }
  }

  function updateModelUI() {
    const s = engine.getState();
    const m = state.activeModel || getDefaultModel();
    const busyAny = state.running || state.exporting;
    const isLoadedForActive = Boolean(s.session && s.activeModel?.id === m.id);
    const precLabel = m.precision === 'float16' ? 'FP16' : 'FP32';

    el.modelName.textContent = m.displayName;
    el.modelFile.textContent = m.relativePath ? m.relativePath.split('/').pop() : '—';
    if (el.modelAuthor) {
      el.modelAuthor.textContent = `${m.author} · ${m.license} · ${getCategoryLabel(m.category)}`;
    }
    el.modelArch.textContent = `${m.architecture} · ${precLabel}`;
    el.modelRuntime.textContent = m.adapter === 'animesr-recurrent' ? 'WebGPU (VSR)' : 'WebGPU (strict)';
    el.modelRuns.textContent = String(isLoadedForActive ? (s.runCount || 0) : 0);
    syncResolutionLabels();
    syncConfigLabels();
    syncModelSelectDropdown();

    if (isLoadedForActive) {
      el.modelStatus.textContent = 'Loaded';
      el.modelStatus.className = 'model-status loaded';
      const sizeStr = s.modelBytes ? formatBytes(s.modelBytes) : formatBytes(m.downloadSizeBytes);
      const initStr = s.sessionInitMs !== null ? `${s.sessionInitMs.toFixed(0)} ms init` : '';
      const locStr = s.sessionConfig.outputLocation === 'gpu-buffer' ? 'gpu-buffer' : 'cpu output';
      const cachedCount = s.cachedSessionIds?.length || 1;
      const parts = [sizeStr, initStr, locStr, cachedCount > 1 ? `${cachedCount} cached` : ''].filter(Boolean).join(' · ');
      el.modelNote.textContent = parts ? `WebGPU session ready (${parts}).` : 'WebGPU session ready.';
      el.modelNote.className = 'field-note ok';
      el.btnLoadModel.textContent = 'Reload Model';
      el.btnUnloadModel.hidden = false;
      el.btnUnloadModel.disabled = busyAny || s.sessionLoading;
      el.modelPowerPref.value = s.sessionConfig.powerPreference;
      el.modelLayout.value = s.sessionConfig.preferredLayout;
      el.modelValidation.value = s.sessionConfig.validationMode;
      el.modelOutputLoc.value = s.sessionConfig.outputLocation;
    } else if (s.sessionLoading || state.loadingModelId === m.id) {
      el.modelStatus.textContent = 'Loading…';
      el.modelStatus.className = 'model-status loading';
      el.modelNote.textContent = `Loading ${m.displayName} and compiling WebGPU session…`;
      el.modelNote.className = 'field-note';
      el.btnLoadModel.textContent = 'Loading…';
      el.btnUnloadModel.hidden = true;
    } else if (state.lastModelError) {
      el.modelStatus.textContent = 'Load Failed';
      el.modelStatus.className = 'model-status error';
      el.modelNote.textContent = state.lastModelError;
      el.modelNote.className = 'field-note err';
      el.btnLoadModel.textContent = 'Retry Load';
      el.btnUnloadModel.hidden = true;
    } else {
      const readyLocally = m.bundled || modelStore?.isDownloaded(m.id);
      el.modelStatus.textContent = readyLocally ? 'Ready to load' : 'Not downloaded';
      el.modelStatus.className = 'model-status idle';
      el.modelNote.textContent = s.webgpuSupported && !s.adapter && s.probeError
        ? 'WebGPU adapter unavailable. Model loading requires WebGPU.'
        : readyLocally
          ? `Load ${m.displayName} (${m.scale}× ${precLabel}) to initialize WebGPU inference.`
          : `Download ${m.displayName} (${formatBytes(m.downloadSizeBytes)}) from Browse Models.`;
      el.modelNote.className = 'field-note';
      el.btnLoadModel.textContent = readyLocally ? 'Load Model' : 'Download & Load';
      el.btnUnloadModel.hidden = true;
    }

    const canLoad = s.webgpuSupported && Boolean(s.adapter) && !s.sessionLoading && !busyAny;
    el.btnLoadModel.disabled = !canLoad;
    el.btnApplyModel.disabled = !canLoad;
    el.btnChangeModel.disabled = busyAny;
    if (el.btnSessionOptions) el.btnSessionOptions.disabled = busyAny || s.sessionLoading;

    if (el.browserModal && !el.browserModal.hidden) {
      renderModelBrowser();
    }

    updateButtons();
  }

  function refreshAudioCompatUI() {
    const entry = getSelectedExportEntry();
    const quality = getSelectedQuality();
    el.expQuality.textContent = QUALITY_LABELS[quality] || quality;

    if (entry) {
      el.expFormat.textContent = `${entry.profile.containerLabel} (${entry.profile.codecLabel})`;
    } else {
      const selectedVal = el.expSelectProfile?.value || 'mp4-avc';
      const fallback = EXPORT_PROFILES.find((p) => p.id === selectedVal);
      el.expFormat.textContent = fallback ? `${fallback.containerLabel} (${fallback.codecLabel})` : '—';
    }

    if (!state.meta) {
      el.expAudioNote.className = 'inline-note idle';
      el.expAudioNote.textContent = 'Upload a video to probe encoder support and audio packet-copy compatibility.';
      el.expVideoOnlyWrap.hidden = true;
      el.expEncoder.textContent = '—';
      return { blocked: true };
    }

    if (!entry) {
      el.expAudioNote.className = 'inline-note idle';
      el.expAudioNote.textContent = 'Probing available WebCodecs export encoders…';
      el.expVideoOnlyWrap.hidden = true;
      el.expEncoder.textContent = 'Probing…';
      return { blocked: true };
    }

    if (!entry.supported) {
      el.expAudioNote.className = 'inline-note err';
      el.expAudioNote.textContent = entry.reason || 'Selected export encoder is not supported by this browser.';
      el.expVideoOnlyWrap.hidden = true;
      el.expEncoder.textContent = `Unsupported (${entry.profile.containerLabel} / ${entry.profile.codecLabel})`;
      return { blocked: true };
    }

    el.expEncoder.textContent = `${entry.codecString} · ${(entry.bitrate / 1_000_000).toFixed(2)} Mbps (${entry.hardwareSupported ? 'HW' : 'SW/auto'})`;

    const compat = checkAudioCompatibility({
      hasAudio: state.meta.hasAudio,
      audioCodec: state.meta.audioCodec,
      audioDecoderConfig: state.meta.audioDecoderConfig,
      container: entry.profile.container,
    });

    const videoOnly = Boolean(el.expChkVideoOnly.checked);
    el.expVideoOnlyWrap.hidden = !state.meta.hasAudio;

    if (compat.status === 'none') {
      el.expAudioNote.className = 'inline-note idle';
      el.expAudioNote.textContent = compat.message;
      return { blocked: false };
    }

    if (compat.status === 'compatible') {
      if (videoOnly) {
        el.expAudioNote.className = 'inline-note warn';
        el.expAudioNote.textContent = `Audio track ("${state.meta.audioCodec}") will be omitted because video-only export is checked.`;
      } else {
        el.expAudioNote.className = 'inline-note ok';
        el.expAudioNote.textContent = `Audio ("${state.meta.audioCodec}") will be copied directly without re-encoding.`;
      }
      return { blocked: false };
    }

    // Incompatible or missing decoder config: never silently drop audio.
    if (videoOnly) {
      el.expAudioNote.className = 'inline-note warn';
      el.expAudioNote.textContent = `Audio omitted explicitly: ${compat.message}`;
      return { blocked: false };
    }

    el.expAudioNote.className = 'inline-note err';
    el.expAudioNote.textContent = compat.message;
    return { blocked: true };
  }

  function updateButtons() {
    const engineState = engine.getState();
    const busyAny = state.running || state.exporting;
    const hasEngine = Boolean(engineState.session && engineState.activeModel?.id === state.activeModel?.id);
    const activeScale = getActiveScale();
    const hasVideo = Boolean(state.meta && state.meta.decoderSupported);
    const exportEntry = getSelectedExportEntry();
    const audioBlocked = !exportEntry || !exportEntry.supported || (() => {
      if (!state.meta) return true;
      const compat = checkAudioCompatibility({
        hasAudio: state.meta.hasAudio,
        audioCodec: state.meta.audioCodec,
        audioDecoderConfig: state.meta.audioDecoderConfig,
        container: exportEntry.profile.container,
      });
      if (compat.status === 'none' || compat.status === 'compatible') return false;
      return !el.expChkVideoOnly.checked;
    })();

    const canLoad = engineState.webgpuSupported && Boolean(engineState.adapter) && !engineState.sessionLoading && !busyAny;
    el.btnLoadModel.disabled = !canLoad;
    el.btnApplyModel.disabled = !canLoad;
    el.btnChangeModel.disabled = busyAny || engineState.sessionLoading;
    el.btnUnloadModel.disabled = busyAny || engineState.sessionLoading || !engineState.session;

    el.inputFile.disabled = busyAny;
    el.btnUpload.disabled = busyAny;
    el.btnReplace.disabled = busyAny;
    el.btnRemove.disabled = busyAny || !state.file;

    el.btnStart.disabled = !hasVideo || !hasEngine || busyAny;
    el.btnCancel.hidden = !state.running;
    el.btnCancel.disabled = !state.running;

    // Processing hint
    if (state.running) {
      el.procHint.textContent = 'Upscaling frames locally on WebGPU…';
    } else if (state.exporting) {
      el.procHint.textContent = 'Exporting video locally…';
    } else if (!hasEngine && !hasVideo) {
      el.procHint.textContent = `Load the ${activeScale}× model and upload a video to begin.`;
    } else if (!hasEngine) {
      el.procHint.textContent = `Load the ${activeScale}× model to start upscaling.`;
    } else if (!hasVideo) {
      el.procHint.textContent = 'Upload an MP4 or WebM video to start upscaling.';
    } else if (state.processingCompleted) {
      el.procHint.textContent = 'Processing finished. You can now export or re-run.';
    } else {
      el.procHint.textContent = `Ready to upscale ${activeScale}× locally.`;
    }

    // Export is ONLY available after successful processing.
    const canExport = state.processingCompleted && hasVideo && hasEngine && !busyAny && !audioBlocked;
    el.btnExport.disabled = !canExport;
    el.btnExportCancel.hidden = !state.exporting;
    el.btnExportCancel.disabled = !state.exporting;
    el.btnDownload.hidden = !state.exportBlobUrl || state.exporting;
    el.btnDownload.disabled = !state.exportBlobUrl || state.exporting;

    el.expSelectProfile.disabled = busyAny || !hasVideo;
    el.expSelectQuality.disabled = busyAny || !hasVideo;
    el.expChkVideoOnly.disabled = busyAny || !hasVideo;

    el.advPipeline.disabled = busyAny;
    el.advTileSize.disabled = busyAny;
    el.advOverlap.disabled = busyAny;
    el.advBlend.disabled = busyAny;
    el.advQueue.disabled = busyAny;
    el.advPixelated.disabled = busyAny;
    el.btnApplyAdvanced.disabled = busyAny;

    if (!state.exporting && !state.exportBlobUrl) {
      if (state.processingCompleted) {
        if (audioBlocked && exportEntry && exportEntry.supported) {
          el.expStatus.textContent = 'Audio incompatible';
          setBadge(el.expStatusBadge, 'Action needed', 'warn');
        } else if (exportEntry && !exportEntry.supported) {
          el.expStatus.textContent = 'Encoder unsupported';
          setBadge(el.expStatusBadge, 'Error', 'err');
        } else {
          el.expStatus.textContent = 'Ready to export';
          setBadge(el.expStatusBadge, 'Ready', 'ok');
        }
      } else {
        el.expStatus.textContent = 'Waiting for processing';
        setBadge(el.expStatusBadge, 'Waiting', 'idle');
      }
    }
  }

  function resetExportState() {
    if (state.exportBlobUrl) {
      URL.revokeObjectURL(state.exportBlobUrl);
      state.exportBlobUrl = null;
    }
    el.expProgressBar.style.width = '0%';
    el.expPct.textContent = '0%';
    el.expFrames.textContent = '0 / — frames';
    el.expSize.textContent = '—';
    el.exportComplete.hidden = true;
    el.btnDownload.hidden = true;
  }

  function resetVideo() {
    if (state.activeExport) { state.activeExport.cancel(); state.activeExport = null; }
    if (state.activeAbort) { state.activeAbort.abort(); state.activeAbort = null; }
    if (state.activeDecode) { state.activeDecode.cancel(); state.activeDecode = null; }
    tiledUpscaler.releaseBuffers();
    gpuPipeline?.releaseBuffers?.();
    if (state.objectUrl) { URL.revokeObjectURL(state.objectUrl); state.objectUrl = null; }

    state.uploadToken += 1;
    state.file = null;
    state.meta = null;
    state.probedProfiles = [];
    state.processingCompleted = false;
    state.hasUpscaledFrame = false;
    state.previewMode = 'upscaled';
    state.running = false;
    state.exporting = false;

    el.vidPlayer.removeAttribute('src');
    el.vidPlayer.load();
    el.vidPlayer.hidden = true;
    el.vidCanvas.hidden = true;
    el.videoState.hidden = true;
    el.videoHeaderActions.hidden = true;
    el.previewToggle.hidden = true;
    el.dropZone.hidden = false;

    el.videoName.textContent = '—';
    el.videoContainer.textContent = '—';
    el.videoResolution.textContent = '—';
    el.videoFps.textContent = '—';
    el.videoDuration.textContent = '—';
    el.videoSize.textContent = '—';
    el.videoCodec.textContent = '—';
    el.videoAudio.textContent = '—';
    el.videoDetails.textContent = '—';

    el.resOriginal.textContent = '—';
    el.resOutput.textContent = '—';
    el.expRes.textContent = '—';
    el.procProgressBar.style.width = '0%';
    el.procPct.textContent = '0%';
    el.procFrames.textContent = '0 / — frames';
    el.procFps.textContent = '— fps';
    el.procStatus.textContent = 'Idle';
    setBadge(el.procStatusBadge, 'Idle', 'idle');
    el.procComplete.hidden = true;

    resetExportState();
    refreshAudioCompatUI();
    onClearError();
    onHideWarning();
    updateButtons();
  }

  async function refreshExportProfiles(token = state.uploadToken) {
    const prevValue = el.expSelectProfile.value || 'mp4-avc';
    if (!state.meta || !state.meta.decoderSupported) {
      state.probedProfiles = [];
      refreshAudioCompatUI();
      updateButtons();
      return;
    }

    el.expAudioNote.className = 'inline-note idle';
    el.expAudioNote.textContent = 'Probing available WebCodecs export encoders…';
    el.expEncoder.textContent = 'Probing…';

    const spec = getEffectiveOutputSpec();
    const probed = await probeAllExportProfiles({
      width: spec.outW,
      height: spec.outH,
      framerate: spec.outFps,
      bitratePreset: getSelectedQuality(),
    });
    if (token !== state.uploadToken) return;
    state.probedProfiles = probed;

    el.expSelectProfile.innerHTML = '';
    let preferredId = '';
    let firstSupportedId = '';
    for (const entry of probed) {
      const opt = document.createElement('option');
      opt.value = entry.profile.id;
      const tag = entry.supported ? (entry.hardwareSupported ? 'HW' : 'SW') : 'Unsupported';
      opt.textContent = `${entry.profile.containerLabel} — ${entry.profile.codecLabel} [${tag}]`;
      el.expSelectProfile.appendChild(opt);
      if (entry.supported && !firstSupportedId) {
        firstSupportedId = entry.profile.id;
      }
      if (entry.supported && entry.profile.id === prevValue) {
        preferredId = entry.profile.id;
      }
    }

    if (preferredId) {
      el.expSelectProfile.value = preferredId;
    } else if (firstSupportedId) {
      el.expSelectProfile.value = firstSupportedId;
    } else if (probed.length > 0) {
      el.expSelectProfile.value = probed[0].profile.id;
    }

    refreshAudioCompatUI();
    updateButtons();
  }

  async function handleVideoUpload(file) {
    if (!file) return;
    resetVideo();
    const token = state.uploadToken;
    state.file = file;
    el.procStatus.textContent = 'Inspecting…';
    setBadge(el.procStatusBadge, 'Inspecting', 'pending');
    updateButtons();
    onLog(`Inspecting video "${file.name}" (${formatBytes(file.size)}) ...`);

    try {
      const meta = await inspectVideoFile(file);
      if (token !== state.uploadToken) return;
      state.meta = meta;

      state.objectUrl = URL.createObjectURL(file);
      el.vidPlayer.src = state.objectUrl;
      el.dropZone.hidden = true;
      el.videoState.hidden = false;
      el.videoHeaderActions.hidden = false;
      state.hasUpscaledFrame = false;
      state.previewMode = 'source';
      syncPreviewView();

      const fpsText = meta.fps
        ? `${Math.abs(meta.fps - Math.round(meta.fps)) < 0.01 ? Math.round(meta.fps) : meta.fps.toFixed(2)} fps${meta.isCfr === false ? ' (VFR)' : ''}`
        : 'Unknown';
      const durText = meta.durationSec !== null ? formatDuration(meta.durationSec) : 'Unknown';
      const sizeText = formatBytes(meta.fileSize);
      const scale = getActiveScale();
      const resText = `${meta.displayWidth} × ${meta.displayHeight}`;
      const outResText = `${meta.displayWidth * scale} × ${meta.displayHeight * scale}`;

      el.videoName.textContent = meta.fileName;
      el.videoName.title = meta.fileName;
      el.videoContainer.textContent = meta.containerLabel || 'Video';
      el.videoResolution.textContent = `${resText} px`;
      el.videoFps.textContent = fpsText;
      el.videoDuration.textContent = durText;
      el.videoSize.textContent = sizeText;
      el.videoCodec.textContent = meta.codecString || 'Unknown';
      el.videoAudio.textContent = meta.hasAudio ? (meta.audioCodec || 'Present') : 'None';
      el.videoDetails.textContent = `${resText} · ${durText} · ${sizeText} · ${meta.containerLabel}`;

      el.resOriginal.textContent = resText;
      el.resOutput.textContent = outResText;
      el.expRes.textContent = `${outResText} px`;

      el.procFrames.textContent = `0 / ${meta.totalFrames !== null ? meta.totalFrames.toLocaleString() : '—'} frames`;

      if (!meta.decoderSupported) {
        el.procStatus.textContent = 'Unsupported Codec';
        setBadge(el.procStatusBadge, 'Unsupported', 'err');
        onShowError('Unsupported Video Codec', meta.supportMessage);
        onLog(`Video inspected (UNSUPPORTED): ${meta.containerLabel} codec=${meta.codecString}`);
      } else {
        el.procStatus.textContent = 'Ready';
        setBadge(el.procStatusBadge, 'Ready', 'ok');
        onLog(
          `Video ready: ${meta.containerLabel} | codec=${meta.codecString} | ${resText} | fps=${fpsText} | duration=${durText} | frames=${meta.totalFrames ?? 'unknown'} | audio=${meta.hasAudio ? meta.audioCodec : 'none'}`
        );
      }

      updateButtons();
      await refreshExportProfiles(token);
    } catch (err) {
      if (token !== state.uploadToken) return;
      state.file = null;
      state.meta = null;
      el.dropZone.hidden = false;
      el.videoState.hidden = true;
      el.videoHeaderActions.hidden = true;
      el.procStatus.textContent = 'Error';
      setBadge(el.procStatusBadge, 'Error', 'err');
      onShowError('Video Inspection Failed', err?.message || String(err), err);
      updateButtons();
    }
  }

  function drawFrameToCanvas(rgba, w, h) {
    if (el.vidCanvas.width !== w || el.vidCanvas.height !== h) {
      el.vidCanvas.width = w;
      el.vidCanvas.height = h;
    }
    const ctx = el.vidCanvas.getContext('2d');
    ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
    if (!state.hasUpscaledFrame) {
      state.hasUpscaledFrame = true;
      state.previewMode = 'upscaled';
      syncPreviewView();
    }
  }

  async function runSequentialDecode() {
    onClearError();
    onHideWarning();
    if (!state.file || !state.meta || !state.meta.decoderSupported) return;

    const { pipeline, tileSize, overlap, blendMode, maxQueuedFrames } = state.config;
    const activeModel = state.activeModel || getDefaultModel();
    const useAnimeAdapter = Boolean(animeAdapter && activeModel?.adapter === 'animesr-recurrent');
    if (!engine.getState().session || engine.getState().activeModel?.id !== activeModel.id) {
      onShowWarning('WebGPU Model Not Loaded', `Load ${activeModel.displayName} (${activeModel.scale}×) before starting upscaling.`);
      return;
    }
    if (!useAnimeAdapter && pipeline === 'gpu-tiled' && engine.getState().sessionConfig.outputLocation !== 'gpu-buffer') {
      onShowWarning(
        'GPU-Buffer Session Required',
        'Open Advanced Settings and click "Apply Settings" to reinitialize the WebGPU session with gpu-buffer output before using GPU-Buffer Tiled.'
      );
      return;
    }
    if (useAnimeAdapter) {
      animeAdapter.reset();
    }

    const abortController = new AbortController();
    state.activeAbort = abortController;
    state.running = true;
    state.processingCompleted = false;
    state.hasUpscaledFrame = false;
    state.previewMode = 'upscaled';
    resetExportState();
    el.procComplete.hidden = true;
    updateButtons();

    el.procProgressBar.style.width = '0%';
    el.procPct.textContent = '0%';
    const totalLabel = state.meta.totalFrames !== null ? state.meta.totalFrames.toLocaleString() : '—';
    el.procFrames.textContent = `0 / ${totalLabel} frames`;
    el.procFps.textContent = '— fps';
    el.procStatus.textContent = 'Processing…';
    setBadge(el.procStatusBadge, 'Processing', 'pending');

    onLog(
      `Starting upscaling: "${state.meta.fileName}" | pipeline=${pipeline} tile=${tileSize} overlap=${overlap} blend=${blendMode} queue=${maxQueuedFrames}`
    );

    const session = startVideoDecode({
      file: state.file,
      decoderConfig: state.meta.decoderConfig,
      maxQueuedFrames,
      onLog,
    });
    state.activeDecode = session;
    session.done.catch(() => {});

    let count = 0;
    const t0 = performance.now();
    let failed = false;
    let wasCancelled = false;

    try {
      while (!abortController.signal.aborted) {
        const item = await session.queue.dequeue();
        if (!item) break;

        try {
          const { rgba, width, height } = engine.extractVideoFrameRgba(item.frame);
          const res = useAnimeAdapter
            ? await animeAdapter.upscaleFrame({
                rgba,
                width,
                height,
                tileSize,
                overlap,
                blendMode,
                signal: abortController.signal,
              })
            : pipeline === 'gpu-tiled'
              ? await gpuPipeline.upscaleRgbaGpuTiled({
                  rgba,
                  width,
                  height,
                  scale: activeModel.scale,
                  dtype: activeModel.dtype,
                  tileSize,
                  overlap,
                  blendMode,
                  signal: abortController.signal,
                })
              : await tiledUpscaler.upscaleRgbaTiled({
                  rgba,
                  width,
                  height,
                  scale: activeModel.scale,
                  dtype: activeModel.dtype,
                  spatialAlignment: activeModel.spatialAlignment,
                  tileSize,
                  overlap,
                  blendMode,
                  layoutMode: 'NCHW_HW',
                  signal: abortController.signal,
                });

          if (res.cancelled || abortController.signal.aborted) {
            wasCancelled = true;
            break;
          }

          drawFrameToCanvas(res.rgba, res.width, res.height);
          count += 1;
          const elapsedMs = performance.now() - t0;
          const fps = elapsedMs > 0 ? (count * 1000) / elapsedMs : 0;
          el.procFps.textContent = `${fps.toFixed(2)} fps`;

          if (state.meta.totalFrames && state.meta.totalFrames > 0) {
            const pct = Math.min(100, (count / state.meta.totalFrames) * 100);
            el.procProgressBar.style.width = `${pct.toFixed(1)}%`;
            el.procPct.textContent = `${pct.toFixed(1)}%`;
          }
          el.procFrames.textContent = `${count.toLocaleString()} / ${totalLabel} frames`;
        } finally {
          session.queue.release(item);
        }

        if (state.running && !abortController.signal.aborted) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      if (!wasCancelled && !abortController.signal.aborted) {
        await session.done;
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        wasCancelled = true;
      } else {
        failed = true;
        el.procStatus.textContent = 'Error';
        setBadge(el.procStatusBadge, 'Error', 'err');
        onShowError('Upscaling Failed', engine.extractOrtErrorHint(err), err);
      }
    } finally {
      const stats = session.getStats();
      const totalElapsed = performance.now() - t0;
      wasCancelled = wasCancelled || stats.cancelled || abortController.signal.aborted;

      state.activeDecode = null;
      state.activeAbort = null;
      state.running = false;
      if (useAnimeAdapter) {
        animeAdapter.reset();
      }

      if (wasCancelled) {
        state.processingCompleted = false;
        el.procStatus.textContent = 'Cancelled';
        setBadge(el.procStatusBadge, 'Cancelled', 'warn');
        onLog(`Upscaling cancelled after ${count} frames.`);
      } else if (!failed && count > 0) {
        state.processingCompleted = true;
        el.procProgressBar.style.width = '100%';
        el.procPct.textContent = '100%';
        el.procFrames.textContent = `${count.toLocaleString()} / ${count.toLocaleString()} frames`;
        el.procStatus.textContent = 'Completed';
        setBadge(el.procStatusBadge, 'Completed', 'ok');
        const avgFps = totalElapsed > 0 ? (count * 1000) / totalElapsed : 0;
        el.procFps.textContent = `${avgFps.toFixed(2)} fps`;
        el.procComplete.hidden = false;
        el.procCompleteText.textContent = `Processed ${count.toLocaleString()} frames in ${(totalElapsed / 1000).toFixed(2)} s (${avgFps.toFixed(2)} fps). Export is now available.`;
        onLog(`Upscaling complete: ${count} frames in ${totalElapsed.toFixed(1)} ms (${avgFps.toFixed(2)} fps).`);
      } else if (!failed && count === 0) {
        state.processingCompleted = false;
        el.procStatus.textContent = 'No frames decoded';
        setBadge(el.procStatusBadge, 'Error', 'err');
        onShowError('No Frames Decoded', 'The video decoder produced 0 frames.');
      }

      refreshAudioCompatUI();
      updateButtons();
    }
  }

  function cancelProcessing() {
    if (!state.running) return;
    state.activeAbort?.abort();
    state.activeDecode?.cancel();
  }

  async function runExport() {
    onClearError();
    onHideWarning();
    if (!state.file || !state.meta || !state.meta.decoderSupported) return;
    if (!state.processingCompleted) {
      onShowWarning('Processing Required', 'Complete upscaling before exporting the video.');
      return;
    }

    const entry = getSelectedExportEntry();
    if (!entry || !entry.supported) {
      onShowError('Unsupported Export Format', entry?.reason || 'Choose a supported output format.');
      return;
    }

    const { pipeline: pipelineMode, tileSize, overlap, blendMode, maxQueuedFrames } = state.config;
    const activeModel = state.activeModel || getDefaultModel();
    const useAnimeAdapter = Boolean(animeAdapter && activeModel?.adapter === 'animesr-recurrent');
    if (!useAnimeAdapter && pipelineMode === 'gpu-tiled' && engine.getState().sessionConfig.outputLocation !== 'gpu-buffer') {
      onShowWarning(
        'GPU-Buffer Session Required',
        'Apply Advanced Settings to initialize the session with gpu-buffer output before exporting with GPU-Buffer Tiled.'
      );
      return;
    }

    const bitratePreset = getSelectedQuality();
    const allowVideoOnly = Boolean(el.expChkVideoOnly.checked);

    resetExportState();
    state.exporting = true;
    el.expStatus.textContent = 'Preparing…';
    setBadge(el.expStatusBadge, 'Exporting', 'pending');
    updateButtons();

    onLog(`Starting export: "${state.meta.fileName}" [${activeModel.displayName} ${activeModel.scale}×] → ${entry.profile.containerLabel} / ${entry.profile.codecLabel} (${bitratePreset})`);

    const controller = startVideoExport({
      file: state.file,
      sourceMeta: state.meta,
      engine,
      tiledUpscaler,
      gpuPipeline,
      modelScale: activeModel.scale,
      modelAdapter: useAnimeAdapter ? animeAdapter : null,
      profile: entry.profile,
      bitratePreset,
      pipelineMode,
      tileSize,
      overlap,
      blendMode,
      maxQueuedFrames,
      outputMode: 'memory',
      mp4FastStart: null,
      fileHandle: null,
      allowVideoOnly,
      interpolation: false,
      interpolationMode: 'interpolate-only',
      rifeEngine: null,
      sceneCutEnabled: true,
      sceneCutSensitivity: 0.30,
      onLog,
      onProgress(p) {
        const labels = {
          preparing: 'Preparing…',
          processing: 'Encoding…',
          flushing: 'Flushing encoder…',
          finalizing: 'Finalizing container…',
          validating: 'Validating output…',
          completed: 'Completed',
          cancelled: 'Cancelled',
          error: 'Error',
        };
        const label = labels[p.stage] || p.stage;
        el.expStatus.textContent = label;
        if (p.outputWidth && p.outputHeight) {
          el.expRes.textContent = `${p.outputWidth} × ${p.outputHeight} px`;
        }
        const totalLabel = p.totalFrames !== null ? p.totalFrames.toLocaleString() : '—';
        if (p.totalFrames && p.totalFrames > 0) {
          const pct = Math.min(100, (p.processedFrames / p.totalFrames) * 100);
          el.expProgressBar.style.width = `${pct.toFixed(1)}%`;
          el.expPct.textContent = `${pct.toFixed(1)}%`;
        }
        el.expFrames.textContent = `${p.processedFrames.toLocaleString()} / ${totalLabel} frames`;
        if (p.outputBytes) {
          el.expSize.textContent = formatBytes(p.outputBytes);
        }
      },
    });
    state.activeExport = controller;

    try {
      const result = await controller.done;
      if (result.cancelled) {
        el.expStatus.textContent = 'Cancelled';
        setBadge(el.expStatusBadge, 'Cancelled', 'warn');
        return;
      }

      if (result.blob) {
        state.exportBlobUrl = URL.createObjectURL(result.blob);
      }
      state.exportFilename = result.filename;
      el.expStatus.textContent = 'Completed';
      setBadge(el.expStatusBadge, 'Completed', 'ok');
      el.expSize.textContent = formatBytes(result.outputSizeBytes);
      el.expProgressBar.style.width = '100%';
      el.expPct.textContent = '100%';
      const audioSummary = result.validation?.audio
        ? ` · Audio copied (${result.validation.audio.codec})`
        : result.audioOmittedReason
          ? ' · Video only'
          : '';
      el.exportCompleteText.textContent = `Validated: ${result.filename} (${formatBytes(result.outputSizeBytes)})${audioSummary}`;
      el.exportComplete.hidden = false;
      onLog(`Export validated & ready: "${result.filename}" (${formatBytes(result.outputSizeBytes)})${audioSummary}`);
    } catch (err) {
      el.expStatus.textContent = 'Error';
      setBadge(el.expStatusBadge, 'Error', 'err');
      onShowError('Export Failed', err?.message || String(err), err);
    } finally {
      state.activeExport = null;
      state.exporting = false;
      updateButtons();
    }
  }

  function cancelExport() {
    state.activeExport?.cancel();
  }

  function downloadExport() {
    if (!state.exportBlobUrl) return;
    const link = document.createElement('a');
    link.href = state.exportBlobUrl;
    link.download = state.exportFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    onLog(`Downloaded exported video: ${state.exportFilename}`);
  }

  async function downloadModelById(modelId) {
    const spec = getModelById(modelId);
    if (!spec || !isModelSelectable(spec) || !modelStore) return;
    onClearError();
    try {
      await modelStore.downloadModel(spec);
      syncModelSelectDropdown();
      renderModelBrowser();
      updateModelUI();
    } catch (err) {
      renderModelBrowser();
      onShowError('Model Download Failed', err?.message || String(err), err);
    }
  }

  async function removeCachedModel(spec) {
    if (!spec || spec.bundled || state.running || state.exporting || !modelStore) return;
    const s = engine.getState();
    if (s.session && s.activeModel?.id === spec.id) {
      await engine.releaseSession();
    }
    await modelStore.deleteModel(spec.id);
    if (state.activeModel?.id === spec.id) {
      state.processingCompleted = false;
      resetExportState();
    }
    syncModelSelectDropdown();
    updateModelUI();
    renderModelBrowser();
  }

  async function selectAndLoadModel(modelId) {
    const spec = getModelById(modelId);
    if (!spec || !isModelSelectable(spec)) {
      onShowError('Model Unavailable', 'This model is not supported for WebGPU inference.');
      return;
    }
    if (state.running || state.exporting) return;

    const prevId = state.activeModel?.id;
    const prevScale = state.activeModel?.scale;
    state.activeModel = spec;
    state.lastModelError = null;
    if (prevId !== spec.id) {
      state.processingCompleted = false;
      state.hasUpscaledFrame = false;
      resetExportState();
      el.procComplete.hidden = true;
      el.procProgressBar.style.width = '0%';
      el.procPct.textContent = '0%';
      el.procStatus.textContent = state.meta ? 'Ready' : 'Idle';
      setBadge(el.procStatusBadge, state.meta ? 'Ready' : 'Idle', state.meta ? 'ok' : 'idle');
    }

    syncResolutionLabels();
    syncConfigLabels();
    if (spec.adapter === 'animesr-recurrent' && state.config.pipeline === 'gpu-tiled') {
      state.config.pipeline = 'cpu-tiled';
      el.advPipeline.value = 'cpu-tiled';
      el.modelOutputLoc.value = 'cpu';
      el.advStatus.textContent = 'Switched to CPU-orchestrated recurrent VSR pipeline for AnimeSR.';
    }
    updateModelUI();

    const desiredOutLoc = spec.adapter === 'animesr-recurrent'
      ? 'cpu'
      : (state.config.pipeline === 'gpu-tiled' ? 'gpu-buffer' : 'cpu');

    await loadModel({ modelSpec: spec, outputLocation: desiredOutLoc });
    if (state.meta && prevScale !== spec.scale) {
      await refreshExportProfiles();
    }
  }

  async function loadModel(customOptions = null) {
    onClearError();
    state.lastModelError = null;
    const targetSpec = customOptions?.modelSpec || state.activeModel || getDefaultModel();
    const s = engine.getState();
    if (!s.webgpuSupported || !s.adapter) {
      const msg = 'WebGPU adapter is unavailable. Strict WebGPU mode forbids CPU/WASM fallback.';
      state.lastModelError = msg;
      updateModelUI();
      onShowError('Cannot Load Model', msg);
      return;
    }

    state.loadingModelId = targetSpec.id;
    updateModelUI();

    try {
      tiledUpscaler.releaseBuffers();
      gpuPipeline?.releaseBuffers?.();
      animeAdapter?.reset?.();

      let modelBuffer = null;
      if (modelStore) {
        if (targetSpec.bundled) {
          const verified = await modelStore.fetchAndVerifyModel(targetSpec);
          modelBuffer = verified.buffer;
        } else {
          let cached = await modelStore.getCachedModelBuffer(targetSpec);
          if (!cached) {
            const dl = await modelStore.downloadModel(targetSpec);
            if (dl?.cancelled) {
              state.loadingModelId = null;
              updateModelUI();
              return;
            }
            cached = dl;
          }
          modelBuffer = cached.buffer;
        }
      }

      const opts = {
        ...(customOptions || {}),
        modelSpec: targetSpec,
        modelBuffer,
      };
      if (customOptions?.forceReload === undefined && s.session && s.activeModel?.id === targetSpec.id && !customOptions?.modelSpec) {
        opts.forceReload = true;
      }

      await engine.loadModel(opts);
      state.activeModel = targetSpec;
      state.lastModelError = null;
      state.loadingModelId = null;
      updateModelUI();
      if (state.meta) {
        refreshAudioCompatUI();
      }
      if (el.browserModal && !el.browserModal.hidden) {
        renderModelBrowser();
      }
    } catch (err) {
      state.loadingModelId = null;
      const hint = engine.extractOrtErrorHint(err);
      state.lastModelError = err?.message || hint;
      onModelStatusChip('Model: Load Failed', 'err');
      updateModelUI();
      onShowError('Model Load Failed', `${err?.message || hint}`, err);
    }
  }

  async function unloadModel() {
    if (state.running || state.exporting) return;
    tiledUpscaler.releaseBuffers();
    gpuPipeline?.releaseBuffers?.();
    animeAdapter?.reset?.();
    await engine.releaseAllSessions();
    state.lastModelError = null;
    onLog('All WebGPU model sessions unloaded.');
    updateModelUI();
  }

  async function applyModelOptions() {
    const selectedId = el.modelSelect?.value || state.activeModel?.id;
    const spec = getModelById(selectedId) || state.activeModel || getDefaultModel();
    const powerPreference = el.modelPowerPref.value;
    const preferredLayout = el.modelLayout.value;
    const validationMode = el.modelValidation.value;
    const outputLocation = spec.adapter === 'animesr-recurrent' ? 'cpu' : el.modelOutputLoc.value;

    await loadModel({
      modelSpec: spec,
      powerPreference,
      preferredLayout,
      validationMode,
      outputLocation,
      forceReload: true,
    });

    if (engine.getState().session) {
      if (outputLocation === 'gpu-buffer' && state.config.pipeline === 'cpu-tiled') {
        el.advStatus.textContent = 'Session uses gpu-buffer output (compatible with GPU-Buffer Tiled).';
      } else if (outputLocation === 'cpu' && state.config.pipeline === 'gpu-tiled') {
        state.config.pipeline = 'cpu-tiled';
        el.advPipeline.value = 'cpu-tiled';
        syncConfigLabels();
        el.advStatus.textContent = 'Switched pipeline to CPU Tiled to match CPU output session.';
      }
    }
  }

  function openModelBrowser() {
    if (!el.browserModal || state.running || state.exporting) return;
    renderModelBrowser();
    el.browserModal.hidden = false;
    el.btnChangeModel.setAttribute('aria-expanded', 'true');
  }

  function closeModelBrowser() {
    if (!el.browserModal) return;
    el.browserModal.hidden = true;
    el.btnChangeModel.setAttribute('aria-expanded', 'false');
  }

  async function applyAdvancedSettings() {
    let pipeline = el.advPipeline.value || 'cpu-tiled';
    const tileSize = Number.parseInt(el.advTileSize.value, 10) || 256;
    const rawOv = Number.parseInt(el.advOverlap.value, 10);
    const overlap = Number.isNaN(rawOv) ? 16 : rawOv;
    const blendMode = el.advBlend.value || 'linear';
    const maxQueuedFrames = Number.parseInt(el.advQueue.value, 10) || 4;
    const pixelated = Boolean(el.advPixelated.checked);

    if (overlap * 2 >= tileSize) {
      onShowError('Invalid Tile Overlap', `Overlap (${overlap} px) must be less than half of tile size (${tileSize} px).`);
      return;
    }

    const isRecurrent = state.activeModel?.adapter === 'animesr-recurrent';
    if (isRecurrent && pipeline === 'gpu-tiled') {
      pipeline = 'cpu-tiled';
      el.advPipeline.value = 'cpu-tiled';
      onShowWarning(
        'GPU-Buffer Tiled Unavailable for AnimeSR',
        'AnimeSR v2 uses recurrent temporal state across frames and runs via CPU-orchestrated WebGPU inference instead of the single-image WGSL tiled shader.'
      );
    }

    state.config = { pipeline, tileSize, overlap, blendMode, maxQueuedFrames, pixelated };
    syncConfigLabels();

    const s = engine.getState();
    const desiredOutputLoc = !isRecurrent && pipeline === 'gpu-tiled' ? 'gpu-buffer' : 'cpu';

    if (s.session && s.sessionConfig.outputLocation !== desiredOutputLoc) {
      el.advStatus.textContent = `Reinitializing session (${desiredOutputLoc})…`;
      await loadModel({ outputLocation: desiredOutputLoc, forceReload: true });
      if (engine.getState().sessionConfig.outputLocation === desiredOutputLoc) {
        el.advStatus.textContent = `Applied & session reloaded (${PIPELINE_LABELS[pipeline]}, ${tileSize}px, ov ${overlap}px).`;
      } else {
        el.advStatus.textContent = 'Settings updated, but session reload failed.';
      }
    } else if (!s.session && pipeline === 'gpu-tiled') {
      el.modelOutputLoc.value = 'gpu-buffer';
      el.advStatus.textContent = `Applied (${PIPELINE_LABELS[pipeline]}, ${tileSize}px). Load model to enable GPU-Buffer Tiled.`;
    } else {
      el.advStatus.textContent = `Applied: ${PIPELINE_LABELS[pipeline]} · ${tileSize}px · ov ${overlap}px · ${BLEND_LABELS[blendMode]} · q${maxQueuedFrames}.`;
    }

    onLog(`Advanced settings applied: pipeline=${pipeline}, tile=${tileSize}, overlap=${overlap}, blend=${blendMode}, queue=${maxQueuedFrames}, pixelated=${pixelated}`);
    onHideWarning();
  }

  // Event wiring: file upload & drag-and-drop
  el.inputFile.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleVideoUpload(file);
  });

  const openPicker = () => {
    if (!state.running && !state.exporting) {
      el.inputFile.click();
    }
  };

  el.btnUpload.addEventListener('click', (e) => {
    e.stopPropagation();
    openPicker();
  });

  el.dropZone.addEventListener('click', openPicker);
  el.dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openPicker();
    }
  });

  const bindDropTarget = (target) => {
    target.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (!state.running && !state.exporting) target.classList.add('drag-over');
    });
    target.addEventListener('dragleave', (e) => {
      if (!target.contains(e.relatedTarget)) target.classList.remove('drag-over');
    });
    target.addEventListener('drop', (e) => {
      e.preventDefault();
      target.classList.remove('drag-over');
      if (state.running || state.exporting) return;
      const file = e.dataTransfer?.files?.[0];
      if (file) handleVideoUpload(file);
    });
  };
  bindDropTarget(el.dropZone);
  bindDropTarget(el.videoState);

  el.btnReplace.addEventListener('click', openPicker);
  el.btnRemove.addEventListener('click', resetVideo);

  // Preview mode toggle
  el.btnViewSource.addEventListener('click', () => {
    state.previewMode = 'source';
    syncPreviewView();
  });
  el.btnViewUpscaled.addEventListener('click', () => {
    state.previewMode = 'upscaled';
    syncPreviewView();
  });

  // Processing controls
  el.btnStart.addEventListener('click', runSequentialDecode);
  el.btnCancel.addEventListener('click', cancelProcessing);

  // Export controls
  el.expSelectProfile.addEventListener('change', () => {
    refreshAudioCompatUI();
    updateButtons();
  });
  el.expSelectQuality.addEventListener('change', async () => {
    refreshAudioCompatUI();
    if (state.meta && state.meta.decoderSupported) {
      await refreshExportProfiles();
    } else {
      updateButtons();
    }
  });
  el.expChkVideoOnly.addEventListener('change', () => {
    refreshAudioCompatUI();
    updateButtons();
  });
  el.btnExport.addEventListener('click', runExport);
  el.btnExportCancel.addEventListener('click', cancelExport);
  el.btnDownload.addEventListener('click', downloadExport);

  // Model controls
  el.btnLoadModel.addEventListener('click', () => loadModel());
  el.btnUnloadModel.addEventListener('click', unloadModel);
  el.btnChangeModel.addEventListener('click', openModelBrowser);
  el.btnSessionOptions?.addEventListener('click', () => {
    const open = el.modelConfigDrawer.hidden;
    el.modelConfigDrawer.hidden = !open;
    el.btnSessionOptions.setAttribute('aria-expanded', String(open));
    el.btnSessionOptions.textContent = open ? 'Hide Session Options' : 'Session Options';
  });
  el.btnApplyModel.addEventListener('click', applyModelOptions);

  // Model browser modal
  el.browserClose?.addEventListener('click', closeModelBrowser);
  el.browserModal?.addEventListener('click', (e) => {
    if (e.target === el.browserModal) closeModelBrowser();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.browserModal && !el.browserModal.hidden) {
      closeModelBrowser();
    }
  });
  el.browserClearCache?.addEventListener('click', async () => {
    if (!modelStore || state.running || state.exporting) return;
    await modelStore.clearAll();
    const s = engine.getState();
    if (s.session && !s.activeModel?.bundled) {
      await engine.releaseAllSessions();
    }
    syncModelSelectDropdown();
    renderModelBrowser();
    updateModelUI();
  });
  el.browserFilters?.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.activeCategory = chip.dataset.category || 'all';
      el.browserFilters.querySelectorAll('.filter-chip').forEach((c) => {
        const active = c === chip;
        c.classList.toggle('active', active);
        c.setAttribute('aria-selected', String(active));
      });
      renderModelBrowser();
    });
  });

  if (modelStore) {
    modelStore.subscribe(() => {
      syncModelSelectDropdown();
      if (el.browserModal && !el.browserModal.hidden) {
        renderModelBrowser();
      }
    });
  }

  // Advanced settings
  el.advPixelated.addEventListener('change', () => {
    state.config.pixelated = Boolean(el.advPixelated.checked);
    el.vidCanvas.classList.toggle('pixelated', state.config.pixelated);
  });
  el.btnApplyAdvanced.addEventListener('click', applyAdvancedSettings);

  engine.subscribe(updateModelUI);
  syncResolutionLabels();
  syncConfigLabels();
  refreshAudioCompatUI();
  updateModelUI();

  window.addEventListener('beforeunload', () => {
    if (state.activeExport) state.activeExport.cancel();
    if (state.activeAbort) state.activeAbort.abort();
    if (state.activeDecode) state.activeDecode.cancel();
    if (state.exportBlobUrl) URL.revokeObjectURL(state.exportBlobUrl);
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    tiledUpscaler.releaseBuffers();
    gpuPipeline?.releaseBuffers?.();
    animeAdapter?.reset?.();
    engine.releaseScratchBuffers();
  });
}
