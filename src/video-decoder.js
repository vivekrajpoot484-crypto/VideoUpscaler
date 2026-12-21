import {
  ALL_FORMATS,
  BlobSource,
  EncodedPacketSink,
  Input,
  Mp4InputFormat,
  WebMInputFormat,
} from 'mediabunny';
import { BoundedFrameQueue } from './frame-queue.js';

const SUPPORTED_CONTAINER_LABEL = 'MP4, WebM';
const MAX_DECODER_INPUT_QUEUE = 8;

function classifyContainer(format) {
  if (format instanceof Mp4InputFormat) {
    return { key: 'mp4', supported: true, label: format.name || 'MP4' };
  }
  if (format instanceof WebMInputFormat) {
    return { key: 'webm', supported: true, label: format.name || 'WebM' };
  }
  return {
    key: 'other',
    supported: false,
    label: format?.name || 'Unknown',
  };
}

function formatCodecSupportHint(codecString, formatLabel) {
  return (
    `WebCodecs VideoDecoder does not support codec "${codecString || 'unknown'}" inside this ${formatLabel} container ` +
    'in this browser. Common browser-supported codecs are H.264 (avc1.*) in MP4 and VP8/VP9/AV1 in WebM/MP4.'
  );
}

export function isWebCodecsSupported() {
  return typeof globalThis.VideoDecoder === 'function' && typeof globalThis.EncodedVideoChunk === 'function';
}

/**
 * Inspect a user-uploaded video file using Mediabunny + WebCodecs without
 * decoding frames yet. Always disposes the Mediabunny Input before returning.
 */
export async function inspectVideoFile(file) {
  if (!file) {
    throw new Error('No video file selected.');
  }
  if (file.size === 0) {
    throw new Error(`File "${file.name}" is empty (0 bytes).`);
  }
  if (!isWebCodecsSupported()) {
    throw new Error(
      'WebCodecs API (VideoDecoder / EncodedVideoChunk) is not available in this browser or context. Use a modern Chromium-based browser over localhost or HTTPS.'
    );
  }

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const canRead = await input.canRead();
    if (!canRead) {
      throw new Error(
        `Could not recognize "${file.name}" (${file.type || 'unknown MIME'}, ${file.size.toLocaleString()} bytes) as a readable media container. Supported containers: ${SUPPORTED_CONTAINER_LABEL}.`
      );
    }

    const format = await input.getFormat();
    const container = classifyContainer(format);
    const mimeType = await input.getMimeType().catch(() => format.mimeType || 'unknown');

    if (!container.supported) {
      throw new Error(
        `Detected container "${container.label}" (${mimeType}), which is not enabled in Phase 2A. Please upload ${SUPPORTED_CONTAINER_LABEL}.`
      );
    }

    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error(
        `"${file.name}" is a valid ${container.label} file, but contains no video track.`
      );
    }

    const audioTrack = await input.getPrimaryAudioTrack();
    const codec = await videoTrack.getCodec();
    const codecString = await videoTrack.getCodecParameterString();
    const codedWidth = await videoTrack.getCodedWidth();
    const codedHeight = await videoTrack.getCodedHeight();
    const displayWidth = await videoTrack.getDisplayWidth();
    const displayHeight = await videoTrack.getDisplayHeight();
    const rotation = await videoTrack.getRotation();

    let durationSec = null;
    try {
      durationSec = await input.computeDuration([videoTrack]);
    } catch {
      durationSec = await input.getDurationFromMetadata([videoTrack]).catch(() => null);
    }

    let packetCount = null;
    let avgFps = null;
    try {
      const stats = await videoTrack.computePacketStats();
      packetCount = Number.isFinite(stats.packetCount) ? stats.packetCount : null;
      avgFps = Number.isFinite(stats.averagePacketRate) ? stats.averagePacketRate : null;
    } catch {
      packetCount = null;
      avgFps = null;
    }

    let estimatedFps = avgFps;
    let fpsSource = avgFps ? 'average packet rate' : 'unknown';
    let isCfr = null;
    try {
      const fpsMetrics = await videoTrack.computeFrameRateMetrics();
      if (fpsMetrics) {
        if (Number.isFinite(fpsMetrics.bestGuessFrameRate) && fpsMetrics.bestGuessFrameRate > 0) {
          estimatedFps = fpsMetrics.bestGuessFrameRate;
          fpsSource = fpsMetrics.underlyingFrameRate !== null ? 'timestamp lattice (CFR)' : 'timestamp heuristic';
        } else if (Number.isFinite(fpsMetrics.averageFrameRate) && fpsMetrics.averageFrameRate > 0) {
          estimatedFps = fpsMetrics.averageFrameRate;
          fpsSource = 'average frame rate';
        }
        isCfr = Boolean(fpsMetrics.frameRateIsConstant);
      }
    } catch {
      // Keep averagePacketRate fallback.
    }

    const decoderConfig = await videoTrack.getDecoderConfig();
    if (!decoderConfig) {
      throw new Error(
        `Container "${container.label}" reports unrecognized video codec "${codec || codecString || 'unknown'}". WebCodecs cannot build a VideoDecoderConfig for this stream.`
      );
    }

    const supportNoPref = await VideoDecoder.isConfigSupported({
      ...decoderConfig,
      hardwareAcceleration: 'no-preference',
    });

    let supportHw = null;
    if (supportNoPref.supported) {
      supportHw = await VideoDecoder.isConfigSupported({
        ...decoderConfig,
        hardwareAcceleration: 'prefer-hardware',
      }).catch(() => null);
    }

    const decoderSupported = Boolean(supportNoPref.supported);
    const supportMessage = decoderSupported
      ? null
      : formatCodecSupportHint(codecString || decoderConfig.codec, container.label);

    const audioCodec = audioTrack ? await audioTrack.getCodec().catch(() => null) : null;
    const audioDecoderConfig = audioTrack ? await audioTrack.getDecoderConfig().catch(() => null) : null;

    return {
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type || 'unknown',
      containerKey: container.key,
      containerLabel: container.label,
      mimeType,
      codec: codec || 'unknown',
      codecString: codecString || decoderConfig.codec,
      codedWidth,
      codedHeight,
      displayWidth,
      displayHeight,
      rotation,
      durationSec,
      totalFrames: packetCount,
      fps: estimatedFps,
      fpsSource,
      isCfr,
      hasAudio: Boolean(audioTrack),
      audioCodec,
      audioDecoderConfig,
      decoderConfig,
      decoderSupported,
      hardwarePreferredSupported: Boolean(supportHw?.supported),
      supportMessage,
    };
  } finally {
    input.dispose();
  }
}

/**
 * Start a sequential, backpressured WebCodecs decode run for the entire video
 * (or starting from a specific seek timestamp).
 *
 * Uses Mediabunny EncodedPacketSink solely for demuxing and feeds an explicit
 * VideoDecoder whose output pushes into a BoundedFrameQueue.
 */
export function startVideoDecode({
  file,
  decoderConfig,
  maxQueuedFrames = 4,
  startTimestampSec = 0,
  onLog = () => {},
} = {}) {
  const queue = new BoundedFrameQueue(maxQueuedFrames);
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  let decoder = null;
  let cancelled = false;
  let decoderClosed = false;
  let inputDisposed = false;
  let fatalError = null;
  let packetsFed = 0;
  let framesDecoded = 0;
  let peakDecoderQueue = 0;
  let decoderBackpressureWaits = 0;
  let activeOutputTasks = 0;
  let peakLiveFrames = 0;
  const outputPromises = new Set();
  const decodeStartedAt = performance.now();

  let stateWaiters = [];
  const notifyState = () => {
    const list = stateWaiters;
    stateWaiters = [];
    for (const resolve of list) resolve();
  };
  const waitForState = () => new Promise((resolve) => stateWaiters.push(resolve));

  function updateLiveFrames() {
    const live = queue.size + activeOutputTasks;
    if (live > peakLiveFrames) {
      peakLiveFrames = live;
    }
  }

  function cleanupDecoder() {
    if (decoder && !decoderClosed) {
      try {
        if (decoder.state !== 'closed') {
          decoder.close();
        }
      } catch {
        // Ignore close errors after fatal decode error.
      }
      decoderClosed = true;
    }
  }

  function cleanupInput() {
    if (!inputDisposed) {
      try {
        input.dispose();
      } catch {
        // Ignore dispose errors.
      }
      inputDisposed = true;
    }
  }

  function cancel() {
    if (cancelled) return;
    cancelled = true;
    queue.cancel();
    cleanupDecoder();
    cleanupInput();
    notifyState();
    onLog('Decode cancelled; decoder closed, demuxer disposed, queued VideoFrames released.');
  }

  const done = (async () => {
    try {
      const videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack) {
        throw new Error('Video track disappeared when opening file for decoding.');
      }

      const activeConfig = decoderConfig || (await videoTrack.getDecoderConfig());
      if (!activeConfig) {
        throw new Error('Could not obtain VideoDecoderConfig for decoding.');
      }

      const support = await VideoDecoder.isConfigSupported({
        ...activeConfig,
        hardwareAcceleration: 'no-preference',
      });
      if (!support.supported) {
        throw new Error(formatCodecSupportHint(activeConfig.codec, 'video'));
      }

      decoder = new VideoDecoder({
        output(frame) {
          if (cancelled) {
            try {
              frame.close();
            } catch {}
            queue.closedFrameCount += 1;
            return;
          }

          framesDecoded += 1;
          const idx = framesDecoded - 1;
          activeOutputTasks += 1;
          updateLiveFrames();

          const p = queue
            .enqueue(frame, {
              timestamp: frame.timestamp,
              duration: frame.duration ?? null,
              decodeIndex: idx,
            })
            .finally(() => {
              activeOutputTasks -= 1;
              outputPromises.delete(p);
              notifyState();
            });
          outputPromises.add(p);
          notifyState();
        },
        error(err) {
          fatalError = err instanceof Error ? err : new Error(String(err));
          onLog(`ERROR — VideoDecoder error: ${fatalError.message}`);
          queue.finish();
          notifyState();
        },
      });

      decoder.ondequeue = () => {
        notifyState();
      };
      decoder.configure(support.config || activeConfig);
      onLog(
        `VideoDecoder configured: codec=${activeConfig.codec}, coded=${activeConfig.codedWidth}×${activeConfig.codedHeight}, queueLimit=${maxQueuedFrames}`
      );

      const sink = new EncodedPacketSink(videoTrack);
      const startPacket =
        startTimestampSec > 0
          ? await sink.getKeyPacket(startTimestampSec)
          : await sink.getFirstKeyPacket();

      if (!startPacket) {
        throw new Error('No key packet found in video track.');
      }

      for await (const packet of sink.packets(startPacket)) {
        if (cancelled || fatalError) break;

        // Backpressure #1: keep decoded frames bounded.
        // Backpressure #2: keep WebCodecs internal input queue bounded.
        while (
          !cancelled &&
          !fatalError &&
          decoder.state !== 'closed' &&
          (queue.size + activeOutputTasks >= maxQueuedFrames ||
            decoder.decodeQueueSize >= MAX_DECODER_INPUT_QUEUE)
        ) {
          if (decoder.decodeQueueSize >= MAX_DECODER_INPUT_QUEUE) {
            decoderBackpressureWaits += 1;
          }
          await waitForState();
        }

        if (cancelled || fatalError || decoder.state === 'closed') break;

        const chunk = packet.toEncodedVideoChunk();
        decoder.decode(chunk);
        packetsFed += 1;
        if (decoder.decodeQueueSize > peakDecoderQueue) {
          peakDecoderQueue = decoder.decodeQueueSize;
        }
      }

      if (!cancelled && !fatalError && decoder.state === 'configured') {
        await decoder.flush();
      }

      if (outputPromises.size > 0) {
        await Promise.allSettled(Array.from(outputPromises));
      }

      if (fatalError && !cancelled) {
        throw fatalError;
      }
    } finally {
      queue.finish();
      cleanupDecoder();
      cleanupInput();
      notifyState();
    }
  })();

  function getStats() {
    const q = queue.getStats();
    const elapsedMs = performance.now() - decodeStartedAt;
    return {
      ...q,
      packetsFed,
      framesDecoded,
      peakDecoderQueue,
      decoderBackpressureWaits,
      peakLiveFrames,
      decoderClosed,
      inputDisposed,
      elapsedMs,
    };
  }

  // Wake producer whenever consumer pulls a frame and opens a queue slot.
  const origDequeue = queue.dequeue.bind(queue);
  queue.dequeue = async () => {
    const item = await origDequeue();
    notifyState();
    return item;
  };

  return {
    queue,
    cancel,
    done,
    getStats,
  };
}

/**
 * Decode a single frame at or just after targetTimestampSec (seeking from the
 * preceding keyframe) and immediately close every intermediate frame.
 * Returns { frame, timestampUs, durationUs } — caller MUST call frame.close().
 */
export async function decodeSingleFrameAt({ file, decoderConfig, targetTimestampSec, exactBeforeSec = null }) {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  let decoder = null;
  let captured = null;
  let fatalError = null;
  const targetUs = Math.max(0, Math.round(targetTimestampSec * 1_000_000));
  const beforeUs = exactBeforeSec === null ? null : Math.round(exactBeforeSec * 1_000_000);
  let lastDecoded = null;

  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error('No video track found.');
    }

    const activeConfig = decoderConfig || (await videoTrack.getDecoderConfig());
    const support = await VideoDecoder.isConfigSupported({
      ...activeConfig,
      hardwareAcceleration: 'no-preference',
    });
    if (!support.supported) {
      throw new Error(formatCodecSupportHint(activeConfig.codec, 'video'));
    }

    decoder = new VideoDecoder({
      output(frame) {
        if (fatalError) {
          frame.close();
          return;
        }
        // If stepping backwards to a known exact timestamp strictly before beforeUs,
        // keep the last frame whose timestamp < beforeUs.
        if (beforeUs !== null) {
          if (frame.timestamp < beforeUs - 500) {
            lastDecoded?.close?.();
            lastDecoded = frame;
          } else {
            frame.close();
          }
          return;
        }

        if (!captured && frame.timestamp >= targetUs - 500) {
          captured = frame;
        } else {
          frame.close();
        }
      },
      error(err) {
        fatalError = err instanceof Error ? err : new Error(String(err));
      },
    });
    decoder.configure(support.config || activeConfig);

    const seekSec = beforeUs !== null ? Math.max(0, exactBeforeSec - 0.001) : targetTimestampSec;
    const sink = new EncodedPacketSink(videoTrack);
    const keyPacket =
      seekSec > 0 ? await sink.getKeyPacket(seekSec) : await sink.getFirstKeyPacket();
    if (!keyPacket) {
      throw new Error('No key packet found for frame step.');
    }

    let dequeueWaiter = null;
    decoder.ondequeue = () => {
      const resolve = dequeueWaiter;
      dequeueWaiter = null;
      if (resolve) resolve();
    };

    for await (const packet of sink.packets(keyPacket)) {
      if (fatalError || captured) break;
      if (beforeUs !== null && packet.timestamp > exactBeforeSec + 0.5) {
        break;
      }
      while (!fatalError && !captured && decoder.decodeQueueSize >= MAX_DECODER_INPUT_QUEUE) {
        await new Promise((resolve) => {
          dequeueWaiter = resolve;
          setTimeout(resolve, 25);
        });
      }
      if (fatalError || captured) break;
      decoder.decode(packet.toEncodedVideoChunk());
    }

    if (!fatalError && !captured && decoder.state === 'configured') {
      await decoder.flush();
    }

    if (fatalError) {
      lastDecoded?.close?.();
      captured?.close?.();
      throw fatalError;
    }

    const chosen = beforeUs !== null ? lastDecoded : captured;
    if (!chosen) {
      return null;
    }
    if (chosen === lastDecoded && captured) {
      captured.close();
    }
    return {
      frame: chosen,
      timestampUs: chosen.timestamp,
      durationUs: chosen.duration ?? null,
    };
  } finally {
    if (decoder && decoder.state !== 'closed') {
      try {
        decoder.close();
      } catch {}
    }
    input.dispose();
  }
}
