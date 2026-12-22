import {
  ALL_FORMATS,
  BlobSource,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
} from 'mediabunny';
import { startVideoDecode } from './video-decoder.js';
import { createInterpolator } from './interpolator.js';
import {
  DEFAULT_STREAM_CHUNK_SIZE,
  checkAudioCompatibility,
  createCountingWritableStream,
  createMuxerOutput,
  probeEncoderConfig,
  validateExportedBlob,
} from './video-encoder.js';

const MAX_ENCODER_INPUT_QUEUE = 4;
const MAX_ENCODED_CHUNK_QUEUE = 8;
const AUDIO_LOOKAHEAD_SEC = 0.5;

const DEFAULT_INTERPOLATION_MODE = 'interpolate-then-upscale'; // 'interpolate-only' | 'interpolate-then-upscale'
const DEFAULT_MAX_INTERPOLATION_GAP_US = 2_000_000; // 2 seconds
const DEFAULT_SCENE_CUT_SENSITIVITY = 0.30;

/**
 * Small bounded FIFO queue for encoded video packets emitted by VideoEncoder,
 * decoupling the synchronous encoder output callback from the async muxer writer.
 */
class BoundedPacketQueue {
  constructor(maxSize = MAX_ENCODED_CHUNK_QUEUE) {
    this.maxSize = maxSize;
    this.items = [];
    this.closed = false;
    this.cancelled = false;
    this.peakSize = 0;
    this.spaceWaiters = [];
    this.itemWaiters = [];
  }

  get size() {
    return this.items.length;
  }

  _wake() {
    while (this.spaceWaiters.length > 0 && (this.items.length < this.maxSize || this.closed || this.cancelled)) {
      this.spaceWaiters.shift()();
    }
    while (this.itemWaiters.length > 0 && (this.items.length > 0 || this.closed || this.cancelled)) {
      this.itemWaiters.shift()();
    }
  }

  push(item) {
    if (this.cancelled) return;
    this.items.push(item);
    if (this.items.length > this.peakSize) {
      this.peakSize = this.items.length;
    }
    this._wake();
  }

  async waitForSpace() {
    while (this.items.length >= this.maxSize && !this.closed && !this.cancelled) {
      await new Promise((resolve) => this.spaceWaiters.push(resolve));
    }
  }

  async pop() {
    while (this.items.length === 0 && !this.closed && !this.cancelled) {
      await new Promise((resolve) => this.itemWaiters.push(resolve));
    }
    if (this.cancelled || this.items.length === 0) return null;
    const item = this.items.shift();
    this._wake();
    return item;
  }

  finish() {
    this.closed = true;
    this._wake();
  }

  cancel() {
    this.cancelled = true;
    this.closed = true;
    this.items.length = 0;
    this._wake();
  }
}

/**
 * Run the complete bounded browser-native video export pipeline:
 *   Input -> Mediabunny demux -> WebCodecs VideoDecoder -> BoundedFrameQueue
 *   -> shared ONNX WebGPU session (cpu-tiled or gpu-tiled)
 *   -> WebCodecs VideoEncoder -> BoundedPacketQueue
 *   -> Mediabunny Output muxer (+ audio packet copy) -> BufferTarget
 *   -> Container validation -> Blob
 *
 * Returns a controller `{ cancel, done, getStats }`.
 */
export function startVideoExport({
  file,
  sourceMeta,
  engine,
  tiledUpscaler,
  gpuPipeline,
  profile,
  modelScale = null,
  modelAdapter = null,
  bitratePreset = 'balanced',
  pipelineMode = 'cpu-tiled',
  tileSize = 256,
  overlap = 16,
  blendMode = 'linear',
  maxQueuedFrames = 2,
  maxEncoderInputQueue = MAX_ENCODER_INPUT_QUEUE,
  maxEncodedChunkQueue = MAX_ENCODED_CHUNK_QUEUE,
  outputMode = 'memory', // 'memory' | 'stream'
  mp4FastStart = null, // null | 'fragmented' | 'reserve' | false | 'in-memory'
  fileHandle = null,
  writableStream = null,
  getValidationBlob = null,
  streamChunkSize = DEFAULT_STREAM_CHUNK_SIZE,
  allowVideoOnly = false,
  // Optional frame interpolation (Phase 4B). Disabled by default.
  interpolation = false,
  interpolationMode = DEFAULT_INTERPOLATION_MODE,
  rifeEngine = null,
  sceneCutEnabled = true,
  sceneCutSensitivity = DEFAULT_SCENE_CUT_SENSITIVITY,
  maxInterpolationGapUs = DEFAULT_MAX_INTERPOLATION_GAP_US,
  onProgress = () => {},
  onLog = () => {},
}) {
  const abortController = new AbortController();
  let cancelled = false;
  let stage = 'preparing';
  let subStage = 'initializing';
  let processedFrames = 0;
  let sourceFramesProcessed = 0;
  let estimatedOutputFrames = null;
  let encodedChunks = 0;
  let audioPacketsCopied = 0;
  let peakEncoderQueue = 0;
  let encoderBackpressureWaits = 0;
  let encoderBackpressureWaitMs = 0;
  let chunkQueueBackpressureWaits = 0;
  let chunkQueueBackpressureWaitMs = 0;
  let outOfOrderCount = 0;
  let prevTimestampUs = null;
  let firstVideoTsUs = null;
  let lastVideoTsUs = null;
  let lastVideoDurUs = null;
  let peakJsHeapBytes = globalThis.performance?.memory?.usedJSHeapSize ?? null;
  let effectiveFastStart = null;
  let countingStream = null;
  let rawFileWritable = null;

  const startedAt = performance.now();
  let decodeSession = null;
  let encoder = null;
  let output = null;
  let audioInput = null;
  let metaInput = null;
  let interpolator = null;
  let fallbackScratchCanvas = null;
  let fallbackScratchCtx = null;
  let outW = 0;
  let outH = 0;
  const encodedQueue = new BoundedPacketQueue(maxEncodedChunkQueue);
  let encoderError = null;
  let muxerError = null;
  let deviceLostError = null;
  let deviceLostActive = true;
  let decoderClosed = false;
  let encoderClosed = false;
  let muxerDisposed = false;
  let queueClosedFrames = 0;
  let peakQueueFrames = 0;
  let decoderBackpressureWaits = 0;
  let queueBackpressureWaits = 0;
  let interpolatedFrames = 0;
  let interpolationCuts = 0;

  let encoderDequeueWaiters = [];
  const wakeEncoderWaiters = () => {
    const list = encoderDequeueWaiters;
    encoderDequeueWaiters = [];
    for (const resolve of list) resolve();
  };

  function sampleHeap() {
    const used = globalThis.performance?.memory?.usedJSHeapSize;
    if (Number.isFinite(used)) {
      if (peakJsHeapBytes === null || used > peakJsHeapBytes) {
        peakJsHeapBytes = used;
      }
      return used;
    }
    return null;
  }

  function emitProgress(extra = {}) {
    const elapsedMs = performance.now() - startedAt;
    const fps = elapsedMs > 0 && processedFrames > 0 ? (processedFrames * 1000) / elapsedMs : 0;
    const total = sourceMeta.totalFrames;
    const remainingFrames = total && total > processedFrames ? total - processedFrames : null;
    const etaMs = remainingFrames !== null && fps > 0 ? (remainingFrames * 1000) / fps : null;
    const jsHeapUsedBytes = sampleHeap();
    const streamStats = countingStream?.getStats?.() ?? null;

    onProgress({
      stage,
      subStage,
      interpolation,
      interpolationMode: interpolation ? interpolationMode : null,
      outputMode,
      mp4FastStart: effectiveFastStart,
      outputWidth: outW || null,
      outputHeight: outH || null,
      processedFrames,
      sourceFramesProcessed,
      interpolatedFrames,
      interpolationCuts,
      totalFrames: total,
      estimatedOutputFrames,
      encodedChunks,
      audioPacketsCopied,
      encoderQueueSize: encoder && encoder.state !== 'closed' ? encoder.encodeQueueSize : 0,
      encodedChunkQueueSize: encodedQueue.size,
      peakEncoderQueue,
      peakEncodedQueue: encodedQueue.peakSize,
      encoderBackpressureWaits,
      encoderBackpressureWaitMs,
      chunkQueueBackpressureWaits,
      chunkQueueBackpressureWaitMs,
      decoderBackpressureWaits,
      queueBackpressureWaits,
      streamBytesWritten: streamStats?.bytesWritten ?? 0,
      streamWriteCount: streamStats?.writeCount ?? 0,
      streamWriteWaitMs: streamStats?.totalWriteWaitMs ?? 0,
      maxStreamWriteWaitMs: streamStats?.maxWriteWaitMs ?? 0,
      jsHeapUsedBytes,
      peakJsHeapBytes,
      fps,
      elapsedMs,
      etaMs,
      outOfOrderCount,
      ...extra,
    });
  }

  function closeEncoderSafe() {
    if (encoder && !encoderClosed) {
      try {
        if (encoder.state !== 'closed') {
          encoder.close();
        }
      } catch {
        // Ignore errors when closing an already errored encoder.
      }
      encoderClosed = true;
    }
  }

  function cancel() {
    if (cancelled) return;
    cancelled = true;
    stage = 'cancelled';
    abortController.abort();
    encodedQueue.cancel();
    wakeEncoderWaiters();
    decodeSession?.cancel();
    closeEncoderSafe();
    try {
      audioInput?.dispose();
    } catch {}
    try {
      metaInput?.dispose();
    } catch {}
    if (output && output.state === 'started') {
      output.cancel().catch(() => {});
    }
    tiledUpscaler?.releaseBuffers?.();
    gpuPipeline?.releaseBuffers?.();
    modelAdapter?.reset?.();
    interpolator?.release?.();
    emitProgress();
    onLog('Export cancelled; decoder, encoder, muxer, queues, and temporary buffers released.');
  }

  const done = (async () => {
    let audioIterator = null;
    let nextAudioPacket = null;
    let audioDecoderConfig = null;
    let audioSource = null;
    let videoSource = null;
    let audioMetaSent = false;
    let videoFirstMetaSent = false;
    let muxerTask = null;
    let outputTarget = null;
    let exportBlob = null;
    let validation = null;
    let audioPreserved = false;
    let audioOmittedReason = null;
    let audioDone = true;

    const gpuDev = engine?.getGpuDevice?.() || null;
    const rifeGpuDev = interpolation ? rifeEngine?.getGpuDevice?.() || null : null;
    const onDeviceLost = (info) => {
      if (!deviceLostActive) return;
      deviceLostError = new Error(`WebGPU device lost during export: ${info?.reason || 'unknown'} (${info?.message || ''})`);
      abortController.abort();
      wakeEncoderWaiters();
      encodedQueue.cancel();
    };
    if (gpuDev?.lost) {
      gpuDev.lost.then(onDeviceLost);
    }
    if (rifeGpuDev?.lost && rifeGpuDev !== gpuDev) {
      rifeGpuDev.lost.then(onDeviceLost);
    }

    try {
      // 1. Pre-flight checks (session, pipeline, dimensions, encoder, audio).
      const needsUpscaleSession = !interpolation || interpolationMode === 'interpolate-then-upscale';
      if (needsUpscaleSession && !engine?.getState?.()?.session) {
        throw new Error('Shared WebGPU model session is not loaded. Load the model before exporting.');
      }
      if (interpolation) {
        if (!rifeEngine) {
          throw new Error('Frame interpolation is enabled but no rifeEngine was provided to startVideoExport.');
        }
        const rifeState = rifeEngine.getState();
        if (rifeState.deviceLost) {
          throw new Error(`RIFE WebGPU device lost: ${rifeState.deviceLostInfo || 'unknown reason'}.`);
        }
        if (!rifeState.session) {
          throw new Error('RIFE model session is not loaded. Load the RIFE model before exporting with interpolation.');
        }
        if (interpolationMode !== 'interpolate-only' && interpolationMode !== 'interpolate-then-upscale') {
          throw new Error(`Unknown interpolationMode "${interpolationMode}".`);
        }
      }
      const activeModel = engine?.getState?.()?.activeModel || null;
      const activeScale = Number(modelScale ?? activeModel?.scale ?? 2) || 2;
      const activeDtype = activeModel?.dtype || 'float16';
      const activeAlign = Number(activeModel?.spatialAlignment ?? 1) || 1;
      const useCustomAdapter = Boolean(modelAdapter && activeModel?.adapter === 'animesr-recurrent');
      if (useCustomAdapter) {
        modelAdapter.reset();
      }
      if (needsUpscaleSession && !useCustomAdapter && pipelineMode === 'gpu-tiled' && engine.getState().sessionConfig.outputLocation !== 'gpu-buffer') {
        throw new Error(
          'GPU-buffer tiled pipeline requires the session to be initialized with outputLocation="gpu-buffer" in the Performance & Benchmark tab.'
        );
      }
      if (!sourceMeta?.decoderSupported) {
        throw new Error(sourceMeta?.supportMessage || 'Source video codec is not supported for decoding.');
      }

      // Interpolation changes the effective output resolution and frame count:
      // - interpolate-only: encode at source resolution (no upscaler involved).
      // - interpolate-then-upscale: reuse the active upscaler after RIFE.
      // - interpolation off: upscale using active model scale factor.
      const interpolateScale = interpolation ? (interpolationMode === 'interpolate-only' ? 1 : activeScale) : activeScale;
      outW = sourceMeta.displayWidth * interpolateScale;
      outH = sourceMeta.displayHeight * interpolateScale;
      estimatedOutputFrames = interpolation
        ? (Number.isFinite(sourceMeta.totalFrames) && sourceMeta.totalFrames > 0
            ? Math.max(1, Math.round(sourceMeta.totalFrames * 2 - 1))
            : null)
        : (sourceMeta.totalFrames ?? null);

      const probe = await probeEncoderConfig({
        profile,
        width: outW,
        height: outH,
        framerate: interpolation ? (sourceMeta.fps || 30) * 2 : sourceMeta.fps || 30,
        bitratePreset,
      });
      if (!probe.supported) {
        throw new Error(probe.reason || `Selected encoder profile (${profile.containerLabel} / ${profile.codecLabel}) is unsupported.`);
      }

      // Inspect source metadata & audio track cleanly for packet copying.
      metaInput = new Input({
        source: new BlobSource(file),
        formats: ALL_FORMATS,
      });
      const srcVideoTrack = await metaInput.getPrimaryVideoTrack();
      const srcAudioTrack = await metaInput.getPrimaryAudioTrack();
      const srcTags = await metaInput.getMetadataTags().catch(() => null);
      const srcAudioCodec = srcAudioTrack ? await srcAudioTrack.getCodec().catch(() => null) : null;
      audioDecoderConfig = srcAudioTrack ? await srcAudioTrack.getDecoderConfig().catch(() => null) : null;

      const audioCompat = checkAudioCompatibility({
        hasAudio: Boolean(srcAudioTrack),
        audioCodec: srcAudioCodec,
        audioDecoderConfig,
        container: profile.container,
      });

      if (srcAudioTrack && !audioCompat.canCopy && !allowVideoOnly) {
        throw new Error(audioCompat.message);
      }

      if (sourceMeta.rotation) {
        onLog(`Note: Source rotation (${sourceMeta.rotation}°) is baked upright during frame extraction; output track rotation is set to 0°.`);
      }

      if (cancelled) return { cancelled: true, stats: getStats() };

      // 2. Configure Mediabunny Output muxer (NO forced video frameRate so VFR timestamps stay exact!).
      if (outputMode === 'stream') {
        if (fileHandle) {
          rawFileWritable = await fileHandle.createWritable();
          countingStream = createCountingWritableStream(rawFileWritable, {
            highWaterMark: streamChunkSize * 2,
            signal: abortController.signal,
            onStats: () => emitProgress(),
          });
        } else if (writableStream) {
          countingStream = createCountingWritableStream(writableStream, {
            highWaterMark: streamChunkSize * 2,
            signal: abortController.signal,
            onStats: () => emitProgress(),
          });
        } else {
          throw new Error('Streaming export requires a user-selected file handle or writable stream.');
        }
      }

      const mux = createMuxerOutput(profile.container, {
        outputMode,
        writableStream: countingStream?.stream ?? null,
        mp4FastStart,
        streamChunkSize,
      });
      output = mux.output;
      outputTarget = mux.target;
      effectiveFastStart = mux.mp4FastStart;

      if (outputMode === 'stream' && profile.container === 'mp4' && effectiveFastStart === 'reserve') {
        if (!Number.isFinite(sourceMeta.totalFrames) || sourceMeta.totalFrames <= 0) {
          throw new Error(
            'MP4 fastStart="reserve" requires a known total frame count. Choose "fragmented" (fMP4) or "moov at end" instead.'
          );
        }
        if (srcAudioTrack && audioCompat.canCopy && !allowVideoOnly && (!Number.isFinite(sourceMeta.durationSec) || sourceMeta.durationSec <= 0)) {
          throw new Error(
            'MP4 fastStart="reserve" requires a known duration to size the audio packet table. Choose "fragmented" (fMP4) or "moov at end" instead.'
          );
        }
      }

      videoSource = new EncodedVideoPacketSource(profile.codec);
      const videoMeta = {};
      if (srcVideoTrack?.languageCode) videoMeta.languageCode = srcVideoTrack.languageCode;
      if (srcVideoTrack?.name) videoMeta.name = srcVideoTrack.name;
      if (srcVideoTrack?.disposition) videoMeta.disposition = srcVideoTrack.disposition;
      if (outputMode === 'stream' && profile.container === 'mp4' && effectiveFastStart === 'reserve') {
        videoMeta.maximumPacketCount = Math.ceil((estimatedOutputFrames ?? 0) * 1.35) + 16;
      }
      output.addVideoTrack(videoSource, videoMeta);

      if (srcAudioTrack && audioCompat.canCopy && !allowVideoOnly) {
        audioSource = new EncodedAudioPacketSource(srcAudioCodec);
        const audioMeta = { decoderConfig: audioDecoderConfig };
        if (srcAudioTrack.languageCode) audioMeta.languageCode = srcAudioTrack.languageCode;
        if (srcAudioTrack.name) audioMeta.name = srcAudioTrack.name;
        if (srcAudioTrack.disposition) audioMeta.disposition = srcAudioTrack.disposition;
        if (outputMode === 'stream' && profile.container === 'mp4' && effectiveFastStart === 'reserve') {
          audioMeta.maximumPacketCount = Math.ceil(Math.max(1, sourceMeta.durationSec) * 135) + 128;
        }
        output.addAudioTrack(audioSource, audioMeta);
        audioPreserved = true;
        audioDone = false;

        audioInput = new Input({
          source: new BlobSource(file),
          formats: ALL_FORMATS,
        });
        const copyAudioTrack = await audioInput.getPrimaryAudioTrack();
        const audioSink = new EncodedPacketSink(copyAudioTrack);
        audioIterator = audioSink.packets()[Symbol.asyncIterator]();
        const first = await audioIterator.next();
        nextAudioPacket = first.done ? null : first.value;
        if (!nextAudioPacket) {
          audioDone = true;
        }
      } else if (srcAudioTrack && allowVideoOnly) {
        audioOmittedReason = audioCompat.canCopy
          ? 'User selected video-only export.'
          : audioCompat.message;
        onLog(`Audio explicitly omitted: ${audioOmittedReason}`);
      }

      if (srcTags && Object.keys(srcTags).length > 0) {
        try {
          output.setMetadataTags(srcTags);
        } catch {
          // Non-critical metadata fields may differ across containers.
        }
      }

      if (cancelled) return { cancelled: true, stats: getStats() };

      await output.start();
      if (cancelled) return { cancelled: true, stats: getStats() };

      const modeDesc =
        outputMode === 'stream'
          ? `stream (${profile.container === 'mp4' ? `fastStart=${effectiveFastStart}` : 'clusters'}, chunk=${(streamChunkSize / (1024 * 1024)).toFixed(1)}MiB)`
          : `memory (BufferTarget${profile.container === 'mp4' ? ', fastStart=in-memory' : ''})`;
      onLog(
        `Export started: ${sourceMeta.displayWidth}×${sourceMeta.displayHeight} → ${outW}×${outH} | ${profile.containerLabel} / ${probe.codecString} @ ${(probe.bitrate / 1_000_000).toFixed(2)} Mbps | target=${modeDesc} | pipeline=${pipelineMode} (${tileSize}px, ov=${overlap}, ${blendMode}) | audio=${audioPreserved ? `copy (${srcAudioCodec})` : (audioOmittedReason ? 'omitted (explicit)' : 'none')}`
      );

      // 3. Configure WebCodecs VideoEncoder.
      encoder = new VideoEncoder({
        output(chunk, meta) {
          if (cancelled || encoderError || deviceLostError) return;
          encodedChunks += 1;
          const packet = EncodedPacket.fromEncodedChunk(chunk);
          encodedQueue.push({ packet, meta });
        },
        error(err) {
          encoderError = err instanceof Error ? err : new Error(String(err));
          onLog(`ERROR — VideoEncoder error: ${encoderError.message}`);
          encodedQueue.cancel();
          wakeEncoderWaiters();
        },
      });
      encoder.ondequeue = () => {
        wakeEncoderWaiters();
      };
      encoder.configure(probe.config);

      // Helper to pump copied audio packets up to a target timestamp (keeps interleaving tight).
      async function pumpAudioUpTo(maxTimestampSec) {
        if (!audioSource || audioDone || cancelled) return;
        while (nextAudioPacket && nextAudioPacket.timestamp <= maxTimestampSec && !cancelled) {
          const meta = !audioMetaSent ? { decoderConfig: audioDecoderConfig } : undefined;
          audioMetaSent = true;
          await audioSource.add(nextAudioPacket, meta);
          audioPacketsCopied += 1;
          const next = await audioIterator.next();
          nextAudioPacket = next.done ? null : next.value;
        }
        if (!nextAudioPacket) {
          audioDone = true;
        }
      }

      // 4. Start async muxer consumer draining bounded encoded video queue (+ interleaved audio).
      muxerTask = (async () => {
        try {
          while (true) {
            const item = await encodedQueue.pop();
            if (!item) break;
            if (cancelled || encoderError || deviceLostError || muxerError) break;

            // Interleave audio packets up to current video packet timestamp + lookahead.
            await pumpAudioUpTo(item.packet.timestamp + AUDIO_LOOKAHEAD_SEC);

            videoFirstMetaSent = true;
            await videoSource.add(item.packet, item.meta);
          }
          // Drain any remaining trailing audio packets after final video packet.
          if (!cancelled && !encoderError && !deviceLostError && !muxerError && !audioDone) {
            await pumpAudioUpTo(Infinity);
          }
        } catch (err) {
          muxerError = err instanceof Error ? err : new Error(String(err));
          onLog(`ERROR — Muxer error: ${muxerError.message}`);
          encodedQueue.cancel();
          wakeEncoderWaiters();
        }
      })();

      // 5. Start bounded sequential decoder -> [scene detection -> RIFE] ->
      //    [optional 2x upscaler] -> WebCodecs VideoEncoder loop.
      stage = 'processing';
      emitProgress();

      // Interpolation stage holds at most two source RGBA buffers at any time.
      if (interpolation) {
        interpolator = createInterpolator({
          rifeEngine,
          sceneCutEnabled,
          sceneCutSensitivity,
          maxInterpolationGapUs,
          onStage(nextSubStage) {
            if (subStage !== nextSubStage) {
              subStage = nextSubStage;
              emitProgress();
            }
          },
          onLog,
        });
      }

      function extractFrameRgba(videoFrame) {
        if (engine && typeof engine.extractVideoFrameRgba === 'function') {
          return engine.extractVideoFrameRgba(videoFrame);
        }
        const width = videoFrame.displayWidth || videoFrame.codedWidth;
        const height = videoFrame.displayHeight || videoFrame.codedHeight;
        if (!fallbackScratchCanvas) {
          fallbackScratchCanvas = document.createElement('canvas');
          fallbackScratchCtx = fallbackScratchCanvas.getContext('2d', { willReadFrequently: true });
        }
        if (fallbackScratchCanvas.width !== width || fallbackScratchCanvas.height !== height) {
          fallbackScratchCanvas.width = width;
          fallbackScratchCanvas.height = height;
        }
        fallbackScratchCtx.drawImage(videoFrame, 0, 0, width, height);
        return { rgba: fallbackScratchCtx.getImageData(0, 0, width, height).data, width, height };
      }

      decodeSession = startVideoDecode({
        file,
        decoderConfig: sourceMeta.decoderConfig,
        maxQueuedFrames,
        onLog,
      });
      // Prevent unhandled rejection when cancel/error closes the decoder before `await decodeSession.done`.
      decodeSession.done.catch(() => {});

      const keyframeInterval = Math.max(
        1,
        Math.round((sourceMeta.fps || 30) * 2 * (interpolation ? 2 : 1))
      );
      let lastKeyframeIndex = -keyframeInterval;

      /**
       * Encode one interpolator-emitted frame. In interpolate-then-upscale mode
       * the existing 2x tiled upscaler is reused unchanged. Respects encoder and
       * packet-queue backpressure and the shared cancellation signal.
       */
      async function encodeEmittedFrame(emitted) {
        let rgba = emitted.rgba;
        let encW = emitted.width;
        let encH = emitted.height;

        if (needsUpscaleSession) {
          subStage = 'upscaling';
          emitProgress();
          const upscaleRes = useCustomAdapter
            ? await modelAdapter.upscaleFrame({
                rgba,
                width: encW,
                height: encH,
                tileSize,
                overlap,
                blendMode,
                signal: abortController.signal,
                onProgress(p) {
                  emitProgress({
                    currentTile: p.tilesCompleted,
                    totalTiles: p.totalTiles,
                    interpolatedFrames,
                    interpolationCuts,
                  });
                },
              })
            : pipelineMode === 'gpu-tiled'
              ? await gpuPipeline.upscaleRgbaGpuTiled({
                  rgba,
                  width: encW,
                  height: encH,
                  scale: activeScale,
                  dtype: activeDtype,
                  tileSize,
                  overlap,
                  blendMode,
                  signal: abortController.signal,
                  onProgress(p) {
                    emitProgress({
                      currentTile: p.tilesCompleted,
                      totalTiles: p.totalTiles,
                      interpolatedFrames,
                      interpolationCuts,
                    });
                  },
                })
              : await tiledUpscaler.upscaleRgbaTiled({
                  rgba,
                  width: encW,
                  height: encH,
                  scale: activeScale,
                  dtype: activeDtype,
                  spatialAlignment: activeAlign,
                  tileSize,
                  overlap,
                  blendMode,
                  layoutMode: 'NCHW_HW',
                  signal: abortController.signal,
                  onProgress(p) {
                    emitProgress({
                      currentTile: p.tilesCompleted,
                      totalTiles: p.totalTiles,
                      interpolatedFrames,
                      interpolationCuts,
                    });
                  },
                });

          if (upscaleRes.cancelled || cancelled || abortController.signal.aborted) {
            return false;
          }
          rgba = upscaleRes.rgba;
          encW = upscaleRes.width;
          encH = upscaleRes.height;
        }

        if (encW !== outW || encH !== outH) {
          throw new Error(
            `Frame dimensions ${encW}×${encH} do not match expected ${outW}×${outH}.`
          );
        }

        // Encoder & packet-queue backpressure: never enqueue unbounded frames.
        while (
          !cancelled &&
          !encoderError &&
          !muxerError &&
          !deviceLostError &&
          encoder.state === 'configured' &&
          (encoder.encodeQueueSize >= maxEncoderInputQueue ||
            encodedQueue.size >= maxEncodedChunkQueue)
        ) {
          const waitStart = performance.now();
          const encSat = encoder.encodeQueueSize >= maxEncoderInputQueue;
          const chunkSat = encodedQueue.size >= maxEncodedChunkQueue;
          if (encSat) encoderBackpressureWaits += 1;
          if (chunkSat) chunkQueueBackpressureWaits += 1;
          emitProgress({ interpolatedFrames, interpolationCuts });
          await new Promise((resolve) => {
            encoderDequeueWaiters.push(resolve);
            setTimeout(resolve, 25);
          });
          const waited = performance.now() - waitStart;
          if (encSat) encoderBackpressureWaitMs += waited;
          if (chunkSat) chunkQueueBackpressureWaitMs += waited;
        }

        if (cancelled || encoderError || muxerError || deviceLostError || encoder.state !== 'configured') {
          return false;
        }

        const frameInit = {
          format: 'RGBA',
          codedWidth: encW,
          codedHeight: encH,
          timestamp: emitted.timestampUs,
        };
        if (typeof emitted.durationUs === 'number' && emitted.durationUs > 0) {
          frameInit.duration = emitted.durationUs;
        }

        const outFrame = new VideoFrame(rgba, frameInit);
        try {
          subStage = 'encoding';
          const isKeyFrame = processedFrames === 0 || processedFrames - lastKeyframeIndex >= keyframeInterval;
          if (isKeyFrame) {
            lastKeyframeIndex = processedFrames;
          }

          encoder.encode(outFrame, { keyFrame: isKeyFrame });
          if (encoder.encodeQueueSize > peakEncoderQueue) {
            peakEncoderQueue = encoder.encodeQueueSize;
          }

          processedFrames += 1;
          emitProgress({ interpolatedFrames, interpolationCuts });
          return true;
        } finally {
          try {
            outFrame.close();
          } catch {}
        }
      }

      while (!cancelled && !encoderError && !muxerError && !deviceLostError) {
        const item = await decodeSession.queue.dequeue();
        if (!item) break;

        try {
          if (prevTimestampUs !== null && item.timestamp < prevTimestampUs) {
            outOfOrderCount += 1;
          }
          prevTimestampUs = item.timestamp;
          if (firstVideoTsUs === null) firstVideoTsUs = item.timestamp;
          lastVideoTsUs = item.timestamp;
          lastVideoDurUs = item.duration;

          const { rgba, width, height } = extractFrameRgba(item.frame);
          sourceFramesProcessed += 1;
          subStage = 'decoding';
          emitProgress();

          let emittedFrames;
          if (interpolation) {
            const result = await interpolator.pushFrame({
              rgba,
              width,
              height,
              timestampUs: item.timestamp,
              durationUs: item.duration,
              signal: abortController.signal,
            });
            const interpStats = interpolator.getStats();
            interpolationCuts = interpStats.cutCount;
            interpolatedFrames = interpStats.interpolatedCount;
            emittedFrames = result.frames;
          } else {
            emittedFrames = [
              {
                kind: 'original',
                rgba,
                width,
                height,
                timestampUs: item.timestamp,
                durationUs: item.duration,
              },
            ];
          }

          for (const emitted of emittedFrames) {
            if (cancelled || abortController.signal.aborted) {
              break;
            }
            const encoded = await encodeEmittedFrame(emitted);
            if (!encoded) {
              break;
            }
          }
        } finally {
          decodeSession.queue.release(item);
        }

        // Yield to keep Cancel button responsive.
        await new Promise((r) => setTimeout(r, 0));
      }

      // Flush the final buffered source frame verbatim with its original
      // duration (preserves the original final-frame duration).
      if (interpolator && !cancelled && !encoderError && !muxerError && !deviceLostError) {
        const tail = interpolator.flush();
        const tailFrames = Array.isArray(tail) ? tail : tail.frames;
        for (const emitted of tailFrames) {
          if (cancelled || abortController.signal.aborted) {
            break;
          }
          const encoded = await encodeEmittedFrame(emitted);
          if (!encoded) {
            break;
          }
        }
      }

      if (deviceLostError) throw deviceLostError;
      if (encoderError) throw encoderError;
      if (muxerError) throw muxerError;

      // Ensure decoder completed cleanly.
      await decodeSession.done;
      const decStats = decodeSession.getStats();
      decoderClosed = decStats.decoderClosed;
      queueClosedFrames = decStats.closedFrameCount;
      peakQueueFrames = decStats.peakSize;
      decoderBackpressureWaits = decStats.decoderBackpressureWaits;
      queueBackpressureWaits = decStats.backpressureWaits;

      if (cancelled) {
        return { cancelled: true, stats: getStats() };
      }

      // 6. Flush encoder, drain muxer queues, close sources, finalize container.
      stage = 'flushing';
      subStage = 'encoding';
      emitProgress();
      if (encoder.state === 'configured') {
        await encoder.flush();
      }
      if (cancelled) return { cancelled: true, stats: getStats() };
      if (encoderError) throw encoderError;
      if (muxerError) throw muxerError;
      if (deviceLostError) throw deviceLostError;

      encodedQueue.finish();
      await muxerTask;
      if (cancelled) return { cancelled: true, stats: getStats() };
      if (muxerError) throw muxerError;
      videoSource.close();
      audioSource?.close();
      closeEncoderSafe();

      if (cancelled) {
        return { cancelled: true, stats: getStats() };
      }

      stage = 'finalizing';
      emitProgress();
      await output.finalize();
      muxerDisposed = true;
      if (cancelled) {
        return { cancelled: true, stats: getStats() };
      }

      const streamStatsFinal = countingStream?.getStats?.() ?? null;
      let outputSizeBytes = 0;

      if (outputMode === 'stream') {
        outputSizeBytes = streamStatsFinal?.maxPosition || streamStatsFinal?.bytesWritten || 0;
        if (outputSizeBytes === 0) {
          throw new Error('Streaming muxer finalized with 0 bytes written.');
        }
        // Re-open the saved File handle lazily via BlobSource (no full-file RAM read).
        let validationBlob = null;
        if (fileHandle) {
          validationBlob = await fileHandle.getFile();
        } else if (typeof getValidationBlob === 'function') {
          validationBlob = await getValidationBlob();
        }
        if (validationBlob) {
          stage = 'validating';
          emitProgress();
          outputSizeBytes = validationBlob.size;
          validation = await validateExportedBlob(validationBlob);
        }
      } else {
        if (!outputTarget?.buffer || outputTarget.buffer.byteLength === 0) {
          throw new Error('Muxer finalized with an empty output buffer.');
        }
        stage = 'validating';
        emitProgress();
        exportBlob = new Blob([outputTarget.buffer], { type: profile.mime });
        outputSizeBytes = exportBlob.size;
        validation = await validateExportedBlob(exportBlob);
      }

      if (cancelled) {
        return { cancelled: true, stats: getStats() };
      }

      if (validation) {
        if (validation.video.width !== outW || validation.video.height !== outH) {
          throw new Error(
            `Exported video dimensions (${validation.video.width}×${validation.video.height}) do not match expected ${outW}×${outH}.`
          );
        }
        if (audioPreserved && !validation.audio) {
          throw new Error('Expected preserved audio track in exported file, but none was found during validation.');
        }
      }

      stage = 'completed';
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'video';
      const modeSuffix = interpolation
        ? (interpolationMode === 'interpolate-only' ? '_2xfps' : `_${activeScale}x_2xfps`)
        : `_${activeScale}x`;
      const filename = fileHandle?.name || `${baseName}${modeSuffix}.${profile.ext}`;
      emitProgress({
        outputWidth: outW,
        outputHeight: outH,
        outputBytes: outputSizeBytes,
        validation,
      });

      const heapFinal = sampleHeap();
      const validSummary = validation
        ? `${validation.container} ${validation.video.width}×${validation.video.height} ${validation.video.codecString} (${validation.video.packetCount ?? '?'} video pkts, dur=${validation.video.durationSec?.toFixed(3) ?? '?'}s) | audio=${validation.audio ? `${validation.audio.codec} (${validation.audio.packetCount ?? '?'} pkts, dur=${validation.audio.durationSec?.toFixed(3) ?? '?'}s)` : 'none'}`
        : `streamed ${outputSizeBytes} B (no re-read handle provided)`;
      onLog(
        `Export completed${validation ? ' & validated' : ''}: "${filename}" (${(outputSizeBytes / 1024).toFixed(1)} KiB, mode=${outputMode}${effectiveFastStart !== null ? `, fastStart=${effectiveFastStart}` : ''}) | ${validSummary} | peakDecQ=${peakQueueFrames}, peakEncQ=${peakEncoderQueue}, peakChunkQ=${encodedQueue.peakSize}, encBP=${encoderBackpressureWaits} (${encoderBackpressureWaitMs.toFixed(0)}ms), chunkBP=${chunkQueueBackpressureWaits} (${chunkQueueBackpressureWaitMs.toFixed(0)}ms), outOfOrder=${outOfOrderCount}${heapFinal !== null ? `, peakHeap=${(peakJsHeapBytes / (1024 * 1024)).toFixed(1)}MiB` : ''}`
      );

      return {
        cancelled: false,
        outputMode,
        mp4FastStart: effectiveFastStart,
        savedToDisk: Boolean(fileHandle),
        blob: exportBlob,
        outputSizeBytes,
        filename,
        mime: profile.mime,
        validation,
        audioPreserved,
        audioOmittedReason,
        encoderCodecString: probe.codecString,
        bitrate: probe.bitrate,
        stats: getStats(),
      };
    } catch (err) {
      if (cancelled) {
        return { cancelled: true, stats: getStats() };
      }
      stage = 'error';
      encodedQueue.cancel();
      wakeEncoderWaiters();
      decodeSession?.cancel();
      if (output && output.state === 'started') {
        await output.cancel().catch(() => {});
      }
      emitProgress();
      throw err;
    } finally {
      deviceLostActive = false;
      closeEncoderSafe();
      if (decodeSession) {
        const s = decodeSession.getStats();
        decoderClosed = s.decoderClosed;
        queueClosedFrames = s.closedFrameCount;
        peakQueueFrames = s.peakSize;
        decoderBackpressureWaits = s.decoderBackpressureWaits;
        queueBackpressureWaits = s.backpressureWaits;
      }
      try {
        audioInput?.dispose();
      } catch {}
      try {
        metaInput?.dispose();
      } catch {}
      if (muxerTask) {
        encodedQueue.finish();
        await muxerTask.catch(() => {});
      }
      // If output.start() never ran or failed before StreamTarget took ownership, abort safely via counting stream.
      if (countingStream && !countingStream.getStats().closed && !countingStream.getStats().aborted) {
        try {
          if (!output || output.state !== 'started') {
            await countingStream.stream.abort('Export ended before muxer start');
          }
        } catch {}
      }
      interpolator?.release?.();
      if (fallbackScratchCanvas) {
        fallbackScratchCanvas.width = 0;
        fallbackScratchCanvas.height = 0;
      }
      if (stage === 'cancelled' || stage === 'error') {
        tiledUpscaler?.releaseBuffers?.();
        gpuPipeline?.releaseBuffers?.();
        modelAdapter?.reset?.();
      } else if (modelAdapter) {
        modelAdapter?.reset?.();
      }
    }
  })();

  function getStats() {
    const streamStats = countingStream?.getStats?.() ?? null;
    return {
      stage,
      cancelled,
      outputMode,
      mp4FastStart: effectiveFastStart,
      outputWidth: outW,
      outputHeight: outH,
      interpolation,
      interpolationMode,
      interpolatedFrames,
      interpolationCuts,
      sourceFramesProcessed,
      estimatedOutputFrames,
      processedFrames,
      totalFrames: sourceMeta?.totalFrames ?? null,
      encodedChunks,
      audioPacketsCopied,
      peakQueueFrames,
      queueClosedFrames,
      decoderBackpressureWaits,
      queueBackpressureWaits,
      peakEncoderQueue,
      peakEncodedQueue: encodedQueue.peakSize,
      encoderBackpressureWaits,
      encoderBackpressureWaitMs,
      chunkQueueBackpressureWaits,
      chunkQueueBackpressureWaitMs,
      streamBytesWritten: streamStats?.bytesWritten ?? 0,
      streamWriteCount: streamStats?.writeCount ?? 0,
      streamWriteWaitMs: streamStats?.totalWriteWaitMs ?? 0,
      maxStreamWriteWaitMs: streamStats?.maxWriteWaitMs ?? 0,
      streamClosed: streamStats?.closed ?? null,
      streamAborted: streamStats?.aborted ?? null,
      peakJsHeapBytes,
      outOfOrderCount,
      firstVideoTsUs,
      lastVideoTsUs,
      lastVideoDurUs,
      decoderClosed,
      encoderClosed,
      muxerDisposed,
      elapsedMs: performance.now() - startedAt,
    };
  }

  return {
    cancel,
    done,
    getStats,
  };
}
