import { createGpuTiledPipeline } from './gpu-tiled-pipeline.js';

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function generateBenchmarkImage(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.5, '#1d4ed8');
  grad.addColorStop(1, '#9a3412');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = '#fef08a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(width, height);
  ctx.moveTo(width, 0);
  ctx.lineTo(0, height);
  ctx.stroke();

  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  for (let y = cy - 24; y < cy + 24; y += 2) {
    for (let x = cx - 40; x < cx + 40; x += 2) {
      if (x >= 0 && x < width && y >= 0 && y < height) {
        ctx.fillStyle = ((x + y) / 2) % 2 === 0 ? '#f8fafc' : '#020617';
        ctx.fillRect(x, y, 2, 2);
      }
    }
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 16px monospace';
  ctx.fillText(`BENCH ${width}x${height}`, 16, 28);

  return ctx.getImageData(0, 0, width, height).data;
}

function formatMs(ms) {
  return Number.isFinite(ms) ? `${ms.toFixed(1)} ms` : '—';
}

function formatMiB(bytes) {
  return Number.isFinite(bytes) ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB` : '—';
}

export function initBenchmarkTab({ engine, tiledUpscaler, gpuPipeline: externalGpuPipeline, onLog, onShowError, onClearError }) {
  const gpuPipeline = externalGpuPipeline || createGpuTiledPipeline(engine);
  let activeAbort = null;
  let running = false;

  const el = {
    prefSelect: document.getElementById('bench-power-pref'),
    layoutSelect: document.getElementById('bench-layout'),
    valSelect: document.getElementById('bench-validation'),
    outLocSelect: document.getElementById('bench-out-loc'),
    btnApplySession: document.getElementById('bench-btn-apply'),
    // Adapter diagnostics
    dPref: document.getElementById('bench-diag-pref'),
    dVendor: document.getElementById('bench-diag-vendor'),
    dArch: document.getElementById('bench-diag-arch'),
    dDevice: document.getElementById('bench-diag-device'),
    dDesc: document.getElementById('bench-diag-desc'),
    dFallback: document.getElementById('bench-diag-fallback'),
    dF16: document.getElementById('bench-diag-f16'),
    dMaxBuf: document.getElementById('bench-diag-maxbuf'),
    dVerify: document.getElementById('bench-diag-verify'),
    dOrtDev: document.getElementById('bench-diag-ortdev'),
    dWebgl: document.getElementById('bench-diag-webgl'),
    dSessionCfg: document.getElementById('bench-diag-session'),
    dGpuNote: document.getElementById('bench-gpu-note'),
    // Benchmark controls
    resSelect: document.getElementById('bench-res'),
    overlapSelect: document.getElementById('bench-overlap'),
    pipelineSelect: document.getElementById('bench-pipeline'),
    warmupInput: document.getElementById('bench-warmup'),
    runsInput: document.getElementById('bench-runs'),
    btnRun: document.getElementById('bench-btn-run'),
    btnCancel: document.getElementById('bench-btn-cancel'),
    status: document.getElementById('bench-status'),
    tbody: document.getElementById('bench-tbody'),
    sizeChecks: Array.from(document.querySelectorAll('.bench-tile-check')),
  };

  function syncDiagnostics(s) {
    const ad = s.adapterDetails;
    el.dPref.textContent = s.requestedPowerPreference || '—';
    el.dVendor.textContent = ad ? ad.vendor : '—';
    el.dArch.textContent = ad ? ad.architecture : '—';
    el.dDevice.textContent = ad ? ad.device : '—';
    el.dDesc.textContent = ad ? ad.description : '—';
    el.dFallback.textContent = ad ? (ad.isFallbackAdapter === null ? 'Not exposed' : String(ad.isFallbackAdapter)) : '—';
    el.dF16.textContent = s.hasShaderF16 ? 'Supported' : 'NOT supported';
    el.dMaxBuf.textContent = ad?.maxBufferSize
      ? `${(ad.maxBufferSize / (1024 * 1024)).toFixed(0)} MiB (storage ${(ad.maxStorageBufferBindingSize / (1024 * 1024)).toFixed(0)} MiB)`
      : '—';
    el.dVerify.textContent = ad?.verification ? ad.verification.summary : '—';
    const od = s.ortDeviceDetails;
    el.dOrtDev.textContent = od
      ? `label=${od.label} | shader-f16=${od.hasShaderF16 ? 'yes' : 'no'} | features=${od.featureCount ?? '?'} | maxBuf=${od.maxBufferSize ? `${(od.maxBufferSize / (1024 * 1024)).toFixed(0)} MiB` : '?'} | adapterInfo=${od.exposedAdapterInfo}${od.deviceLost ? ` | LOST: ${od.lostReason}` : ''}`
      : (s.session ? 'Unavailable' : 'Session not loaded yet');
    el.dWebgl.textContent = `${s.webglRendererHint || 'Unavailable'} (hint only — NOT WebGPU)`;
    if (el.dGpuNote) {
      el.dGpuNote.textContent = ad?.verification ? ad.verification.detail : 'Waiting for WebGPU adapter probe…';
    }
    const sc = s.sessionConfig;
    el.dSessionCfg.textContent = s.session
      ? `layout=${sc.preferredLayout}, val=${sc.validationMode}, out=${sc.outputLocation}`
      : 'Not loaded';

    el.btnApplySession.disabled = running || s.sessionLoading || !s.webgpuSupported;
    el.btnRun.disabled = running || !s.session;
    el.btnCancel.disabled = !running;
  }

  function appendRow(data) {
    const tr = document.createElement('tr');
    const cells = [
      data.pipeline,
      `${data.tileSize}×${data.tileSize}`,
      String(data.tileCount ?? '—'),
      data.status === 'OK' ? formatMs(data.medTotalMs) : '—',
      data.status === 'OK' ? formatMs(data.avgTileGpuMs) : '—',
      data.status === 'OK' ? formatMs(data.medPreprocessMs) : '—',
      data.status === 'OK' ? formatMs(data.medTensorMs) : '—',
      data.status === 'OK' ? formatMs(data.medOrtMs) : '—',
      data.status === 'OK' ? formatMs(data.medReadbackMs) : '—',
      data.status === 'OK' ? formatMs(data.medBlendMs) : '—',
      data.status === 'OK' ? formatMs(data.medReconstructMs) : '—',
      data.status === 'OK' ? formatMiB(data.allocBytes) : '—',
      data.dims || '—',
      data.status,
    ];
    for (const text of cells) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.appendChild(td);
    }
    if (data.status.startsWith('ERR')) tr.className = 'row-err';
    else if (data.status === 'CANCELLED') tr.className = 'row-warn';
    el.tbody.appendChild(tr);
  }

  async function applySessionConfig() {
    onClearError();
    const powerPreference = el.prefSelect.value;
    const preferredLayout = el.layoutSelect.value;
    const validationMode = el.valSelect.value;
    const outputLocation = el.outLocSelect.value;

    try {
      el.status.textContent = 'Reinitializing shared WebGPU session…';
      gpuPipeline.releaseBuffers();
      tiledUpscaler.releaseBuffers();
      await engine.loadModel({
        powerPreference,
        preferredLayout,
        validationMode,
        outputLocation,
        forceReload: true,
      });
      el.status.textContent = `Session ready (pref=${powerPreference}, layout=${preferredLayout}, val=${validationMode}, out=${outputLocation})`;
    } catch (err) {
      el.status.textContent = 'Session initialization failed';
      onShowError('Session Configuration Failed', engine.extractOrtErrorHint(err), err);
    }
  }

  async function runSingleConfig({ pipeline, rgba, width, height, tileSize, overlap, warmups, runs, signal }) {
    const useGpu = pipeline === 'gpu-tiled';
    const invoke = () =>
      useGpu
        ? gpuPipeline.upscaleRgbaGpuTiled({ rgba, width, height, tileSize, overlap, blendMode: 'linear', signal })
        : tiledUpscaler.upscaleRgbaTiled({ rgba, width, height, tileSize, overlap, blendMode: 'linear', signal });

    for (let w = 0; w < warmups; w += 1) {
      if (signal.aborted) return { cancelled: true };
      const wr = await invoke();
      if (wr.cancelled) return { cancelled: true };
    }

    const totals = [];
    const preps = [];
    const tensors = [];
    const orts = [];
    const reads = [];
    const blends = [];
    const recons = [];
    let lastRes = null;

    for (let r = 0; r < runs; r += 1) {
      if (signal.aborted) return { cancelled: true };
      const res = await invoke();
      if (res.cancelled) return { cancelled: true };
      lastRes = res;
      totals.push(res.profile.totalMs);
      preps.push(res.profile.preprocessMs);
      tensors.push(res.profile.tensorCreateMs);
      orts.push(res.profile.ortRunMs);
      reads.push(res.profile.readbackMs);
      blends.push(res.profile.blendMs);
      recons.push(res.profile.reconstructMs);
    }

    const medOrtMs = median(orts);
    return {
      cancelled: false,
      pipeline,
      tileSize,
      tileCount: lastRes.totalTiles,
      medTotalMs: median(totals),
      avgTileGpuMs: lastRes.totalTiles > 0 ? medOrtMs / lastRes.totalTiles : 0,
      medPreprocessMs: median(preps),
      medTensorMs: median(tensors),
      medOrtMs,
      medReadbackMs: median(reads),
      medBlendMs: median(blends),
      medReconstructMs: median(recons),
      allocBytes: lastRes.memory.totalAllocatedBytes,
      dims: `${lastRes.width}×${lastRes.height}`,
      status: 'OK',
    };
  }

  async function runBenchmark() {
    onClearError();
    if (!engine.getState().session) {
      onShowError('Model Not Loaded', 'Load the shared WebGPU model session first.');
      return;
    }

    const [width, height] = el.resSelect.value.split('x').map((n) => Number.parseInt(n, 10));
    const overlap = Number.parseInt(el.overlapSelect.value, 10);
    const rawWarmups = Number.parseInt(el.warmupInput.value, 10);
    const warmups = Number.isNaN(rawWarmups) ? 1 : Math.max(0, rawWarmups);
    const rawRuns = Number.parseInt(el.runsInput.value, 10);
    const runs = Number.isNaN(rawRuns) ? 3 : Math.max(1, rawRuns);
    const tileSizes = el.sizeChecks
      .filter((c) => c.checked)
      .map((c) => Number.parseInt(c.value, 10));
    if (tileSizes.length === 0) {
      onShowError('No Tile Sizes Selected', 'Select at least one tile size to benchmark.');
      return;
    }

    const pipeChoice = el.pipelineSelect.value;
    const pipelines =
      pipeChoice === 'both'
        ? ['cpu-tiled', 'gpu-tiled']
        : [pipeChoice];

    const abortController = new AbortController();
    activeAbort = abortController;
    running = true;
    el.tbody.innerHTML = '';
    syncDiagnostics(engine.getState());

    const rgba = generateBenchmarkImage(width, height);
    const totalJobs = pipelines.length * tileSizes.length;
    let doneJobs = 0;

    onLog(
      `Benchmark started: ${width}×${height}, overlap=${overlap}, warmups=${warmups}, runs=${runs}, pipelines=[${pipelines.join(', ')}], tiles=[${tileSizes.join(', ')}]`
    );

    try {
      for (const pipeline of pipelines) {
        if (pipeline === 'gpu-tiled' && engine.getState().sessionConfig.outputLocation !== 'gpu-buffer') {
          for (const tileSize of tileSizes) {
            appendRow({
              pipeline,
              tileSize,
              status: 'ERR: session outputLocation is not gpu-buffer',
            });
          }
          onLog('Benchmark skipped gpu-tiled: reinitialize session with outputLocation="gpu-buffer" first.');
          continue;
        }

        for (const tileSize of tileSizes) {
          if (abortController.signal.aborted) {
            appendRow({ pipeline, tileSize, status: 'CANCELLED' });
            continue;
          }
          el.status.textContent = `Running ${doneJobs + 1}/${totalJobs}: ${pipeline} ${tileSize}×${tileSize} (ov=${overlap})…`;
          try {
            const row = await runSingleConfig({
              pipeline,
              rgba,
              width,
              height,
              tileSize,
              overlap,
              warmups,
              runs,
              signal: abortController.signal,
            });
            if (row.cancelled) {
              appendRow({ pipeline, tileSize, status: 'CANCELLED' });
            } else {
              appendRow(row);
              onLog(
                `BENCH ${pipeline} ${tileSize}px (${row.tileCount}t): median=${row.medTotalMs.toFixed(1)}ms (ort=${row.medOrtMs.toFixed(1)}, read=${row.medReadbackMs.toFixed(1)}, pre=${row.medPreprocessMs.toFixed(1)}, blend=${row.medBlendMs.toFixed(1)}, recon=${row.medReconstructMs.toFixed(1)}, avgTile=${row.avgTileGpuMs.toFixed(1)}ms)`
              );
            }
          } catch (cfgErr) {
            // One failed config must never break subsequent configs.
            appendRow({
              pipeline,
              tileSize,
              status: `ERR: ${cfgErr?.message || String(cfgErr)}`,
            });
            onLog(`BENCH ERROR ${pipeline} ${tileSize}px: ${cfgErr?.message || String(cfgErr)}`);
          }
          doneJobs += 1;
        }
      }

      el.status.textContent = abortController.signal.aborted
        ? 'Benchmark cancelled'
        : `Benchmark completed (${doneJobs} configurations, median of ${runs} runs)`;
    } finally {
      activeAbort = null;
      running = false;
      syncDiagnostics(engine.getState());
    }
  }

  el.btnApplySession.addEventListener('click', applySessionConfig);
  el.btnRun.addEventListener('click', runBenchmark);
  el.btnCancel.addEventListener('click', () => activeAbort?.abort());

  window.addEventListener('beforeunload', () => {
    activeAbort?.abort();
    gpuPipeline.releaseBuffers();
  });

  engine.subscribe(syncDiagnostics);
  syncDiagnostics(engine.getState());

  return { gpuPipeline };
}
