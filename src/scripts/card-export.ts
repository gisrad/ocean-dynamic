/**
 * Broadcast PNG Card Exporter (16:9 & 4:5) for Pilar 1 & Pilar 2,
 * plus F6 Client-Side WebM Story Video Recorder (1280x720 @ 30fps).
 */

import {
  classifyWaveBmkg,
  formatWaveRange,
  formatWaveValue,
  formatTempDelta,
  getColorbarTicks,
  WAVE_BROADCAST_GRADIENT,
  WAVE_CRAMERI_GRADIENT,
  type BmkgKey,
  type CoastalPeakCorridor,
  type PillarMode,
  type RobRisk,
  type SstRegionData,
  type SstUnit,
  type UnitSystem,
  type WavePaletteMode
} from './ocean-shared';
import {
  buildSstHeadline,
  formatAbsTemp,
  normalizeSstInfo,
  renderSstToCanvas
} from './sst-chart';

export interface WaveExportSnapshot {
  mapCanvas: HTMLCanvasElement;
  particleCanvas?: HTMLCanvasElement | null;
  particlesEnabled: boolean;
  regionKey: string;
  regionName: string;
  headlineTitle: string;
  headlineSubtitle: string;
  headlineSummary: string;
  bmkgKey: BmkgKey;
  robRisk: RobRisk;
  clockDay: string;
  clockTime: string;
  clockSource: string;
  act2Active: boolean;
  unit: UnitSystem;
  palette: WavePaletteMode;
  corridors: CoastalPeakCorridor[];
  projectPoint: (lonLat: [number, number]) => { x: number; y: number } | null;
}

export interface SstExportSnapshot {
  regionData: SstRegionData;
  unit: SstUnit;
  showP90: boolean;
}

const FONT_SERIF = '"Newsreader", Georgia, "Times New Roman", serif';
const FONT_SANS = '"Overused Grotesk", "Schibsted Grotesk", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const BMKG_PILL_STYLES: Record<
  BmkgKey,
  { bg: string; border: string; text: string; accent: string; label: string }
> = {
  tenang: { bg: '#16324F', border: '#3879B8', text: '#E2F0FF', accent: '#1E5683', label: 'Tenang' },
  rendah: { bg: '#0E3B3A', border: '#18A89E', text: '#D7FAF6', accent: '#18A89E', label: 'Rendah' },
  sedang: { bg: '#143B24', border: '#2EC46B', text: '#DCFCE7', accent: '#2EC46B', label: 'Sedang' },
  tinggi: { bg: '#F5A623', border: '#F5A623', text: '#0E1216', accent: '#F5A623', label: 'Tinggi' },
  'sangat-tinggi': {
    bg: '#C81E1E',
    border: '#EF4444',
    text: '#FFFFFF',
    accent: '#D92626',
    label: 'Sangat Tinggi'
  },
  ekstrem: {
    bg: '#7A1FA2',
    border: '#D946EF',
    text: '#FFFFFF',
    accent: '#D946EF',
    label: 'Ekstrem'
  }
};

const ROB_PILL_STYLES: Record<
  RobRisk,
  { bg: string; border: string; text: string; label: string }
> = {
  rendah: { bg: '#0E3B3A', border: '#18A89E', text: '#D7FAF6', label: 'Rob Rendah' },
  waspada: { bg: '#3D2906', border: '#F5A623', text: '#FFE09E', label: 'Waspada Rob' },
  siaga: { bg: '#4A1216', border: '#D92626', text: '#FFD6D9', label: 'Siaga Banjir Rob' }
};

function sanitizeSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'indonesia'
  );
}

async function waitForFontsReady(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts?.ready) return;
  await Promise.race([
    document.fonts.ready.then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 350))
  ]);
}

function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png'): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Gagal membuat berkas gambar dari kanvas.'));
    }, type);
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
    } else {
      if (line) {
        lines.push(line);
        line = word;
      } else {
        lines.push(word);
        line = '';
      }
      if (lines.length === maxLines - 1 && i < words.length - 1) {
        let rest = [line, ...words.slice(i + 1)].filter(Boolean).join(' ');
        while (rest.length > 3 && ctx.measureText(`${rest}…`).width > maxWidth) {
          rest = rest.slice(0, -1).trimEnd();
        }
        lines.push(`${rest}…`);
        return lines;
      }
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

function parseCssGradientStops(cssGradient: string): Array<{ offset: number; color: string }> {
  const matches = cssGradient.matchAll(/(#[0-9a-fA-F]{6})\s+(\d+(?:\.\d+)?)%/g);
  const stops: Array<{ offset: number; color: string }> = [];
  for (const m of matches) {
    stops.push({
      color: m[1],
      offset: Math.max(0, Math.min(1, Number.parseFloat(m[2]) / 100))
    });
  }
  return stops;
}

function drawWaveBrandMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string
): void {
  const scale = size / 24;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.75;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(2, 15);
  ctx.bezierCurveTo(4.4, 11.4, 7.4, 9.6, 10.8, 9.6);
  ctx.bezierCurveTo(13.5, 9.6, 15.3, 11, 17, 12.5);
  ctx.bezierCurveTo(18.4, 13.7, 19.8, 14.6, 22, 14.2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(2, 19.2);
  ctx.bezierCurveTo(5, 17.2, 8, 16.7, 11.2, 17.7);
  ctx.bezierCurveTo(13.6, 18.5, 15.6, 19.3, 18.5, 19);
  ctx.bezierCurveTo(19.9, 18.9, 21, 18.4, 22, 17.8);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(9.5, 6.8);
  ctx.bezierCurveTo(11.3, 6.0, 13.3, 6.1, 15.0, 7.2);
  ctx.stroke();
  ctx.restore();
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  style: { bg: string; border: string; text: string },
  s: number
): number {
  ctx.save();
  ctx.font = `600 ${Math.round(12 * s)}px ${FONT_MONO}`;
  const textW = ctx.measureText(label).width;
  const padX = 10 * s;
  const w = textW + padX * 2;
  const h = 26 * s;

  ctx.fillStyle = style.bg;
  ctx.strokeStyle = style.border;
  ctx.lineWidth = 1.2 * s;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 5 * s);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = style.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + padX, y + h / 2 + 0.5 * s);
  ctx.restore();
  return w;
}

interface CoverCrop {
  srcW: number;
  srcH: number;
  cssW: number;
  cssH: number;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
}

function computeCoverCrop(canvas: HTMLCanvasElement, dstW: number, dstH: number): CoverCrop | null {
  const srcW = canvas.width;
  const srcH = canvas.height;
  if (srcW <= 0 || srcH <= 0) return null;

  const cssW = canvas.clientWidth || srcW;
  const cssH = canvas.clientHeight || srcH;
  const srcAspect = srcW / srcH;
  const dstAspect = dstW / dstH;

  let cropW = srcW;
  let cropH = srcH;
  let cropX = 0;
  let cropY = 0;

  if (srcAspect > dstAspect) {
    cropH = srcH;
    cropW = srcH * dstAspect;
    cropX = (srcW - cropW) / 2;
  } else {
    cropW = srcW;
    cropH = srcW / dstAspect;
    cropY = (srcH - cropH) / 2;
  }

  return { srcW, srcH, cssW, cssH, cropX, cropY, cropW, cropH };
}

function mapPointThroughCrop(
  projectPoint: (lonLat: [number, number]) => { x: number; y: number } | null,
  lonLat: [number, number],
  crop: CoverCrop,
  dstW: number,
  dstH: number
): { x: number; y: number } | null {
  const pt = projectPoint(lonLat);
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
  const pxSrc = pt.x * (crop.srcW / crop.cssW);
  const pySrc = pt.y * (crop.srcH / crop.cssH);
  return {
    x: ((pxSrc - crop.cropX) / crop.cropW) * dstW,
    y: ((pySrc - crop.cropY) / crop.cropH) * dstH
  };
}

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function boxesOverlap(a: RectBox, b: RectBox, pad = 6): boolean {
  return !(
    a.x + a.w + pad < b.x ||
    b.x + b.w + pad < a.x ||
    a.y + a.h + pad < b.y ||
    b.y + b.h + pad < a.y
  );
}

/**
 * Composites a complete Pilar 1 Broadcast Wave Frame onto a target 2D canvas.
 * Shared by both exportPngCard (1920x1080 / 1080x1350) and recordStoryVideo (1280x720).
 */
function composeWaveBroadcastFrame(
  ctx: CanvasRenderingContext2D,
  dstW: number,
  dstH: number,
  snap: WaveExportSnapshot
): void {
  const isPortrait = dstH > dstW;
  const s = isPortrait ? dstW / 1080 : dstW / 1280;
  const margin = Math.round(28 * s);

  // 1. Dark ocean base + map & particle canvas cover-cropped
  ctx.save();
  ctx.fillStyle = '#0E1216';
  ctx.fillRect(0, 0, dstW, dstH);

  const crop = computeCoverCrop(snap.mapCanvas, dstW, dstH);
  if (crop) {
    try {
      ctx.drawImage(
        snap.mapCanvas,
        crop.cropX,
        crop.cropY,
        crop.cropW,
        crop.cropH,
        0,
        0,
        dstW,
        dstH
      );
    } catch {
      // Canvas unavailable or zero-sized; dark base remains
    }

    if (
      snap.particlesEnabled &&
      snap.particleCanvas &&
      snap.particleCanvas.width > 0 &&
      snap.particleCanvas.height > 0
    ) {
      const pW = snap.particleCanvas.width;
      const pH = snap.particleCanvas.height;
      const u0 = crop.cropX / crop.srcW;
      const v0 = crop.cropY / crop.srcH;
      const uw = crop.cropW / crop.srcW;
      const vh = crop.cropH / crop.srcH;
      try {
        ctx.drawImage(
          snap.particleCanvas,
          u0 * pW,
          v0 * pH,
          uw * pW,
          vh * pH,
          0,
          0,
          dstW,
          dstH
        );
      } catch {
        // Ignore transient particle canvas read errors
      }
    }
  }

  // Subtle top & bottom broadcast vignette for crisp HUD contrast
  const topGrad = ctx.createLinearGradient(0, 0, 0, 230 * s);
  topGrad.addColorStop(0, 'rgba(7, 13, 20, 0.56)');
  topGrad.addColorStop(1, 'rgba(7, 13, 20, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, dstW, 230 * s);

  const botGrad = ctx.createLinearGradient(0, dstH - 170 * s, 0, dstH);
  botGrad.addColorStop(0, 'rgba(7, 13, 20, 0)');
  botGrad.addColorStop(1, 'rgba(7, 13, 20, 0.88)');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, dstH - 170 * s, dstW, 170 * s);

  // Measure Broadcast Card & Clock Card rectangles early for corridor label avoidance
  const clockW = Math.round((isPortrait ? 310 : 258) * s);
  const clockH = Math.round(112 * s);
  const clockBox: RectBox = {
    x: dstW - margin - clockW,
    y: margin,
    w: clockW,
    h: clockH
  };

  const cardW = isPortrait ? dstW - margin * 2 - clockW - Math.round(18 * s) : Math.round(456 * s);
  ctx.font = `700 ${Math.round(21 * s)}px ${FONT_SANS}`;
  const titleLines = wrapCanvasLines(ctx, snap.headlineTitle, cardW - 44 * s, 2);
  ctx.font = `600 ${Math.round(14 * s)}px ${FONT_SANS}`;
  const subLines = wrapCanvasLines(ctx, snap.headlineSubtitle, cardW - 44 * s, 2);
  ctx.font = `400 ${Math.round(12.5 * s)}px ${FONT_SANS}`;
  const sumLines = wrapCanvasLines(ctx, snap.headlineSummary, cardW - 44 * s, 2);

  const cardH = Math.round(
    (44 + titleLines.length * 26 + subLines.length * 19 + sumLines.length * 17 + 44) * s
  );
  const cardBox: RectBox = { x: margin, y: margin, w: cardW, h: cardH };

  const bottomSafeY = dstH - Math.round(118 * s);

  // 2. Act 2 Glowing Coastal Corridors & Callouts
  if (snap.act2Active && crop && snap.corridors.length > 0) {
    const occupiedBoxes: RectBox[] = [
      cardBox,
      clockBox,
      { x: 0, y: bottomSafeY, w: dstW, h: dstH - bottomSafeY }
    ];

    for (const corridor of snap.corridors) {
      const segs =
        Array.isArray(corridor.segments) && corridor.segments.length > 0
          ? corridor.segments
          : [corridor.coordinates];
      const bmkgInfo = classifyWaveBmkg(corridor.peakHs);

      for (const seg of segs) {
        const pts = seg
          .map((ll) => mapPointThroughCrop(snap.projectPoint, ll, crop, dstW, dstH))
          .filter((p): p is { x: number; y: number } => p !== null);

        if (pts.length >= 2) {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          // Outer glow stroke
          ctx.beginPath();
          pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
          ctx.strokeStyle = bmkgInfo.color;
          ctx.globalAlpha = 0.34;
          ctx.lineWidth = 10 * s;
          ctx.stroke();

          // Inner crisp stroke
          ctx.globalAlpha = 0.96;
          ctx.lineWidth = 3.2 * s;
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Draw corridor callout badges with simple overlap resolution
    for (const corridor of snap.corridors) {
      const anchor = mapPointThroughCrop(
        snap.projectPoint,
        corridor.labelAnchor,
        crop,
        dstW,
        dstH
      );
      if (!anchor) continue;
      if (
        anchor.x < -20 ||
        anchor.x > dstW + 20 ||
        anchor.y < -20 ||
        anchor.y > dstH + 20
      ) {
        continue;
      }

      const bmkgInfo = classifyWaveBmkg(corridor.peakHs);
      const valStr =
        Math.abs(corridor.rangeMaxHs - corridor.rangeMinHs) >= 0.2
          ? formatWaveRange(corridor.rangeMinHs, corridor.rangeMaxHs, snap.unit)
          : formatWaveValue(corridor.peakHs, snap.unit);
      const line1 = corridor.shortName.toUpperCase();
      const line2 = `${valStr} · ${bmkgInfo.label}`;

      ctx.font = `700 ${Math.round(11 * s)}px ${FONT_MONO}`;
      const w1 = ctx.measureText(line1).width;
      ctx.font = `600 ${Math.round(11.5 * s)}px ${FONT_SANS}`;
      const w2 = ctx.measureText(line2).width;

      const bw = Math.round(Math.max(w1, w2) + 24 * s);
      const bh = Math.round(42 * s);

      let bx = Math.round(anchor.x + corridor.labelOffset[0] * 0.95 * s - bw / 2);
      let by = Math.round(anchor.y + corridor.labelOffset[1] * 0.95 * s - bh / 2);
      bx = Math.max(margin, Math.min(dstW - margin - bw, bx));
      by = Math.max(margin, Math.min(bottomSafeY - bh - 6 * s, by));

      const candidateOffsets = [0, -bh - 8 * s, bh + 8 * s, -2 * (bh + 8 * s), 2 * (bh + 8 * s)];
      let placedBox: RectBox | null = null;
      for (const dy of candidateOffsets) {
        const testBox: RectBox = {
          x: bx,
          y: Math.max(margin, Math.min(bottomSafeY - bh - 6 * s, by + dy)),
          w: bw,
          h: bh
        };
        if (!occupiedBoxes.some((occ) => boxesOverlap(testBox, occ, 6 * s))) {
          placedBox = testBox;
          break;
        }
      }
      if (!placedBox) continue; // Skip crowded label rather than overlapping HUD
      occupiedBoxes.push(placedBox);

      // Anchor dot + leader line
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(243, 246, 250, 0.52)';
      ctx.lineWidth = 1.2 * s;
      ctx.moveTo(anchor.x, anchor.y);
      ctx.lineTo(placedBox.x + placedBox.w / 2, placedBox.y + placedBox.h / 2);
      ctx.stroke();

      ctx.fillStyle = bmkgInfo.color;
      ctx.strokeStyle = '#0E1216';
      ctx.lineWidth = 1.6 * s;
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, 4.2 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Badge panel
      ctx.fillStyle = 'rgba(14, 18, 22, 0.92)';
      ctx.strokeStyle = bmkgInfo.color;
      ctx.lineWidth = 1.2 * s;
      ctx.beginPath();
      ctx.roundRect(placedBox.x, placedBox.y, placedBox.w, placedBox.h, 6 * s);
      ctx.fill();
      ctx.stroke();

      // Left accent stripe
      ctx.fillStyle = bmkgInfo.color;
      ctx.beginPath();
      ctx.roundRect(placedBox.x, placedBox.y, 4 * s, placedBox.h, [6 * s, 0, 0, 6 * s]);
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `700 ${Math.round(10.5 * s)}px ${FONT_MONO}`;
      ctx.fillStyle = '#9FB0C3';
      ctx.fillText(line1, placedBox.x + 11 * s, placedBox.y + 7 * s);

      ctx.font = `700 ${Math.round(12 * s)}px ${FONT_SANS}`;
      ctx.fillStyle = '#F3F6FA';
      ctx.fillText(line2, placedBox.x + 11 * s, placedBox.y + 21 * s);
      ctx.restore();
    }
  }

  // 3. Top-Left Broadcast Headline Card
  const bmkgStyle = BMKG_PILL_STYLES[snap.bmkgKey] ?? BMKG_PILL_STYLES.sedang;
  const robStyle = ROB_PILL_STYLES[snap.robRisk] ?? ROB_PILL_STYLES.rendah;

  ctx.save();
  ctx.fillStyle = 'rgba(17, 23, 31, 0.92)';
  ctx.strokeStyle = '#27313D';
  ctx.lineWidth = 1.2 * s;
  ctx.beginPath();
  ctx.roundRect(cardBox.x, cardBox.y, cardBox.w, cardBox.h, 8 * s);
  ctx.fill();
  ctx.stroke();

  // Left severity bar
  ctx.fillStyle = bmkgStyle.accent;
  ctx.beginPath();
  ctx.roundRect(cardBox.x, cardBox.y, 4.5 * s, cardBox.h, [8 * s, 0, 0, 8 * s]);
  ctx.fill();

  let cy = cardBox.y + 14 * s;
  const cx = cardBox.x + 18 * s;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = `500 ${Math.round(10.5 * s)}px ${FONT_MONO}`;
  ctx.fillStyle = '#18A89E';
  ctx.fillText(
    `PRAKIRAAN GELOMBANG · 7 HARI · ${snap.regionName.toUpperCase()}`,
    cx,
    cy
  );
  cy += 18 * s;

  ctx.font = `700 ${Math.round(21 * s)}px ${FONT_SANS}`;
  ctx.fillStyle = '#F3F6FA';
  for (const line of titleLines) {
    ctx.fillText(line, cx, cy);
    cy += 26 * s;
  }

  ctx.font = `600 ${Math.round(14 * s)}px ${FONT_SANS}`;
  ctx.fillStyle = '#D2DCE8';
  for (const line of subLines) {
    ctx.fillText(line, cx, cy);
    cy += 19 * s;
  }

  cy += 3 * s;
  ctx.font = `400 ${Math.round(12.5 * s)}px ${FONT_SANS}`;
  ctx.fillStyle = '#9FB0C3';
  for (const line of sumLines) {
    ctx.fillText(line, cx, cy);
    cy += 17 * s;
  }

  cy += 8 * s;
  const bmkgW = drawPill(ctx, cx, cy, `BMKG · ${bmkgStyle.label}`, bmkgStyle, s);
  drawPill(ctx, cx + bmkgW + 8 * s, cy, robStyle.label, robStyle, s);
  ctx.restore();

  // 4. Top-Right Broadcast Clock + Brand Card
  ctx.save();
  ctx.fillStyle = 'rgba(17, 23, 31, 0.92)';
  ctx.strokeStyle = '#27313D';
  ctx.lineWidth = 1.2 * s;
  ctx.beginPath();
  ctx.roundRect(clockBox.x, clockBox.y, clockBox.w, clockBox.h, 8 * s);
  ctx.fill();
  ctx.stroke();

  const clx = clockBox.x + 14 * s;
  let cly = clockBox.y + 12 * s;
  drawWaveBrandMark(ctx, clx, cly - 1 * s, 18 * s, '#18A89E');
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${Math.round(11.5 * s)}px ${FONT_SANS}`;
  ctx.fillStyle = '#F3F6FA';
  ctx.fillText('TRANSBULENT OCEAN', clx + 24 * s, cly + 2 * s);

  cly += 24 * s;
  ctx.font = `500 ${Math.round(11.5 * s)}px ${FONT_MONO}`;
  ctx.fillStyle = '#9FB0C3';
  ctx.fillText(snap.clockDay, clx, cly);

  cly += 17 * s;
  ctx.font = `500 ${Math.round(23 * s)}px ${FONT_MONO}`;
  ctx.fillStyle = '#F3F6FA';
  ctx.fillText(snap.clockTime, clx, cly);

  cly += 30 * s;
  ctx.font = `400 ${Math.round(10.5 * s)}px ${FONT_MONO}`;
  ctx.fillStyle = '#9FB0C3';
  ctx.fillText(snap.clockSource, clx, cly);
  ctx.restore();

  // 5. Bottom Colorbar + Attribution Bar
  const barStripH = Math.round(92 * s);
  const barStripY = dstH - barStripH;

  ctx.save();
  ctx.fillStyle = 'rgba(14, 18, 22, 0.90)';
  ctx.fillRect(0, barStripY, dstW, barStripH);
  ctx.strokeStyle = '#27313D';
  ctx.lineWidth = 1 * s;
  ctx.beginPath();
  ctx.moveTo(0, barStripY);
  ctx.lineTo(dstW, barStripY);
  ctx.stroke();

  const cbW = isPortrait ? Math.round(dstW - margin * 2) : Math.round(440 * s);
  const cbX = margin;
  const cbY = barStripY + Math.round(16 * s);
  const cbH = Math.round(10 * s);

  const gradCss =
    snap.palette === 'crameri' ? WAVE_CRAMERI_GRADIENT : WAVE_BROADCAST_GRADIENT;
  const stops = parseCssGradientStops(gradCss);
  const grad = ctx.createLinearGradient(cbX, cbY, cbX + cbW, cbY);
  for (const st of stops) {
    grad.addColorStop(st.offset, st.color);
  }
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(cbX, cbY, cbW, cbH, 999);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const ticks = getColorbarTicks(snap.unit);
  ctx.font = `500 ${Math.round(11 * s)}px ${FONT_MONO}`;
  ctx.fillStyle = '#9FB0C3';
  ctx.textBaseline = 'top';
  ticks.forEach((lbl, idx) => {
    const frac = idx / Math.max(1, ticks.length - 1);
    const tx = cbX + frac * cbW;
    ctx.textAlign = idx === 0 ? 'left' : idx === ticks.length - 1 ? 'right' : 'center';
    ctx.fillText(lbl, tx, cbY + cbH + 6 * s);
  });

  // Attribution text
  const attrib =
    'ocean.transbulent.id · Data: NOAA GFS-Wave / Open-Meteo · Rujukan resmi: BMKG Maritim';
  ctx.font = `500 ${Math.round(11.5 * s)}px ${FONT_MONO}`;
  ctx.fillStyle = '#D2DCE8';
  ctx.textBaseline = 'bottom';
  if (isPortrait) {
    ctx.textAlign = 'left';
    ctx.fillText(attrib, margin, dstH - 14 * s);
  } else {
    ctx.textAlign = 'right';
    ctx.fillText(attrib, dstW - margin, cbY + cbH + 18 * s);
  }
  ctx.restore();
  ctx.restore();
}

/**
 * Composites a complete Pilar 2 Editorial SST Poster onto a target 2D canvas.
 */
function composeSstPoster(
  ctx: CanvasRenderingContext2D,
  dstW: number,
  dstH: number,
  snap: SstExportSnapshot
): void {
  const { regionData, unit, showP90 } = snap;
  const info = normalizeSstInfo(regionData);
  const secUnit: SstUnit = unit === 'C' ? 'F' : 'C';
  const isPortrait = dstH > dstW;
  const padX = isPortrait ? 52 : 72;
  const padTop = isPortrait ? 48 : 44;
  const contentW = dstW - padX * 2;

  ctx.save();
  ctx.fillStyle = '#F7F5EE';
  ctx.fillRect(0, 0, dstW, dstH);

  // Header top row: kicker + brand
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.font = `500 ${isPortrait ? 13 : 14}px ${FONT_MONO}`;
  ctx.fillStyle = '#B92B27';
  ctx.fillText('KLIMATOLOGI PESISIR HARIAN · 1982–SEKARANG', padX, padTop);

  const brandText = 'Transbulent Ocean · ocean.transbulent.id';
  ctx.font = `500 ${isPortrait ? 12.5 : 13.5}px ${FONT_MONO}`;
  const brandW = ctx.measureText(brandText).width;
  drawWaveBrandMark(ctx, dstW - padX - brandW - 28, padTop - 3, 20, '#B92B27');
  ctx.textAlign = 'right';
  ctx.fillStyle = '#525D57';
  ctx.fillText(brandText, dstW - padX, padTop);

  // Main editorial Newsreader title
  let curY = padTop + 30;
  const titleText = buildSstHeadline(info);
  const titleSize = isPortrait ? 40 : 44;
  ctx.font = `500 ${titleSize}px ${FONT_SERIF}`;
  ctx.fillStyle = '#1C2421';
  ctx.textAlign = 'left';
  const titleLines = wrapCanvasLines(ctx, titleText, contentW, 2);
  for (const line of titleLines) {
    ctx.fillText(line, padX, curY);
    curY += titleSize * 1.15;
  }

  curY += 6;
  const subtitleRaw = `${
    regionData.subtitle ||
    `Kurva harian pada zona penyangga 75 km pesisir terhadap klimatologi ${regionData.baselinePeriod || '1991–2020'}`
  }${info.isPreliminary ? ` · ${info.preliminaryDays} hari terakhir preliminary` : ''} · ${
    regionData.source
  }`;
  const subSize = isPortrait ? 16 : 17.5;
  ctx.font = `400 ${subSize}px ${FONT_SANS}`;
  ctx.fillStyle = '#525D57';
  const subLines = wrapCanvasLines(ctx, subtitleRaw, contentW, 2);
  for (const line of subLines) {
    ctx.fillText(line, padX, curY);
    curY += subSize * 1.4;
  }

  // Reserve space below for metric strip + footer
  const cardsH = isPortrait ? 156 : 114;
  const footerH = 44;
  const stageY = Math.round(curY + 14);
  const stageH = Math.max(360, dstH - stageY - cardsH - footerH - 36);

  // Framed chart stage
  ctx.save();
  ctx.fillStyle = '#F7F5EE';
  ctx.strokeStyle = '#D8D4C7';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(padX, stageY, contentW, stageH, 8);
  ctx.fill();
  ctx.stroke();

  const innerPad = 14;
  ctx.translate(padX + innerPad, stageY + innerPad);
  renderSstToCanvas(ctx, contentW - innerPad * 2, stageH - innerPad * 2, regionData, {
    unit,
    showP90
  });
  ctx.restore();

  // Summary metric cards strip (3 columns)
  const cardsY = stageY + stageH + 18;
  const gap = 16;
  const cardW = (contentW - gap * 2) / 3;

  const cards = [
    {
      accent: '#B92B27',
      label: 'ANOMALI TERBARU',
      value: `${formatTempDelta(info.latestAnomalyC, unit)} (${formatTempDelta(
        info.latestAnomalyC,
        secUnit
      )})`,
      note: `${info.latestDateLabel}${
        Number.isFinite(info.latestSstC)
          ? ` · SST ${formatAbsTemp(info.latestSstC, unit)}`
          : ''
      }${info.isPreliminary ? ' · Preliminary' : ''}`
    },
    {
      accent: '#D4891A',
      label: 'STATUS MARINE HEATWAVE',
      value: info.mhwCategoryLabel,
      note:
        info.mhwStreakDays > 0
          ? `Aktif ${info.mhwStreakDays} hari berturut-turut melampaui ambang P90 (${formatTempDelta(
              info.mhwThresholdC,
              unit
            )}).`
          : `Di bawah ambang persentil ke-90 (${formatTempDelta(info.mhwThresholdC, unit)}).`
    },
    {
      accent: '#3B74A6',
      label: 'REKOR PEMBANDING',
      value: info.isNewAllTimeRecord
        ? `${formatTempDelta(info.currentYearPeak.anomalyC, unit)} (${info.currentYearPeak.dateLabel})`
        : `${formatTempDelta(info.oldRecord.anomalyC, unit)} (${info.oldRecord.dateLabel})`,
      note: info.isNewAllTimeRecord
        ? `Rekor baru ${info.yearStart}–${info.currentYear}, melampaui rekor lama ${formatTempDelta(
            info.oldRecord.anomalyC,
            unit
          )} (${info.oldRecord.dateLabel}).`
        : `Rekor ${info.yearStart}–${info.currentYear - 1}. Puncak ${info.currentYear} sejauh ini ${formatTempDelta(
            info.currentYearPeak.anomalyC,
            unit
          )}.`
    }
  ];

  cards.forEach((card, i) => {
    const cx = padX + i * (cardW + gap);
    ctx.save();
    ctx.fillStyle = '#FFFCF5';
    ctx.strokeStyle = '#D8D4C7';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(cx, cardsY, cardW, cardsH, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = card.accent;
    ctx.fillRect(cx, cardsY, cardW, 3);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = '#525D57';
    ctx.fillText(card.label, cx + 16, cardsY + 14);

    ctx.font = `600 ${isPortrait ? 19 : 21}px ${FONT_MONO}`;
    ctx.fillStyle = '#1C2421';
    const valLines = wrapCanvasLines(ctx, card.value, cardW - 32, 2);
    let vy = cardsY + 33;
    for (const vl of valLines) {
      ctx.fillText(vl, cx + 16, vy);
      vy += isPortrait ? 23 : 24;
    }

    ctx.font = `400 ${isPortrait ? 13 : 13.5}px ${FONT_SANS}`;
    ctx.fillStyle = '#525D57';
    const noteLines = wrapCanvasLines(ctx, card.note, cardW - 32, isPortrait ? 3 : 2);
    let ny = Math.max(vy + 4, cardsY + 66);
    for (const nl of noteLines) {
      ctx.fillText(nl, cx + 16, ny);
      ny += 18;
    }
    ctx.restore();
  });

  // Footer attribution bar
  const footerY = dstH - footerH;
  ctx.save();
  ctx.strokeStyle = '#D8D4C7';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, footerY);
  ctx.lineTo(dstW - padX, footerY);
  ctx.stroke();

  ctx.textBaseline = 'middle';
  ctx.font = `500 ${isPortrait ? 12 : 13}px ${FONT_MONO}`;
  ctx.fillStyle = '#525D57';
  ctx.textAlign = 'left';
  ctx.fillText(
    'Data: NOAA OISST v2.1, anomali vs 1991–2020 (14 hari terakhir preliminary) · ocean.transbulent.id',
    padX,
    footerY + 22
  );
  if (!isPortrait) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#B92B27';
    ctx.fillText('Rujukan resmi: BMKG Maritim', dstW - padX, footerY + 22);
  }
  ctx.restore();
  ctx.restore();
}

/**
 * Exports a publication-grade 16:9 (1920x1080) or 4:5 (1080x1350) PNG card
 * for either Pilar 1 (Wave Forecast) or Pilar 2 (SST Anomaly Climatology).
 */
export async function exportPngCard(opts: {
  aspect: '16:9' | '4:5';
  pillar: PillarMode;
  waveSnapshot?: WaveExportSnapshot;
  sstSnapshot?: SstExportSnapshot;
}): Promise<void> {
  await waitForFontsReady();

  const width = opts.aspect === '16:9' ? 1920 : 1080;
  const height = opts.aspect === '16:9' ? 1080 : 1350;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Konteks Canvas 2D tidak tersedia untuk ekspor PNG.');
  }

  let regionSlug = 'indonesia';
  if (opts.pillar === 'wave') {
    if (!opts.waveSnapshot) {
      throw new Error('Snapshot peta gelombang belum siap untuk diekspor.');
    }
    regionSlug = sanitizeSlug(opts.waveSnapshot.regionKey);
    composeWaveBroadcastFrame(ctx, width, height, opts.waveSnapshot);
  } else {
    if (!opts.sstSnapshot?.regionData) {
      throw new Error('Data anomali suhu laut belum dimuat untuk diekspor.');
    }
    regionSlug = sanitizeSlug(opts.sstSnapshot.regionData.key || 'sst');
    composeSstPoster(ctx, width, height, opts.sstSnapshot);
  }

  const blob = await canvasToBlob(canvas, 'image/png');
  const aspectSlug = opts.aspect.replace(':', 'x');
  triggerDownload(blob, `transbulent-ocean-${opts.pillar}-${regionSlug}-${aspectSlug}.png`);
}

/**
 * F6 Client-Side WebM Story Video Recorder:
 * Captures the 20-second Wave Story (7-day progression -> Act 2 coastal highlight)
 * at 1280x720 @ 30fps via canvas.captureStream() + MediaRecorder and downloads .webm.
 * Returns cancelRecording() to abort cleanly without downloading.
 */
export function recordStoryVideo(opts: {
  getSnapshot: () => WaveExportSnapshot;
  startStory: (hooks?: {
    onFrame?: () => void;
    onAct2Start?: () => void;
    onComplete?: () => void;
    onCancel?: () => void;
  }) => () => void;
  onProgress: (sec: number, total: number) => void;
  onDone: () => void;
  onError: (msg: string) => void;
}): () => void {
  const TOTAL_SEC = 20;
  const WIDTH = 1280;
  const HEIGHT = 720;

  if (
    typeof MediaRecorder === 'undefined' ||
    typeof HTMLCanvasElement === 'undefined' ||
    typeof HTMLCanvasElement.prototype.captureStream !== 'function'
  ) {
    opts.onError(
      'Browser ini belum mendukung perekaman video WebM langsung (MediaRecorder). Gunakan ekspor Kartu PNG.'
    );
    return () => undefined;
  }

  const mimeCandidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ];
  const chosenMime =
    typeof MediaRecorder.isTypeSupported === 'function'
      ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
      : '';

  if (typeof MediaRecorder.isTypeSupported === 'function' && !chosenMime) {
    opts.onError(
      'Codec WebM (VP9/VP8) tidak didukung di browser ini. Gunakan ekspor Kartu PNG.'
    );
    return () => undefined;
  }

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    opts.onError('Konteks Canvas 2D gagal dibuat untuk perekaman video.');
    return () => undefined;
  }

  let initialSnapshot: WaveExportSnapshot;
  try {
    initialSnapshot = opts.getSnapshot();
    composeWaveBroadcastFrame(ctx, WIDTH, HEIGHT, initialSnapshot);
  } catch {
    opts.onError('Kanvas peta gelombang belum siap untuk direkam.');
    return () => undefined;
  }

  const stream = canvas.captureStream(30);
  let recorder: MediaRecorder;
  try {
    recorder = chosenMime
      ? new MediaRecorder(stream, { mimeType: chosenMime, videoBitsPerSecond: 5_000_000 })
      : new MediaRecorder(stream);
  } catch {
    try {
      recorder = new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      opts.onError('Gagal memulai MediaRecorder WebM di browser ini.');
      return () => undefined;
    }
  }

  const chunks: BlobPart[] = [];
  let stopped = false;
  let cancelled = false;
  let doneNotified = false;
  let rafId = 0;
  let safetyTimer = 0;
  let lastRenderTs = 0;
  let lastProgressSec = -1;
  let lastRegionKey = initialSnapshot.regionKey;
  let stopStoryFn: (() => void) | null = null;
  const startTs = performance.now();

  const cleanupMedia = (): void => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = 0;
    }
    stream.getTracks().forEach((track) => track.stop());
  };

  const notifyDoneOnce = (): void => {
    if (doneNotified) return;
    doneNotified = true;
    opts.onDone();
  };

  const renderNow = (force = false): void => {
    if (stopped && !force) return;
    const now = performance.now();
    if (!force && now - lastRenderTs < 16) return;
    lastRenderTs = now;

    const snap = opts.getSnapshot();
    lastRegionKey = snap.regionKey || lastRegionKey;
    composeWaveBroadcastFrame(ctx, WIDTH, HEIGHT, snap);

    const sec = Math.min(TOTAL_SEC, Math.floor((now - startTs) / 1000));
    if (sec !== lastProgressSec) {
      lastProgressSec = sec;
      opts.onProgress(sec, TOTAL_SEC);
    }
  };

  const finishRecording = (): void => {
    if (stopped) return;
    stopped = true;
    renderNow(true);
    opts.onProgress(TOTAL_SEC, TOTAL_SEC);
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = 0;
    }

    if (recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      cleanupMedia();
      notifyDoneOnce();
    }
  };

  const cancelRecording = (): void => {
    if (stopped) return;
    stopped = true;
    cancelled = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = 0;
    }

    const stopFn = stopStoryFn;
    stopStoryFn = null;
    stopFn?.();

    if (recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      cleanupMedia();
      notifyDoneOnce();
    }
  };

  recorder.ondataavailable = (ev: BlobEvent): void => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  recorder.onerror = (): void => {
    stopped = true;
    cleanupMedia();
    const stopFn = stopStoryFn;
    stopStoryFn = null;
    stopFn?.();
    if (!doneNotified) {
      doneNotified = true;
      opts.onError('Terjadi gangguan saat mengemas klip video WebM.');
    }
  };

  recorder.onstop = (): void => {
    cleanupMedia();
    if (cancelled) {
      notifyDoneOnce();
      return;
    }

    const blob = new Blob(chunks, { type: chosenMime || 'video/webm' });
    if (blob.size <= 0) {
      if (!doneNotified) {
        doneNotified = true;
        opts.onError('Hasil rekaman video WebM kosong; coba ulangi kembali.');
      }
      return;
    }

    const regionSlug = sanitizeSlug(lastRegionKey);
    triggerDownload(blob, `transbulent-ocean-story-${regionSlug}.webm`);
    notifyDoneOnce();
  };

  opts.onProgress(0, TOTAL_SEC);
  recorder.start(250);

  const tickLoop = (ts: number): void => {
    if (stopped) return;
    if (ts - lastRenderTs >= 31) {
      renderNow(true);
    }
    rafId = requestAnimationFrame(tickLoop);
  };
  rafId = requestAnimationFrame(tickLoop);

  safetyTimer = window.setTimeout(() => {
    finishRecording();
  }, (TOTAL_SEC + 3) * 1000);

  stopStoryFn = opts.startStory({
    onFrame: () => {
      renderNow(false);
    },
    onAct2Start: () => {
      renderNow(true);
    },
    onComplete: () => {
      finishRecording();
    },
    onCancel: () => {
      cancelRecording();
    }
  });

  return cancelRecording;
}
