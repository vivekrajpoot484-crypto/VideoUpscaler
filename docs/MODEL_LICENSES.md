# VideoUpscaler Model Licenses

This document lists every AI upscaling model included in VideoUpscaler, its
original author, license terms, and redistribution status.

## Models Legally Distributable via R2

The following models are packaged as ONNX weights and may be publicly hosted
on Cloudflare R2, subject to the license terms below. All require attribution
to the original author.

### 1. 2x-ModernSpanimationV2 (Baseline)
- **ID:** `2x-modernspanimation-v2`
- **Author:** TNTwise
- **Architecture:** SPAN
- **Scale:** 2x
- **License:** MIT
- **Source:** https://github.com/TNTwise/real-video-enhancer-models
- **Redistribution:** Permitted (MIT license)
- **Bundled:** Yes (ships with the application bundle)
- **Attribution:** Model & weights by TNTwise (REAL-Video-Enhancer).

### 2. 4x-SPANkendata
- **ID:** `4x-spankendata`
- **Author:** crustaceous-d
- **Architecture:** SPAN
- **Scale:** 4x
- **Category:** General / Realistic
- **License:** CC-BY-SA-4.0
- **Source:** https://github.com/terrainer/AI-Upscaling-Models/tree/main/4xSPANkendata
- **Redistribution:** Permitted with attribution + ShareAlike
- **Attribution:** 4x-SPANkendata by crustaceous-d (CC-BY-SA-4.0). Official FP32 ONNX converted to FP16.
- **Notes:** ShareAlike means adaptations must be shared under the same license.

### 3. 4x-Nomos8k SPAN (Weak)
- **ID:** `4x-nomos8k-span-otf-weak`
- **Author:** Philip Hofmann (Phhofm)
- **Architecture:** SPAN
- **Scale:** 4x
- **Category:** General / Realistic
- **License:** CC-BY-4.0
- **Source:** https://github.com/Phhofm/models (distributed via TNTwise/real-video-enhancer-models)
- **Redistribution:** Permitted with attribution
- **Attribution:** 4xNomos8k_span_otf_weak by Philip Hofmann / Phhofm (CC-BY-4.0).

### 4. 4x-Nomos8k SPAN (Medium)
- **ID:** `4x-nomos8k-span-otf-medium`
- **Author:** Philip Hofmann (Phhofm)
- **Architecture:** SPAN
- **Scale:** 4x
- **Category:** General / Realistic
- **License:** CC-BY-4.0
- **Source:** https://github.com/Phhofm/models (distributed via TNTwise/real-video-enhancer-models)
- **Redistribution:** Permitted with attribution
- **Attribution:** 4xNomos8k_span_otf_medium by Philip Hofmann / Phhofm (CC-BY-4.0).

### 5. 4x-Nomos8k SPAN (Strong)
- **ID:** `4x-nomos8k-span-otf-strong`
- **Author:** Philip Hofmann (Phhofm)
- **Architecture:** SPAN
- **Scale:** 4x
- **Category:** Detail Recovery
- **License:** CC-BY-4.0
- **Source:** https://github.com/Phhofm/models (distributed via TNTwise/real-video-enhancer-models)
- **Redistribution:** Permitted with attribution
- **Attribution:** 4xNomos8k_span_otf_strong by Philip Hofmann / Phhofm (CC-BY-4.0).

### 6. 2x-OpenProteus Compact
- **ID:** `2x-openproteus-compact`
- **Author:** Sirosky
- **Architecture:** Compact (SRVGGNet)
- **Scale:** 2x
- **Category:** General / Realistic
- **License:** CC-BY-NC-4.0
- **Source:** https://github.com/Sirosky/Upscale-Hub/releases/tag/OpenProteus
- **Redistribution:** Permitted with attribution, Non-Commercial only
- **Attribution:** 2x_OpenProteus_Compact_i2_70K by Sirosky (CC-BY-NC-4.0, non-commercial use only).
- **Notes:** Non-Commercial (NC) means this model must not be used in commercial services.

### 7. 2x-AnimeJaNai V2 Compact
- **ID:** `2x-animejanai-v2-compact`
- **Author:** the-database
- **Architecture:** Compact (SRVGGNet)
- **Scale:** 2x
- **Category:** Anime
- **License:** CC-BY-NC-SA-4.0
- **Source:** https://github.com/the-database/mpv-upscale-2x_animejanai
- **Redistribution:** Permitted with attribution, Non-Commercial + ShareAlike
- **Attribution:** 2x_AnimeJaNai_V2_Compact_36k by the-database (CC-BY-NC-SA-4.0).
- **Notes:** NC + SA means non-commercial use only, and adaptations must share the same license.

### 8. 2x-AnimeJaNai HD V3 Sharp1
- **ID:** `2x-animejanai-hd-v3-sharp1-compact`
- **Author:** the-database
- **Architecture:** Compact (SRVGGNet)
- **Scale:** 2x
- **Category:** Anime
- **License:** CC-BY-NC-SA-4.0
- **Source:** https://github.com/the-database/mpv-upscale-2x_animejanai
- **Redistribution:** Permitted with attribution, Non-Commercial + ShareAlike
- **Attribution:** 2x_AnimeJaNai_HD_V3_Sharp1_Compact_430k by the-database (CC-BY-NC-SA-4.0).
- **Notes:** NC + SA means non-commercial use only, and adaptations must share the same license.

### 9. 2x-AniSD (High Quality / G6i1)
- **ID:** `2x-anisd-g6i1-span`
- **Author:** Sirosky
- **Architecture:** SPAN
- **Scale:** 2x
- **Category:** Anime
- **License:** CC-BY-NC-4.0
- **Source:** https://github.com/Sirosky/Upscale-Hub/releases/tag/AniSD
- **Redistribution:** Permitted with attribution, Non-Commercial only
- **Attribution:** 2x_AniSD_G6i1_SPAN_215K by Sirosky (CC-BY-NC-4.0, non-commercial use only).

### 10. 2x-AniSD AC (Medium Quality / G6i2b)
- **ID:** `2x-anisd-ac-g6i2b-span`
- **Author:** Sirosky
- **Architecture:** SPAN
- **Scale:** 2x
- **Category:** Detail Recovery
- **License:** CC-BY-NC-4.0
- **Source:** https://github.com/Sirosky/Upscale-Hub/releases/tag/AniSD
- **Redistribution:** Permitted with attribution, Non-Commercial only
- **Attribution:** 2x_AniSD_AC_G6i2b_SPAN_190K by Sirosky (CC-BY-NC-4.0, non-commercial use only).

### 11. 2x-AniSD DC (Low Quality)
- **ID:** `2x-anisd-dc-span`
- **Author:** Sirosky
- **Architecture:** SPAN
- **Scale:** 2x
- **Category:** Detail Recovery
- **License:** CC-BY-NC-4.0
- **Source:** https://github.com/Sirosky/Upscale-Hub/releases/tag/AniSD
- **Redistribution:** Permitted with attribution, Non-Commercial only
- **Attribution:** 2x_AniSD_DC_SPAN_92500 by Sirosky (CC-BY-NC-4.0, non-commercial use only).

### 12. AnimeSR v2 (Recurrent VSR)
- **ID:** `4x-animesr-v2`
- **Author:** Tencent ARC Lab
- **Architecture:** AnimeSR (MSRSW)
- **Scale:** 4x
- **Category:** Anime
- **License:** Apache-2.0
- **Source:** https://github.com/TencentARC/AnimeSR (weights via TNTwise/real-video-enhancer-models)
- **Redistribution:** Permitted (Apache-2.0 license)
- **Attribution:** AnimeSR v2 by Tencent ARC Lab (Apache-2.0), weights via TNTwise/real-video-enhancer-models.
- **Notes:** Recurrent multi-frame Video Super-Resolution. Not compatible with GPU-Buffer Tiled pipeline.

---

## Models NOT Distributable (Unsupported)

The following models appear in the registry but are NOT uploaded to R2 and
NOT selectable in the browser application:

### 13. 2x-ModernSpanimationV3
- **ID:** `2x-modernspanimation-v3`
- **Author:** TNTwise
- **Format:** PyTorch (.pth)
- **License:** MIT
- **Reason:** SPANPlus architecture uses DySample (grid_sample / dynamic offsets)
  which requires custom WebGPU GridSample validation before enabling.
- **Status:** Unsupported — not ported to ONNX/WebGPU.

### 14. Real-ESRGAN x4plus
- **ID:** `4x-realesrgan-x4plus`
- **Author:** Xintao Wang (xinntao)
- **Format:** NCNN (.param/.bin archive only)
- **License:** BSD-3-Clause
- **Reason:** REAL-Video-Enhancer distributes only NCNN Vulkan package;
  no official PyTorch/ONNX weights available for clean conversion.
- **Status:** Unsupported — NCNN-only, cannot run in browser.

### 15. Real-ESRGAN AnimeVideo v3
- **ID:** `2x-realesr-animevideov3`
- **Author:** Xintao Wang (xinntao)
- **Format:** NCNN (.param/.bin archive only)
- **License:** BSD-3-Clause
- **Reason:** NCNN-only distribution; requires official PyTorch weights to
  export clean ONNX.
- **Status:** Unsupported — NCNN-only, cannot run in browser.

---

## License Compliance Summary

| Model | License | Commercial Use | Attribution Required | ShareAlike |
|-------|---------|:-:|:-:|:-:|
| ModernSpanimationV2 | MIT | Yes | Yes | No |
| SPANkendata | CC-BY-SA-4.0 | Yes | Yes | Yes |
| Nomos8k (all 3) | CC-BY-4.0 | Yes | Yes | No |
| OpenProteus | CC-BY-NC-4.0 | No | Yes | No |
| AnimeJaNai V2 | CC-BY-NC-SA-4.0 | No | Yes | Yes |
| AnimeJaNai V3 Sharp | CC-BY-NC-SA-4.0 | No | Yes | Yes |
| AniSD (all 3) | CC-BY-NC-4.0 | No | Yes | No |
| AnimeSR v2 | Apache-2.0 | Yes | Yes | No |

**Non-Commercial (NC) models:** OpenProteus, AnimeJaNai V2/V3, AniSD (all 3).
These models are hosted on R2 and selectable in the UI, but this deployment
is intended for non-commercial use. If you deploy VideoUpscaler commercially,
remove NC-licensed models from the registry.

**ShareAlike (SA) models:** SPANkendata, AnimeJaNai V2/V3.
Adaptations of these models must be distributed under the same license.

All models retain their original author attribution in the model registry
and UI model cards.
