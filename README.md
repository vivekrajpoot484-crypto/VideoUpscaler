<p align="center">
  <img src="public/brand/og-image.png" alt="VideoUpscaler — Upscale Videos. Enhance Every Detail." width="100%" />
</p>

<h1 align="center">VideoUpscaler</h1>

<p align="center">
  <strong>Make blurry or low-resolution videos look sharper and bigger — right in your web browser, for free, with zero uploads.</strong>
</p>

<p align="center">
  <a href="https://videoupscaler.pages.dev/app"><img src="https://img.shields.io/badge/Try_It_Live-videoupscaler.pages.dev-E53935?style=for-the-badge" alt="Try VideoUpscaler Live" /></a>
  <img src="https://img.shields.io/badge/Privacy-100%25_Local-2e7d32?style=for-the-badge" alt="100% Local Processing" />
  <img src="https://img.shields.io/badge/AI_Models-12_Verified-1565c0?style=for-the-badge" alt="12 Verified AI Models" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-444444?style=for-the-badge" alt="AGPL-3.0 License" /></a>
  <a href="https://ko-fi.com/meuto"><img src="https://img.shields.io/badge/Support-Ko--fi-FF5E5B?style=for-the-badge&logo=ko-fi&logoColor=white" alt="Support on Ko-fi" /></a>
</p>

<p align="center">
  <a href="#what-is-videoupscaler">What Is It?</a> •
  <a href="#before--after-examples">Before &amp; After</a> •
  <a href="#how-to-use-it">How to Use It</a> •
  <a href="#which-model-should-i-pick">Pick a Model</a> •
  <a href="#2-vs-4-explained-simply">2× vs 4×</a> •
  <a href="#faq">FAQ</a> •
  <a href="#for-developers-run-it-yourself">Developers</a>
</p>

---

## What Is VideoUpscaler?

Have an old clip, a soft anime episode, or a low-resolution video that looks fuzzy on a modern screen? **VideoUpscaler** uses AI to intelligently sharpen edges, clean up fuzziness, and enlarge your video by **2×** or **4×**.

Unlike most online video enhancers:

- **Nothing is uploaded.** Your video never leaves your computer.
- **No account needed.** Just open the website and start.
- **No heavy install.** Everything runs directly in your desktop browser using your graphics card (**WebGPU**).
- **Free & open source.** Built under the AGPL-3.0 license.

> **Simple mental model:** Instead of sending your video to someone else's server and waiting in line, your own browser downloads a tiny AI helper file (~1–3 MB), runs it directly on your computer's graphics card, and hands you back the sharper video.

---

## Before & After Examples

These are **real frames** produced directly by VideoUpscaler in the browser (not mockups):

### Live-Action Cityscape (4× Upscaling)

<table width="100%">
  <tr>
    <th width="50%">Before · 320×180 (Small &amp; Blurry)</th>
    <th width="50%">After · 1280×720 (4× with 4x-Nomos8k SPAN Medium)</th>
  </tr>
  <tr>
    <td><img src="public/images/compare-live-before.webp" alt="Tokyo Tower night cityscape before AI upscaling (320x180)" width="100%" /></td>
    <td><img src="public/images/compare-live-after.webp" alt="Tokyo Tower night cityscape after 4x AI upscaling (1280x720)" width="100%" /></td>
  </tr>
</table>

<sub>Source: <em>"Tokyo Tower, Minato City"</em> by David Kernan (CC BY 4.0, Wikimedia Commons). Downscaled input vs. actual 4× WebGPU output.</sub>

### Animation (2× Upscaling)

<table width="100%">
  <tr>
    <th width="50%">Before · 640×360 (Softer Edges)</th>
    <th width="50%">After · 1280×720 (2× with ModernSpanimationV2)</th>
  </tr>
  <tr>
    <td><img src="public/images/compare-anime-before.webp" alt="Big Buck Bunny animation frame before AI upscaling (640x360)" width="100%" /></td>
    <td><img src="public/images/compare-anime-after.webp" alt="Big Buck Bunny animation frame after 2x AI upscaling (1280x720)" width="100%" /></td>
  </tr>
</table>

<sub>Source: <em>"Big Buck Bunny"</em> © Blender Foundation, www.bigbuckbunny.org (CC BY 3.0, Wikimedia Commons). Downscaled input vs. actual 2× WebGPU output.</sub>

---

## A Look Inside the App

<table width="100%">
  <tr>
    <th width="50%">Studio Workspace</th>
    <th width="50%">Built-In Model Browser</th>
  </tr>
  <tr>
    <td><img src="public/images/app-workspace.webp" alt="VideoUpscaler Studio workspace with preview player, model card, and output settings" width="100%" /></td>
    <td><img src="public/images/app-model-browser.webp" alt="VideoUpscaler Model Browser showing category filters and verified FP16 models" width="100%" /></td>
  </tr>
  <tr>
    <td>Drop in your video, check its resolution and audio track, preview results live, and choose your export format in one screen.</td>
    <td>Browse all 12 verified AI models by category. Each model downloads once, gets safety-checked (SHA-256), and is saved locally in your browser.</td>
  </tr>
</table>

---

## How It Works (The Big Picture)

```mermaid
flowchart LR
    A["1. Drop in Your Video (MP4 / WebM)"] --> B["2. Pick an AI Model (2x or 4x)"]
    B --> C["3. Your GPU Sharpens Every Frame (WebGPU)"]
    C --> D["4. Export as MP4 or WebM"]
    D --> E["5. Save Directly to Your Device"]
```

Your video file **never goes over the internet** — the only thing downloaded is the small AI model you pick (and it's saved in your browser so you only download it once).

---

## How to Use It

1. **Open the app:** Go to **[videoupscaler.pages.dev/app](https://videoupscaler.pages.dev/app)** in a recent desktop Chrome or Edge browser.
2. **Load an AI model:** The default model (**ModernSpanimationV2**, 2×) is ready right away — just click **Load Model**. Want a different look? Click **Browse Models** to download one for realistic footage, anime, or old compressed clips.
3. **Add your video:** Drag and drop an **MP4** or **WebM** file into the workspace. You'll immediately see its resolution, frame rate, duration, codec, and whether its audio can be copied.
4. **Pick your output settings:** Choose a format (**MP4 H.264**, **WebM VP9**, or **WebM VP8**) and quality (**Compact**, **Balanced**, or **High**).
5. **Upscale & download:** Click **Start Upscaling**, watch live progress, then click **Export Video** and **Download Video** to save the finished file.

---

## Which Model Should I Pick?

Not sure which of the 12 models to choose? Just match the model to what your video looks like:

| If your video is... | Recommended Model | Scale | Why? |
| --- | --- | :---: | --- |
| **Modern cartoon / 3D / anime (quick start)** | **ModernSpanimationV2** *(built-in)* | 2× | Ready immediately, fast, clean results |
| **Clean real-life video (sharp source)** | **4x-SPANkendata** or **4x-Nomos8k SPAN (Weak)** | 4× | Boosts resolution without inventing weird textures |
| **Normal real-life video (a bit soft)** | **4x-Nomos8k SPAN (Medium)** | 4× | Best all-around balance for everyday footage |
| **Very blurry / blocky real-life clip** | **4x-Nomos8k SPAN (Strong)** | 4× | Built to rescue heavy compression and noise |
| **HD live-action film / TV (natural look)** | **2x-OpenProteus Compact** | 2× | Faithful sharpening without looking "over-processed" |
| **Soft 1080p anime** | **2x-AnimeJaNai V2 Compact** or **HD V3 Sharp1** | 2× | V2 keeps it soft & natural; V3 makes lines extra crisp |
| **Old SD / DVD anime** | **2x-AniSD** (High / AC / DC) | 2× | Pick High for clean DVDs, AC for medium, DC for rough/noisy |
| **Low-res anime needing multi-frame 4×** | **AnimeSR v2 (Recurrent VSR)** | 4× | Uses neighboring frames together *(uses CPU Tiled mode)* |

<details>
<summary><strong>See all 12 verified models (sizes, authors &amp; licenses)</strong></summary>

<br />

| Model | Scale | Architecture | Best For | Size (FP16) | License | Author |
| --- | :---: | --- | --- | :---: | --- | --- |
| **ModernSpanimationV2** | 2× | SPAN | Animation & anime *(bundled)* | 820.8 KiB | MIT | TNTwise |
| **4x-SPANkendata** | 4× | SPAN | Clean realistic sources | 856.4 KiB | CC-BY-SA-4.0 | crustaceous-d |
| **4x-Nomos8k SPAN (Weak)** | 4× | SPAN | High-quality live-action | 860.2 KiB | CC-BY-4.0 | Philip Hofmann (Phhofm) |
| **4x-Nomos8k SPAN (Medium)** | 4× | SPAN | Medium-quality live-action | 860.2 KiB | CC-BY-4.0 | Philip Hofmann (Phhofm) |
| **4x-Nomos8k SPAN (Strong)** | 4× | SPAN | Heavy compression / noise | 860.2 KiB | CC-BY-4.0 | Philip Hofmann (Phhofm) |
| **2x-OpenProteus Compact** | 2× | Compact | Natural HD/FHD live-action | 1.16 MiB | CC-BY-NC-4.0 | Sirosky |
| **2x-AnimeJaNai V2 Compact** | 2× | Compact | Soft 1080p anime | 1.16 MiB | CC-BY-NC-SA-4.0 | the-database |
| **2x-AnimeJaNai HD V3 Sharp1** | 2× | Compact | Crisp line art (HD anime) | 1.16 MiB | CC-BY-NC-SA-4.0 | the-database |
| **2x-AniSD (High Quality)** | 2× | SPAN | Clean SD / DVD anime | 825.7 KiB | CC-BY-NC-4.0 | Sirosky |
| **2x-AniSD AC (Medium Quality)** | 2× | SPAN | Compressed SD anime | 825.7 KiB | CC-BY-NC-4.0 | Sirosky |
| **2x-AniSD DC (Low Quality)** | 2× | SPAN | Heavily degraded DVD anime | 825.7 KiB | CC-BY-NC-4.0 | Sirosky |
| **AnimeSR v2 (Recurrent VSR)** | 4× | AnimeSR | Multi-frame 4× anime | 2.88 MiB | Apache-2.0 | Tencent ARC Lab |

Full details and attribution rules are in [`docs/MODEL_LICENSES.md`](./docs/MODEL_LICENSES.md).

</details>

> **Tip:** Models marked `NC` (`CC-BY-NC-*`) are for **non-commercial use only**. If you plan to host your own commercial version, remove those entries from the registry first.

---

## 2× vs 4× Explained Simply

The number tells you how many times **wider and taller** your video gets — not just total pixels!

- **2×** = 2× wider and 2× taller = **4× more pixels** (faster, lighter on memory)
- **4×** = 4× wider and 4× taller = **16× more pixels** (much sharper for tiny clips, slower to render)

| Starting Video | With 2× | With 4× | Practical Tip |
| --- | --- | --- | --- |
| **320 × 180** (very small) | 640 × 360 | **1280 × 720 (720p)** | Great for **4×** |
| **640 × 360** (360p) | 1280 × 720 (720p) | **2560 × 1440 (1440p)** | Both **2×** and **4×** work nicely |
| **854 × 480** (480p) | 1708 × 960 | **3416 × 1920** | **2×** is quick; **4×** looks great on slower clips |
| **1280 × 720** (720p) | **2560 × 1440 (1440p)** | 5120 × 2880 (5K) | **2×** is the sweet spot |
| **1920 × 1080** (1080p) | **3840 × 2160 (4K)** | 7680 × 4320 (8K) | Stick to **2×** — 8K exceeds many browser encoders |

---

## Export Options Made Simple

When you're ready to save your video, pick a **format** and **quality**:

| Format | Best For |
| --- | --- |
| **MP4 (H.264 / AVC)** *(default)* | Works everywhere — phones, TVs, editors, Discord, social media |
| **WebM (VP9)** | Great quality at smaller file sizes for web sharing |
| **WebM (VP8)** | Fallback option if H.264/VP9 isn't supported on your device |

| Quality Preset | Bitrate | When to Pick It |
| --- | :---: | --- |
| **Compact** | 0.6× | Smaller file size for quick sharing or messaging apps |
| **Balanced** *(default)* | 1.0× | Best mix of sharpness and file size for most videos |
| **High** | 1.8× | Maximum detail when you want to keep/edit the file further |

---

## What You Need

- **A modern desktop browser** with **WebGPU** and **WebCodecs** support — recent **Google Chrome** or **Microsoft Edge** works best.
- **A graphics card (GPU)** with up-to-date drivers. Cards with FP16 (`shader-f16`) support run fastest.
- **Short clips are easiest to start with.** Upscaling runs locally on your GPU, so test a 5–10 second clip first before running a long video.

---

## FAQ

<details>
<summary><strong>Is my video really kept private?</strong></summary>

Yes. Decoding, AI upscaling, previewing, and exporting all run inside your own browser tab. No video frames, filenames, or audio tracks are ever uploaded to a server.
</details>

<details>
<summary><strong>Is it completely free?</strong></summary>

Yes — no account, no watermark, and no subscription. If you enjoy it, you can optionally support development on [Ko-fi](https://ko-fi.com/meuto).
</details>

<details>
<summary><strong>What happens to my audio?</strong></summary>

Before exporting, VideoUpscaler checks if your original audio track can be copied directly into the output container. If it isn't compatible, it warns you clearly instead of silently dropping your audio, and gives you a checkbox to export video-only if you prefer.
</details>

<details>
<summary><strong>Where are downloaded AI models stored?</strong></summary>

Downloaded models are cached locally in your browser's **IndexedDB** so you only download them once. Open **Browse Models** anytime to see how much space they use or click **Clear Cache** to remove them.
</details>

<details>
<summary><strong>Why is processing slow or why did WebGPU fail?</strong></summary>

- Make sure **hardware acceleration** is enabled in your browser settings.
- Update your GPU drivers and try Chrome or Edge.
- Try lowering **Tile Size** (for example, `128` or `192` px) inside **Advanced Settings** if your GPU runs low on memory.
- For 1080p footage, choose a **2×** model instead of **4×**.
</details>

---

## For Developers (Run It Yourself)

Want to run VideoUpscaler locally, tweak the UI, or build your own deployment?

### Prerequisites

- **Node.js** and `npm`
- A desktop browser with **WebGPU** and **WebCodecs**

### Quick Start

```bash
npm install
npm run dev
```

Open **`http://localhost:5173`** (landing site) or **`http://localhost:5173/app`** (VideoUpscaler Studio).

### Useful Commands

| Command | What It Does |
| --- | --- |
| `npm run dev` | Starts the Vite dev server on port `5173` with required COOP/COEP headers |
| `npm run build` | Builds the full site + Studio app into `dist/` (copies baseline model, registry, and ORT runtime) |
| `npm run preview` | Previews the production build locally on port `4173` with COOP/COEP headers |

### Optional Environment Variables

Copy `.env.example` to `.env` if you host the optional ONNX model weights or large ORT WASM file on Cloudflare R2 or another static CDN:

```env
VITE_MODEL_BASE_URL=https://models.yourdomain.com
VITE_ORT_BASE_URL=https://models.yourdomain.com
```

When left blank, the app serves models from `/models/...` and ORT runtime files from `/ort/...`.

### Hosting Headers Requirement

When deploying `dist/` to a static host (Cloudflare Pages reads `public/_headers` automatically), serve these headers so ONNX Runtime Web's threaded WASM works:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

### Advanced Studio Controls

Inside **Advanced Settings** and **Session Options**, you can fine-tune:
- **Pipeline:** `CPU Tiled` (default, works with all 12 models) or `GPU-Buffer Tiled` (single-image models)
- **Tile Size:** `128`, `192`, `256`, `384`, or `512` px
- **Tile Overlap:** `0`, `8`, `16`, `24`, or `32` px with **Linear feather** or **Hard crop** blending
- **Max Queue:** `1`, `2`, `4`, `6`, or `8` decoded frames
- **GPU Options:** Power preference, tensor layout (`NCHW` / `NHWC`), validation (`basic` / `wgpuOnly`), and output location (`cpu` / `gpu-buffer`)

### Project Structure

```text
.
├── index.html                  # Landing page (plus generated pages in about/, features/, models/, how-it-works/, tutorials/, blog/, contact/, donate/)
├── app/index.html              # VideoUpscaler Studio web app
├── package.json                # Dependencies and npm scripts
├── vite.config.js              # Static /models & /ort middleware, COOP/COEP headers, MPA build plugin
├── .env.example                # Optional R2/CDN URL template
├── docs/
│   ├── MODEL_LICENSES.md       # Full license & attribution record for every model
│   └── GOOGLE_SEARCH_CONSOLE.md
├── models/
│   ├── upscale/
│   │   ├── registry.json       # Verified model catalog, hashes, sizes & metadata
│   │   └── 2x_ModernSpanimationV2.onnx
│   └── rife/
│       ├── manifest.json       # Experimental RIFE v4.9 metadata
│       └── rife-v4.9-ensemble.onnx
├── public/
│   ├── _headers                # Cloudflare Pages COOP/COEP/CORP headers
│   ├── brand/                  # Logos, icons & Open Graph banner
│   ├── fonts/                  # Satoshi web fonts
│   └── images/                 # App screenshots & before/after comparisons
├── scripts/                    # Static page generator & site content definitions
├── src/
│   ├── main.js                 # Studio bootstrap & WebGPU/FP16 probe
│   ├── video-ui.js             # Studio workspace, model browser & export UI
│   ├── model-registry.js       # Registry validation & CDN/local URL resolution
│   ├── model-store.js          # On-demand downloads, SHA-256 checks & IndexedDB cache
│   ├── engine.js               # ONNX Runtime Web (WebGPU) session lifecycle
│   ├── tiled-upscaler.js       # CPU-tiled upscaling & blending
│   ├── gpu-tiled-pipeline.js   # GPU-buffer tiled upscaling pipeline
│   ├── animesr-adapter.js      # Multi-frame recurrent adapter for AnimeSR v2
│   ├── video-decoder.js        # Mediabunny / WebCodecs input inspection & decoding
│   ├── video-encoder.js        # Export profiles, capability probing & bitrate estimation
│   ├── export-pipeline.js      # Bounded-queue encode/mux export pipeline
│   ├── frame-queue.js          # Backpressured VideoFrame queue
│   ├── fp16.js                 # Float16 conversion helpers
│   ├── rife-engine.js          # Experimental RIFE v4.9 WebGPU module
│   ├── interpolator.js         # Experimental 2× frame-rate interpolation module
│   └── benchmark.js            # Pipeline benchmarking helpers
├── test/                       # Standalone browser test pages & small sample videos
└── tools/                      # Puppeteer & WebGPU probe helper scripts
```

### Browser Test Pages

While `npm run dev` is running, open any test page in a WebGPU browser:

- `/test/multi-model.html`
- `/test/integration.html`
- `/test/interpolator.html`
- `/test/rife-engine.html`
- `/test/ui-phase4c.html`
- `/test/visual-inspect.html`

> **Note:** The CLI helper scripts in `tools/` (`run-tests.cjs`, `gpu-dump.cjs`, `webgpu-probe.cjs`) use local Windows paths for Chrome and `ffprobe` — update those paths if running on another OS or setup. Also, `models/rife/` contains an experimental RIFE v4.9 ONNX model (`hzwer/Practical-RIFE`, exported by `yuvraj108c/rife-onnx`) used by the standalone test harnesses rather than the main Studio UI.

### Tech Stack

- [ONNX Runtime Web](https://onnxruntime.ai/) (`onnxruntime-web`) — WebGPU AI inference
- [Mediabunny](https://github.com/Vanilagy/mediabunny) (`mediabunny`) — Browser video decoding & MP4/WebM muxing
- [Vite](https://vite.dev/) — Dev server & multi-page production build
- [Puppeteer Core](https://pptr.dev/) (`puppeteer-core`) — Automated browser test tooling

---

## Credits, License & Support

- **Made by:** Silen
- **Based on:** [REAL-Video-Enhancer](https://github.com/TNTwise/REAL-Video-Enhancer) by TNTwise
- **Model Credits & Licenses:** See [`docs/MODEL_LICENSES.md`](./docs/MODEL_LICENSES.md) for every model author, source link, and license
- **App License:** [GNU AGPL-3.0](./LICENSE)
- **Found a bug or have an idea?** [Open an issue on GitHub](https://github.com/vivekrajpoot484-crypto/VideoUpscaler/issues) or email **vivekrajpoot484@gmail.com**
- **Support the project:** [Support on Ko-fi](https://ko-fi.com/meuto)

<p align="center">
  <sub>If VideoUpscaler helped sharpen your videos, consider giving this repo a ⭐ on GitHub!</sub>
</p>
