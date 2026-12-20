import {
  AMAZON_DSP_SLOTS,
  LOCALE_SPECS,
  type AdSlotSpec,
  type LocaleCode,
} from "./specs";

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  fileBytes: number;
  format: string;
  fileName: string;
}

export type CheckStatus = "pass" | "warn" | "fail";

export interface EdgeBorderMetrics {
  edge: "top" | "bottom" | "left" | "right";
  totalPixels: number;
  contrastingPixels: number;
  coverageRatio: number;
  meanLuminance: number;
  minContrastVsWhite: number;
  maxContrastVsWhite: number;
  failingCoords: Array<[number, number]>;
}

export interface BackgroundBorderResult {
  status: CheckStatus;
  requiresBorder: boolean;
  insetBackgroundLuminance: number;
  insetWhiteFraction: number;
  totalPerimeterPixels: number;
  contrastingPerimeterPixels: number;
  nonWhitePerimeterPixels: number;
  overallCoverageRatio: number;
  edges: EdgeBorderMetrics[];
  missingEdges: Array<"top" | "bottom" | "left" | "right">;
  weakContrastEdges: Array<"top" | "bottom" | "left" | "right">;
  summary: string;
  fixSuggestion: string | null;
}

export interface DimensionsWeightResult {
  status: CheckStatus;
  width: number;
  height: number;
  fileBytes: number;
  fileKb: number;
  maxStaticKb: number;
  locale: LocaleCode;
  matchedSlot: AdSlotSpec | null;
  nearestSlot: { slot: AdSlotSpec; dx: number; dy: number } | null;
  formatAllowed: boolean;
  summary: string;
  fixSuggestion: string | null;
}

export interface TransparencyResult {
  status: CheckStatus;
  totalPixels: number;
  transparentPixels: number;
  transparentFraction: number;
  sampleCoords: Array<[number, number]>;
  summary: string;
  fixSuggestion: string | null;
}

export interface LowContrastRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  contrastRatio: number;
  fgHex: string;
  bgHex: string;
}

export interface LocalContrastResult {
  status: CheckStatus;
  lowContrastRegions: LowContrastRegion[];
  worstContrastRatio: number | null;
  summary: string;
  fixSuggestion: string | null;
}

export interface SharpnessResult {
  status: CheckStatus;
  laplacianVariance: number;
  edgeDensity: number;
  summary: string;
  fixSuggestion: string | null;
}

export interface DeterministicGateReport {
  fileName: string;
  elapsedMs: number;
  overallStatus: CheckStatus;
  shouldSkipVisionLlm: boolean;
  estimatedLatencySavedSec: number;
  border: BackgroundBorderResult;
  dimensions: DimensionsWeightResult;
  transparency: TransparencyResult;
  contrast: LocalContrastResult;
  sharpness: SharpnessResult;
  hardFailures: string[];
  warnings: string[];
  llmContextPayload: Record<string, unknown>;
}

/** WCAG 2.1 relative luminance for sRGB channels in [0, 255]. */
export function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2.1 contrast ratio between two relative luminances (>= 1.0). */
export function contrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function getPixel(img: RgbaImage, x: number, y: number): [number, number, number, number] {
  const idx = (y * img.width + x) * 4;
  return [
    img.data[idx] ?? 255,
    img.data[idx + 1] ?? 255,
    img.data[idx + 2] ?? 255,
    img.data[idx + 3] ?? 255,
  ];
}

/** Composite a pixel over pure white (#FFFFFF) so transparent pixels evaluate as they appear on Amazon's white page. */
function compositeOnWhite(r: number, g: number, b: number, a: number): [number, number, number] {
  if (a >= 255) return [r, g, b];
  const alpha = a / 255;
  return [
    Math.round(r * alpha + 255 * (1 - alpha)),
    Math.round(g * alpha + 255 * (1 - alpha)),
    Math.round(b * alpha + 255 * (1 - alpha)),
  ];
}

/**
 * Deterministic check for Amazon Ads' white/light background 1px contrasting border rule.
 *
 * 1. Inspects an inset band (2px to 6px from the outer edge) to decide whether the ad's
 *    canvas background is white/light (luminance >= 0.85 on >= 55% of inset pixels).
 * 2. If white/light, scans EVERY single pixel on all 4 outer 1px edges (top, bottom, left, right).
 *    A pixel counts as a contrasting border pixel if its WCAG contrast against #FFFFFF is >= 1.40
 *    (roughly #CCCCCC or darker).
 * 3. Requires >= 92% coverage on EVERY side so a 3-sided or cropped border is caught explicitly.
 */
export function checkBackgroundAndBorder(img: RgbaImage): BackgroundBorderResult {
  const { width, height } = img;
  const insetStart = Math.min(2, Math.floor(Math.min(width, height) / 4));
  const insetEnd = Math.min(6, Math.floor(Math.min(width, height) / 3));

  let insetLumSum = 0;
  let insetLightCount = 0;
  let insetTotal = 0;

  for (let d = insetStart; d <= insetEnd; d++) {
    // Top & bottom inset rows
    for (let x = d; x < width - d; x++) {
      for (const y of [d, height - 1 - d]) {
        const [r, g, b, a] = getPixel(img, x, y);
        const [cr, cg, cb] = compositeOnWhite(r, g, b, a);
        const lum = relativeLuminance(cr, cg, cb);
        insetLumSum += lum;
        if (lum >= 0.85) insetLightCount++;
        insetTotal++;
      }
    }
    // Left & right inset columns
    for (let y = d + 1; y < height - 1 - d; y++) {
      for (const x of [d, width - 1 - d]) {
        const [r, g, b, a] = getPixel(img, x, y);
        const [cr, cg, cb] = compositeOnWhite(r, g, b, a);
        const lum = relativeLuminance(cr, cg, cb);
        insetLumSum += lum;
        if (lum >= 0.85) insetLightCount++;
        insetTotal++;
      }
    }
  }

  const insetBackgroundLuminance = insetTotal > 0 ? insetLumSum / insetTotal : 1;
  const insetWhiteFraction = insetTotal > 0 ? insetLightCount / insetTotal : 1;
  const requiresBorder = insetWhiteFraction >= 0.50 || insetBackgroundLuminance >= 0.85;

  // Contrast threshold: #D4D4D4 vs #FFFFFF is ~1.48; #CCCCCC vs #FFFFFF is 1.61.
  // Anything below 1.35 (e.g. #EAEAEA or #F4F4F4) blends into Amazon's white page.
  const CONTRAST_THRESHOLD = 1.35;
  const MIN_EDGE_COVERAGE = 0.92;

  const inspectEdge = (
    edge: "top" | "bottom" | "left" | "right",
    coords: Array<[number, number]>,
  ): { metrics: EdgeBorderMetrics; nonWhite: number } => {
    let contrasting = 0;
    let nonWhite = 0;
    let lumSum = 0;
    let minContrast = Number.POSITIVE_INFINITY;
    let maxContrast = 0;
    const failingCoords: Array<[number, number]> = [];

    for (const [x, y] of coords) {
      const [r, g, b, a] = getPixel(img, x, y);
      const [cr, cg, cb] = compositeOnWhite(r, g, b, a);
      const lum = relativeLuminance(cr, cg, cb);
      const cRatio = contrastRatio(1.0, lum);
      lumSum += lum;
      if (cRatio < minContrast) minContrast = cRatio;
      if (cRatio > maxContrast) maxContrast = cRatio;
      if (cr < 252 || cg < 252 || cb < 252) {
        nonWhite++;
      }
      if (cRatio >= CONTRAST_THRESHOLD) {
        contrasting++;
      } else {
        failingCoords.push([x, y]);
      }
    }

    const total = coords.length;
    return {
      nonWhite,
      metrics: {
        edge,
        totalPixels: total,
        contrastingPixels: contrasting,
        coverageRatio: total > 0 ? contrasting / total : 0,
        meanLuminance: total > 0 ? lumSum / total : 1,
        minContrastVsWhite: Number.isFinite(minContrast) ? minContrast : 1,
        maxContrastVsWhite: maxContrast,
        failingCoords,
      },
    };
  };

  const topCoords: Array<[number, number]> = [];
  const bottomCoords: Array<[number, number]> = [];
  for (let x = 0; x < width; x++) {
    topCoords.push([x, 0]);
    bottomCoords.push([x, height - 1]);
  }
  const leftCoords: Array<[number, number]> = [];
  const rightCoords: Array<[number, number]> = [];
  for (let y = 1; y < height - 1; y++) {
    leftCoords.push([0, y]);
    rightCoords.push([width - 1, y]);
  }

  const topRes = inspectEdge("top", topCoords);
  const bottomRes = inspectEdge("bottom", bottomCoords);
  const leftRes = inspectEdge("left", leftCoords);
  const rightRes = inspectEdge("right", rightCoords);

  const edges = [topRes.metrics, rightRes.metrics, bottomRes.metrics, leftRes.metrics];
  const totalPerimeterPixels = edges.reduce((s, e) => s + e.totalPixels, 0);
  const contrastingPerimeterPixels = edges.reduce((s, e) => s + e.contrastingPixels, 0);
  const nonWhitePerimeterPixels =
    topRes.nonWhite + rightRes.nonWhite + bottomRes.nonWhite + leftRes.nonWhite;
  const overallCoverageRatio =
    totalPerimeterPixels > 0 ? contrastingPerimeterPixels / totalPerimeterPixels : 0;

  const missingEdges: Array<"top" | "bottom" | "left" | "right"> = [];
  const weakContrastEdges: Array<"top" | "bottom" | "left" | "right"> = [];

  for (const e of edges) {
    if (e.coverageRatio < MIN_EDGE_COVERAGE) {
      missingEdges.push(e.edge);
      if (e.maxContrastVsWhite > 1.03 && e.maxContrastVsWhite < CONTRAST_THRESHOLD) {
        weakContrastEdges.push(e.edge);
      }
    }
  }

  if (!requiresBorder) {
    return {
      status: "pass",
      requiresBorder: false,
      insetBackgroundLuminance,
      insetWhiteFraction,
      totalPerimeterPixels,
      contrastingPerimeterPixels,
      nonWhitePerimeterPixels,
      overallCoverageRatio,
      edges,
      missingEdges: [],
      weakContrastEdges: [],
      summary: `Dark/colored background detected (${Math.round(insetWhiteFraction * 100)}% light inset pixels; mean luminance ${insetBackgroundLuminance.toFixed(2)}). No 1px border required.`,
      fixSuggestion: null,
    };
  }

  if (missingEdges.length === 0) {
    return {
      status: "pass",
      requiresBorder: true,
      insetBackgroundLuminance,
      insetWhiteFraction,
      totalPerimeterPixels,
      contrastingPerimeterPixels,
      nonWhitePerimeterPixels,
      overallCoverageRatio,
      edges,
      missingEdges: [],
      weakContrastEdges: [],
      summary: `Light background detected, and all 4 outer 1px edges carry a contrasting border (${contrastingPerimeterPixels}/${totalPerimeterPixels} perimeter pixels, ${(overallCoverageRatio * 100).toFixed(1)}% coverage).`,
      fixSuggestion: null,
    };
  }

  const isWeakBorder = weakContrastEdges.length > 0 && nonWhitePerimeterPixels > totalPerimeterPixels * 0.5;
  const summary = isWeakBorder
    ? `White/light background has a faint border that fails contrast (${nonWhitePerimeterPixels}/${totalPerimeterPixels} non-white pixels, but only ${contrastingPerimeterPixels}/${totalPerimeterPixels} reach >=1.35:1 contrast vs #FFFFFF). Missing/weak edges: ${missingEdges.join(", ")}.`
    : `White/light background is missing a compliant 1px border: ${contrastingPerimeterPixels}/${totalPerimeterPixels} contrasting perimeter pixels (${nonWhitePerimeterPixels} non-white). Failing edges: ${missingEdges.join(", ")}.`;

  return {
    status: "fail",
    requiresBorder: true,
    insetBackgroundLuminance,
    insetWhiteFraction,
    totalPerimeterPixels,
    contrastingPerimeterPixels,
    nonWhitePerimeterPixels,
    overallCoverageRatio,
    edges,
    missingEdges,
    weakContrastEdges,
    summary,
    fixSuggestion: "Add a continuous 1px non-white border (for example #999999 or #CCCCCC, contrast >= 1.6:1 against #FFFFFF) around all 4 outer edges.",
  };
}

/** Draws a compliant 1px border around all 4 outer edges on a cloned RGBA image buffer. */
export function applyCompliantBorder(
  img: RgbaImage,
  rgb: [number, number, number] = [153, 153, 153],
): RgbaImage {
  const out = new Uint8ClampedArray(img.data);
  const { width, height } = img;
  const [br, bg, bb] = rgb;

  const paint = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    out[idx] = br;
    out[idx + 1] = bg;
    out[idx + 2] = bb;
    out[idx + 3] = 255;
  };

  for (let x = 0; x < width; x++) {
    paint(x, 0);
    paint(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    paint(0, y);
    paint(width - 1, y);
  }

  return {
    ...img,
    data: out,
  };
}

export function checkDimensionsAndWeight(
  img: RgbaImage,
  locale: LocaleCode = "US_CA_UK_DE",
): DimensionsWeightResult {
  const spec = LOCALE_SPECS[locale];
  const fileKb = Math.round((img.fileBytes / 1024) * 10) / 10;
  const matchedSlot =
    AMAZON_DSP_SLOTS.find((s) => s.width === img.width && s.height === img.height) ?? null;

  let nearestSlot: { slot: AdSlotSpec; dx: number; dy: number } | null = null;
  if (!matchedSlot) {
    let bestDist = Number.POSITIVE_INFINITY;
    for (const s of AMAZON_DSP_SLOTS) {
      const dist = Math.abs(img.width - s.width) + Math.abs(img.height - s.height);
      if (dist < bestDist) {
        bestDist = dist;
        nearestSlot = { slot: s, dx: img.width - s.width, dy: img.height - s.height };
      }
    }
  }

  const ext = img.format.toLowerCase().replace(/^\./, "");
  const formatAllowed = ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "gif";
  const weightOk = fileKb <= spec.maxStaticKb;

  if (matchedSlot && weightOk && formatAllowed) {
    return {
      status: "pass",
      width: img.width,
      height: img.height,
      fileBytes: img.fileBytes,
      fileKb,
      maxStaticKb: spec.maxStaticKb,
      locale,
      matchedSlot,
      nearestSlot: null,
      formatAllowed,
      summary: `${img.width}x${img.height} matches Amazon DSP ${matchedSlot.name} (${matchedSlot.placement}). File size is ${fileKb} KB, within the ${spec.maxStaticKb} KB ${spec.label} static limit.`,
      fixSuggestion: null,
    };
  }

  const issues: string[] = [];
  const fixes: string[] = [];
  if (!matchedSlot) {
    const nearText = nearestSlot
      ? ` (nearest accepted slot is ${nearestSlot.slot.name} ${nearestSlot.slot.width}x${nearestSlot.slot.height}, off by ${nearestSlot.dx >= 0 ? `+${nearestSlot.dx}` : nearestSlot.dx}px x ${nearestSlot.dy >= 0 ? `+${nearestSlot.dy}` : nearestSlot.dy}px)`
      : "";
    issues.push(`Dimensions ${img.width}x${img.height} are not an accepted Amazon DSP display size${nearText}`);
    if (nearestSlot) {
      fixes.push(`Resize canvas to exact ${nearestSlot.slot.width}x${nearestSlot.slot.height} pixels.`);
    }
  }
  if (!weightOk) {
    issues.push(`File size ${fileKb} KB exceeds the ${spec.maxStaticKb} KB ${spec.label} static image limit`);
    fixes.push(`Re-export as optimized PNG-8 or JPG under ${spec.maxStaticKb} KB.`);
  }
  if (!formatAllowed) {
    issues.push(`Format '${img.format}' is outside standard static display formats (JPG, PNG, GIF)`);
    fixes.push("Export as JPG, PNG, or GIF for standard Amazon DSP display upload.");
  }

  return {
    status: "fail",
    width: img.width,
    height: img.height,
    fileBytes: img.fileBytes,
    fileKb,
    maxStaticKb: spec.maxStaticKb,
    locale,
    matchedSlot,
    nearestSlot,
    formatAllowed,
    summary: `${issues.join(". ")}.`,
    fixSuggestion: fixes.join(" "),
  };
}

export function checkTransparency(img: RgbaImage): TransparencyResult {
  const totalPixels = img.width * img.height;
  let transparentPixels = 0;
  const sampleCoords: Array<[number, number]> = [];

  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const a = img.data[(y * img.width + x) * 4 + 3] ?? 255;
      if (a < 250) {
        transparentPixels++;
        if (sampleCoords.length < 4000) {
          sampleCoords.push([x, y]);
        }
      }
    }
  }

  const transparentFraction = totalPixels > 0 ? transparentPixels / totalPixels : 0;
  if (transparentPixels === 0) {
    return {
      status: "pass",
      totalPixels,
      transparentPixels: 0,
      transparentFraction: 0,
      sampleCoords: [],
      summary: "All pixels are opaque (alpha = 255). No prohibited transparent canvas regions detected.",
      fixSuggestion: null,
    };
  }

  return {
    status: "fail",
    totalPixels,
    transparentPixels,
    transparentFraction,
    sampleCoords,
    summary: `Found ${transparentPixels.toLocaleString()} transparent or semi-transparent pixels (${(transparentFraction * 100).toFixed(2)}% of canvas). Amazon DSP display creatives require an opaque background.`,
    fixSuggestion: "Flatten the creative onto an opaque background and add a 1px border if light.",
  };
}

/**
 * Scans the creative in small blocks to find fine text/foreground strokes with low WCAG contrast
 * against their local background (for example light-gray legal disclaimers on white).
 */
export function checkLocalContrast(img: RgbaImage): LocalContrastResult {
  const tileW = 24;
  const tileH = 14;
  const rawRegions: LowContrastRegion[] = [];

  for (let ty = 4; ty + tileH <= img.height - 4; ty += tileH) {
    for (let tx = 4; tx + tileW <= img.width - 4; tx += tileW) {
      let minLum = 1.0;
      let maxLum = 0.0;
      let darkRgb: [number, number, number] = [0, 0, 0];
      let lightRgb: [number, number, number] = [255, 255, 255];
      let nonBgCount = 0;
      let bgCount = 0;
      let edgeTransitions = 0;

      // First pass: find dominant bright/dark extremes
      for (let y = ty; y < ty + tileH; y++) {
        let prevLum = -1;
        for (let x = tx; x < tx + tileW; x++) {
          const [r, g, b, a] = getPixel(img, x, y);
          const [cr, cg, cb] = compositeOnWhite(r, g, b, a);
          const lum = relativeLuminance(cr, cg, cb);
          if (lum < minLum) {
            minLum = lum;
            darkRgb = [cr, cg, cb];
          }
          if (lum > maxLum) {
            maxLum = lum;
            lightRgb = [cr, cg, cb];
          }
          if (prevLum >= 0 && Math.abs(lum - prevLum) > 0.05) {
            edgeTransitions++;
          }
          prevLum = lum;
        }
      }

      const ratio = contrastRatio(maxLum, minLum);
      // Flag tiles that clearly contain text-like strokes (multiple sharp luminance transitions)
      // on a uniform background yet fall well below readable WCAG contrast (< 2.8:1).
      if (ratio >= 1.18 && ratio < 2.8 && edgeTransitions >= 10) {
        const midLum = (maxLum + minLum) / 2;
        for (let y = ty; y < ty + tileH; y++) {
          for (let x = tx; x < tx + tileW; x++) {
            const [r, g, b, a] = getPixel(img, x, y);
            const [cr, cg, cb] = compositeOnWhite(r, g, b, a);
            const lum = relativeLuminance(cr, cg, cb);
            if (Math.abs(lum - maxLum) < Math.abs(lum - minLum)) {
              bgCount++;
            } else if (lum < midLum) {
              nonBgCount++;
            }
          }
        }
        const total = tileW * tileH;
        const fgShare = nonBgCount / total;
        const bgShare = bgCount / total;
        // Text-like foreground density sits between 3% and 45% of the tile
        if (fgShare >= 0.03 && fgShare <= 0.45 && bgShare >= 0.5) {
          rawRegions.push({
            x: tx,
            y: ty,
            width: tileW,
            height: tileH,
            contrastRatio: Math.round(ratio * 100) / 100,
            fgHex: rgbToHex(darkRgb[0], darkRgb[1], darkRgb[2]),
            bgHex: rgbToHex(lightRgb[0], lightRgb[1], lightRgb[2]),
          });
        }
      }
    }
  }

  // Merge horizontally adjacent regions on the same row
  const merged: LowContrastRegion[] = [];
  for (const r of rawRegions) {
    const prev = merged[merged.length - 1];
    if (prev && prev.y === r.y && prev.x + prev.width === r.x) {
      prev.width += r.width;
      if (r.contrastRatio < prev.contrastRatio) {
        prev.contrastRatio = r.contrastRatio;
        prev.fgHex = r.fgHex;
        prev.bgHex = r.bgHex;
      }
    } else {
      merged.push({ ...r });
    }
  }

  // Keep regions at least 2 tiles wide (or very low contrast < 2.0) to reduce single-tile graphic noise
  const significant = merged.filter((m) => m.width >= tileW * 2 || m.contrastRatio < 2.0);
  if (significant.length === 0) {
    return {
      status: "pass",
      lowContrastRegions: [],
      worstContrastRatio: null,
      summary: "No low-contrast micro-text or disclaimer regions detected.",
      fixSuggestion: null,
    };
  }

  const worst = Math.min(...significant.map((s) => s.contrastRatio));
  return {
    status: "warn",
    lowContrastRegions: significant,
    worstContrastRatio: worst,
    summary: `Detected ${significant.length} low-contrast text/stroke region${significant.length === 1 ? "" : "s"} (lowest WCAG contrast ${worst.toFixed(2)}:1, below the 3.0:1 legibility floor). Common cause of disclaimer rejections.`,
    fixSuggestion: "Darken disclaimer or fine-print text to at least 4.5:1 WCAG contrast (for example #595959 or darker on white).",
  };
}

/**
 * Measures sharpness using discrete 4-neighbor Laplacian variance on luminance.
 * Flat clean graphics have low edge density; blurry upscaled assets have broad soft transitions
 * with very low peak Laplacian variance relative to active edge area.
 */
export function checkSharpness(img: RgbaImage): SharpnessResult {
  const { width, height } = img;
  const gray = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = getPixel(img, x, y);
      const [cr, cg, cb] = compositeOnWhite(r, g, b, a);
      gray[y * width + x] = 0.299 * cr + 0.587 * cg + 0.114 * cb;
    }
  }

  let activeCount = 0;
  let lapSum = 0;
  let lapSqSum = 0;
  let strongGrad = 0;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const c = gray[idx] ?? 0;
      const l = gray[idx - 1] ?? 0;
      const r = gray[idx + 1] ?? 0;
      const u = gray[idx - width] ?? 0;
      const d = gray[idx + width] ?? 0;
      const gx = Math.abs(r - l);
      const gy = Math.abs(d - u);
      const grad = gx + gy;
      if (grad > 6) {
        const lap = Math.abs(4 * c - l - r - u - d);
        lapSum += lap;
        lapSqSum += lap * lap;
        activeCount++;
        if (grad > 30) strongGrad++;
      }
    }
  }

  const totalInterior = Math.max(1, (width - 2) * (height - 2));
  const edgeDensity = activeCount / totalInterior;
  const meanLap = activeCount > 0 ? lapSum / activeCount : 0;
  const variance = activeCount > 0 ? Math.max(0, lapSqSum / activeCount - meanLap * meanLap) : 0;
  const roundedVar = Math.round(variance * 10) / 10;

  // Blurry upscaled images have wide soft gradients (high activeCount, low Laplacian variance < 65)
  if (activeCount > totalInterior * 0.08 && roundedVar < 65 && strongGrad / Math.max(1, activeCount) < 0.25) {
    return {
      status: "fail",
      laplacianVariance: roundedVar,
      edgeDensity: Math.round(edgeDensity * 1000) / 1000,
      summary: `Creative appears blurry or upscaled (active-edge Laplacian variance ${roundedVar}, below 65 sharpness floor).`,
      fixSuggestion: "Export text and product artwork from native resolution assets instead of upscaling.",
    };
  }

  return {
    status: "pass",
    laplacianVariance: roundedVar,
    edgeDensity: Math.round(edgeDensity * 1000) / 1000,
    summary: `Edges and typography are crisp (active-edge Laplacian variance ${roundedVar}).`,
    fixSuggestion: null,
  };
}

export function runDeterministicGate(
  img: RgbaImage,
  locale: LocaleCode = "US_CA_UK_DE",
): DeterministicGateReport {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const border = checkBackgroundAndBorder(img);
  const dimensions = checkDimensionsAndWeight(img, locale);
  const transparency = checkTransparency(img);
  const contrast = checkLocalContrast(img);
  const sharpness = checkSharpness(img);
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const elapsedMs = Math.max(0.1, Math.round((t1 - t0) * 10) / 10);

  const hardFailures: string[] = [];
  const warnings: string[] = [];

  if (border.status === "fail") hardFailures.push(`Background & Border: ${border.summary}`);
  if (dimensions.status === "fail") hardFailures.push(`Dimensions & File Size: ${dimensions.summary}`);
  if (transparency.status === "fail") hardFailures.push(`Transparency: ${transparency.summary}`);
  if (sharpness.status === "fail") hardFailures.push(`Image Sharpness: ${sharpness.summary}`);

  if (contrast.status === "warn") warnings.push(`Local Contrast: ${contrast.summary}`);

  const overallStatus: CheckStatus =
    hardFailures.length > 0 ? "fail" : warnings.length > 0 ? "warn" : "pass";

  // If pure technical specs fail (off-spec dims / over KB / transparent canvas), skip the 34s Vision LLM call entirely.
  // If only border fails, we can either fast-fail immediately or pass grounded pixel telemetry to Claude so it never hallucinates.
  const shouldSkipVisionLlm = dimensions.status === "fail" || transparency.status === "fail";
  const estimatedLatencySavedSec = shouldSkipVisionLlm ? 33.9 : 0;

  const llmContextPayload = {
    deterministic_gate_version: "1.0.0",
    file_name: img.fileName,
    dimensions_px: { width: img.width, height: img.height },
    matched_amazon_dsp_slot: dimensions.matchedSlot?.name ?? null,
    file_size_kb: dimensions.fileKb,
    locale_limit_kb: dimensions.maxStaticKb,
    background_is_light: border.requiresBorder,
    perimeter_1px_border: {
      status: border.status,
      total_perimeter_pixels: border.totalPerimeterPixels,
      non_white_edge_pixels: border.nonWhitePerimeterPixels,
      contrasting_edge_pixels: border.contrastingPerimeterPixels,
      coverage_pct: Math.round(border.overallCoverageRatio * 1000) / 10,
      missing_edges: border.missingEdges,
    },
    transparent_pixels: transparency.transparentPixels,
    low_contrast_regions: contrast.lowContrastRegions.length,
    worst_text_contrast_ratio: contrast.worstContrastRatio,
    sharpness_laplacian_variance: sharpness.laplacianVariance,
    instruction_to_vision_model:
      "Treat the pixel metrics above as verified ground truth. Do NOT override Background & Border or Dimensions & File Size verdicts from visual estimation.",
  };

  return {
    fileName: img.fileName,
    elapsedMs,
    overallStatus,
    shouldSkipVisionLlm,
    estimatedLatencySavedSec,
    border,
    dimensions,
    transparency,
    contrast,
    sharpness,
    hardFailures,
    warnings,
    llmContextPayload,
  };
}
