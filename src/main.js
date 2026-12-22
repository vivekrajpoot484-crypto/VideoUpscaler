import './styles.css';
import { createUpscaleEngine } from './engine.js';
import { createTiledUpscaler } from './tiled-upscaler.js';
import { createGpuTiledPipeline } from './gpu-tiled-pipeline.js';
import { createAnimeSRAdapter } from './animesr-adapter.js';
import { createModelStore } from './model-store.js';
import { getDefaultModel } from './model-registry.js';
import { initVideoUpscaler } from './video-ui.js';

const el = {
  statusWebgpu: document.getElementById('status-webgpu'),
  statusModel: document.getElementById('status-model'),
  errorBanner: document.getElementById('error-banner'),
  errorTitle: document.getElementById('error-title'),
  errorMessage: document.getElementById('error-message'),
  errorDetailsWrap: document.getElementById('error-details-wrap'),
  errorDetails: document.getElementById('error-details'),
  errorDismiss: document.getElementById('error-dismiss'),
  warningBanner: document.getElementById('warning-banner'),
  warningTitle: document.getElementById('warning-title'),
  warningMessage: document.getElementById('warning-message'),
  warningDismiss: document.getElementById('warning-dismiss'),
  btnSettings: document.getElementById('btn-settings'),
  btnToggleAdvanced: document.getElementById('btn-toggle-advanced'),
  advancedPanel: document.getElementById('advanced-panel'),
  advancedBody: document.getElementById('advanced-body'),
  btnToggleLog: document.getElementById('btn-toggle-log'),
  btnHideLog: document.getElementById('btn-hide-log'),
  btnClearLog: document.getElementById('btn-clear-log'),
  logPanel: document.getElementById('log-panel'),
  diagLog: document.getElementById('diag-log'),
};

function log(message) {
  const ts = new Date().toISOString().split('T')[1].slice(0, 12);
  const line = `[${ts}] ${message}`;
  if (el.diagLog) {
    el.diagLog.textContent += `${line}\n`;
    el.diagLog.scrollTop = el.diagLog.scrollHeight;
  }
}

function setStatusChip(node, text, tone) {
  if (!node) return;
  const textNode = node.querySelector('.status-text');
  if (textNode) {
    textNode.textContent = text;
  } else {
    node.textContent = text;
  }
  node.className = `status-chip ${tone || 'idle'}`;
}

function clearError() {
  if (!el.errorBanner) return;
  el.errorBanner.hidden = true;
  if (el.errorDetailsWrap) el.errorDetailsWrap.hidden = true;
  if (el.errorDetails) el.errorDetails.textContent = '';
}

function showError(title, message, err = null) {
  if (!el.errorBanner) return;
  el.errorTitle.textContent = title;
  el.errorMessage.textContent = message;
  if (err) {
    const details = err instanceof Error
      ? `${err.name}: ${err.message}${err.stack ? `\n\n${err.stack}` : ''}`
      : String(err);
    el.errorDetails.textContent = details;
    el.errorDetailsWrap.hidden = false;
  } else {
    el.errorDetailsWrap.hidden = true;
    el.errorDetails.textContent = '';
  }
  el.errorBanner.hidden = false;
  log(`ERROR — ${title}: ${message}${err ? ` | ${err.message || err}` : ''}`);
}

function showWarning(title, message) {
  if (!el.warningBanner) return;
  el.warningTitle.textContent = title;
  el.warningMessage.textContent = message;
  el.warningBanner.hidden = false;
  log(`NOTICE — ${title}: ${message}`);
}

function hideWarning() {
  if (!el.warningBanner) return;
  el.warningBanner.hidden = true;
}

function setAdvancedExpanded(expanded, scrollIntoView = false) {
  if (!el.advancedBody || !el.btnToggleAdvanced) return;
  el.advancedBody.hidden = !expanded;
  el.btnToggleAdvanced.textContent = expanded ? 'Collapse' : 'Expand';
  el.btnToggleAdvanced.setAttribute('aria-expanded', String(expanded));
  if (expanded && scrollIntoView) {
    el.advancedPanel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function setLogVisible(visible) {
  if (!el.logPanel || !el.btnToggleLog) return;
  el.logPanel.hidden = !visible;
  el.btnToggleLog.textContent = visible ? 'Hide Log' : 'Show Log';
  el.btnToggleLog.setAttribute('aria-expanded', String(visible));
}

const engine = createUpscaleEngine({ onLog: log, maxCachedSessions: 2 });
const tiledUpscaler = createTiledUpscaler(engine);
const gpuPipeline = createGpuTiledPipeline(engine);
const animeAdapter = createAnimeSRAdapter(engine, { onLog: log });
const modelStore = createModelStore({ onLog: log });

function syncHeaderStatus(s) {
  if (!s.webgpuSupported) {
    setStatusChip(el.statusWebgpu, 'WebGPU: Unavailable', 'err');
  } else if (!s.adapter) {
    const label = s.probeError?.title === 'WebGPU Adapter Request Failed'
      ? 'WebGPU: Adapter Error'
      : 'WebGPU: No Adapter';
    setStatusChip(el.statusWebgpu, label, 'err');
  } else if (!s.hasShaderF16) {
    setStatusChip(el.statusWebgpu, 'WebGPU: No FP16', 'warn');
  } else {
    setStatusChip(el.statusWebgpu, 'WebGPU: Ready', 'ok');
  }

  if (s.sessionLoading) {
    setStatusChip(el.statusModel, 'Model: Loading…', 'pending');
  } else if (s.session) {
    const label = s.activeModel?.shortName || s.activeModel?.displayName || 'Loaded';
    const scaleTag = s.activeModel?.scale ? `${s.activeModel.scale}×` : '';
    setStatusChip(el.statusModel, `Model: ${label}${scaleTag ? ` (${scaleTag})` : ''}`, 'ok');
  } else {
    setStatusChip(el.statusModel, 'Model: Not loaded', 'idle');
  }
}

engine.subscribe(syncHeaderStatus);

el.errorDismiss?.addEventListener('click', clearError);
el.warningDismiss?.addEventListener('click', hideWarning);

el.btnSettings?.addEventListener('click', () => {
  const open = el.advancedBody?.hidden;
  setAdvancedExpanded(Boolean(open), Boolean(open));
});

el.btnToggleAdvanced?.addEventListener('click', () => {
  setAdvancedExpanded(Boolean(el.advancedBody?.hidden));
});

el.btnToggleLog?.addEventListener('click', () => {
  setLogVisible(Boolean(el.logPanel?.hidden));
});

el.btnHideLog?.addEventListener('click', () => {
  setLogVisible(false);
});

el.btnClearLog?.addEventListener('click', () => {
  if (el.diagLog) el.diagLog.textContent = '';
});

initVideoUpscaler({
  engine,
  tiledUpscaler,
  gpuPipeline,
  animeAdapter,
  modelStore,
  onLog: log,
  onShowError: showError,
  onClearError: clearError,
  onShowWarning: showWarning,
  onHideWarning: hideWarning,
  onModelStatusChip: (text, tone) => setStatusChip(el.statusModel, text, tone),
});

log('VideoUpscaler initialized (WebCodecs + Mediabunny + multi-model WebGPU).');

(async () => {
  await modelStore.init();
  const s = await engine.probeWebGPU();
  syncHeaderStatus(s);
  const defModel = getDefaultModel();
  if (s.probeError) {
    showError(s.probeError.title, s.probeError.message, s.probeError.err);
  } else if (!s.hasShaderF16) {
    showWarning(
      'FP16 (shader-f16) Unsupported on Adapter',
      `Your WebGPU adapter (${s.adapterInfoText}) does not advertise the "shader-f16" feature. Because ${defModel?.displayName || 'the FP16 models'} use FLOAT16, WebGPU execution may fail. No CPU/WASM fallback will be used.`
    );
  } else {
    hideWarning();
  }
})();
