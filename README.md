# DSP Creative Gate

Deterministic pre-LLM pixel gate, one-click border auto-fixer, and tenant-isolated calibration eval harness for Amazon DSP creative review.

**Live demo: https://roboht.github.io/dsp-creative-gate/**

![DSP Creative Gate Pixel X-Ray inspecting test-dsp-banner-300x250.png with 0/1,096 non-white perimeter pixels highlighted in crimson](docs/screenshot.png)

## Why I built this

While testing Gigi's public [Ad Policy Checker](https://ad-policy-checker.gigico.ai/) on a realistic 300x250 Amazon DSP banner (`test-dsp-banner-300x250.png`, 11 KB PNG), Claude Vision caught all four semantic copy, health-claim, and star-rating violations cleanly. It missed one deterministic rule: the banner has a pure `#FFFFFF` white background with **0 non-white pixels across all 1,096 perimeter pixels**, yet the tool reported *"The creative has a visible border around the light background, satisfying that requirement"* and graded **Background & Border: Pass**.

Vision models downsample and pad images and routinely hallucinate 1px borders against white canvases. At the same time, every deterministic spec failure (dimensions, locale KB caps, alpha transparency, missing 1px borders) waited behind a 33.9-second vision call, and the feedback control (*"What did Amazon actually decide?"*) captured only an unscoped global button click with no customer isolation or regression gate.

This prototype draws a clean boundary between deterministic pixel code and vision LLM reasoning, ships the drop-in pixel gate and one-click border fixer in the browser, and tests scoped customer calibration against a 24-case eval harness. It is an independent prototype and is not affiliated with Gigi Media Corp.

## What the site does

- **Gate & Pixel X-Ray.** Upload any PNG, JPG, GIF, or WebP creative (or inspect nine built-in Amazon DSP fixtures, starting with the exact `test-dsp-banner-300x250.png` reproduction). Runs five deterministic checks on the raw RGBA pixel buffer in milliseconds:
  1. **Perimeter 1px border & white-background scan** across all four outer edges (top, right, bottom, left) with WCAG contrast against `#FFFFFF`.
  2. **Amazon DSP slot dimensions & locale static KB limits** (40 KB for US/CA/UK/DE, 50 KB for FR/IT/ES/JP, including `@2x` retina sizes).
  3. **Opaque canvas / alpha transparency check** (flags `alpha < 250` pixels prohibited on standard display).
  4. **Local WCAG contrast scanner** flagging low-contrast micro-disclaimers (such as the 1.54:1 disclaimer in the test banner).
  5. **Sharpness check** using active-edge Laplacian variance.
  Includes a **Pixel X-Ray** canvas with 1x/2x zoom, toggleable overlays, a **one-click 1px border auto-fixer** with downloadable fixed PNG output, and the structured JSON payload to inject into Claude Vision's prompt.
- **Eval & Calibration.** Runs a 24-case labeled Amazon DSP creative eval suite comparing a Vision-Only baseline against the Deterministic Pre-Gate + Vision Hybrid, plus an interactive **Scoped Feedback Calibration & Regression Gate** simulator demonstrating why unscoped global approvals leak across brands and locales.
- **Live Repro (Gigi).** Side-by-side reproduction of the 2026-12-20 test on `ad-policy-checker.gigico.ai` with the exact uploaded PNG, screenshot of the live result, pixel count proof, and a zero-dependency TypeScript snippet ready for `POST /api/analyze`.
- **Method & Limits.** Policy category routing table (deterministic vs. hybrid vs. LLM), supported Amazon DSP display slot matrix, and explicit scope limits.

## Results (24-case eval suite)

| Pipeline | Accuracy | Reject Recall | False Passes | False Fails | Avg Latency | Vision Calls Saved |
|---|---:|---:|---:|---:|---:|---:|
| Vision-Only Baseline | 50.0% | 40.0% | 9 | 3 | 30.1 s | 0 / 24 |
| Deterministic Pre-Gate + Vision Hybrid | 95.8% | 100.0% | 0 | 1 | 23.0 s | 4 / 24 |
| Hybrid + Brand-Scoped Calibration (FDA 510(k) memory) | 100.0% | 100.0% | 0 | 0 | 23.0 s | 4 / 24 |

Applying the same FDA-cleared medical device approval globally (unscoped) drops suite accuracy from 95.8% to 91.7% and introduces 2 cross-tenant false passes on unrelated supplement brands, so the regression gate blocks the update.

## How it was tested

- **Unit tests (`npm test`).** 18 Vitest tests covering WCAG luminance/contrast math, byte-for-byte decoding of the committed `tests/fixtures/test-dsp-banner-300x250.png` file (confirming 0/1,096 non-white edge pixels and 1,096/1,096 after auto-fix), 3-sided cropped borders, faint `#F4F4F4` borders, dark canvases, locale 40 KB vs. 50 KB caps, `@2x` retina slots, off-spec `302x250` bleed, transparent corners, blurry upscales, the 24-case eval suite, and cross-tenant regression blocking.
- **End-to-end UAT.** Every primary flow was exercised on the live GitHub Pages deployment in a real browser (repro X-Ray, one-click border fix, locale switching, custom PNG upload, eval calibration gate, and evidence loading). Screenshots are saved in [docs/uat](docs/uat).

## Run locally

```bash
npm install
npm test
npm run typecheck
npm run build
npm run dev
```

## Limits

- Semantic policy checks (prohibited health claims, unsubstantiated superlatives, star rating provenance, brand visibility) remain the job of Claude Vision and are not called live from this static browser app.
- Covers static display images; video frame extraction and GIF flash-cadence checks are outside this build.
- Local contrast scanning uses tile heuristics without full OCR.

## License

MIT
