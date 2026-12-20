import React, { useEffect, useRef } from "react";
import type { DeterministicGateReport, RgbaImage } from "../../../src/core/pixelChecks";

interface Props {
  image: RgbaImage;
  report: DeterministicGateReport;
  zoom: 1 | 2;
  showBorderOverlay: boolean;
  showContrastOverlay: boolean;
  showAlphaOverlay: boolean;
}

export async function rgbaImageToPngBlob(img: RgbaImage): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D context unavailable");
  const imageData = ctx.createImageData(img.width, img.height);
  imageData.data.set(img.data);
  ctx.putImageData(imageData, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Failed to export PNG blob"));
    }, "image/png");
  });
}

export const PixelXRayCanvas: React.FC<Props> = ({
  image,
  report,
  zoom,
  showBorderOverlay,
  showContrastOverlay,
  showAlphaOverlay,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scale = zoom;
    canvas.width = image.width * scale;
    canvas.height = image.height * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Render native 1x pixels onto an offscreen canvas first so scaling stays sharp
    const src = document.createElement("canvas");
    src.width = image.width;
    src.height = image.height;
    const sctx = src.getContext("2d");
    if (!sctx) return;
    const idata = sctx.createImageData(image.width, image.height);
    idata.data.set(image.data);
    sctx.putImageData(idata, 0, 0);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);

    // 1. Failing perimeter border pixels overlay
    if (showBorderOverlay && report.border.requiresBorder && report.border.status === "fail") {
      ctx.fillStyle = "rgba(220, 38, 38, 0.92)";
      const thickness = Math.max(2, scale * 2);
      for (const edge of report.border.edges) {
        if (!report.border.missingEdges.includes(edge.edge)) continue;
        for (const [px, py] of edge.failingCoords) {
          const dx = edge.edge === "right" ? px * scale - (thickness - scale) : px * scale;
          const dy = edge.edge === "bottom" ? py * scale - (thickness - scale) : py * scale;
          ctx.fillRect(
            dx,
            dy,
            edge.edge === "left" || edge.edge === "right" ? thickness : scale,
            edge.edge === "top" || edge.edge === "bottom" ? thickness : scale,
          );
        }
      }
    }

    // 2. Transparent pixels overlay
    if (showAlphaOverlay && report.transparency.transparentPixels > 0) {
      ctx.fillStyle = "rgba(124, 58, 237, 0.65)";
      for (const [px, py] of report.transparency.sampleCoords) {
        ctx.fillRect(px * scale, py * scale, scale, scale);
      }
    }

    // 3. Low-contrast text / disclaimer regions overlay
    if (showContrastOverlay && report.contrast.lowContrastRegions.length > 0) {
      for (const r of report.contrast.lowContrastRegions) {
        ctx.save();
        ctx.strokeStyle = "#d97706";
        ctx.lineWidth = Math.max(1.5, scale);
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(r.x * scale, r.y * scale, r.width * scale, r.height * scale);
        ctx.setLineDash([]);
        const label = `${r.contrastRatio.toFixed(2)}:1`;
        ctx.font = `600 ${Math.max(10, 10 * scale)}px ui-monospace, monospace`;
        const tw = ctx.measureText(label).width;
        const lx = r.x * scale;
        const ly = Math.max(14, r.y * scale - 4);
        ctx.fillStyle = "#b45309";
        ctx.fillRect(lx, ly - 12, tw + 8, 14);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(label, lx + 4, ly - 2);
        ctx.restore();
      }
    }
  }, [image, report, zoom, showBorderOverlay, showContrastOverlay, showAlphaOverlay]);

  return (
    <canvas
      ref={canvasRef}
      className="xray-canvas"
      aria-label={`Pixel X-Ray for ${image.fileName}`}
    />
  );
};
