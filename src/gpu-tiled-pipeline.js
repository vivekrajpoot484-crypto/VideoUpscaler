import { MODEL_SCALE, DEFAULT_OVERLAP, DEFAULT_TILE_SIZE, computeTileGrid } from './tiled-upscaler.js';
import { float32ToFloat16Bits } from './fp16.js';

const align16 = (bytes) => Math.max(16, Math.ceil(bytes / 16) * 16);

const PREPROCESS_WGSL = /* wgsl */ `
enable f16;

struct Params {
  srcW: u32,
  srcH: u32,
  tileX: u32,
  tileY: u32,
  tileW: u32,
  tileH: u32,
  _pad0: u32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> srcPacked: array<u32>;
@group(0) @binding(2) var<storage, read_write> dstF16: array<f16>;
@group(0) @binding(3) var<storage, read> normLut: array<f16>;

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.tileW || gid.y >= params.tileH) {
    return;
  }
  let sx = params.tileX + gid.x;
  let sy = params.tileY + gid.y;
  let px = srcPacked[sy * params.srcW + sx];
  let spatial = params.tileW * params.tileH;
  let dstIdx = gid.y * params.tileW + gid.x;
  dstF16[dstIdx] = normLut[px & 255u];
  dstF16[spatial + dstIdx] = normLut[(px >> 8u) & 255u];
  dstF16[2u * spatial + dstIdx] = normLut[(px >> 16u) & 255u];
}
`;

const ACCUMULATE_WGSL = /* wgsl */ `
enable f16;

struct Params {
  tileOutX: u32,
  tileOutY: u32,
  tileOutW: u32,
  tileOutH: u32,
  outW: u32,
  bandBaseY: u32,
  leftOv: u32,
  rightOv: u32,
  topOv: u32,
  bottomOv: u32,
  isCrop: u32,
  _pad0: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> tileF16: array<f16>;
@group(0) @binding(2) var<storage, read_write> band: array<vec4<f32>>;

const PI: f32 = 3.14159265358979323846;

fn axisWeight(i: u32, len: u32, leftOv: u32, rightOv: u32, isCrop: u32) -> f32 {
  var w: f32 = 1.0;

  if (leftOv > 0u) {
    if (isCrop != 0u) {
      let cut = leftOv / 2u;
      if (i < cut) {
        w = 0.0;
      }
    } else {
      var guard: u32 = 0u;
      if (leftOv >= 8u) {
        guard = min(8u, leftOv / 4u);
      }
      let rampLen = max(1.0, f32(leftOv - 2u * guard));
      if (i < leftOv) {
        if (i < guard) {
          w = 0.0;
        } else if (i < leftOv - guard) {
          let t = (f32(i - guard) + 0.5) / rampLen;
          w = min(w, 0.5 - 0.5 * cos(PI * t));
        }
      }
    }
  }

  if (rightOv > 0u) {
    let start = len - min(len, rightOv);
    if (isCrop != 0u) {
      let cut = rightOv / 2u;
      let cutIdx = len - min(len, cut);
      if (i >= cutIdx) {
        w = 0.0;
      }
    } else {
      var guard: u32 = 0u;
      if (rightOv >= 8u) {
        guard = min(8u, rightOv / 4u);
      }
      let rampLen = max(1.0, f32(rightOv - 2u * guard));
      if (i >= start) {
        let distFromEnd = len - 1u - i;
        if (distFromEnd < guard) {
          w = 0.0;
        } else if (distFromEnd < rightOv - guard) {
          let t = (f32(distFromEnd - guard) + 0.5) / rampLen;
          w = min(w, 0.5 - 0.5 * cos(PI * t));
        }
      }
    }
  }

  return w;
}

fn sanitize(v: f32) -> f32 {
  return select(0.0, v, (v == v) && (abs(v) <= 65504.0));
}

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.tileOutW || gid.y >= params.tileOutH) {
    return;
  }
  let wx = axisWeight(gid.x, params.tileOutW, params.leftOv, params.rightOv, params.isCrop);
  let wy = axisWeight(gid.y, params.tileOutH, params.topOv, params.bottomOv, params.isCrop);
  let w = wx * wy;
  if (w <= 0.0) {
    return;
  }

  let spatial = params.tileOutW * params.tileOutH;
  let srcIdx = gid.y * params.tileOutW + gid.x;
  let r = sanitize(f32(tileF16[srcIdx]));
  let g = sanitize(f32(tileF16[spatial + srcIdx]));
  let b = sanitize(f32(tileF16[2u * spatial + srcIdx]));

  let localY = (params.tileOutY - params.bandBaseY) + gid.y;
  let dstIdx = localY * params.outW + (params.tileOutX + gid.x);
  band[dstIdx] = band[dstIdx] + vec4<f32>(r * w, g * w, b * w, w);
}
`;

const FLUSH_PACK_WGSL = /* wgsl */ `
struct Params {
  outW: u32,
  bandHeight: u32,
  bandBaseY: u32,
  flushRows: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> bandIn: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> bandOut: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> outPacked: array<u32>;

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.outW || gid.y >= params.bandHeight) {
    return;
  }
  let idx = gid.y * params.outW + gid.x;
  if (gid.y < params.flushRows) {
    let acc = bandIn[idx];
    var r: u32 = 0u;
    var g: u32 = 0u;
    var b: u32 = 0u;
    if (acc.w > 0.0) {
      let invW = 1.0 / acc.w;
      r = u32(clamp(acc.x * invW, 0.0, 1.0) * 255.0 + 0.5);
      g = u32(clamp(acc.y * invW, 0.0, 1.0) * 255.0 + 0.5);
      b = u32(clamp(acc.z * invW, 0.0, 1.0) * 255.0 + 0.5);
    }
    let outIdx = (params.bandBaseY + gid.y) * params.outW + gid.x;
    outPacked[outIdx] = r | (g << 8u) | (b << 16u) | (255u << 24u);
  }

  // Shift remaining overlapping rows to the top of bandOut and clear tail.
  let remaining = params.bandHeight - params.flushRows;
  if (gid.y < remaining) {
    let srcIdx = (params.flushRows + gid.y) * params.outW + gid.x;
    bandOut[idx] = bandIn[srcIdx];
  } else {
    bandOut[idx] = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
}
`;

/**
 * Experimental Phase 2C GPU-resident tiled pipeline:
 * - Single frame RGBA8 DMA upload -> WGSL preprocess directly to f16 GPUBuffer
 * - `ort.Tensor.fromGpuBuffer` input + `preferredOutputLocation: 'gpu-buffer'` output
 * - WGSL raised-cosine overlap accumulation into ping-pong rolling row bands
 * - Single WGSL pack + ONE final readback for the entire frame (instead of 1 per tile)
 *
 * Keeps CPU tiled reconstruction (tiled-upscaler.js) untouched as fallback/reference.
 */
const PREPROCESS_WGSL_F32 = /* wgsl */ `
struct Params {
  srcW: u32,
  srcH: u32,
  tileX: u32,
  tileY: u32,
  tileW: u32,
  tileH: u32,
  _pad0: u32,
  _pad1: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> srcPacked: array<u32>;
@group(0) @binding(2) var<storage, read_write> dstF32: array<f32>;

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.tileW || gid.y >= params.tileH) {
    return;
  }
  let sx = params.tileX + gid.x;
  let sy = params.tileY + gid.y;
  let px = srcPacked[sy * params.srcW + sx];
  let spatial = params.tileW * params.tileH;
  let dstIdx = gid.y * params.tileW + gid.x;
  let inv = 1.0 / 255.0;
  dstF32[dstIdx] = f32(px & 255u) * inv;
  dstF32[spatial + dstIdx] = f32((px >> 8u) & 255u) * inv;
  dstF32[2u * spatial + dstIdx] = f32((px >> 16u) & 255u) * inv;
}
`;

const ACCUMULATE_WGSL_F32 = /* wgsl */ `
struct Params {
  tileOutX: u32,
  tileOutY: u32,
  tileOutW: u32,
  tileOutH: u32,
  outW: u32,
  bandBaseY: u32,
  leftOv: u32,
  rightOv: u32,
  topOv: u32,
  bottomOv: u32,
  isCrop: u32,
  _pad0: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> tileF32: array<f32>;
@group(0) @binding(2) var<storage, read_write> band: array<vec4<f32>>;

const PI: f32 = 3.14159265358979323846;

fn axisWeight(i: u32, len: u32, leftOv: u32, rightOv: u32, isCrop: u32) -> f32 {
  var w: f32 = 1.0;

  if (leftOv > 0u) {
    if (isCrop != 0u) {
      let cut = leftOv / 2u;
      if (i < cut) { w = 0.0; }
    } else {
      var guard: u32 = 0u;
      if (leftOv >= 8u) { guard = min(8u, leftOv / 4u); }
      let rampLen = max(1.0, f32(leftOv - 2u * guard));
      if (i < leftOv) {
        if (i < guard) {
          w = 0.0;
        } else if (i < leftOv - guard) {
          let t = (f32(i - guard) + 0.5) / rampLen;
          w = min(w, 0.5 - 0.5 * cos(PI * t));
        }
      }
    }
  }

  if (rightOv > 0u) {
    let start = len - min(len, rightOv);
    if (isCrop != 0u) {
      let cut = rightOv / 2u;
      let cutIdx = len - min(len, cut);
      if (i >= cutIdx) { w = 0.0; }
    } else {
      var guard: u32 = 0u;
      if (rightOv >= 8u) { guard = min(8u, rightOv / 4u); }
      let rampLen = max(1.0, f32(rightOv - 2u * guard));
      if (i >= start) {
        let distFromEnd = len - 1u - i;
        if (distFromEnd < guard) {
          w = 0.0;
        } else if (distFromEnd < rightOv - guard) {
          let t = (f32(distFromEnd - guard) + 0.5) / rampLen;
          w = min(w, 0.5 - 0.5 * cos(PI * t));
        }
      }
    }
  }
  return w;
}

fn sanitize(v: f32) -> f32 {
  return select(0.0, v, (v == v) && (abs(v) <= 1e20));
}

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.tileOutW || gid.y >= params.tileOutH) {
    return;
  }
  let wx = axisWeight(gid.x, params.tileOutW, params.leftOv, params.rightOv, params.isCrop);
  let wy = axisWeight(gid.y, params.tileOutH, params.topOv, params.bottomOv, params.isCrop);
  let w = wx * wy;
  if (w <= 0.0) {
    return;
  }

  let spatial = params.tileOutW * params.tileOutH;
  let srcIdx = gid.y * params.tileOutW + gid.x;
  let r = sanitize(tileF32[srcIdx]);
  let g = sanitize(tileF32[spatial + srcIdx]);
  let b = sanitize(tileF32[2u * spatial + srcIdx]);

  let localY = (params.tileOutY - params.bandBaseY) + gid.y;
  let dstIdx = localY * params.outW + (params.tileOutX + gid.x);
  band[dstIdx] = band[dstIdx] + vec4<f32>(r * w, g * w, b * w, w);
}
`;

export function createGpuTiledPipeline(engine) {
  let boundDevice = null;
  let prePipelineF16 = null;
  let accPipelineF16 = null;
  let prePipelineF32 = null;
  let accPipelineF32 = null;
  let flushPipeline = null;

  let srcBuf = null;
  let srcBytesCap = 0;
  let tileBuf = null;
  let tileCap = 0;
  let bandA = null;
  let bandB = null;
  let bandCapBytes = 0;
  let outPackedBuf = null;
  let outPackedCap = 0;
  let readbackBuf = null;
  let readbackCap = 0;
  let preUniformBuf = null;
  let accUniformBuf = null;
  let flushUniformBuf = null;
  let normLutBuf = null;

  function ensurePipelines(device, dtype = 'float16') {
    if (boundDevice !== device) {
      releaseBuffers();
      boundDevice = device;
      prePipelineF16 = null;
      accPipelineF16 = null;
      prePipelineF32 = null;
      accPipelineF32 = null;
      flushPipeline = null;

      flushPipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: FLUSH_PACK_WGSL }), entryPoint: 'main' },
      });
      preUniformBuf = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      accUniformBuf = device.createBuffer({
        size: 48,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      flushUniformBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }

    if (dtype === 'float32') {
      if (!prePipelineF32 || !accPipelineF32) {
        prePipelineF32 = device.createComputePipeline({
          layout: 'auto',
          compute: { module: device.createShaderModule({ code: PREPROCESS_WGSL_F32 }), entryPoint: 'main' },
        });
        accPipelineF32 = device.createComputePipeline({
          layout: 'auto',
          compute: { module: device.createShaderModule({ code: ACCUMULATE_WGSL_F32 }), entryPoint: 'main' },
        });
      }
      return { prePipeline: prePipelineF32, accPipeline: accPipelineF32 };
    }

    if (!prePipelineF16 || !accPipelineF16) {
      if (!device.features.has('shader-f16')) {
        throw new Error('GPU-side f16 tiled pipeline requires WebGPU shader-f16 support.');
      }
      prePipelineF16 = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: PREPROCESS_WGSL }), entryPoint: 'main' },
      });
      accPipelineF16 = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: ACCUMULATE_WGSL }), entryPoint: 'main' },
      });
      // Exact IEEE-754 round-to-nearest-even LUT for 0..255 -> f16 (matches JS Float16Array bit-for-bit).
      const lutBits = new Uint16Array(256);
      for (let i = 0; i < 256; i += 1) {
        lutBits[i] = float32ToFloat16Bits(i * (1.0 / 255.0));
      }
      normLutBuf = device.createBuffer({
        size: lutBits.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(normLutBuf, 0, lutBits);
    }
    return { prePipeline: prePipelineF16, accPipeline: accPipelineF16 };
  }

  function ensureBuffer(existing, capBytes, neededBytes, usage, device) {
    const size = align16(neededBytes);
    if (existing && capBytes >= size) {
      return { buf: existing, cap: capBytes };
    }
    existing?.destroy?.();
    const buf = device.createBuffer({ size, usage });
    return { buf, cap: size };
  }

  function releaseBuffers() {
    srcBuf?.destroy?.(); srcBuf = null; srcBytesCap = 0;
    tileBuf?.destroy?.(); tileBuf = null; tileCap = 0;
    bandA?.destroy?.(); bandA = null;
    bandB?.destroy?.(); bandB = null;
    bandCapBytes = 0;
    outPackedBuf?.destroy?.(); outPackedBuf = null; outPackedCap = 0;
    readbackBuf?.destroy?.(); readbackBuf = null; readbackCap = 0;
  }

  async function upscaleRgbaGpuTiled({
    rgba,
    width,
    height,
    scale = null,
    dtype = null,
    tileSize = DEFAULT_TILE_SIZE,
    overlap = DEFAULT_OVERLAP,
    blendMode = 'linear',
    signal = null,
    onProgress = null,
  }) {
    const device = engine.getGpuDevice();
    if (!device) {
      throw new Error('No shared GPUDevice available. Reinitialize the WebGPU session first.');
    }
    const engState = engine.getState();
    if (engState.sessionConfig.outputLocation !== 'gpu-buffer') {
      throw new Error('Session must be loaded with outputLocation: "gpu-buffer" to run GPU-side tiled pipeline.');
    }
    if (signal?.aborted) {
      return { cancelled: true, tilesCompleted: 0, totalTiles: 0 };
    }

    const activeScale = Number(scale ?? engState.activeModel?.scale ?? MODEL_SCALE) || MODEL_SCALE;
    const activeDtype = dtype || engState.activeModel?.dtype || 'float16';
    const bpe = activeDtype === 'float32' ? 4 : 2;
    const { prePipeline, accPipeline } = ensurePipelines(device, activeDtype);

    const grid = computeTileGrid(width, height, tileSize, overlap);
    const outW = width * activeScale;
    const outH = height * activeScale;
    const outTileW = grid.tileWidth * activeScale;
    const outTileH = grid.tileHeight * activeScale;
    const bandHeight = outTileH;

    const srcBytes = width * height * 4;
    const tileBytes = 3 * grid.tileWidth * grid.tileHeight * bpe;
    const bandBytes = outW * bandHeight * 16; // vec4<f32>
    const outBytes = outW * outH * 4;

    if (bandBytes > device.limits.maxStorageBufferBindingSize || outBytes > device.limits.maxStorageBufferBindingSize) {
      throw new Error(
        `Resolution ${width}×${height} at ${activeScale}× requires GPU storage buffers exceeding device maxStorageBufferBindingSize (${(device.limits.maxStorageBufferBindingSize / (1024 * 1024)).toFixed(0)} MiB). Switch to CPU Tiled or lower the tile size.`
      );
    }

    ({ buf: srcBuf, cap: srcBytesCap } = ensureBuffer(
      srcBuf, srcBytesCap, srcBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, device
    ));
    ({ buf: tileBuf, cap: tileCap } = ensureBuffer(
      tileBuf, tileCap, tileBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST, device
    ));
    if (!bandA || !bandB || bandCapBytes < align16(bandBytes)) {
      bandA?.destroy?.();
      bandB?.destroy?.();
      const sz = align16(bandBytes);
      bandA = device.createBuffer({ size: sz, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      bandB = device.createBuffer({ size: sz, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      bandCapBytes = sz;
    }
    ({ buf: outPackedBuf, cap: outPackedCap } = ensureBuffer(
      outPackedBuf, outPackedCap, outBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, device
    ));
    ({ buf: readbackBuf, cap: readbackCap } = ensureBuffer(
      readbackBuf, readbackCap, outBytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST, device
    ));

    const tStart = performance.now();
    let preprocessMs = 0;
    let tensorCreateMs = 0;
    let ortRunMs = 0;
    let blendMs = 0;
    let reconstructMs = 0;
    let readbackMs = 0;
    let tilesCompleted = 0;
    let firstInDims = null;
    let firstOutDims = null;
    let lastRunCount = engState.runCount;
    const isCrop = blendMode === 'crop' ? 1 : 0;

    // Upload entire source frame once as packed u32 RGBA8 pixels.
    const tp0 = performance.now();
    const rgbaU32 = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
    device.queue.writeBuffer(srcBuf, 0, rgbaU32);
    // Zero initial rolling band buffer cleanly.
    const clearEnc = device.createCommandEncoder();
    clearEnc.clearBuffer(bandA, 0, align16(bandBytes));
    device.queue.submit([clearEnc.finish()]);
    preprocessMs += performance.now() - tp0;

    let activeBand = bandA;
    let nextBand = bandB;
    let bandBaseY = 0;

    const preParams = new Uint32Array(8);
    const accParams = new Uint32Array(12);
    const flushParams = new Uint32Array(4);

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
            inferMs: ortRunMs,
          };
        }

        const tile = row[tx];
        const tPre0 = performance.now();
        preParams[0] = width;
        preParams[1] = height;
        preParams[2] = tile.x;
        preParams[3] = tile.y;
        preParams[4] = tile.width;
        preParams[5] = tile.height;
        device.queue.writeBuffer(preUniformBuf, 0, preParams);

        const preEntries = [
          { binding: 0, resource: { buffer: preUniformBuf } },
          { binding: 1, resource: { buffer: srcBuf } },
          { binding: 2, resource: { buffer: tileBuf } },
        ];
        if (activeDtype === 'float16') {
          preEntries.push({ binding: 3, resource: { buffer: normLutBuf } });
        }
        const preBind = device.createBindGroup({
          layout: prePipeline.getBindGroupLayout(0),
          entries: preEntries,
        });
        const preEnc = device.createCommandEncoder();
        const prePass = preEnc.beginComputePass();
        prePass.setPipeline(prePipeline);
        prePass.setBindGroup(0, preBind);
        prePass.dispatchWorkgroups(Math.ceil(tile.width / 16), Math.ceil(tile.height / 16));
        prePass.end();
        device.queue.submit([preEnc.finish()]);
        preprocessMs += performance.now() - tPre0;

        const tileRes = await engine.runWithGpuBuffer({
          inputBuffer: tileBuf,
          width: tile.width,
          height: tile.height,
          dtype: activeDtype,
          onGpuOutput(outGpuBuf, meta) {
            const tb0 = performance.now();
            accParams[0] = tile.x * activeScale;
            accParams[1] = tile.y * activeScale;
            accParams[2] = tile.width * activeScale;
            accParams[3] = tile.height * activeScale;
            accParams[4] = outW;
            accParams[5] = bandBaseY;
            accParams[6] = tile.leftOverlap * activeScale;
            accParams[7] = tile.rightOverlap * activeScale;
            accParams[8] = tile.topOverlap * activeScale;
            accParams[9] = tile.bottomOverlap * activeScale;
            accParams[10] = isCrop;
            device.queue.writeBuffer(accUniformBuf, 0, accParams);

            const accBind = device.createBindGroup({
              layout: accPipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: { buffer: accUniformBuf } },
                { binding: 1, resource: { buffer: outGpuBuf } },
                { binding: 2, resource: { buffer: activeBand } },
              ],
            });
            const accEnc = device.createCommandEncoder();
            const accPass = accEnc.beginComputePass();
            accPass.setPipeline(accPipeline);
            accPass.setBindGroup(0, accBind);
            accPass.dispatchWorkgroups(
              Math.ceil((tile.width * activeScale) / 16),
              Math.ceil((tile.height * activeScale) / 16)
            );
            accPass.end();
            // Submit BEFORE ORT disposes/recycles outGpuBuf.
            device.queue.submit([accEnc.finish()]);
            blendMs += performance.now() - tb0;
            return meta;
          },
        });

        if (!firstInDims) firstInDims = tileRes.inDims;
        if (!firstOutDims) firstOutDims = tileRes.outDims;
        tensorCreateMs += tileRes.tensorCreateMs;
        ortRunMs += tileRes.inferMs;
        lastRunCount = tileRes.runCount;
        tilesCompleted += 1;

        if (onProgress) {
          onProgress({
            tilesCompleted,
            totalTiles: grid.totalTiles,
            tileIndex: tile.index,
            tile,
            tileInferMs: tileRes.inferMs,
            elapsedMs: performance.now() - tStart,
          });
        }
      }

      // Flush finalized rows to packed RGBA8 output buffer and shift tail into ping-pong band.
      const tf0 = performance.now();
      const nextRowOutY = ty < grid.rowCount - 1 ? grid.ys[ty + 1] * activeScale : outH;
      const flushRows = nextRowOutY - bandBaseY;
      flushParams[0] = outW;
      flushParams[1] = bandHeight;
      flushParams[2] = bandBaseY;
      flushParams[3] = flushRows;
      device.queue.writeBuffer(flushUniformBuf, 0, flushParams);

      const flushBind = device.createBindGroup({
        layout: flushPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: flushUniformBuf } },
          { binding: 1, resource: { buffer: activeBand } },
          { binding: 2, resource: { buffer: nextBand } },
          { binding: 3, resource: { buffer: outPackedBuf } },
        ],
      });
      const flushEnc = device.createCommandEncoder();
      const flushPass = flushEnc.beginComputePass();
      flushPass.setPipeline(flushPipeline);
      flushPass.setBindGroup(0, flushBind);
      flushPass.dispatchWorkgroups(Math.ceil(outW / 16), Math.ceil(bandHeight / 16));
      flushPass.end();
      device.queue.submit([flushEnc.finish()]);

      const tmp = activeBand;
      activeBand = nextBand;
      nextBand = tmp;
      bandBaseY = nextRowOutY;
      reconstructMs += performance.now() - tf0;
    }

    // ONE single readback for the entire frame.
    const tr0 = performance.now();
    const copyEnc = device.createCommandEncoder();
    copyEnc.copyBufferToBuffer(outPackedBuf, 0, readbackBuf, 0, outBytes);
    device.queue.submit([copyEnc.finish()]);
    await readbackBuf.mapAsync(GPUMapMode.READ, 0, outBytes);
    const mapped = new Uint8Array(readbackBuf.getMappedRange(0, outBytes));
    const outRgba = new Uint8ClampedArray(outBytes);
    outRgba.set(mapped);
    readbackBuf.unmap();
    readbackMs = performance.now() - tr0;

    const totalMs = performance.now() - tStart;
    const jsHeapBytes = globalThis.performance?.memory?.usedJSHeapSize ?? null;
    const gpuBufferBytes = align16(srcBytes) + align16(tileBytes) + align16(bandBytes) * 2 + align16(outBytes) + align16(outBytes);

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
      inType: activeDtype,
      outType: activeDtype,
      inferMs: ortRunMs,
      totalMs,
      runCount: lastRunCount,
      blendMode,
      zeroWeightPixels: 0,
      stats: { minVal: 0, maxVal: 1, nanCount: 0, infCount: 0 },
      profile: {
        mode: 'gpu-tiled',
        preprocessMs,
        tensorCreateMs,
        ortRunMs,
        readbackMs,
        blendMs,
        reconstructMs,
        totalMs,
      },
      memory: {
        scratchBytes: align16(srcBytes) + align16(tileBytes) + align16(bandBytes) * 2,
        outputBytes: outBytes,
        totalAllocatedBytes: gpuBufferBytes,
        jsHeapBytes,
      },
    };
  }

  return {
    upscaleRgbaGpuTiled,
    releaseBuffers,
  };
}
