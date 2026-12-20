import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  PRESET_FEEDBACK_SCENARIOS,
  runEvalSuite,
  simulateCalibrationImpact,
  type FeedbackEntry,
} from "../../src/core/evalHarness";
import { BUILT_IN_FIXTURES } from "../../src/core/fixtures";
import {
  applyCompliantBorder,
  runDeterministicGate,
  type RgbaImage,
} from "../../src/core/pixelChecks";
import {
  AMAZON_DSP_SLOTS,
  LOCALE_SPECS,
  POLICY_ROUTING_MAP,
  type LocaleCode,
} from "../../src/core/specs";
import { PixelXRayCanvas, rgbaImageToPngBlob } from "./components/PixelXRayCanvas";

type TabId = "gate" | "evals" | "repro" | "method";

const BORDER_PRESETS: Array<{ label: string; hex: string; rgb: [number, number, number] }> = [
  { label: "#999999 (2.85:1)", hex: "#999999", rgb: [153, 153, 153] },
  { label: "#CCCCCC (1.61:1)", hex: "#CCCCCC", rgb: [204, 204, 204] },
  { label: "#475569 (7.58:1)", hex: "#475569", rgb: [71, 85, 105] },
];

const DROPIN_SNIPPET = `// Drop-in deterministic 1px border check for POST /api/analyze (runs in <5ms before Claude Vision)
export function checkLightBgBorder(rgba: Uint8ClampedArray, w: number, h: number) {
  const lum = (r: number, g: number, b: number) => {
    const f = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const at = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return lum(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
  };
  // 1. Sample 2px-6px inset ring to test if canvas background is white/light
  let light = 0, total = 0;
  for (let d = 2; d <= 6; d++) {
    for (let x = d; x < w - d; x++) {
      if (at(x, d) >= 0.85) light++;
      if (at(x, h - 1 - d) >= 0.85) light++;
      total += 2;
    }
  }
  if (light / total < 0.5) return { requiresBorder: false, pass: true };

  // 2. Check all 4 outer 1px edges for >= 1.35:1 contrast against #FFFFFF
  const edges = {
    top: Array.from({ length: w }, (_, x) => at(x, 0)),
    bottom: Array.from({ length: w }, (_, x) => at(x, h - 1)),
    left: Array.from({ length: h - 2 }, (_, y) => at(0, y + 1)),
    right: Array.from({ length: h - 2 }, (_, y) => at(w - 1, y + 1)),
  };
  const missingEdges = Object.entries(edges)
    .filter(([, lums]) => lums.filter((l) => 1.05 / (l + 0.05) >= 1.35).length / lums.length < 0.92)
    .map(([edge]) => edge);

  return { requiresBorder: true, pass: missingEdges.length === 0, missingEdges };
}`;

async function decodeImageFileToRgba(file: File): Promise<RgbaImage> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Could not decode image"));
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.drawImage(img, 0, 0);
    const idata = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "png";
    return {
      width: canvas.width,
      height: canvas.height,
      data: new Uint8ClampedArray(idata.data),
      fileBytes: file.size,
      format: ext,
      fileName: file.name,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeUrlPngToRgba(url: string, fileName: string, fallback: () => RgbaImage): Promise<RgbaImage> {
  try {
    const res = await fetch(url);
    if (!res.ok) return fallback();
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = objUrl;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Image load failed"));
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return fallback();
      ctx.drawImage(img, 0, 0);
      const idata = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return {
        width: canvas.width,
        height: canvas.height,
        data: new Uint8ClampedArray(idata.data),
        fileBytes: blob.size,
        format: "png",
        fileName,
      };
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  } catch {
    return fallback();
  }
}

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>("gate");
  const [selectedFixtureId, setSelectedFixtureId] = useState<string>("repro-borderless-white");
  const [activeImage, setActiveImage] = useState<RgbaImage>(() => BUILT_IN_FIXTURES[0]!.buildImage());
  const [borderApplied, setBorderApplied] = useState<boolean>(false);
  const [borderColorIdx, setBorderColorIdx] = useState<number>(0);
  const [locale, setLocale] = useState<LocaleCode>("US_CA_UK_DE");
  const [zoom, setZoom] = useState<1 | 2>(1);
  const [showBorderOverlay, setShowBorderOverlay] = useState<boolean>(true);
  const [showContrastOverlay, setShowContrastOverlay] = useState<boolean>(true);
  const [showAlphaOverlay, setShowAlphaOverlay] = useState<boolean>(true);
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [copiedPayload, setCopiedPayload] = useState<boolean>(false);

  // Eval & Calibration tab state
  const [selectedFeedbackId, setSelectedFeedbackId] = useState<string>("FB-FDA");
  const [calibrationMode, setCalibrationMode] = useState<"global" | "brand">("global");
  const [evalFilter, setEvalFilter] = useState<"all" | "disagreements">("all");

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Load real committed PNG for the live Gigi repro fixture on first load
  useEffect(() => {
    const fx = BUILT_IN_FIXTURES.find((f) => f.id === selectedFixtureId);
    if (!fx) return;
    setBorderApplied(false);
    setUploadError(null);
    if (fx.evidencePngUrl) {
      let cancelled = false;
      const base = import.meta.env.BASE_URL || "/";
      decodeUrlPngToRgba(`${base}${fx.evidencePngUrl}`, "test-dsp-banner-300x250.png", fx.buildImage).then(
        (img) => {
          if (!cancelled) setActiveImage(img);
        },
      );
      return () => {
        cancelled = true;
      };
    } else {
      setActiveImage(fx.buildImage());
    }
  }, [selectedFixtureId]);

  const gateReport = useMemo(() => runDeterministicGate(activeImage, locale), [activeImage, locale]);
  const evalReport = useMemo(() => runEvalSuite(), []);

  const activeFeedback: FeedbackEntry =
    PRESET_FEEDBACK_SCENARIOS.find((s) => s.id === selectedFeedbackId) ?? PRESET_FEEDBACK_SCENARIOS[0]!;
  const calibrationImpact = useMemo(
    () => simulateCalibrationImpact(activeFeedback, calibrationMode),
    [activeFeedback, calibrationMode],
  );

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    try {
      const decoded = await decodeImageFileToRgba(file);
      setSelectedFixtureId("custom");
      setBorderApplied(false);
      setActiveImage(decoded);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not read file");
    }
  };

  const handleApplyBorderFix = () => {
    const preset = BORDER_PRESETS[borderColorIdx] ?? BORDER_PRESETS[0]!;
    const fixed = applyCompliantBorder(activeImage, preset.rgb);
    setActiveImage(fixed);
    setBorderApplied(true);
  };

  const handleResetFixture = () => {
    const fx = BUILT_IN_FIXTURES.find((f) => f.id === selectedFixtureId);
    if (!fx) return;
    setBorderApplied(false);
    if (fx.evidencePngUrl) {
      const base = import.meta.env.BASE_URL || "/";
      decodeUrlPngToRgba(`${base}${fx.evidencePngUrl}`, "test-dsp-banner-300x250.png", fx.buildImage).then(
        setActiveImage,
      );
    } else {
      setActiveImage(fx.buildImage());
    }
  };

  const handleDownloadFixedPng = async () => {
    const blob = await rgbaImageToPngBlob(activeImage);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const baseName = activeImage.fileName.replace(/\.[^.]+$/, "");
    a.download = `${baseName}-bordered.png`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyPayload = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(gateReport.llmContextPayload, null, 2));
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const filteredEvalCases =
    evalFilter === "disagreements"
      ? evalReport.cases.filter((c) => c.visionOnlyPred !== c.hybridPred)
      : evalReport.cases;

  const baseUrl = import.meta.env.BASE_URL || "/";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">DG</div>
            <div>
              <div className="brand-title">DSP Creative Gate</div>
              <div className="brand-sub">Deterministic Pre-LLM Pixel Gate &amp; Eval Harness for Amazon DSP</div>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="Views">
            <button
              type="button"
              className={`nav-tab ${tab === "gate" ? "active" : ""}`}
              onClick={() => setTab("gate")}
            >
              Gate &amp; Pixel X-Ray
            </button>
            <button
              type="button"
              className={`nav-tab ${tab === "evals" ? "active" : ""}`}
              onClick={() => setTab("evals")}
            >
              Eval &amp; Calibration
            </button>
            <button
              type="button"
              className={`nav-tab ${tab === "repro" ? "active" : ""}`}
              onClick={() => setTab("repro")}
            >
              Live Repro (Gigi)
            </button>
            <button
              type="button"
              className={`nav-tab ${tab === "method" ? "active" : ""}`}
              onClick={() => setTab("method")}
            >
              Method &amp; Limits
            </button>
          </nav>
        </div>
      </header>

      <main className="container">
        {tab === "gate" && (
          <>
            <div className="hero-banner">
              <div>
                <h1>Run deterministic pixel checks before Claude Vision sees the creative</h1>
                <p>
                  Built after testing Gigi's live Ad Policy Checker on a borderless pure-white 300x250 creative (0 of
                  1,096 non-white edge pixels) and watching Vision pass Background &amp; Border. Drop any PNG, JPG, or
                  GIF below to inspect every perimeter pixel locally in milliseconds.
                </p>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <label htmlFor="locale-select" style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-muted)" }}>
                  Market cap
                </label>
                <select
                  id="locale-select"
                  value={locale}
                  onChange={(e) => setLocale(e.target.value as LocaleCode)}
                >
                  <option value="US_CA_UK_DE">US / CA / UK / DE (40 KB static)</option>
                  <option value="FR_IT_ES_JP">FR / IT / ES / JP (50 KB static)</option>
                </select>
              </div>
            </div>

            <div className="grid-2">
              <aside>
                <div className="card">
                  <p className="section-label">Upload your own creative</p>
                  <div
                    className={`upload-zone ${dragOver ? "dragover" : ""}`}
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOver(false);
                      void handleFileUpload(e.dataTransfer.files[0]);
                    }}
                  >
                    <strong>Drop an image here or browse</strong>
                    <span>PNG, JPG, GIF, WebP — runs 100% locally in your browser</span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      style={{ display: "none" }}
                      onChange={(e) => void handleFileUpload(e.target.files?.[0])}
                    />
                  </div>
                  {uploadError && <div className="callout fail">{uploadError}</div>}

                  <p className="section-label">Or inspect a built-in Amazon DSP fixture</p>
                  <div className="fixture-list">
                    {BUILT_IN_FIXTURES.map((fx) => (
                      <button
                        key={fx.id}
                        type="button"
                        className={`fixture-btn ${selectedFixtureId === fx.id ? "selected" : ""}`}
                        onClick={() => setSelectedFixtureId(fx.id)}
                      >
                        <div className="fixture-btn-top">
                          <span className="fixture-name">{fx.label}</span>
                          <span
                            className={`pill ${
                              fx.expectedOutcome === "approve"
                                ? "pass"
                                : fx.id === "repro-borderless-white"
                                  ? "fail"
                                  : "warn"
                            }`}
                          >
                            {fx.badge}
                          </span>
                        </div>
                        <div className="fixture-desc">{fx.description}</div>
                      </button>
                    ))}
                  </div>
                </div>
              </aside>

              <section>
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">{activeImage.fileName}</h2>
                      <div style={{ fontSize: 12, color: "var(--ink-faint)" }}>
                        {activeImage.width}x{activeImage.height} px · {gateReport.dimensions.fileKb} KB ·{" "}
                        {activeImage.format.toUpperCase()} · Gate ran in {gateReport.elapsedMs} ms
                      </div>
                    </div>
                    <span className={`pill ${gateReport.overallStatus}`}>
                      {gateReport.overallStatus === "fail"
                        ? "DETERMINISTIC FAIL"
                        : gateReport.overallStatus === "warn"
                          ? "PASS WITH WARNINGS"
                          : "DETERMINISTIC PASS"}
                    </span>
                  </div>

                  <div className="metrics-grid">
                    <div className="metric-box">
                      <div className="metric-label">Perimeter Border</div>
                      <div className="metric-value">
                        {gateReport.border.contrastingPerimeterPixels}/{gateReport.border.totalPerimeterPixels}
                      </div>
                      <div className="metric-sub">
                        {gateReport.border.requiresBorder
                          ? `${(gateReport.border.overallCoverageRatio * 100).toFixed(1)}% contrasting px`
                          : "Dark bg (not required)"}
                      </div>
                    </div>
                    <div className="metric-box">
                      <div className="metric-label">DSP Spec &amp; Cap</div>
                      <div className="metric-value">
                        {gateReport.dimensions.fileKb} / {gateReport.dimensions.maxStaticKb} KB
                      </div>
                      <div className="metric-sub">
                        {gateReport.dimensions.matchedSlot
                          ? gateReport.dimensions.matchedSlot.name
                          : "Non-standard size"}
                      </div>
                    </div>
                    <div className="metric-box">
                      <div className="metric-label">Gate Latency</div>
                      <div className="metric-value">{gateReport.elapsedMs} ms</div>
                      <div className="metric-sub">vs 33.9 s Vision LLM</div>
                    </div>
                    <div className="metric-box">
                      <div className="metric-label">LLM Routing</div>
                      <div className="metric-value">
                        {gateReport.shouldSkipVisionLlm ? "Skip LLM" : "Grounded LLM"}
                      </div>
                      <div className="metric-sub">
                        {gateReport.shouldSkipVisionLlm
                          ? "Saves ~34 s + vision tokens"
                          : "Injects verified pixel JSON"}
                      </div>
                    </div>
                  </div>

                  <div className="control-row">
                    <button
                      type="button"
                      className={`toggle-chip ${zoom === 1 ? "active" : ""}`}
                      onClick={() => setZoom(1)}
                    >
                      1x Native
                    </button>
                    <button
                      type="button"
                      className={`toggle-chip ${zoom === 2 ? "active" : ""}`}
                      onClick={() => setZoom(2)}
                    >
                      2x Pixel Zoom
                    </button>
                    <button
                      type="button"
                      className={`toggle-chip ${showBorderOverlay ? "active" : ""}`}
                      onClick={() => setShowBorderOverlay((v) => !v)}
                    >
                      Border Overlay
                    </button>
                    <button
                      type="button"
                      className={`toggle-chip ${showContrastOverlay ? "active" : ""}`}
                      onClick={() => setShowContrastOverlay((v) => !v)}
                    >
                      Contrast Overlay
                    </button>
                    <button
                      type="button"
                      className={`toggle-chip ${showAlphaOverlay ? "active" : ""}`}
                      onClick={() => setShowAlphaOverlay((v) => !v)}
                    >
                      Alpha Overlay
                    </button>
                  </div>

                  <div className="xray-stage">
                    <PixelXRayCanvas
                      image={activeImage}
                      report={gateReport}
                      zoom={zoom}
                      showBorderOverlay={showBorderOverlay}
                      showContrastOverlay={showContrastOverlay}
                      showAlphaOverlay={showAlphaOverlay}
                    />
                    <div className="xray-legend">
                      <span>
                        <i className="legend-dot" style={{ background: "#dc2626" }} />
                        Failing 1px border edge
                      </span>
                      <span>
                        <i className="legend-dot" style={{ background: "#d97706" }} />
                        Low-contrast text (&lt;2.8:1)
                      </span>
                      <span>
                        <i className="legend-dot" style={{ background: "#7c3aed" }} />
                        Transparent pixels (alpha &lt; 250)
                      </span>
                    </div>
                  </div>

                  {(gateReport.border.status === "fail" || borderApplied) && (
                    <div
                      style={{
                        marginTop: 14,
                        padding: 12,
                        borderRadius: 9,
                        border: "1px solid var(--border)",
                        background: "var(--bg)",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 10,
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 13 }}>One-Click Border Fix:</strong>
                        <select
                          aria-label="Border color preset"
                          value={borderColorIdx}
                          onChange={(e) => setBorderColorIdx(Number(e.target.value))}
                        >
                          {BORDER_PRESETS.map((p, idx) => (
                            <option key={p.hex} value={idx}>
                              1px {p.label}
                            </option>
                          ))}
                        </select>
                        <button type="button" className="btn primary" onClick={handleApplyBorderFix}>
                          Add 1px Border &amp; Re-Check
                        </button>
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        {borderApplied && (
                          <>
                            <button type="button" className="btn accent" onClick={() => void handleDownloadFixedPng()}>
                              Download Fixed PNG
                            </button>
                            {selectedFixtureId !== "custom" && (
                              <button type="button" className="btn" onClick={handleResetFixture}>
                                Reset Original
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="edge-grid">
                    {gateReport.border.edges.map((e) => {
                      const failed = gateReport.border.requiresBorder && gateReport.border.missingEdges.includes(e.edge);
                      return (
                        <div key={e.edge} className={`edge-cell ${failed ? "fail" : "pass"}`}>
                          <div style={{ fontWeight: 700, textTransform: "uppercase", marginBottom: 2 }}>{e.edge} edge</div>
                          <div>
                            {e.contrastingPixels}/{e.totalPixels} px ({Math.round(e.coverageRatio * 100)}%)
                          </div>
                          <div style={{ color: "var(--ink-faint)", fontSize: 11 }}>
                            max contrast {e.maxContrastVsWhite.toFixed(2)}:1
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="card">
                  <div className="card-header">
                    <h3 className="card-title">Deterministic Gate Breakdown</h3>
                    <span className="pill neutral">5 exact pixel &amp; spec checks</span>
                  </div>

                  <div className="check-row">
                    <div className="check-row-head">
                      <span className="check-row-title">1. Background &amp; 1px Border</span>
                      <span className={`pill ${gateReport.border.status}`}>{gateReport.border.status.toUpperCase()}</span>
                    </div>
                    <p className="check-row-body">{gateReport.border.summary}</p>
                    {gateReport.border.fixSuggestion && <div className="check-fix">Fix: {gateReport.border.fixSuggestion}</div>}
                  </div>

                  <div className="check-row">
                    <div className="check-row-head">
                      <span className="check-row-title">2. Dimensions &amp; Locale File Weight</span>
                      <span className={`pill ${gateReport.dimensions.status}`}>
                        {gateReport.dimensions.status.toUpperCase()}
                      </span>
                    </div>
                    <p className="check-row-body">{gateReport.dimensions.summary}</p>
                    {gateReport.dimensions.fixSuggestion && (
                      <div className="check-fix">Fix: {gateReport.dimensions.fixSuggestion}</div>
                    )}
                  </div>

                  <div className="check-row">
                    <div className="check-row-head">
                      <span className="check-row-title">3. Opaque Canvas (Alpha Transparency)</span>
                      <span className={`pill ${gateReport.transparency.status}`}>
                        {gateReport.transparency.status.toUpperCase()}
                      </span>
                    </div>
                    <p className="check-row-body">{gateReport.transparency.summary}</p>
                    {gateReport.transparency.fixSuggestion && (
                      <div className="check-fix">Fix: {gateReport.transparency.fixSuggestion}</div>
                    )}
                  </div>

                  <div className="check-row">
                    <div className="check-row-head">
                      <span className="check-row-title">4. Local Micro-Text &amp; Disclaimer Contrast</span>
                      <span className={`pill ${gateReport.contrast.status}`}>{gateReport.contrast.status.toUpperCase()}</span>
                    </div>
                    <p className="check-row-body">{gateReport.contrast.summary}</p>
                    {gateReport.contrast.fixSuggestion && (
                      <div className="check-fix">Fix: {gateReport.contrast.fixSuggestion}</div>
                    )}
                  </div>

                  <div className="check-row" style={{ marginBottom: 0 }}>
                    <div className="check-row-head">
                      <span className="check-row-title">5. Image Sharpness (Laplacian Variance)</span>
                      <span className={`pill ${gateReport.sharpness.status}`}>
                        {gateReport.sharpness.status.toUpperCase()}
                      </span>
                    </div>
                    <p className="check-row-body">{gateReport.sharpness.summary}</p>
                    {gateReport.sharpness.fixSuggestion && (
                      <div className="check-fix">Fix: {gateReport.sharpness.fixSuggestion}</div>
                    )}
                  </div>
                </div>

                <div className="card">
                  <div className="card-header">
                    <div>
                      <h3 className="card-title">Grounded Context Payload for Claude Vision</h3>
                      <div style={{ fontSize: 12, color: "var(--ink-faint)" }}>
                        Injected as verified telemetry so the vision model never overrides exact pixel measurements
                      </div>
                    </div>
                    <button type="button" className="btn small" onClick={() => void handleCopyPayload()}>
                      {copiedPayload ? "Copied JSON" : "Copy JSON"}
                    </button>
                  </div>
                  <pre className="code-block">{JSON.stringify(gateReport.llmContextPayload, null, 2)}</pre>
                </div>
              </section>
            </div>
          </>
        )}

        {tab === "evals" && (
          <>
            <div className="hero-banner">
              <div>
                <h1>24-Case Eval Harness &amp; Per-Brand Calibration Isolation</h1>
                <p>
                  Measures Vision-Only vs. Deterministic Pre-Gate + Vision Hybrid across 24 labeled Amazon DSP cases
                  spanning 4 agencies and 8 brands, and proves why unscoped "Amazon Approved" clicks cause cross-tenant
                  regressions without customer memory isolation.
                </p>
              </div>
              <span className="pill pass">
                False passes: {evalReport.visionOnly.falsePasses} -&gt; {evalReport.hybrid.falsePasses}
              </span>
            </div>

            <div className="grid-equal" style={{ marginBottom: 18 }}>
              <div className="card">
                <div className="card-header">
                  <h2 className="card-title">Vision-Only Baseline (Unstructured LLM)</h2>
                  <span className="pill fail">{evalReport.visionOnly.falsePasses} False Passes</span>
                </div>
                <div className="metrics-grid" style={{ marginBottom: 0 }}>
                  <div className="metric-box">
                    <div className="metric-label">Accuracy</div>
                    <div className="metric-value">{evalReport.visionOnly.accuracy}%</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Reject Recall</div>
                    <div className="metric-value">{evalReport.visionOnly.recallReject}%</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Avg Latency</div>
                    <div className="metric-value">{evalReport.visionOnly.avgLatencySec}s</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Vision Calls</div>
                    <div className="metric-value">{evalReport.visionOnly.visionCallsMade}/24</div>
                  </div>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h2 className="card-title">Deterministic Pre-Gate + Vision Hybrid</h2>
                  <span className="pill pass">{evalReport.hybrid.falsePasses} False Passes</span>
                </div>
                <div className="metrics-grid" style={{ marginBottom: 0 }}>
                  <div className="metric-box">
                    <div className="metric-label">Accuracy</div>
                    <div className="metric-value">{evalReport.hybrid.accuracy}%</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Reject Recall</div>
                    <div className="metric-value">{evalReport.hybrid.recallReject}%</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Avg Latency</div>
                    <div className="metric-value">{evalReport.hybrid.avgLatencySec}s</div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">Calls Saved</div>
                    <div className="metric-value">{evalReport.hybrid.visionCallsSaved}/24</div>
                  </div>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Scoped Feedback Calibration &amp; Regression Gate</h2>
                  <div style={{ fontSize: 12, color: "var(--ink-faint)" }}>
                    Test what happens when a media buyer clicks "Amazon Approved" on a real exception and the system
                    tries to calibrate future checks
                  </div>
                </div>
                <span
                  className={`pill ${
                    calibrationImpact.gateDecision === "commit" ? "pass" : "fail"
                  }`}
                >
                  {calibrationImpact.gateDecision === "commit"
                    ? "REGRESSION GATE: COMMIT"
                    : "REGRESSION GATE: BLOCKED"}
                </span>
              </div>

              <div className="control-row">
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-muted)" }}>Amazon Outcome:</span>
                {PRESET_FEEDBACK_SCENARIOS.map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    className={`toggle-chip ${selectedFeedbackId === sc.id ? "active" : ""}`}
                    onClick={() => setSelectedFeedbackId(sc.id)}
                  >
                    {sc.brand} ({sc.category})
                  </button>
                ))}
              </div>

              <div className="control-row">
                <span style={{ fontSize: 12, fontWeight: 700, color: "var(--ink-muted)" }}>Calibration Scope:</span>
                <button
                  type="button"
                  className={`toggle-chip ${calibrationMode === "global" ? "active" : ""}`}
                  onClick={() => setCalibrationMode("global")}
                >
                  Global Category Calibration (Unscoped)
                </button>
                <button
                  type="button"
                  className={`toggle-chip ${calibrationMode === "brand" ? "active" : ""}`}
                  onClick={() => setCalibrationMode("brand")}
                >
                  Agency + Brand + Locale Isolated Memory
                </button>
              </div>

              <div className="callout">
                <strong>Recorded Feedback Event:</strong> {activeFeedback.agency} / {activeFeedback.brand} (
                {LOCALE_SPECS[activeFeedback.locale].label}) — Amazon Decision:{" "}
                <strong>{activeFeedback.amazonDecision.toUpperCase()}</strong> on {activeFeedback.category}.{" "}
                <em>"{activeFeedback.reason}"</em>
              </div>

              <div className="metrics-grid">
                <div className="metric-box">
                  <div className="metric-label">Target Cases Fixed</div>
                  <div className="metric-value">{calibrationImpact.targetFixedCount}</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Cross-Tenant Regressions</div>
                  <div
                    className="metric-value"
                    style={{
                      color:
                        calibrationImpact.crossTenantRegressions.length > 0 ? "var(--fail)" : "var(--pass)",
                    }}
                  >
                    {calibrationImpact.crossTenantRegressions.length}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Suite Accuracy</div>
                  <div className="metric-value">
                    {calibrationImpact.beforeAccuracy}% -&gt; {calibrationImpact.afterAccuracy}%
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">False Passes</div>
                  <div className="metric-value">
                    {calibrationImpact.beforeFalsePasses} -&gt; {calibrationImpact.afterFalsePasses}
                  </div>
                </div>
              </div>

              {calibrationImpact.crossTenantRegressions.length > 0 ? (
                <div className="callout fail">
                  <strong>Cross-tenant leakage caught by regression gate:</strong>
                  <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                    {calibrationImpact.crossTenantRegressions.map((r) => (
                      <li key={r.caseId} style={{ marginBottom: 4 }}>
                        <strong>
                          {r.caseId} ({r.agency} / {r.brand}):
                        </strong>{" "}
                        {r.why}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="callout pass">
                  <strong>Zero cross-tenant regressions.</strong> Memory update is strictly scoped to{" "}
                  <strong>
                    {activeFeedback.agency} / {activeFeedback.brand} ({LOCALE_SPECS[activeFeedback.locale].label})
                  </strong>
                  , lifting suite accuracy from {calibrationImpact.beforeAccuracy}% to{" "}
                  {calibrationImpact.afterAccuracy}% with 0 false passes across every other brand.
                </div>
              )}
            </div>

            <div className="card">
              <div className="card-header">
                <h2 className="card-title">All 24 Eval Cases (Live Pixel Fixtures + Semantic Scenarios)</h2>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className={`toggle-chip ${evalFilter === "all" ? "active" : ""}`}
                    onClick={() => setEvalFilter("all")}
                  >
                    All 24 cases
                  </button>
                  <button
                    type="button"
                    className={`toggle-chip ${evalFilter === "disagreements" ? "active" : ""}`}
                    onClick={() => setEvalFilter("disagreements")}
                  >
                    Disagreements only ({evalReport.cases.filter((c) => c.visionOnlyPred !== c.hybridPred).length})
                  </button>
                </div>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Brand / Locale</th>
                      <th>Scenario</th>
                      <th>Truth</th>
                      <th>Vision-Only</th>
                      <th>Hybrid Gate</th>
                      <th>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEvalCases.map((o) => (
                      <tr key={o.evalCase.id}>
                        <td style={{ fontFamily: "var(--mono)", fontWeight: 600 }}>{o.evalCase.id}</td>
                        <td>
                          <strong>{o.evalCase.brand}</strong>
                          <div style={{ fontSize: 11, color: "var(--ink-faint)" }}>
                            {o.evalCase.agency} · {LOCALE_SPECS[o.evalCase.locale].label}
                          </div>
                        </td>
                        <td>
                          <div>{o.evalCase.title}</div>
                          <span className="pill neutral" style={{ marginTop: 4 }}>
                            {o.evalCase.category}
                          </span>
                        </td>
                        <td>
                          <span className={`pill ${o.evalCase.groundTruth === "approve" ? "pass" : "fail"}`}>
                            {o.evalCase.groundTruth.toUpperCase()}
                          </span>
                        </td>
                        <td>
                          <span className={`pill ${o.visionCorrect ? "pass" : "fail"}`}>
                            {o.visionOnlyPred.toUpperCase()} {o.visionCorrect ? "" : "(ERR)"}
                          </span>
                        </td>
                        <td>
                          <span className={`pill ${o.hybridCorrect ? "pass" : "fail"}`}>
                            {o.hybridPred.toUpperCase()} {o.hybridSkippedVision ? "· <10ms" : ""}
                          </span>
                        </td>
                        <td style={{ color: "var(--ink-muted)", maxWidth: 320 }}>
                          {o.visionCorrect ? o.evalCase.hybridNote : o.evalCase.visionOnlyNote}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {tab === "repro" && (
          <>
            <div className="hero-banner">
              <div>
                <h1>Live Reproduction on ad-policy-checker.gigico.ai (2026-12-20)</h1>
                <p>
                  We tested Gigi's public Ad Policy Checker on a realistic 300x250 supplement banner with a pure #FFFFFF
                  background and zero border. Claude accurately caught all 4 semantic copy and star-rating violations,
                  but hallucinated a visible border around the white canvas.
                </p>
              </div>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setSelectedFixtureId("repro-borderless-white");
                  setTab("gate");
                }}
              >
                Inspect This Exact PNG in Pixel X-Ray
              </button>
            </div>

            <div className="grid-equal">
              <div className="card">
                <div className="card-header">
                  <h2 className="card-title">1. Exact Test Input Uploaded</h2>
                  <span className="pill fail">0 / 1,096 non-white edge pixels</span>
                </div>
                <div
                  style={{
                    background: "#e2e8f0",
                    padding: 18,
                    borderRadius: 9,
                    display: "flex",
                    justifyContent: "center",
                    marginBottom: 12,
                  }}
                >
                  <img
                    src={`${baseUrl}evidence/test-dsp-banner-300x250.png`}
                    alt="test-dsp-banner-300x250.png uploaded to Gigi Ad Policy Checker"
                    style={{ width: 300, height: 250, display: "block" }}
                  />
                </div>
                <p style={{ margin: "0 0 8px", color: "var(--ink-muted)" }}>
                  Verified in Node/Python by reading every pixel along row y=0, row y=249, column x=0, and column x=299
                  of <code>test-dsp-banner-300x250.png</code> (11,532 bytes):
                </p>
                <pre className="code-block">
{`Size: 300x250
Total perimeter pixels: 1096
Non-white edge pixels (r<255 || g<255 || b<255): 0
Inset background luminance: 0.996 (requires 1px border)
Disclaimer text color: rgb(210, 210, 210) on #FFFFFF (1.54:1 WCAG)`}
                </pre>
                <div className="callout pass" style={{ marginTop: 12 }}>
                  <strong>What Gigi got right:</strong> Claude Vision cleanly caught all 4 semantic violations
                  (prohibited health claim "Cures fatigue fast", unsubstantiated "#1 Best Seller", third-party "4.9/5"
                  star graphic, and "Results guaranteed in 24 hours") and correctly verified the 300x250 / 40 KB spec.
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h2 className="card-title">2. Live Output from ad-policy-checker.gigico.ai</h2>
                  <span className="pill warn">33.9 s POST /api/analyze</span>
                </div>
                <img
                  src={`${baseUrl}evidence/gigi-border-bug.png`}
                  alt="Screenshot of ad-policy-checker.gigico.ai passing Background & Border"
                  className="evidence-img"
                />
                <div className="callout fail" style={{ marginTop: 12 }}>
                  <strong>Observed hallucination under Background &amp; Border (Pass):</strong> "The background is
                  white/near-white. However, the creative has a visible border/frame enclosing the content, which
                  satisfies the border requirement for light backgrounds."
                </div>
                <p style={{ margin: "8px 0 0", color: "var(--ink-muted)" }}>
                  Vision encoders downsample and pad images and frequently confuse the preview container edge for an
                  in-asset 1px border. Moving this check to 30 lines of pixel code eliminates the bug permanently.
                </p>
              </div>
            </div>

            <div className="card" style={{ marginTop: 18 }}>
              <div className="card-header">
                <h2 className="card-title">3. Drop-In Deterministic Fix for POST /api/analyze</h2>
                <span className="pill accent">Zero dependencies · &lt;5 ms</span>
              </div>
              <pre className="code-block">{DROPIN_SNIPPET}</pre>
            </div>
          </>
        )}

        {tab === "method" && (
          <>
            <div className="hero-banner">
              <div>
                <h1>Method, Routing Boundary, and Honest Limits</h1>
                <p>
                  Drawing a crisp line between what deterministic code executes with 100% repeatability and what a
                  vision LLM reasons about semantically.
                </p>
              </div>
            </div>

            <div className="card">
              <h2 className="card-title" style={{ marginBottom: 10 }}>
                Policy Category Routing: Deterministic Code vs. Vision LLM
              </h2>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Amazon DSP Policy Category</th>
                      <th>Owner</th>
                      <th>Deterministic Code (&lt;15 ms)</th>
                      <th>Vision LLM (Claude)</th>
                      <th>Why This Boundary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {POLICY_ROUTING_MAP.map((row) => (
                      <tr key={row.category}>
                        <td style={{ fontWeight: 700 }}>{row.category}</td>
                        <td>
                          <span
                            className={`pill ${
                              row.owner === "deterministic"
                                ? "pass"
                                : row.owner === "hybrid"
                                  ? "accent"
                                  : "neutral"
                            }`}
                          >
                            {row.owner.toUpperCase()}
                          </span>
                        </td>
                        <td>{row.deterministicCheck}</td>
                        <td>{row.llmCheck}</td>
                        <td style={{ color: "var(--ink-muted)" }}>{row.why}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid-equal" style={{ marginTop: 18 }}>
              <div className="card">
                <h2 className="card-title" style={{ marginBottom: 10 }}>
                  Supported Amazon DSP Display Slots
                </h2>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Slot</th>
                        <th>Pixels</th>
                        <th>Placement</th>
                      </tr>
                    </thead>
                    <tbody>
                      {AMAZON_DSP_SLOTS.map((s) => (
                        <tr key={s.id}>
                          <td style={{ fontWeight: 600 }}>{s.name}</td>
                          <td style={{ fontFamily: "var(--mono)" }}>
                            {s.width}x{s.height}
                          </td>
                          <td style={{ color: "var(--ink-muted)" }}>{s.placement}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <h2 className="card-title" style={{ marginBottom: 10 }}>
                  What This Demo Does Not Do (Honest Limits)
                </h2>
                <ul style={{ margin: "0 0 0 18px", padding: 0, color: "var(--ink-muted)" }}>
                  <li style={{ marginBottom: 8 }}>
                    <strong>No live Vision LLM call in the browser:</strong> Semantic categories (health/cure claims,
                    unsubstantiated "#1 Best Seller" badges, official Amazon dynamic star widget verification, and
                    brand identity) still require Claude Vision. This demo covers the deterministic half and shows the
                    structured JSON payload that should ground the LLM call.
                  </li>
                  <li style={{ marginBottom: 8 }}>
                    <strong>Static display images only:</strong> Video frame extraction, audio compliance, and animated
                    GIF flash-cadence checks are outside this static browser build.
                  </li>
                  <li style={{ marginBottom: 8 }}>
                    <strong>Local contrast heuristic:</strong> Tile-based contrast scanning flags fine light-gray text
                    clusters (&lt;2.8:1 WCAG) without running full OCR, so subtle watermark graphics can occasionally
                    trigger a warning.
                  </li>
                  <li>
                    <strong>Eval suite scope:</strong> The 24-case eval harness executes the real deterministic pixel
                    gate on every fixture-backed image, while Vision-Only baseline entries model the real border
                    hallucination reproduced on <code>ad-policy-checker.gigico.ai</code> plus documented spec edge
                    cases. Independent prototype, not affiliated with Gigi Media Corp.
                  </li>
                </ul>
              </div>
            </div>
          </>
        )}
      </main>

      <footer className="footer">
        <div className="footer-inner">
          <span>
            Independent prototype by Robin Zhong — built after testing{" "}
            <a href="https://ad-policy-checker.gigico.ai/" target="_blank" rel="noreferrer">
              ad-policy-checker.gigico.ai
            </a>
          </span>
          <span>
            <a href="https://github.com/RobOHt/dsp-creative-gate" target="_blank" rel="noreferrer">
              github.com/RobOHt/dsp-creative-gate
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
};
