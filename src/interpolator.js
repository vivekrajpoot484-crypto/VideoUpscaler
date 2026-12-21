/**
 * Frame-interpolation orchestrator for RIFE-based 2x frame-rate conversion.
 *
 * Holds at most two source RGBA buffers at any time (the carried base frame
 * `held` and the transient arriving frame inside `pushFrame`). For each valid
 * consecutive source pair (F0, F1) it emits F0 verbatim, optionally one
 * RIFE-interpolated intermediate frame at timestep 0.5, and carries F1 forward
 * as the next base frame. Original frames keep their exact byte values and
 * original temporal positions; hard cuts, duplicate/non-monotonic timestamps,
 * resolution changes, and unusually large timestamp gaps bypass interpolation.
 */
export function createInterpolator({
  rifeEngine = null,
  sceneCutEnabled = true,
  sceneCutSensitivity = 0.30,
  maxInterpolationGapUs = 2_000_000,
  minFrameGapUs = 2,
  downsampleSize = 48,
  onStage = null,
  onLog = () => {},
} = {}) {
  if (!Number.isFinite(sceneCutSensitivity) || sceneCutSensitivity < 0 || sceneCutSensitivity > 1) {
    throw new Error(`sceneCutSensitivity must be between 0 and 1, got ${sceneCutSensitivity}.`);
  }
  if (!Number.isInteger(maxInterpolationGapUs) || maxInterpolationGapUs < 1) {
    throw new Error(`maxInterpolationGapUs must be a positive integer, got ${maxInterpolationGapUs}.`);
  }
  if (!Number.isInteger(minFrameGapUs) || minFrameGapUs < 1) {
    throw new Error(`minFrameGapUs must be a positive integer, got ${minFrameGapUs}.`);
  }
  if (!Number.isInteger(downsampleSize) || downsampleSize < 1 || downsampleSize > 256) {
    throw new Error(`downsampleSize must be an integer between 1 and 256, got ${downsampleSize}.`);
  }

  let currentSceneCutEnabled = Boolean(sceneCutEnabled);
  let currentSensitivity = sceneCutSensitivity;
  let held = null; // { rgba, width, height, timestampUs, durationUs }
  let heldSmall = null; // Float32Array RGB downsampled representation of `held`

  // Two reusable small RGB scratch buffers so scene-cut detection allocates
  // zero temporary arrays during steady-state streaming (each source frame is
  // downsampled once and swapped with `heldSmall`).
  const smallLen = 3 * downsampleSize * downsampleSize;
  let smallBufA = new Float32Array(smallLen);
  let smallBufB = new Float32Array(smallLen);

  let cutCount = 0;
  let duplicateCount = 0;
  let nonMonotonicCount = 0;
  let largeGapCount = 0;
  let smallGapCount = 0;
  let resolutionChangeCount = 0;
  let pushedCount = 0;
  let interpolatedCount = 0;
  let emittedCount = 0;

  const SCENE_CUT_DIVISOR = 255;

  function ensureSmallBuffers() {
    if (!smallBufA || smallBufA.length !== smallLen) {
      smallBufA = new Float32Array(smallLen);
    }
    if (!smallBufB || smallBufB.length !== smallLen) {
      smallBufB = new Float32Array(smallLen);
    }
  }

  /**
   * Block-averaged RGB downsample into `outBuf` ([R0, G0, B0, R1, G1, B1, ...]).
   * Uses RGB rather than luminance-only so iso-luminant hard cuts (e.g. pure
   * red -> pure blue, luma diff 0.185 vs RGB diff 0.667) are detected reliably.
   */
  function downsampleRgbBlock(rgba, width, height, outBuf) {
    const size = downsampleSize;
    for (let ty = 0; ty < size; ty += 1) {
      const y0 = Math.floor((ty * height) / size);
      const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / size));
      const yStride = Math.max(1, Math.ceil((y1 - y0) / 4));
      for (let tx = 0; tx < size; tx += 1) {
        const x0 = Math.floor((tx * width) / size);
        const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / size));
        const xStride = Math.max(1, Math.ceil((x1 - x0) / 4));

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let count = 0;
        for (let y = y0; y < y1; y += yStride) {
          const row = y * width;
          for (let x = x0; x < x1; x += xStride) {
            const src = (row + x) * 4;
            rSum += rgba[src];
            gSum += rgba[src + 1];
            bSum += rgba[src + 2];
            count += 1;
          }
        }
        const inv = count > 0 ? 1 / count : 0;
        const dst = (ty * size + tx) * 3;
        outBuf[dst] = rSum * inv;
        outBuf[dst + 1] = gSum * inv;
        outBuf[dst + 2] = bSum * inv;
      }
    }
    return outBuf;
  }

  function sceneCutScore(rgb0, rgb1) {
    let diff = 0;
    const n = rgb0.length;
    for (let i = 0; i < n; i += 1) {
      const d = rgb0[i] - rgb1[i];
      diff += d < 0 ? -d : d;
    }
    return diff / (n * SCENE_CUT_DIVISOR);
  }

  function getNextSmallBuf() {
    ensureSmallBuffers();
    return heldSmall === smallBufA ? smallBufB : smallBufA;
  }

  function computeSmall(frame) {
    const target = getNextSmallBuf();
    return downsampleRgbBlock(frame.rgba, frame.width, frame.height, target);
  }

  function emitOriginalTransfer(frame, durationUs) {
    emittedCount += 1;
    return {
      kind: 'original',
      rgba: frame.rgba,
      width: frame.width,
      height: frame.height,
      timestampUs: frame.timestampUs,
      durationUs: typeof durationUs === 'number' && durationUs > 0 ? durationUs : 0,
    };
  }

  function emitInterpolatedTransfer(frame0, frame1, rgba, timestampUs) {
    emittedCount += 1;
    interpolatedCount += 1;
    return {
      kind: 'interpolated',
      rgba,
      width: frame0.width,
      height: frame0.height,
      timestampUs,
      durationUs: frame1.timestampUs - timestampUs,
    };
  }

  function setHeld(frame, small) {
    held = frame;
    heldSmall = small || null;
  }

  async function pushFrame({ rgba, width, height, timestampUs, durationUs, signal }) {
    if (signal?.aborted) {
      throw new DOMException('Interpolation aborted.', 'AbortError');
    }
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
      throw new Error(`Invalid frame resolution ${width}×${height}.`);
    }
    const expectedLen = width * height * 4;
    if (!rgba || rgba.length !== expectedLen) {
      throw new Error(`RGBA buffer size ${rgba?.length} does not match ${width}×${height}×4 (${expectedLen}).`);
    }
    if (!Number.isFinite(timestampUs)) {
      throw new Error(`Invalid frame timestampUs: ${timestampUs}.`);
    }

    const ts = Math.round(timestampUs);
    const dur = typeof durationUs === 'number' && Number.isFinite(durationUs) && durationUs > 0
      ? Math.round(durationUs)
      : null;

    pushedCount += 1;
    const frame1 = {
      rgba: new Uint8ClampedArray(rgba),
      width,
      height,
      timestampUs: ts,
      durationUs: dur,
    };

    if (!held) {
      setHeld(frame1, computeSmall(frame1));
      return { frames: [], cut: false, cutScore: 0 };
    }

    const frame0 = held;
    const gap = frame1.timestampUs - frame0.timestampUs;

    // Duplicate source timestamps: keep the original buffered frame verbatim so
    // no duplicate output timestamp or unintended frame swap can ever arise.
    if (gap === 0) {
      duplicateCount += 1;
      if (!frame0.durationUs && frame1.durationUs) {
        frame0.durationUs = frame1.durationUs;
      }
      onLog(`Interpolator: duplicate timestamp at ${ts}µs; dropping duplicate arriving frame.`);
      return { frames: [], cut: false, cutScore: 0 };
    }

    // Non-monotonic timestamps: never reorder output. Drop the arriving
    // out-of-order frame and keep the buffered base frame for the next pair.
    if (gap < 0) {
      nonMonotonicCount += 1;
      onLog(
        `Interpolator: non-monotonic timestamp ${frame1.timestampUs}µs < ${frame0.timestampUs}µs; dropping arriving frame.`,
      );
      return { frames: [], cut: false, cutScore: 0 };
    }

    const small1 = computeSmall(frame1);

    // Mid-stream resolution change: cannot interpolate mismatched shapes.
    if (frame0.width !== frame1.width || frame0.height !== frame1.height) {
      resolutionChangeCount += 1;
      onLog(
        `Interpolator: resolution changed ${frame0.width}×${frame0.height} -> ${frame1.width}×${frame1.height} at ${frame1.timestampUs}µs; skipping interpolation.`,
      );
      const emitted = emitOriginalTransfer(frame0, gap);
      setHeld(frame1, small1);
      return { frames: [emitted], cut: false, cutScore: 0 };
    }

    // Unusually large timestamp gap: do not synthesize across it. Emit the
    // buffered frame at its original position and carry the arriving frame forward.
    if (gap > maxInterpolationGapUs) {
      largeGapCount += 1;
      onLog(
        `Interpolator: large timestamp gap ${gap}µs at ${frame0.timestampUs}µs; skipping interpolation.`,
      );
      const emitted = emitOriginalTransfer(frame0, gap);
      setHeld(frame1, small1);
      return { frames: [emitted], cut: false, cutScore: 0 };
    }

    // Hard scene cut: preserve both originals at their exact original positions
    // and never synthesize an artificial transition or insert a duplicate frame.
    let score = 0;
    if (currentSceneCutEnabled) {
      if (onStage) onStage('detecting-cuts');
      score = heldSmall ? sceneCutScore(heldSmall, small1) : 0;
      if (score >= currentSensitivity) {
        cutCount += 1;
        onLog(
          `Interpolator: scene cut detected between ${frame0.timestampUs}µs and ${frame1.timestampUs}µs (score=${score.toFixed(3)} >= ${currentSensitivity}); no interpolation.`,
        );
        const emitted = emitOriginalTransfer(frame0, gap);
        setHeld(frame1, small1);
        return { frames: [emitted], cut: true, cutScore: score };
      }
    }

    // Normal 2x interpolation: F0 -> F0.5 -> F1 with timestep 0.5 only.
    const midpoint = frame0.timestampUs + Math.floor(gap / 2);
    if (gap < minFrameGapUs || midpoint <= frame0.timestampUs || midpoint >= frame1.timestampUs) {
      smallGapCount += 1;
      onLog(
        `Interpolator: gap ${gap}µs below min usable interval at ${frame0.timestampUs}µs; emitting original only.`,
      );
      const emitted = emitOriginalTransfer(frame0, gap);
      setHeld(frame1, small1);
      return { frames: [emitted], cut: false, cutScore: score };
    }

    if (!rifeEngine || typeof rifeEngine.run !== 'function') {
      throw new Error('Interpolator requires a valid rifeEngine with a run() method.');
    }

    if (onStage) onStage('interpolating');
    const res = await rifeEngine.run({
      rgba0: frame0.rgba,
      rgba1: frame1.rgba,
      width: frame0.width,
      height: frame0.height,
      timestep: 0.5,
      signal,
    });

    const f0 = emitOriginalTransfer(frame0, midpoint - frame0.timestampUs);
    const fMid = emitInterpolatedTransfer(frame0, frame1, res.rgba, midpoint);
    setHeld(frame1, small1);
    return { frames: [f0, fMid], cut: false, cutScore: score };
  }

  /**
   * Flush the final buffered source frame verbatim with its original duration,
   * then release all buffers.
   */
  function flush() {
    if (!held) return { frames: [], cut: false };
    const frame = held;
    held = null;
    heldSmall = null;
    return {
      frames: [emitOriginalTransfer(frame, frame.durationUs)],
      cut: false,
    };
  }

  function release() {
    held = null;
    heldSmall = null;
    smallBufA = null;
    smallBufB = null;
  }

  function getStats() {
    return {
      cutCount,
      duplicateCount,
      nonMonotonicCount,
      largeGapCount,
      smallGapCount,
      resolutionChangeCount,
      pushedCount,
      interpolatedCount,
      emittedCount,
      bufferedFrames: held ? 1 : 0,
      sceneCutEnabled: currentSceneCutEnabled,
      sceneCutSensitivity: currentSensitivity,
    };
  }

  function setSceneCutEnabled(enabled) {
    currentSceneCutEnabled = Boolean(enabled);
  }

  function setSceneCutSensitivity(value) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`sceneCutSensitivity must be between 0 and 1, got ${value}.`);
    }
    currentSensitivity = value;
  }

  return {
    pushFrame,
    flush,
    release,
    getStats,
    setSceneCutEnabled,
    setSceneCutSensitivity,
  };
}
