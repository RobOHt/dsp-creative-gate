import type { RgbaImage } from "./pixelChecks";

export interface BuiltInFixture {
  id: string;
  label: string;
  badge: string;
  description: string;
  expectedOutcome: "reject" | "approve";
  /** If set, browser UI loads this real PNG from public/evidence instead of synthetic buffer, while Node tests use fixtures/. */
  evidencePngUrl?: string;
  buildImage: () => RgbaImage;
}

function makeCanvas(width: number, height: number, fill: [number, number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = fill[0];
    data[i * 4 + 1] = fill[1];
    data[i * 4 + 2] = fill[2];
    data[i * 4 + 3] = fill[3];
  }
  return data;
}

function fillRect(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  rgba: [number, number, number, number],
) {
  for (let y = Math.max(0, y0); y < Math.min(h, y0 + rh); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x0 + rw); x++) {
      const idx = (y * w + x) * 4;
      data[idx] = rgba[0];
      data[idx + 1] = rgba[1];
      data[idx + 2] = rgba[2];
      data[idx + 3] = rgba[3];
    }
  }
}

function drawBorder(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  rgba: [number, number, number, number],
  sides: Array<"top" | "right" | "bottom" | "left"> = ["top", "right", "bottom", "left"],
) {
  if (sides.includes("top")) fillRect(data, w, h, 0, 0, w, 1, rgba);
  if (sides.includes("bottom")) fillRect(data, w, h, 0, h - 1, w, 1, rgba);
  if (sides.includes("left")) fillRect(data, w, h, 0, 0, 1, h, rgba);
  if (sides.includes("right")) fillRect(data, w, h, w - 1, 0, 1, h, rgba);
}

/** Draws clean simulated typography bars + product bottle + CTA so synthetic fixtures look realistic in canvas preview. */
function drawStandardAdArtwork(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  opts?: {
    darkBg?: boolean;
    lowContrastDisclaimer?: boolean;
    ctaColor?: [number, number, number, number];
  },
) {
  const dark = opts?.darkBg ?? false;
  const textPrimary: [number, number, number, number] = dark ? [245, 247, 250, 255] : [22, 26, 30, 255];
  const textSub: [number, number, number, number] = dark ? [185, 198, 212, 255] : [75, 85, 95, 255];
  const brandColor: [number, number, number, number] = dark ? [134, 214, 174, 255] : [30, 72, 52, 255];
  const ctaColor = opts?.ctaColor ?? [255, 153, 0, 255];

  // Brand lockup bars top-left
  fillRect(data, w, h, 18, 18, 74, 10, brandColor);
  // Headline stripes
  fillRect(data, w, h, 18, 62, 132, 16, textPrimary);
  fillRect(data, w, h, 18, 86, 106, 12, textSub);
  // CTA button
  fillRect(data, w, h, 18, Math.min(h - 62, 158), 118, 34, ctaColor);
  fillRect(data, w, h, 42, Math.min(h - 49, 171), 70, 8, [255, 255, 255, 255]);

  // Product bottle on right
  const bx = Math.max(170, w - 102);
  fillRect(data, w, h, bx + 16, 36, 44, 18, [205, 172, 92, 255]);
  fillRect(data, w, h, bx, 54, 76, Math.min(144, h - 76), [36, 94, 68, 255]);
  fillRect(data, w, h, bx + 8, 92, 60, 56, [246, 242, 232, 255]);
  fillRect(data, w, h, bx + 18, 108, 40, 8, [30, 62, 46, 255]);
  fillRect(data, w, h, bx + 18, 122, 32, 6, [72, 108, 88, 255]);

  // Simulated micro-disclaimer (alternating strokes for realistic text texture)
  if (opts?.lowContrastDisclaimer) {
    for (let x = 16; x < Math.min(w - 20, 176); x += 4) {
      fillRect(data, w, h, x, h - 22, 2, 7, [210, 210, 210, 255]);
    }
  }
}

function boxBlur(data: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0, cnt = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = Math.max(0, Math.min(w - 1, x + dx));
          const ny = Math.max(0, Math.min(h - 1, y + dy));
          const idx = (ny * w + nx) * 4;
          r += data[idx] ?? 0;
          g += data[idx + 1] ?? 0;
          b += data[idx + 2] ?? 0;
          a += data[idx + 3] ?? 255;
          cnt++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = Math.round(r / cnt);
      out[o + 1] = Math.round(g / cnt);
      out[o + 2] = Math.round(b / cnt);
      out[o + 3] = Math.round(a / cnt);
    }
  }
  return out;
}

export const BUILT_IN_FIXTURES: BuiltInFixture[] = [
  {
    id: "repro-borderless-white",
    label: "Live Repro: Borderless White 300x250",
    badge: "Caught on Gigi Live",
    description:
      "Exact 300x250 pure-white (#FFFFFF) creative with 0/1,096 non-white edge pixels + 1.54:1 contrast disclaimer. Gigi's Ad Policy Checker passed Background & Border.",
    expectedOutcome: "reject",
    evidencePngUrl: "evidence/test-dsp-banner-300x250.png",
    buildImage: () => {
      const w = 300;
      const h = 250;
      const data = makeCanvas(w, h, [255, 255, 255, 255]);
      drawStandardAdArtwork(data, w, h, { lowContrastDisclaimer: true });
      return { width: w, height: h, data, fileBytes: 11532, format: "png", fileName: "test-dsp-banner-300x250.png" };
    },
  },
  {
    id: "compliant-bordered",
    label: "Compliant Bordered 300x250",
    badge: "Clean Pass",
    description: "White background with continuous 1px #999999 border on all 4 edges, 18 KB static PNG.",
    expectedOutcome: "approve",
    buildImage: () => {
      const w = 300;
      const h = 250;
      const data = makeCanvas(w, h, [255, 255, 255, 255]);
      drawStandardAdArtwork(data, w, h);
      drawBorder(data, w, h, [153, 153, 153, 255]);
      return { width: w, height: h, data, fileBytes: 18420, format: "png", fileName: "cedarpeak-mrec-bordered.png" };
    },
  },
  {
    id: "three-sided-crop",
    label: "3-Sided Border (Cropped Right Edge)",
    badge: "Edge Bug",
    description: "Border present on top, bottom, and left edges, but clipped off the right edge during Figma export.",
    expectedOutcome: "reject",
    buildImage: () => {
      const w = 300;
      const h = 250;
      const data = makeCanvas(w, h, [255, 255, 255, 255]);
      drawStandardAdArtwork(data, w, h);
      drawBorder(data, w, h, [140, 140, 140, 255], ["top", "bottom", "left"]);
      return { width: w, height: h, data, fileBytes: 19200, format: "png", fileName: "summer-drop-cropped-right.png" };
    },
  },
  {
    id: "faint-border",
    label: "Faint #F4F4F4 Border (1.10:1 Contrast)",
    badge: "Low Contrast",
    description: "Designer added a 1px #F4F4F4 border on #FFFFFF; contrast is 1.10:1 and still blends into Amazon pages.",
    expectedOutcome: "reject",
    buildImage: () => {
      const w = 300;
      const h = 250;
      const data = makeCanvas(w, h, [255, 255, 255, 255]);
      drawStandardAdArtwork(data, w, h);
      drawBorder(data, w, h, [244, 244, 244, 255]);
      return { width: w, height: h, data, fileBytes: 17100, format: "png", fileName: "faint-border-mrec.png" };
    },
  },
  {
    id: "dark-bg-clean",
    label: "Dark Canvas 300x250 (No Border Needed)",
    badge: "No Border Req",
    description: "Deep navy #142130 background cleanly separates from Amazon white chrome without needing a 1px border.",
    expectedOutcome: "approve",
    buildImage: () => {
      const w = 300;
      const h = 250;
      const data = makeCanvas(w, h, [20, 33, 48, 255]);
      drawStandardAdArtwork(data, w, h, { darkBg: true });
      return { width: w, height: h, data, fileBytes: 24800, format: "jpg", fileName: "night-serum-dark-mrec.jpg" };
    },
  },
  {
    id: "oversized-46kb",
    label: "Oversized 46 KB Static PNG (US vs EU)",
    badge: "Locale Cap",
    description: "Valid 300x250 bordered creative at 46 KB: fails US/CA/UK/DE (40 KB cap), passes FR/IT/ES/JP (50 KB cap).",
    expectedOutcome: "reject",
    buildImage: () => {
      const w = 300;
      const h = 250;
      const data = makeCanvas(w, h, [255, 255, 255, 255]);
      drawStandardAdArtwork(data, w, h);
      drawBorder(data, w, h, [145, 145, 145, 255]);
      return { width: w, height: h, data, fileBytes: 47104, format: "png", fileName: "heavy-hero-46kb.png" };
    },
  },
  {
    id: "offspec-302x250",
    label: "Off-Spec 302x250 (+2px Export Bleed)",
    badge: "Fast-Fail",
    description: "Artboard exported 2px too wide (302x250). Deterministic gate rejects in <10ms without wasting a 34s Vision LLM call.",
    expectedOutcome: "reject",
    buildImage: () => {
      const w = 302;
      const h = 250;
      const data = makeCanvas(w, h, [24, 42, 62, 255]);
      drawStandardAdArtwork(data, w, h, { darkBg: true });
      return { width: w, height: h, data, fileBytes: 21500, format: "png", fileName: "bleed-302x250.png" };
    },
  },
  {
    id: "transparent-corners",
    label: "Transparent Rounded Corners PNG",
    badge: "Alpha Fail",
    description: "300x250 PNG with transparent alpha=0 corners, which Amazon DSP rejects for standard display placements.",
    expectedOutcome: "reject",
    buildImage: () => {
      const w = 300;
      const h = 250;
      const data = makeCanvas(w, h, [26, 46, 68, 255]);
      drawStandardAdArtwork(data, w, h, { darkBg: true });
      // Punch 12x12 transparent cutouts in all 4 corners
      fillRect(data, w, h, 0, 0, 12, 12, [0, 0, 0, 0]);
      fillRect(data, w, h, w - 12, 0, 12, 12, [0, 0, 0, 0]);
      fillRect(data, w, h, 0, h - 12, 12, 12, [0, 0, 0, 0]);
      fillRect(data, w, h, w - 12, h - 12, 12, 12, [0, 0, 0, 0]);
      return { width: w, height: h, data, fileBytes: 22100, format: "png", fileName: "rounded-alpha-mrec.png" };
    },
  },
  {
    id: "blurry-upscale",
    label: "Blurry Upscaled Asset (300x250)",
    badge: "Sharpness Fail",
    description: "Heavily softened low-res source upscaled to 300x250; Laplacian variance drops below sharpness threshold.",
    expectedOutcome: "reject",
    buildImage: () => {
      const w = 300;
      const h = 250;
      let data = makeCanvas(w, h, [24, 42, 62, 255]);
      drawStandardAdArtwork(data, w, h, { darkBg: true });
      data = boxBlur(data, w, h, 4);
      data = boxBlur(data, w, h, 4);
      return { width: w, height: h, data, fileBytes: 28900, format: "jpg", fileName: "upscaled-blurry-mrec.jpg" };
    },
  },
];
