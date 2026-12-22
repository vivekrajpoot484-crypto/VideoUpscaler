import { readFloat16 } from './fp16.js';

export const DEFAULT_TILE_SIZE = 256;
export const DEFAULT_OVERLAP = 16;
export const MODEL_SCALE = 2;

/**
 * Compute tile start positions along a single axis so that:
 * - Every pixel in [0, length) is covered with zero gaps.
 * - When length <= tileSize, returns a single tile starting at 0.
 * - Adjacent tiles overlap by at least `overlap` pixels, and the final tile
 *   shifts cleanly inward to `length - tileSize` so every tile has full
 *   `tileSize` context when `length >= tileSize`.
 */
export function computeAxisStarts(length, tileSize, overlap) {
  if (!Number.isInteger(length) || length < 1) {
    throw new Error(`Axis length must be a positive integer, got ${length}.`);
  }
  if (!Number.isInteger(tileSize) || tileSize < 32) {
    throw new Error(`Tile size must be an integer >= 32, got ${tileSize}.`);
  }
  if (!Number.isInteger(overlap) || overlap < 0) {
    throw new Error(`Overlap must be a non-negative integer, got ${overlap}.`);
  }
  if (overlap * 2 >= tileSize) {
    throw new Error(`Overlap (${overlap}) must be strictly less than half of tile size (${tileSize}).`);
  }

  if (length <= tileSize) {
    return [0];
  }

  const stride = tileSize - overlap;
  const starts = [];
  for (let pos = 0; ; pos += stride) {
    if (pos + tileSize >= length) {
      starts.push(length - tileSize);
      break;
    }
    starts.push(pos);
  }
  return starts;
}

/**
 * Plan the complete 2D grid of overlapping tiles for an input frame.
 */
export function computeTileGrid(width, height, tileSize = DEFAULT_TILE_SIZE, overlap = DEFAULT_OVERLAP) {
  const xs = computeAxisStarts(width, tileSize, overlap);
  const ys = computeAxisStarts(height, tileSize, overlap);
  const tileW = Math.min(width, tileSize);
  const tileH = Math.min(height, tileSize);

  const rows = ys.map((y, ty) => {
    const prevYEnd = ty > 0 ? ys[ty - 1] + tileH : 0;
    const nextYStart = ty < ys.length - 1 ? ys[ty + 1] : height;
    const topOverlap = ty > 0 ? prevYEnd - y : 0;
    const bottomOverlap = ty < ys.length - 1 ? y + tileH - nextYStart : 0;

    return xs.map((x, tx) => {
      const prevXEnd = tx > 0 ? xs[tx - 1] + tileW : 0;
      const nextXStart = tx < xs.length - 1 ? xs[tx + 1] : width;
      const leftOverlap = tx > 0 ? prevXEnd - x : 0;
      const rightOverlap = tx < xs.length - 1 ? x + tileW - nextXStart : 0;

      return {
        index: ty * xs.length + tx,
        tx,
        ty,
        x,
        y,
        width: tileW,
        height: tileH,
        leftOverlap,
        rightOverlap,
        topOverlap,
        bottomOverlap,
        hasLeft: tx > 0,
        hasRight: tx < xs.length - 1,
        hasTop: ty > 0,
        hasBottom: ty < ys.length - 1,
      };
    });
  });

  return {
    width,
    height,
    tileSize,
    overlap,
    tileWidth: tileW,
    tileHeight: tileH,
    cols: xs.length,
    rowCount: ys.length,
    totalTiles: xs.length * ys.length,
    xs,
    ys,
    rows,
  };
}

/**
 * Compute per-pixel 1D blending weights along a tile axis in OUTPUT pixels.
 *
 * - `blendMode === 'linear'` (default): discards the outermost convolution
 *   border pixels on interior tile seams (up to 8 output px, capped at
 *   overlapOut / 4) and applies a smooth raised-cosine feather across the rest
 *   of the overlap so adjacent tiles sum smoothly and hide border artifacts.
 * - `blendMode === 'crop'`: diagnostic hard-cut midpoint split (no feather)
 *   for side-by-side seam comparison against blended reconstruction.
 */
export function buildAxisWeights(outLen, leftOverlapOut, rightOverlapOut, blendMode = 'linear') {
  const weights = new Float32Array(outLen);
  weights.fill(1.0);

  if (leftOverlapOut > 0) {
    if (blendMode === 'crop') {
      const cut = Math.floor(leftOverlapOut / 2);
      for (let i = 0; i < Math.min(outLen, cut); i += 1) {
        weights[i] = 0;
      }
    } else {
      const guard = leftOverlapOut >= 8 ? Math.min(8, Math.floor(leftOverlapOut / 4)) : 0;
      const rampLen = Math.max(1, leftOverlapOut - 2 * guard);
      const limit = Math.min(outLen, leftOverlapOut);
      for (let i = 0; i < limit; i += 1) {
        if (i < guard) {
          weights[i] = 0;
        } else if (i >= leftOverlapOut - guard) {
          // Past the inner guard zone; stays 1.0 (multiplied with right ramp if any).
        } else {
          // Sample at pixel center so wLeft(d) + wRight(ov-1-d) === 1.0 exactly.
          const t = (i - guard + 0.5) / rampLen;
          const w = 0.5 - 0.5 * Math.cos(Math.PI * t);
          weights[i] = Math.min(weights[i], w);
        }
      }
    }
  }

  if (rightOverlapOut > 0) {
    const start = Math.max(0, outLen - rightOverlapOut);
    if (blendMode === 'crop') {
      const cut = Math.floor(rightOverlapOut / 2);
      const cutIdx = outLen - cut;
      for (let i = Math.max(0, cutIdx); i < outLen; i += 1) {
        weights[i] = 0;
      }
    } else {
      const guard = rightOverlapOut >= 8 ? Math.min(8, Math.floor(rightOverlapOut / 4)) : 0;
      const rampLen = Math.max(1, rightOverlapOut - 2 * guard);
      for (let i = start; i < outLen; i += 1) {
        const distFromEnd = outLen - 1 - i;
        if (distFromEnd < guard) {
          weights[i] = 0;
        } else if (distFromEnd >= rightOverlapOut - guard) {
          // Keep full weight inside the opposite edge's guard zone.
        } else {
          const t = (distFromEnd - guard + 0.5) / rampLen;
          const w = 0.5 - 0.5 * Math.cos(Math.PI * t);
          weights[i] = Math.min(weights[i], w);
        }
      }
    }
  }

  return weights;
}

/**
 * Copy a rectangular RGBA tile from the full source frame into a reusable buffer.
 */
function extractTileRgba(srcRgba, srcW, tile, dstBuf, padW = tile.width, padH = tile.height) {
  const srcStride = srcW * 4;
  if (padW === tile.width && padH === tile.height) {
    const rowBytes = tile.width * 4;
    for (let r = 0; r < tile.height; r += 1) {
      const srcOffset = (tile.y + r) * srcStride + tile.x * 4;
      dstBuf.set(srcRgba.subarray(srcOffset, srcOffset + rowBytes), r * rowBytes);
    }
    return;
  }
  // Edge-replicate padding when tile dims must satisfy spatial alignment.
  for (let r = 0; r < padH; r += 1) {
    const sr = tile.y + Math.min(r, tile.height - 1);
    const dstRow = r * padW * 4;
    for (let c = 0; c < padW; c += 1) {
      const sc = tile.x + Math.min(c, tile.width - 1);
      const sOff = sr * srcStride + sc * 4;
      const dOff = dstRow + c * 4;
      dstBuf[dOff] = srcRgba[sOff];
      dstBuf[dOff + 1] = srcRgba[sOff + 1];
      dstBuf[dOff + 2] = srcRgba[sOff + 2];
      dstBuf[dOff + 3] = srcRgba[sOff + 3];
    }
  }
}

/**
 * Blend a single float16 or float32 tile output into the rolling float32
 * row-band accumulator without rounding intermediate pixels to uint8.
 */
function accumulateTileIntoBand({
  outputData,
  outType = 'float16',
  outTileW,
  outTileH,
  outStrideW = outTileW,
  outPadH = outTileH,
  bandRgb,
  bandWeight,
  bandWidth,
  bandBaseY,
  tileOutX,
  tileOutY,
  weightsX,
  weightsY,
  stats,
}) {
  const spatial = outStrideW * outPadH;
  const localY0 = tileOutY - bandBaseY;
  const isF16 = outType === 'float16';

  for (let r = 0; r < outTileH; r += 1) {
    const wy = weightsY[r];
    if (wy === 0) continue;
    const bandRowOffset = (localY0 + r) * bandWidth + tileOutX;
    const srcRowOffset = r * outStrideW;

    for (let c = 0; c < outTileW; c += 1) {
      const wx = weightsX[c];
      if (wx === 0) continue;
      const w = wx * wy;
      const srcPx = srcRowOffset + c;

      const rRaw = isF16 ? readFloat16(outputData, srcPx) : outputData[srcPx];
      const gRaw = isF16 ? readFloat16(outputData, spatial + srcPx) : outputData[spatial + srcPx];
      const bRaw = isF16 ? readFloat16(outputData, 2 * spatial + srcPx) : outputData[2 * spatial + srcPx];

      const rf = Number.isFinite(rRaw) ? rRaw : (Number.isNaN(rRaw) ? (stats.nanCount += 1, 0) : (stats.infCount += 1, 0));
      const gf = Number.isFinite(gRaw) ? gRaw : (Number.isNaN(gRaw) ? (stats.nanCount += 1, 0) : (stats.infCount += 1, 0));
      const bf = Number.isFinite(bRaw) ? bRaw : (Number.isNaN(bRaw) ? (stats.nanCount += 1, 0) : (stats.infCount += 1, 0));

      if (Number.isFinite(rRaw)) {
        if (rRaw < stats.minVal) stats.minVal = rRaw;
        if (rRaw > stats.maxVal) stats.maxVal = rRaw;
      }
      if (Number.isFinite(gRaw)) {
        if (gRaw < stats.minVal) stats.minVal = gRaw;
        if (gRaw > stats.maxVal) stats.maxVal = gRaw;
      }
      if (Number.isFinite(bRaw)) {
        if (bRaw < stats.minVal) stats.minVal = bRaw;
        if (bRaw > stats.maxVal) stats.maxVal = bRaw;
      }

      const dstPx = bandRowOffset + c;
      const rgbIdx = dstPx * 3;
      bandRgb[rgbIdx] += rf * w;
      bandRgb[rgbIdx + 1] += gf * w;
      bandRgb[rgbIdx + 2] += bf * w;
      bandWeight[dstPx] += w;
    }
  }
}

/**
 * Flush finalized rows [bandBaseY, flushEndY) from the rolling float32 band
 * into the final RGBA Uint8ClampedArray, clamping to [0, 1] once.
 */
function flushBandRows({ bandRgb, bandWeight, bandWidth, bandHeight, bandBaseY, flushEndY, outRgba }) {
  const flushRows = flushEndY - bandBaseY;
  if (flushRows <= 0) return;

  let zeroWeightPixels = 0;
  for (let r = 0; r < flushRows; r += 1) {
    const outY = bandBaseY + r;
    const bandRowPx = r * bandWidth;
    const outRowOffset = outY * bandWidth * 4;
    for (let c = 0; c < bandWidth; c += 1) {
      const px = bandRowPx + c;
      const w = bandWeight[px];
      const dst = outRowOffset + c * 4;
      if (w <= 0) {
        zeroWeightPixels += 1;
        outRgba[dst] = 0;
        outRgba[dst + 1] = 0;
        outRgba[dst + 2] = 0;
        outRgba[dst + 3] = 255;
      } else {
        const invW = 1 / w;
        const rgbIdx = px * 3;
        const rv = Math.min(1, Math.max(0, bandRgb[rgbIdx] * invW));
        const gv = Math.min(1, Math.max(0, bandRgb[rgbIdx + 1] * invW));
        const bv = Math.min(1, Math.max(0, bandRgb[rgbIdx + 2] * invW));
        outRgba[dst] = Math.round(rv * 255);
        outRgba[dst + 1] = Math.round(gv * 255);
        outRgba[dst + 2] = Math.round(bv * 255);
        outRgba[dst + 3] = 255;
      }
    }
  }

  // Shift remaining overlapped rows to the top of the band and clear the tail.
  const remainingRows = bandHeight - flushRows;
  if (remainingRows > 0) {
    bandRgb.copyWithin(0, flushRows * bandWidth * 3);
    bandRgb.fill(0, remainingRows * bandWidth * 3);
    bandWeight.copyWithin(0, flushRows * bandWidth);
    bandWeight.fill(0, remainingRows * bandWidth);
  } else {
    bandRgb.fill(0);
    bandWeight.fill(0);
  }

  return zeroWeightPixels;
}

/**
 * Create a reusable tiled upscaler bound to the shared WebGPU engine.
 * Reuses tile input & rolling row-band accumulation buffers across frames of
 * matching configuration so high-resolution video runs allocate minimally.
 */
export function createTiledUpscaler(engine) {
  let tileInputBuf = null;
  let bandRgb = null;
  let bandWeight = null;
  let bandCapWidth = 0;
  let bandCapHeight = 0;

  function ensureBuffers(tileW, tileH, outW, bandH) {
    const tileLen = tileW * tileH * 4;
    if (!tileInputBuf || tileInputBuf.length !== tileLen) {
      tileInputBuf = new Uint8ClampedArray(tileLen);
    }
    if (!bandRgb || bandCapWidth !== outW || bandCapHeight !== bandH) {
      bandRgb = new Float32Array(outW * bandH * 3);
      bandWeight = new Float32Array(outW * bandH);
      bandCapWidth = outW;
      bandCapHeight = bandH;
    } else {
      bandRgb.fill(0);
      bandWeight.fill(0);
    }
  }

  function releaseBuffers() {
    tileInputBuf = null;
    bandRgb = null;
    bandWeight = null;
    bandCapWidth = 0;
    bandCapHeight = 0;
  }

  /**
   * Upscale an RGBA image sequentially in overlapping tiles using the shared
   * ONNX Runtime WebGPU session.
   */
  async function upscaleRgbaTiled({
    rgba,
    width,
    height,
    scale = null,
    dtype = null,
    spatialAlignment = null,
    tileSize = DEFAULT_TILE_SIZE,
    overlap = DEFAULT_OVERLAP,
    blendMode = 'linear',
    layoutMode = 'NCHW_HW',
    signal = null,
    onProgress = null,
  }) {
    const engState = engine.getState();
    if (!engState.session) {
      throw new Error('Model session is not loaded. Load the WebGPU model first.');
    }
    if (signal?.aborted) {
      return { cancelled: true, tilesCompleted: 0, totalTiles: 0 };
    }

    const activeScale = Number(scale ?? engState.activeModel?.scale ?? MODEL_SCALE) || MODEL_SCALE;
    const activeDtype = dtype || engState.activeModel?.dtype || 'float16';
    const align = Math.max(1, Number(spatialAlignment ?? engState.activeModel?.spatialAlignment ?? 1) || 1);

    const grid = computeTileGrid(width, height, tileSize, overlap);
    const padTileW = align > 1 ? Math.ceil(grid.tileWidth / align) * align : grid.tileWidth;
    const padTileH = align > 1 ? Math.ceil(grid.tileHeight / align) * align : grid.tileHeight;
    const outW = width * activeScale;
    const outH = height * activeScale;
    const outTileW = grid.tileWidth * activeScale;
    const outTileH = grid.tileHeight * activeScale;
    const outPadW = padTileW * activeScale;
    const outPadH = padTileH * activeScale;
    const bandHeight = outTileH;

    let outRgba;
    try {
      ensureBuffers(padTileW, padTileH, outW, bandHeight);
      outRgba = new Uint8ClampedArray(outW * outH * 4);
    } catch (allocErr) {
      releaseBuffers();
      throw new Error(
        `Failed to allocate ${outW}×${outH} output/reconstruction buffers (${((outW * outH * 4 + outW * bandHeight * 16) / (1024 * 1024)).toFixed(1)} MiB needed). ${allocErr.message}`
      );
    }

    const estimatedScratchBytes =
      tileInputBuf.byteLength + bandRgb.byteLength + bandWeight.byteLength;
    const estimatedOutputBytes = outRgba.byteLength;

    const stats = {
      minVal: Infinity,
      maxVal: -Infinity,
      nanCount: 0,
      infCount: 0,
    };

    const tStart = performance.now();
    let tilesCompleted = 0;
    let totalInferMs = 0;
    let totalPreprocessMs = 0;
    let totalTensorCreateMs = 0;
    let totalReadbackMs = 0;
    let totalBlendMs = 0;
    let totalReconstructMs = 0;
    let zeroWeightPixels = 0;
    let firstInDims = null;
    let firstOutDims = null;
    let inType = activeDtype;
    let outType = activeDtype;
    let lastRunCount = engState.runCount;
    let bandBaseY = 0;

    // Cache weight arrays by (len, leftOv, rightOv) since most interior tiles share identical geometry.
    const weightCache = new Map();
    function getWeights(len, leftOv, rightOv) {
      const key = `${len}:${leftOv}:${rightOv}:${blendMode}`;
      let arr = weightCache.get(key);
      if (!arr) {
        arr = buildAxisWeights(len, leftOv, rightOv, blendMode);
        weightCache.set(key, arr);
      }
      return arr;
    }

    try {
      for (let ty = 0; ty < grid.rowCount; ty += 1) {
        const row = grid.rows[ty];
        for (let tx = 0; tx < grid.cols; tx += 1) {
          if (signal?.aborted) {
            return {
              cancelled: true,
              tilesCompleted,
              totalTiles: grid.totalTiles,
              grid,
              totalMs: performance.now() - tStart,
              inferMs: totalInferMs,
            };
          }

          const tile = row[tx];
          const tc0 = performance.now();
          extractTileRgba(rgba, width, tile, tileInputBuf, padTileW, padTileH);
          const tc1 = performance.now();
          totalPreprocessMs += tc1 - tc0;

          const weightsX = getWeights(
            outTileW,
            tile.leftOverlap * activeScale,
            tile.rightOverlap * activeScale
          );
          const weightsY = getWeights(
            outTileH,
            tile.topOverlap * activeScale,
            tile.bottomOverlap * activeScale
          );

          const tileRes = await engine.runWithRawOutput({
            rgba: tileInputBuf,
            width: padTileW,
            height: padTileH,
            layoutMode,
            dtype: activeDtype,
            onOutput(outputData, meta) {
              const [n, c, oh, ow] = meta.outDims;
              if (n !== 1 || c !== 3 || oh !== outPadH || ow !== outPadW) {
                throw new Error(
                  `Tile #${tile.index} produced unexpected dims [${meta.outDims.join(', ')}] (expected [1, 3, ${outPadH}, ${outPadW}]).`
                );
              }
              if (signal?.aborted) {
                return { cancelled: true, meta };
              }
              const tb0 = performance.now();
              accumulateTileIntoBand({
                outputData,
                outType: meta.outType,
                outTileW,
                outTileH,
                outStrideW: ow,
                outPadH: oh,
                bandRgb,
                bandWeight,
                bandWidth: outW,
                bandBaseY,
                tileOutX: tile.x * activeScale,
                tileOutY: tile.y * activeScale,
                weightsX,
                weightsY,
                stats,
              });
              const tb1 = performance.now();
              totalBlendMs += tb1 - tb0;
              return { cancelled: false, meta };
            },
          });

          if (tileRes.cancelled || signal?.aborted) {
            return {
              cancelled: true,
              tilesCompleted,
              totalTiles: grid.totalTiles,
              grid,
              totalMs: performance.now() - tStart,
              inferMs: totalInferMs,
            };
          }

          if (!firstInDims) firstInDims = tileRes.meta.inDims;
          if (!firstOutDims) firstOutDims = tileRes.meta.outDims;
          inType = tileRes.meta.inType;
          outType = tileRes.meta.outType;
          totalInferMs += tileRes.meta.inferMs;
          if (tileRes.meta.timing) {
            totalPreprocessMs += tileRes.meta.timing.preprocessMs;
            totalTensorCreateMs += tileRes.meta.timing.tensorCreateMs;
            totalReadbackMs += tileRes.meta.timing.readbackMs;
          }
          lastRunCount = tileRes.meta.runCount;
          tilesCompleted += 1;

          if (onProgress) {
            onProgress({
              tilesCompleted,
              totalTiles: grid.totalTiles,
              tileIndex: tile.index,
              tile,
              tileInferMs: tileRes.meta.inferMs,
              elapsedMs: performance.now() - tStart,
            });
          }
        }

        // Flush finalized rows before advancing to next tile row.
        const nextRowOutY = ty < grid.rowCount - 1 ? grid.ys[ty + 1] * activeScale : outH;
        const tr0 = performance.now();
        zeroWeightPixels += flushBandRows({
          bandRgb,
          bandWeight,
          bandWidth: outW,
          bandHeight,
          bandBaseY,
          flushEndY: nextRowOutY,
          outRgba,
        });
        totalReconstructMs += performance.now() - tr0;
        bandBaseY = nextRowOutY;
      }

      const totalMs = performance.now() - tStart;
      const jsHeapBytes = globalThis.performance?.memory?.usedJSHeapSize ?? null;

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
        inType,
        outType,
        inferMs: totalInferMs,
        totalMs,
        runCount: lastRunCount,
        blendMode,
        zeroWeightPixels,
        stats,
        profile: {
          mode: 'cpu-tiled',
          preprocessMs: totalPreprocessMs,
          tensorCreateMs: totalTensorCreateMs,
          ortRunMs: totalInferMs,
          readbackMs: totalReadbackMs,
          blendMs: totalBlendMs,
          reconstructMs: totalReconstructMs,
          totalMs,
        },
        memory: {
          scratchBytes: estimatedScratchBytes,
          outputBytes: estimatedOutputBytes,
          totalAllocatedBytes: estimatedScratchBytes + estimatedOutputBytes,
          jsHeapBytes,
        },
      };
    } finally {
      weightCache.clear();
    }
  }

  /**
   * Release buffers if a caller switches resolution or cancels permanently.
   * For active video processing, keep buffers alive across frames.
   */
  return {
    upscaleRgbaTiled,
    releaseBuffers,
  };
}
