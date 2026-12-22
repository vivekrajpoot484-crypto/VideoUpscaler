import {
  HAS_NATIVE_FLOAT16_ARRAY,
  createFloat16Buffer,
  readFloat16,
  writeFloat16,
} from './fp16.js';
import {
  buildAxisWeights,
  computeTileGrid,
  DEFAULT_OVERLAP,
  DEFAULT_TILE_SIZE,
} from './tiled-upscaler.js';

const ANIMESR_SCALE = 4;
const ANIMESR_STATE_CH = 64;
const ANIMESR_ALIGN = 4;

function padUpToMultiple(value, mult) {
  const rem = value % mult;
  return rem === 0 ? value : value + (mult - rem);
}

function makeBuffer(length, dtype) {
  return dtype === 'float16' ? createFloat16Buffer(length) : new Float32Array(length);
}

function readVal(buf, idx, dtype) {
  return dtype === 'float16' ? readFloat16(buf, idx) : buf[idx];
}

function writeVal(buf, idx, val, dtype) {
  if (dtype === 'float16') {
    writeFloat16(buf, idx, val);
  } else {
    buf[idx] = val;
  }
}

/**
 * Copy a tile [tile.x..tile.x+tile.width, tile.y..tile.y+tile.height] from
 * full-frame RGBA8 into a padded NCHW planar float buffer ([3, padH, padW]),
 * edge-replicating when tile dimensions are not divisible by ANIMESR_ALIGN (4).
 */
function extractTilePlanar(srcRgba, srcW, tile, padW, padH, dstBuf, dtype) {
  const spatial = padW * padH;
  const inv255 = 1.0 / 255.0;
  for (let y = 0; y < padH; y += 1) {
    const sy = tile.y + Math.min(y, tile.height - 1);
    const dstRow = y * padW;
    const srcRow = sy * srcW;
    for (let x = 0; x < padW; x += 1) {
      const sx = tile.x + Math.min(x, tile.width - 1);
      const sIdx = (srcRow + sx) * 4;
      const dIdx = dstRow + x;
      writeVal(dstBuf, dIdx, srcRgba[sIdx] * inv255, dtype);
      writeVal(dstBuf, spatial + dIdx, srcRgba[sIdx + 1] * inv255, dtype);
      writeVal(dstBuf, 2 * spatial + dIdx, srcRgba[sIdx + 2] * inv255, dtype);
    }
  }
}

function packThreeFrames(prevFrame, curFrame, nxtFrame, dst9ch) {
  const len = prevFrame.length;
  dst9ch.set(prevFrame, 0);
  dst9ch.set(curFrame, len);
  dst9ch.set(nxtFrame, len * 2);
}

/**
 * Dedicated recurrent Video Super-Resolution adapter for AnimeSR v2 (4×).
 *
 * AnimeSR cannot run through the single-image SISR pipeline because each step
 * consumes 3 temporal frames concatenated into `x` ([1, 9, H, W]), the previous
 * SR frame `fb` ([1, 3, 4H, 4W]), and the latent hidden state `state`
 * ([1, 64, H, W]), and returns `(out_img, out_state)`.
 *
 * Spatial tiling maintains independent per-tile recurrent states and blends
 * overlapping 4× tile outputs with the same raised-cosine feather used by the
 * CPU tiled pipeline. Call `reset()` whenever switching videos, cancelling, or
 * crossing a hard scene cut.
 */
export function createAnimeSRAdapter(engine, { onLog = () => {} } = {}) {
  let tileStates = new Map(); // tileIndex -> { prev2, prev1, fb, state, padW, padH, dtype }
  let currentKey = null;
  let frameIndex = 0;
  let bandRgb = null;
  let bandWeight = null;
  let bandCapW = 0;
  let bandCapH = 0;
  let curPlanar = null;
  let input9 = null;

  function reset() {
    tileStates.clear();
    currentKey = null;
    frameIndex = 0;
    bandRgb = null;
    bandWeight = null;
    bandCapW = 0;
    bandCapH = 0;
    curPlanar = null;
    input9 = null;
  }

  function ensureBand(outW, bandH) {
    if (!bandRgb || bandCapW !== outW || bandCapH !== bandH) {
      bandRgb = new Float32Array(outW * bandH * 3);
      bandWeight = new Float32Array(outW * bandH);
      bandCapW = outW;
      bandCapH = bandH;
    } else {
      bandRgb.fill(0);
      bandWeight.fill(0);
    }
  }

  function estimateStateBytes(grid, padW, padH, dtype) {
    const bpe = dtype === 'float16' ? 2 : 4;
    const perTile =
      (2 * 3 * padW * padH + // prev2 + prev1
        3 * (padW * ANIMESR_SCALE) * (padH * ANIMESR_SCALE) + // fb
        ANIMESR_STATE_CH * padW * padH) * // latent state
      bpe;
    return perTile * grid.totalTiles;
  }

  async function upscaleFrame({
    rgba,
    width,
    height,
    tileSize = DEFAULT_TILE_SIZE,
    overlap = DEFAULT_OVERLAP,
    blendMode = 'linear',
    signal = null,
    onProgress = null,
  }) {
    const engState = engine.getState();
    if (!engState.session) {
      throw new Error('Model session is not loaded. Load AnimeSR v2 first.');
    }
    if (signal?.aborted) {
      return { cancelled: true, tilesCompleted: 0, totalTiles: 0 };
    }

    const dtype = engState.activeModel?.dtype || 'float16';
    const scale = engState.activeModel?.scale || ANIMESR_SCALE;
    const grid = computeTileGrid(width, height, tileSize, overlap);
    const padW = padUpToMultiple(grid.tileWidth, ANIMESR_ALIGN);
    const padH = padUpToMultiple(grid.tileHeight, ANIMESR_ALIGN);
    const outW = width * scale;
    const outH = height * scale;
    const outPadW = padW * scale;
    const outPadH = padH * scale;
    const outTileW = grid.tileWidth * scale;
    const outTileH = grid.tileHeight * scale;

    const configKey = `${width}x${height}:${tileSize}:${overlap}:${dtype}:${engState.activeModel?.id || ''}`;
    if (currentKey !== configKey) {
      tileStates.clear();
      currentKey = configKey;
      frameIndex = 0;
      const stateBytes = estimateStateBytes(grid, padW, padH, dtype);
      onLog(
        `AnimeSR state initialized for ${width}×${height} (${grid.totalTiles} tile(s), padded tile ${padW}×${padH}, dtype=${dtype}, ~${(stateBytes / (1024 * 1024)).toFixed(1)} MiB recurrent state).`
      );
    }

    const bandHeight = outTileH;
    ensureBand(outW, bandHeight);
    const outRgba = new Uint8ClampedArray(outW * outH * 4);

    const frameElems = 3 * padW * padH;
    if (!curPlanar || curPlanar.length !== frameElems || (dtype === 'float16' && curPlanar instanceof Float32Array) || (dtype === 'float32' && !(curPlanar instanceof Float32Array))) {
      curPlanar = makeBuffer(frameElems, dtype);
      input9 = makeBuffer(frameElems * 3, dtype);
    }

    const stats = { minVal: Infinity, maxVal: -Infinity, nanCount: 0, infCount: 0 };
    const tStart = performance.now();
    let totalInferMs = 0;
    let totalBlendMs = 0;
    let tilesCompleted = 0;
    let bandBaseY = 0;
    let firstInDims = null;
    let firstOutDims = null;
    let lastRunCount = engState.runCount;
    const weightCache = new Map();

    function getWeights(len, leftOv, rightOv) {
      const k = `${len}:${leftOv}:${rightOv}:${blendMode}`;
      let arr = weightCache.get(k);
      if (!arr) {
        arr = buildAxisWeights(len, leftOv, rightOv, blendMode);
        weightCache.set(k, arr);
      }
      return arr;
    }

    try {
      for (let ty = 0; ty < grid.rowCount; ty += 1) {
        const row = grid.rows[ty];
        for (let tx = 0; tx < grid.cols; tx += 1) {
          if (signal?.aborted) {
            return { cancelled: true, tilesCompleted, totalTiles: grid.totalTiles };
          }
          const tile = row[tx];
          extractTilePlanar(rgba, width, tile, padW, padH, curPlanar, dtype);

          let ts = tileStates.get(tile.index);
          if (!ts) {
            const p2 = makeBuffer(frameElems, dtype);
            p2.set(curPlanar);
            const p1 = makeBuffer(frameElems, dtype);
            p1.set(curPlanar);
            ts = {
              prev2: p2,
              prev1: p1,
              fb: makeBuffer(3 * outPadW * outPadH, dtype),
              state: makeBuffer(ANIMESR_STATE_CH * padW * padH, dtype),
            };
            tileStates.set(tile.index, ts);
          }

          // Causal 3-frame window matching upstream AnimeSRInferenceHelper:
          // [prev2, prev1, cur] (on frame 0 all three equal f0).
          packThreeFrames(ts.prev2, ts.prev1, curPlanar, input9);

          const weightsX = getWeights(outTileW, tile.leftOverlap * scale, tile.rightOverlap * scale);
          const weightsY = getWeights(outTileH, tile.topOverlap * scale, tile.bottomOverlap * scale);

          const res = await engine.runCustomSession({
            feeds: [
              { name: 'x', data: input9, dims: [1, 9, padH, padW], dtype },
              { name: 'fb', data: ts.fb, dims: [1, 3, outPadH, outPadW], dtype },
              { name: 'state', data: ts.state, dims: [1, ANIMESR_STATE_CH, padH, padW], dtype },
            ],
            outputNames: ['out_img', 'out_state'],
            onOutputs(outputs, meta) {
              const outImg = outputs.out_img;
              const outState = outputs.out_state;
              // Persist recurrent feedback and hidden state for next frame.
              if (outImg.data.length !== ts.fb.length) {
                throw new Error(`AnimeSR out_img length mismatch: got ${outImg.data.length}, expected ${ts.fb.length}.`);
              }
              if (outState.data.length !== ts.state.length) {
                throw new Error(`AnimeSR out_state length mismatch: got ${outState.data.length}, expected ${ts.state.length}.`);
              }
              ts.fb.set(outImg.data);
              ts.state.set(outState.data);

              // Shift temporal frame window.
              ts.prev2.set(ts.prev1);
              ts.prev1.set(curPlanar);

              // Accumulate cropped [outTileH, outTileW] region into rolling band.
              const tb0 = performance.now();
              const padSpatial = outPadW * outPadH;
              const tileOutX = tile.x * scale;
              const tileOutY = tile.y * scale;
              const localY0 = tileOutY - bandBaseY;

              for (let r = 0; r < outTileH; r += 1) {
                const wy = weightsY[r];
                if (wy === 0) continue;
                const dstRow = (localY0 + r) * outW + tileOutX;
                const srcRow = r * outPadW;
                for (let c = 0; c < outTileW; c += 1) {
                  const wx = weightsX[c];
                  if (wx === 0) continue;
                  const w = wx * wy;
                  const sPx = srcRow + c;
                  const rRaw = readVal(outImg.data, sPx, dtype);
                  const gRaw = readVal(outImg.data, padSpatial + sPx, dtype);
                  const bRaw = readVal(outImg.data, 2 * padSpatial + sPx, dtype);

                  const rf = Number.isFinite(rRaw) ? rRaw : (Number.isNaN(rRaw) ? (stats.nanCount += 1, 0) : (stats.infCount += 1, 0));
                  const gf = Number.isFinite(gRaw) ? gRaw : (Number.isNaN(gRaw) ? (stats.nanCount += 1, 0) : (stats.infCount += 1, 0));
                  const bf = Number.isFinite(bRaw) ? bRaw : (Number.isNaN(bRaw) ? (stats.nanCount += 1, 0) : (stats.infCount += 1, 0));

                  if (Number.isFinite(rRaw)) { if (rRaw < stats.minVal) stats.minVal = rRaw; if (rRaw > stats.maxVal) stats.maxVal = rRaw; }
                  if (Number.isFinite(gRaw)) { if (gRaw < stats.minVal) stats.minVal = gRaw; if (gRaw > stats.maxVal) stats.maxVal = gRaw; }
                  if (Number.isFinite(bRaw)) { if (bRaw < stats.minVal) stats.minVal = bRaw; if (bRaw > stats.maxVal) stats.maxVal = bRaw; }

                  const dPx = dstRow + c;
                  const rgbIdx = dPx * 3;
                  bandRgb[rgbIdx] += rf * w;
                  bandRgb[rgbIdx + 1] += gf * w;
                  bandRgb[rgbIdx + 2] += bf * w;
                  bandWeight[dPx] += w;
                }
              }
              totalBlendMs += performance.now() - tb0;

              return {
                meta,
                inDims: [1, 9, padH, padW],
                outDims: Array.from(outImg.dims),
              };
            },
          });

          if (!firstInDims) firstInDims = res.inDims;
          if (!firstOutDims) firstOutDims = res.outDims;
          totalInferMs += res.meta.inferMs;
          lastRunCount = res.meta.runCount;
          tilesCompleted += 1;

          onProgress?.({
            tilesCompleted,
            totalTiles: grid.totalTiles,
            tileIndex: tile.index,
            tile,
            tileInferMs: res.meta.inferMs,
            elapsedMs: performance.now() - tStart,
          });
        }

        // Flush finalized rows from rolling band to outRgba.
        const nextRowOutY = ty < grid.rowCount - 1 ? grid.ys[ty + 1] * scale : outH;
        const flushRows = nextRowOutY - bandBaseY;
        for (let r = 0; r < flushRows; r += 1) {
          const outY = bandBaseY + r;
          const bRow = r * outW;
          const oRow = outY * outW * 4;
          for (let c = 0; c < outW; c += 1) {
            const px = bRow + c;
            const w = bandWeight[px];
            const d = oRow + c * 4;
            if (w <= 0) {
              outRgba[d] = 0;
              outRgba[d + 1] = 0;
              outRgba[d + 2] = 0;
              outRgba[d + 3] = 255;
            } else {
              const invW = 1 / w;
              const ri = px * 3;
              outRgba[d] = Math.round(Math.min(1, Math.max(0, bandRgb[ri] * invW)) * 255);
              outRgba[d + 1] = Math.round(Math.min(1, Math.max(0, bandRgb[ri + 1] * invW)) * 255);
              outRgba[d + 2] = Math.round(Math.min(1, Math.max(0, bandRgb[ri + 2] * invW)) * 255);
              outRgba[d + 3] = 255;
            }
          }
        }
        const remRows = bandHeight - flushRows;
        if (remRows > 0) {
          bandRgb.copyWithin(0, flushRows * outW * 3);
          bandRgb.fill(0, remRows * outW * 3);
          bandWeight.copyWithin(0, flushRows * outW);
          bandWeight.fill(0, remRows * outW);
        } else {
          bandRgb.fill(0);
          bandWeight.fill(0);
        }
        bandBaseY = nextRowOutY;
      }

      frameIndex += 1;
      const totalMs = performance.now() - tStart;
      return {
        cancelled: false,
        rgba: outRgba,
        width: outW,
        height: outH,
        grid,
        tilesCompleted,
        totalTiles: grid.totalTiles,
        inDims: firstInDims,
        outDims: firstOutDims,
        inType: dtype,
        outType: dtype,
        inferMs: totalInferMs,
        totalMs,
        runCount: lastRunCount,
        blendMode,
        zeroWeightPixels: 0,
        frameIndex,
        stats,
        profile: {
          mode: 'animesr-recurrent',
          ortRunMs: totalInferMs,
          blendMs: totalBlendMs,
          totalMs,
        },
        memory: {
          stateBytes: estimateStateBytes(grid, padW, padH, dtype),
          outputBytes: outRgba.byteLength,
          totalAllocatedBytes: estimateStateBytes(grid, padW, padH, dtype) + outRgba.byteLength,
          jsHeapBytes: globalThis.performance?.memory?.usedJSHeapSize ?? null,
        },
      };
    } finally {
      weightCache.clear();
    }
  }

  return {
    upscaleFrame,
    reset,
    releaseBuffers: reset,
    hasNativeF16: HAS_NATIVE_FLOAT16_ARRAY,
  };
}
