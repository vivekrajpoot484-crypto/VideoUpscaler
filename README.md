# VideoUpscaler

A local, browser-based **2× WebGPU video upscaler** powered by **ONNX Runtime Web**, **WebCodecs**, and **Mediabunny**. Videos are decoded, upscaled, and encoded entirely on-device—nothing is uploaded to a server.

## Features

- **100% Local Processing**: Runs completely in the browser with WebGPU + WebCodecs.
- **Strict WebGPU FP16 Upscaling**: Probes for `shader-f16` support on startup and runs `2x_ModernSpanimationV2.onnx` (2× FLOAT16 SPAN model) on WebGPU.
- **Tiled Inference Pipelines**: Supports **CPU Tiled** (default) and **GPU-Buffer Tiled** pipelines with configurable:
  - Tile size (`128`, `192`, `256`, `384`, `512` px)
  - Tile overlap (`0`, `8`, `16`, `24`, `32` px)
  - Blending method (linear feather or hard crop)
  - Max decode frame queue (`1`, `2`, `4`, `6`, `8`)
- **Session Controls**: Configurable GPU power preference, tensor layout (`NCHW` / `NHWC`), validation mode (`basic` / `wgpuOnly`), and tensor output location (`cpu` / `gpu-buffer`).
- **Workspace & Diagnostics**: Drag-and-drop MP4/WebM upload, Source vs. Upscaled preview toggle, crisp-zoom preview option, live progress/speed stats, cancellation, and a collapsible diagnostic log.
- **Export Pipeline**: Encodes via WebCodecs + Mediabunny with:
  - UI profiles: **MP4 (H.264/AVC)**, **WebM (VP9)**, **WebM (VP8)** (additional codec profiles are defined in `src/video-encoder.js`)
  - Quality presets: **Compact** (`0.6×`), **Balanced** (`1.0×`), **High** (`1.8×` bitrate multiplier)
  - Audio packet-copy compatibility check with an optional video-only export toggle
- **RIFE v4.9 Modules & Test Harnesses**: Includes WebGPU RIFE frame-interpolation modules (`src/rife-engine.js`, `src/interpolator.js`, `src/export-pipeline.js`) and standalone browser test pages under `test/`.

## Requirements

- **Browser**: A desktop browser with **WebGPU** (ideally with `shader-f16` support) and **WebCodecs** (e.g. recent Chrome/Edge).
- **Node.js**: Node.js and `npm` to install dependencies and run the Vite dev server or build.

## Quick Start

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (default `http://localhost:5173`), click **Load Model**, upload an MP4 or WebM video, and click **Start Upscaling**.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite development server on port `5173` with required isolation headers |
| `npm run build` | Build the production bundle into `dist/` (copies `models/` and ORT WASM runtime into `dist/ort/`) |
| `npm run preview` | Preview the production build on port `4173` with required isolation headers |

## Hosting / Deployment Note

`vite.config.js` configures cross-origin isolation headers automatically for `dev` and `preview`. When deploying `dist/` to a static host, serve these headers so ONNX Runtime Web's threaded WASM artifacts work properly:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

## Project Structure

```text
.
├── index.html                  # App markup and layout
├── package.json                # Dependencies and npm scripts
├── vite.config.js              # Static /models & /ort middleware, COOP/COEP headers, bundle copy plugin
├── models/
│   ├── upscale/
│   │   └── 2x_ModernSpanimationV2.onnx
│   └── rife/
│       ├── manifest.json
│       └── rife-v4.9-ensemble.onnx
├── src/
│   ├── main.js                 # App bootstrap, WebGPU probe, header/banner/log wiring
│   ├── styles.css              # UI styles
│   ├── video-ui.js             # Workspace UI, processing orchestration, export controls
│   ├── engine.js               # ONNX Runtime Web (WebGPU) session lifecycle & inference
│   ├── tiled-upscaler.js       # CPU-tiled 2× upscaling and tile blending
│   ├── gpu-tiled-pipeline.js   # GPU-buffer tiled 2× upscaling pipeline
│   ├── video-decoder.js        # Mediabunny / WebCodecs input inspection and frame decoding
│   ├── video-encoder.js        # Export profiles, capability probing, encoding helpers
│   ├── export-pipeline.js      # Bounded-queue encode/mux export pipeline
│   ├── frame-queue.js          # Timestamp-aware backpressured VideoFrame queue
│   ├── fp16.js                 # Float16 conversion helpers
│   ├── rife-engine.js          # RIFE v4.9 WebGPU inference engine
│   ├── interpolator.js         # 2× frame-rate interpolation orchestrator
│   └── benchmark.js            # Pipeline benchmarking helpers
├── test/
│   ├── integration.html        # Export pipeline integration tests
│   ├── interpolator.html       # Interpolator unit tests
│   ├── rife-engine.html        # RIFE engine unit & WebGPU tests
│   ├── ui-phase4c.html         # UI & workflow unit tests
│   ├── visual-inspect.html     # Visual inspection harness
│   └── assets/                 # Small sample videos for automated tests (~1.8 MB)
└── tools/
    ├── run-tests.cjs           # Puppeteer + ffprobe test runner
    ├── gpu-dump.cjs            # Chrome GPU version dump helper
    └── webgpu-probe.cjs        # Headed Chrome WebGPU/FP16 probe helper
```

## Included Models & Attribution

- **`models/upscale/2x_ModernSpanimationV2.onnx`** (~0.8 MB) — 2× FLOAT16 SPAN upscaling model used by the main UI.
- **`models/rife/rife-v4.9-ensemble.onnx`** (~20.5 MB) — RIFE v4.9 ensemble frame-interpolation ONNX model. See [`models/rife/manifest.json`](./models/rife/manifest.json) for SHA-256 verification and source metadata:
  - Algorithm & weights: **MIT** (`hzwer/Practical-RIFE`)
  - ONNX export: `yuvraj108c/rife-onnx`

## Browser Tests & Tools

While `npm run dev` is running, you can open any test page directly in a WebGPU-capable browser:

- `/test/integration.html`
- `/test/interpolator.html`
- `/test/rife-engine.html`
- `/test/ui-phase4c.html`
- `/test/visual-inspect.html`

> **Note:** The helper scripts in `tools/` (`run-tests.cjs`, `gpu-dump.cjs`, `webgpu-probe.cjs`) currently reference local Windows paths for Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`) and `ffprobe` (`E:\ffmpeg\bin\ffprobe.exe`). Update those constants if running on a different machine or OS.

## Tech Stack

- [Vite](https://vite.dev/)
- [ONNX Runtime Web](https://onnxruntime.ai/) (`onnxruntime-web`)
- [Mediabunny](https://github.com/Vanilagy/mediabunny) (`mediabunny`)
- [Puppeteer Core](https://pptr.dev/) (`puppeteer-core`, dev/test tooling)
