import { describe, expect, it } from "vitest";
import {
  EVAL_DATASET,
  PRESET_FEEDBACK_SCENARIOS,
  runEvalSuite,
  simulateCalibrationImpact,
} from "../src/core/evalHarness";

describe("24-case Amazon DSP Creative Eval Harness", () => {
  it("contains 24 labeled cases spanning multiple agencies, brands, and categories", () => {
    expect(EVAL_DATASET.length).toBe(24);
    const agencies = new Set(EVAL_DATASET.map((c) => c.agency));
    const brands = new Set(EVAL_DATASET.map((c) => c.brand));
    expect(agencies.size).toBeGreaterThanOrEqual(4);
    expect(brands.size).toBeGreaterThanOrEqual(7);
  });

  it("shows Deterministic Pre-Gate + Vision Hybrid eliminates false passes and saves Vision LLM calls", () => {
    const report = runEvalSuite();
    expect(report.visionOnly.falsePasses).toBeGreaterThanOrEqual(8);
    expect(report.hybrid.falsePasses).toBe(0);
    expect(report.hybrid.accuracy).toBeGreaterThan(report.visionOnly.accuracy);
    expect(report.hybrid.visionCallsSaved).toBeGreaterThanOrEqual(4);
    expect(report.hybrid.avgLatencySec).toBeLessThan(report.visionOnly.avgLatencySec);
  });
});

describe("Scoped vs. Global Feedback Calibration & Tenant Isolation Gate", () => {
  it("blocks global unscoped FDA device approval because it leaks into supplement brands", () => {
    const fdaFeedback = PRESET_FEEDBACK_SCENARIOS.find((s) => s.id === "FB-FDA")!;
    const globalImpact = simulateCalibrationImpact(fdaFeedback, "global");
    const brandImpact = simulateCalibrationImpact(fdaFeedback, "brand");

    expect(globalImpact.gateDecision).toBe("block_regression");
    expect(globalImpact.crossTenantRegressions.length).toBeGreaterThanOrEqual(2);
    expect(globalImpact.afterFalsePasses).toBeGreaterThan(globalImpact.beforeFalsePasses);

    expect(brandImpact.gateDecision).toBe("commit");
    expect(brandImpact.targetFixedCount).toBe(1);
    expect(brandImpact.crossTenantRegressions.length).toBe(0);
    expect(brandImpact.afterAccuracy).toBe(100);
    expect(brandImpact.afterFalsePasses).toBe(0);
  });

  it("blocks global unscoped EU 50 KB approval because it leaks into US 40 KB brands", () => {
    const euFeedback = PRESET_FEEDBACK_SCENARIOS.find((s) => s.id === "FB-EU50")!;
    const globalImpact = simulateCalibrationImpact(euFeedback, "global");
    const brandImpact = simulateCalibrationImpact(euFeedback, "brand");

    expect(globalImpact.gateDecision).toBe("block_regression");
    expect(globalImpact.crossTenantRegressions.length).toBeGreaterThanOrEqual(2);

    expect(brandImpact.gateDecision).toBe("commit");
    expect(brandImpact.crossTenantRegressions.length).toBe(0);
  });
});
