import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
  Input,
} from 'mediabunny';

export const EXPORT_PROFILES = [
  {
    id: 'mp4-avc',
    container: 'mp4',
    containerLabel: 'MP4',
    codec: 'avc',
    codecLabel: 'H.264 (AVC)',
    ext: 'mp4',
    mime: 'video/mp4',
  },
  {
    id: 'webm-vp9',
    container: 'webm',
    containerLabel: 'WebM',
    codec: 'vp9',
    codecLabel: 'VP9',
    ext: 'webm',
    mime: 'video/webm',
  },
  {
    id: 'webm-vp8',
    container: 'webm',
    containerLabel: 'WebM',
    codec: 'vp8',
    codecLabel: 'VP8',
    ext: 'webm',
    mime: 'video/webm',
  },
  {
    id: 'mp4-vp9',
    container: 'mp4',
    containerLabel: 'MP4',
    codec: 'vp9',
    codecLabel: 'VP9',
    ext: 'mp4',
    mime: 'video/mp4',
  },
  {
    id: 'mp4-av1',
    container: 'mp4',
    containerLabel: 'MP4',
    codec: 'av1',
    codecLabel: 'AV1',
    ext: 'mp4',
    mime: 'video/mp4',
  },
  {
    id: 'webm-av1',
    container: 'webm',
    containerLabel: 'WebM',
    codec: 'av1',
    codecLabel: 'AV1',
    ext: 'webm',
    mime: 'video/webm',
  },
  {
    id: 'mp4-hevc',
    container: 'mp4',
    containerLabel: 'MP4',
    codec: 'hevc',
    codecLabel: 'HEVC (H.265)',
    ext: 'mp4',
    mime: 'video/mp4',
  },
];

export const BITRATE_MULTIPLIERS = {
  compact: 0.6,
  balanced: 1.0,
  high: 1.8,
};

export const DEFAULT_STREAM_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB chunks (~4 MiB max buffered in StreamTarget)
export const LARGE_MEMORY_WARN_BYTES = 32 * 1024 * 1024; // Warn at >= 32 MiB estimated in-memory output

export function isFileSystemAccessSupported() {
  return (
    typeof globalThis.window !== 'undefined' &&
    typeof globalThis.window.showSaveFilePicker === 'function' &&
    Boolean(globalThis.isSecureContext)
  );
}

export function estimateOutputBytes({ width, height, fps, durationSec, bitratePreset = 'balanced' }) {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
  const videoBps = estimateBitrate(width, height, fps, bitratePreset);
  // Add small container/audio headroom (~128 kbps audio estimate).
  return Math.round(((videoBps + 128_000) * durationSec) / 8);
}

export function createOutputFormat(container, { mp4FastStart = 'in-memory', minimumFragmentDuration = 1 } = {}) {
  if (container === 'mp4') {
    const opts = { fastStart: mp4FastStart };
    if (mp4FastStart === 'fragmented') {
      opts.minimumFragmentDuration = minimumFragmentDuration;
    }
    return new Mp4OutputFormat(opts);
  }
  if (container === 'webm') {
    return new WebMOutputFormat({ appendOnly: false });
  }
  throw new Error(`Unsupported export container "${container}".`);
}

/**
 * Prompt the user via the File System Access API to pick an output file.
 * MUST be called directly inside a user gesture handler before any await.
 * Never writes to disk without explicit user permission.
 */
export async function pickSaveFileHandle({ suggestedName, description, mime, ext }) {
  if (!isFileSystemAccessSupported()) {
    throw new Error('File System Access API (showSaveFilePicker) is unavailable in this browser or context.');
  }
  const accept = mime && ext ? { [mime]: [`.${ext}`] } : undefined;
  return globalThis.window.showSaveFilePicker({
    suggestedName,
    types: accept ? [{ description: description || ext.toUpperCase(), accept }] : undefined,
  });
}

/**
 * Wrap a FileSystemWritableFileStream or WritableStream<StreamTargetChunk> with
 * byte-count and write-latency instrumentation while preserving backpressure.
 */
export function createCountingWritableStream(
  innerWritable,
  { onStats = null, highWaterMark = DEFAULT_STREAM_CHUNK_SIZE * 2, signal = null } = {}
) {
  const innerWriter = innerWritable.getWriter();
  const stats = {
    bytesWritten: 0,
    writeCount: 0,
    totalWriteWaitMs: 0,
    maxWriteWaitMs: 0,
    maxPosition: 0,
    closed: false,
    aborted: false,
  };
  let lastEmitAt = 0;

  const stream = new WritableStream(
    {
      async write(chunk) {
        if (signal?.aborted) {
          stats.aborted = true;
          try { await innerWriter.abort('Export cancelled'); } catch {}
          throw new DOMException('Export cancelled', 'AbortError');
        }
        const t0 = performance.now();
        if (innerWriter.desiredSize !== null && innerWriter.desiredSize <= 0) {
          await innerWriter.ready;
        }
        if (signal?.aborted) {
          stats.aborted = true;
          try { await innerWriter.abort('Export cancelled'); } catch {}
          throw new DOMException('Export cancelled', 'AbortError');
        }
        await innerWriter.write(chunk);
        const dt = performance.now() - t0;
        const len = chunk?.data?.byteLength ?? 0;
        const pos = chunk?.position ?? stats.maxPosition;
        stats.bytesWritten += len;
        stats.writeCount += 1;
        stats.totalWriteWaitMs += dt;
        if (dt > stats.maxWriteWaitMs) stats.maxWriteWaitMs = dt;
        if (pos + len > stats.maxPosition) stats.maxPosition = pos + len;
        if (onStats) {
          const now = performance.now();
          if (now - lastEmitAt >= 100) {
            lastEmitAt = now;
            onStats({ ...stats });
          }
        }
      },
      async close() {
        stats.closed = true;
        try {
          await innerWriter.close();
        } finally {
          if (onStats) onStats({ ...stats });
        }
      },
      async abort(reason) {
        stats.aborted = true;
        try {
          await innerWriter.abort(reason);
        } catch {
          // Ignore double-abort or already-closed writable errors during cancellation.
        } finally {
          if (onStats) onStats({ ...stats });
        }
      },
    },
    {
      highWaterMark,
      size: (chunk) => chunk?.data?.byteLength ?? 0,
    }
  );

  return {
    stream,
    getStats: () => ({ ...stats }),
  };
}

export function getSupportedAudioCodecsForContainer(container) {
  const fmt = createOutputFormat(container);
  const videoOnly = new Set(['avc', 'hevc', 'vp9', 'av1', 'vp8', 'prores', 'webvtt']);
  return fmt.getSupportedCodecs().filter((c) => !videoOnly.has(c));
}

export function isWebCodecsEncodeSupported() {
  return (
    typeof globalThis.VideoEncoder === 'function' &&
    typeof globalThis.VideoFrame === 'function'
  );
}

export function estimateBitrate(width, height, fps, preset = 'balanced') {
  const safeFps = Number.isFinite(fps) && fps > 0 ? Math.min(120, fps) : 30;
  const mult = BITRATE_MULTIPLIERS[preset] ?? 1.0;
  // ~0.14 bits/pixel/frame baseline scales cleanly from 320x240 to 4K/8K.
  const base = width * height * safeFps * 0.14 * mult;
  return Math.max(400_000, Math.min(120_000_000, Math.round(base)));
}

function getCandidateCodecStrings(codec, width, height, fps) {
  const pixels = width * height;
  const pps = pixels * Math.max(1, fps || 30);

  if (codec === 'avc') {
    // Choose H.264 level by macroblock rate / frame size (High -> Main -> Baseline).
    let level = '28'; // 4.0 (1080p30)
    if (pixels > 8_847_360 || pps > 530_841_600) level = '3d'; // 6.1 (8K)
    else if (pixels > 2_228_224 || pps > 125_829_120) level = '33'; // 5.1 (4K30)
    else if (pixels > 2_073_600 || pps > 62_914_560) level = '2a'; // 4.2 (1080p60)
    else if (pixels <= 921_600 && pps <= 27_648_000) level = '1f'; // 3.1 (720p30)
    return [
      `avc1.6400${level}`, // High Profile
      `avc1.4D00${level}`, // Main Profile
      `avc1.42E0${level}`, // Baseline Profile
    ];
  }
  if (codec === 'vp9') {
    if (pixels > 2_228_224) return ['vp09.00.51.08', 'vp09.00.50.08'];
    if (pixels > 921_600) return ['vp09.00.41.08', 'vp09.00.40.08'];
    return ['vp09.00.31.08', 'vp09.00.10.08'];
  }
  if (codec === 'av1') {
    if (pixels > 2_228_224) return ['av01.0.12M.08', 'av01.0.08M.08'];
    if (pixels > 921_600) return ['av01.0.08M.08', 'av01.0.04M.08'];
    return ['av01.0.04M.08', 'av01.0.01M.08'];
  }
  if (codec === 'hevc') {
    if (pixels > 2_228_224) return ['hvc1.1.6.L153.B0', 'hev1.1.6.L153.B0'];
    return ['hvc1.1.6.L120.B0', 'hev1.1.6.L120.B0'];
  }
  if (codec === 'vp8') {
    return ['vp8'];
  }
  return [];
}

/**
 * Probe browser VideoEncoder support for a specific export profile and output
 * dimensions. Never silently switches codecs — reports exact support & reason.
 */
export async function probeEncoderConfig({
  profile,
  width,
  height,
  framerate = 30,
  bitratePreset = 'balanced',
}) {
  if (!isWebCodecsEncodeSupported()) {
    return {
      profile,
      supported: false,
      hardwareSupported: false,
      config: null,
      reason: 'WebCodecs VideoEncoder is unavailable in this browser or context.',
    };
  }

  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    return {
      profile,
      supported: false,
      hardwareSupported: false,
      config: null,
      reason: `Invalid output dimensions ${width}×${height}.`,
    };
  }

  if ((profile.codec === 'avc' || profile.codec === 'hevc') && (width % 2 !== 0 || height % 2 !== 0)) {
    return {
      profile,
      supported: false,
      hardwareSupported: false,
      config: null,
      reason: `${profile.codecLabel} requires even width and height (got ${width}×${height}).`,
    };
  }

  const fmt = createOutputFormat(profile.container);
  if (!fmt.getSupportedCodecs().includes(profile.codec)) {
    return {
      profile,
      supported: false,
      hardwareSupported: false,
      config: null,
      reason: `${profile.containerLabel} container does not support codec "${profile.codec}".`,
    };
  }

  const safeFps = Number.isFinite(framerate) && framerate > 0 ? Math.min(240, framerate) : 30;
  const bitrate = estimateBitrate(width, height, safeFps, bitratePreset);
  const candidates = getCandidateCodecStrings(profile.codec, width, height, safeFps);

  for (const codecStr of candidates) {
    const baseCfg = {
      codec: codecStr,
      width,
      height,
      bitrate,
      framerate: safeFps,
      latencyMode: 'quality',
    };
    if (profile.codec === 'avc') {
      baseCfg.avc = { format: 'avc' };
    } else if (profile.codec === 'hevc') {
      baseCfg.hevc = { format: 'hevc' };
    }

    let support = null;
    try {
      support = await VideoEncoder.isConfigSupported({
        ...baseCfg,
        hardwareAcceleration: 'no-preference',
      });
    } catch {
      support = null;
    }

    if (support?.supported) {
      let hwSupported = false;
      try {
        const hw = await VideoEncoder.isConfigSupported({
          ...baseCfg,
          hardwareAcceleration: 'prefer-hardware',
        });
        hwSupported = Boolean(hw?.supported);
      } catch {
        hwSupported = false;
      }

      return {
        profile,
        supported: true,
        hardwareSupported: hwSupported,
        config: support.config || baseCfg,
        codecString: codecStr,
        bitrate,
        reason: null,
      };
    }
  }

  return {
    profile,
    supported: false,
    hardwareSupported: false,
    config: null,
    reason: `Browser VideoEncoder does not support ${profile.codecLabel} at ${width}×${height} (${candidates.join(', ')}).`,
  };
}

/**
 * Probe all export profiles for the given 2x output resolution and FPS.
 */
export async function probeAllExportProfiles({ width, height, framerate = 30, bitratePreset = 'balanced' }) {
  const results = [];
  for (const profile of EXPORT_PROFILES) {
    results.push(await probeEncoderConfig({ profile, width, height, framerate, bitratePreset }));
  }
  return results;
}

/**
 * Explicitly assess whether the source video's audio track can be copied
 * (remuxed without re-encoding) into the target output container.
 * Never silently discards audio.
 */
export function checkAudioCompatibility({ hasAudio, audioCodec, audioDecoderConfig, container }) {
  if (!hasAudio) {
    return {
      status: 'none',
      canCopy: false,
      supportedCodecs: getSupportedAudioCodecsForContainer(container),
      message: 'No audio track in source video (output will be video-only).',
    };
  }

  const supportedCodecs = getSupportedAudioCodecsForContainer(container);
  if (!audioCodec || audioCodec === 'unknown') {
    return {
      status: 'incompatible',
      canCopy: false,
      supportedCodecs,
      message: `Source audio codec is unrecognized and cannot be remuxed into ${container.toUpperCase()}. Enable "Export video only (omit audio)" to proceed explicitly.`,
    };
  }

  if (!supportedCodecs.includes(audioCodec)) {
    return {
      status: 'incompatible',
      canCopy: false,
      supportedCodecs,
      message: `Source audio codec "${audioCodec}" is incompatible with ${container.toUpperCase()} (supported: ${supportedCodecs.join(', ')}). Choose a compatible container or explicitly check "Export video only (omit audio)".`,
    };
  }

  if (!audioDecoderConfig) {
    return {
      status: 'unsupported-config',
      canCopy: false,
      supportedCodecs,
      message: `Source audio track ("${audioCodec}") lacks decoder configuration metadata needed for packet copy. Enable "Export video only (omit audio)" to proceed explicitly.`,
    };
  }

  return {
    status: 'compatible',
    canCopy: true,
    supportedCodecs,
    message: `Audio track ("${audioCodec}") will be preserved via direct packet copy (no re-encoding) in ${container.toUpperCase()}.`,
  };
}

/**
 * Create a Mediabunny Output targeting either a streaming WritableStream
 * (StreamTarget) or an in-memory BufferTarget. Never silently switches modes.
 */
export function createMuxerOutput(
  container,
  {
    outputMode = 'memory',
    writableStream = null,
    mp4FastStart = null,
    streamChunkSize = DEFAULT_STREAM_CHUNK_SIZE,
    minimumFragmentDuration = 1,
  } = {}
) {
  const effectiveFastStart =
    container === 'mp4'
      ? (mp4FastStart !== null ? mp4FastStart : outputMode === 'stream' ? 'fragmented' : 'in-memory')
      : undefined;

  if (outputMode === 'stream' && container === 'mp4' && effectiveFastStart === 'in-memory') {
    throw new Error('MP4 fastStart="in-memory" buffers all media in RAM and cannot be used with streaming export.');
  }

  const format = createOutputFormat(container, {
    mp4FastStart: effectiveFastStart,
    minimumFragmentDuration,
  });

  if (outputMode === 'stream') {
    if (!writableStream) {
      throw new Error('Streaming export requires a WritableStream target.');
    }
    const target = new StreamTarget(writableStream, {
      chunked: true,
      chunkSize: streamChunkSize,
    });
    const output = new Output({ format, target });
    return {
      output,
      target,
      format,
      outputMode: 'stream',
      mp4FastStart: effectiveFastStart ?? null,
    };
  }

  const target = new BufferTarget();
  const output = new Output({ format, target });
  return {
    output,
    target,
    format,
    outputMode: 'memory',
    mp4FastStart: effectiveFastStart ?? null,
  };
}

/**
 * Re-open and validate the finalized exported container using Mediabunny so
 * export success is only reported when the output file is actually readable.
 */
export async function validateExportedBlob(blob) {
  const input = new Input({
    source: new BlobSource(blob),
    formats: ALL_FORMATS,
  });

  try {
    const canRead = await input.canRead();
    if (!canRead) {
      throw new Error('Exported container could not be parsed by Mediabunny.');
    }

    const format = await input.getFormat();
    const mimeType = await input.getMimeType().catch(() => format.mimeType || 'unknown');
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error('Exported container has no video track.');
    }

    const audioTrack = await input.getPrimaryAudioTrack();
    const width = await videoTrack.getDisplayWidth();
    const height = await videoTrack.getDisplayHeight();
    const codec = await videoTrack.getCodec();
    const codecString = await videoTrack.getCodecParameterString();
    const videoStats = await videoTrack.computePacketStats().catch(() => null);
    const videoDuration = await input.computeDuration([videoTrack]).catch(() => null);

    let audio = null;
    if (audioTrack) {
      const audioStats = await audioTrack.computePacketStats().catch(() => null);
      const audioDuration = await input.computeDuration([audioTrack]).catch(() => null);
      audio = {
        codec: await audioTrack.getCodec().catch(() => 'unknown'),
        codecString: await audioTrack.getCodecParameterString().catch(() => null),
        packetCount: audioStats?.packetCount ?? null,
        durationSec: audioDuration,
      };
    }

    return {
      container: format.name,
      mimeType,
      fileSize: blob.size,
      video: {
        codec,
        codecString,
        width,
        height,
        packetCount: videoStats?.packetCount ?? null,
        durationSec: videoDuration,
      },
      audio,
    };
  } finally {
    input.dispose();
  }
}
