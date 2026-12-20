import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { BUILT_IN_FIXTURES } from "../src/core/fixtures";
import {
  applyCompliantBorder,
  checkBackgroundAndBorder,
  checkDimensionsAndWeight,
  checkLocalContrast,
  checkSharpness,
  checkTransparency,
  contrastRatio,
  relativeLuminance,
  runDeterministicGate,
  type RgbaImage,
} from "../src/core/pixelChecks";

function getFixture(id: string): RgbaImage {
  const fx = BUILT_IN_FIXTURES.find((f) => f.id === id);
  if (!fx) throw new Error(`Missing fixture ${id}`);
  return fx.buildImage();
}

describe("WCAG luminance and contrast math", () => {
  it("computes exact white and black contrast as 21:1", () => {
    const white = relativeLuminance(255, 255, 255);
    const black = relativeLuminance(0, 0, 0);
    expect(white).toBeCloseTo(1.0, 5);
    expect(black).toBeCloseTo(0.0, 5);
    expect(contrastRatio(white, black)).toBeCloseTo(21.0, 2);
  });

  it("measures rgb(210,210,210) on white at ~1.54:1 (unreadable disclaimer)", () => {
    const c = contrastRatio(1.0, relativeLuminance(210, 210, 210));
    expect(c).toBeGreaterThan(1.5);
    expect(c).toBeLessThan(1.6);
  });
});

describe("Real committed PNG reproduction (test-dsp-banner-300x250.png)", () => {
  it("verifies 0/1,096 non-white perimeter pixels on the exact image uploaded to Gigi", () => {
    const filePath = path.resolve("tests/fixtures/test-dsp-banner-300x250.png");
    const buf = fs.readFileSync(filePath);
    const decoded = PNG.sync.read(buf);
    const img: RgbaImage = {
      width: decoded.width,
      height: decoded.height,
      data: new Uint8ClampedArray(decoded.data),
      fileBytes: buf.byteLength,
      format: "png",
      fileName: "test-dsp-banner-300x250.png",
    };

    const report = runDeterministicGate(img, "US_CA_UK_DE");
    expect(img.width).toBe(300);
    expect(img.height).toBe(250);
    expect(report.border.requiresBorder).toBe(true);
    expect(report.border.totalPerimeterPixels).toBe(1096);
    expect(report.border.nonWhitePerimeterPixels).toBe(0);
    expect(report.border.contrastingPerimeterPixels).toBe(0);
    expect(report.border.missingEdges).toEqual(["top", "right", "bottom", "left"]);
    expect(report.border.status).toBe("fail");
    expect(report.dimensions.status).toBe("pass");
    expect(report.dimensions.matchedSlot?.id).toBe("mrec");
    expect(report.transparency.status).toBe("pass");
    expect(report.contrast.status).toBe("warn");
    expect(report.contrast.worstContrastRatio).not.toBeNull();
    expect(report.contrast.worstContrastRatio!).toBeLessThan(2.0);

    // Auto-fix border must turn Background & Border from fail -> pass (1096/1096)
    const fixed = applyCompliantBorder(img, [153, 153, 153]);
    const afterFix = checkBackgroundAndBorder(fixed);
    expect(afterFix.status).toBe("pass");
    expect(afterFix.contrastingPerimeterPixels).toBe(1096);
    expect(afterFix.missingEdges).toEqual([]);
  });
});

describe("Deterministic pixel & spec checks on all built-in fixtures", () => {
  it("passes a compliant white-background 300x250 with 1px #999999 border", () => {
    const report = runDeterministicGate(getFixture("compliant-bordered"), "US_CA_UK_DE");
    expect(report.overallStatus).toBe("pass");
    expect(report.border.status).toBe("pass");
    expect(report.border.overallCoverageRatio).toBe(1);
    expect(report.dimensions.status).toBe("pass");
    expect(report.shouldSkipVisionLlm).toBe(false);
  });

  it("catches a 3-sided border with cropped right edge", () => {
    const res = checkBackgroundAndBorder(getFixture("three-sided-crop"));
    expect(res.status).toBe("fail");
    expect(res.missingEdges).toEqual(["right"]);
    const right = res.edges.find((e) => e.edge === "right")!;
    expect(right.contrastingPixels).toBe(0);
  });

  it("rejects a faint #F4F4F4 border on white background", () => {
    const res = checkBackgroundAndBorder(getFixture("faint-border"));
    expect(res.status).toBe("fail");
    expect(res.nonWhitePerimeterPixels).toBe(1096);
    expect(res.contrastingPerimeterPixels).toBe(0);
    expect(res.weakContrastEdges).toEqual(["top", "right", "bottom", "left"]);
  });

  it("waives the 1px border requirement on dark navy backgrounds", () => {
    const res = checkBackgroundAndBorder(getFixture("dark-bg-clean"));
    expect(res.requiresBorder).toBe(false);
    expect(res.status).toBe("pass");
  });

  it("enforces locale-aware static KB ceilings (46 KB fails US 40 KB, passes FR 50 KB)", () => {
    const img = getFixture("oversized-46kb");
    const us = checkDimensionsAndWeight(img, "US_CA_UK_DE");
    const eu = checkDimensionsAndWeight(img, "FR_IT_ES_JP");
    expect(us.status).toBe("fail");
    expect(us.maxStaticKb).toBe(40);
    expect(eu.status).toBe("pass");
    expect(eu.maxStaticKb).toBe(50);
  });

  it("fast-fails off-spec 302x250 with exact nearest slot diff and skips Vision LLM", () => {
    const report = runDeterministicGate(getFixture("offspec-302x250"), "US_CA_UK_DE");
    expect(report.dimensions.status).toBe("fail");
    expect(report.dimensions.nearestSlot?.slot.id).toBe("mrec");
    expect(report.dimensions.nearestSlot?.dx).toBe(2);
    expect(report.dimensions.nearestSlot?.dy).toBe(0);
    expect(report.shouldSkipVisionLlm).toBe(true);
    expect(report.estimatedLatencySavedSec).toBeGreaterThan(30);
  });

  it("catches transparent rounded corners and skips Vision LLM", () => {
    const img = getFixture("transparent-corners");
    const alpha = checkTransparency(img);
    expect(alpha.status).toBe("fail");
    expect(alpha.transparentPixels).toBe(12 * 12 * 4);
    const report = runDeterministicGate(img, "US_CA_UK_DE");
    expect(report.shouldSkipVisionLlm).toBe(true);
  });

  it("flags low-contrast micro-disclaimer regions on the synthetic repro banner", () => {
    const res = checkLocalContrast(getFixture("repro-borderless-white"));
    expect(res.status).toBe("warn");
    expect(res.lowContrastRegions.length).toBeGreaterThan(0);
    expect(res.worstContrastRatio!).toBeLessThan(2.0);
  });

  it("flags blurry upscaled assets via Laplacian variance", () => {
    const blurry = checkSharpness(getFixture("blurry-upscale"));
    const crisp = checkSharpness(getFixture("dark-bg-clean"));
    expect(blurry.status).toBe("fail");
    expect(crisp.status).toBe("pass");
    expect(blurry.laplacianVariance).toBeLessThan(crisp.laplacianVariance);
  });

  it("accepts @2x retina slots (600x500) under 40 KB and rejects unsupported formats like webp", () => {
    const retina: RgbaImage = {
      width: 600,
      height: 500,
      data: new Uint8ClampedArray(600 * 500 * 4).fill(255),
      fileBytes: 38 * 1024,
      format: "png",
      fileName: "mobile-retina.png",
    };
    const res = checkDimensionsAndWeight(retina, "US_CA_UK_DE");
    expect(res.status).toBe("pass");
    expect(res.matchedSlot?.id).toBe("mrec-2x");

    const webpRes = checkDimensionsAndWeight({ ...retina, format: "webp", fileName: "mobile-retina.webp" }, "US_CA_UK_DE");
    expect(webpRes.status).toBe("fail");
    expect(webpRes.formatAllowed).toBe(false);
  });

  it("emits a grounded llmContextPayload with exact perimeter pixel metrics", () => {
    const report = runDeterministicGate(getFixture("repro-borderless-white"), "US_CA_UK_DE");
    const payload = report.llmContextPayload as {
      perimeter_1px_border: { status: string; total_perimeter_pixels: number; non_white_edge_pixels: number };
    };
    expect(payload.perimeter_1px_border.status).toBe("fail");
    expect(payload.perimeter_1px_border.total_perimeter_pixels).toBe(1096);
    expect(payload.perimeter_1px_border.non_white_edge_pixels).toBe(0);
  });
});
