/**
 * Editorial Marine Heatwave SST Spaghetti Chart (Pilar 2)
 * Hybrid HiDPI Canvas (1982+ background years) + SVG overlay (axes, P90, benchmarks,
 * current-year crimson highlight, record callout, 75 km coastal inset map, hover crosshair),
 * plus standalone renderSstToCanvas() for PNG card exports.
 */

import {
  DOM_IDS,
  formatTempDelta,
  type SstBenchmarkYear,
  type SstRegionData,
  type SstUnit
} from './ocean-shared';

export interface SstState {
  regionKey: string;
  regionData: SstRegionData | null;
  unit: SstUnit;
  showP90: boolean;
}

interface SstLatestBlock {
  date: string;
  dateLabel: string;
  doy: number;
  sstC: number;
  anomalyC: number;
  anomalyF?: number;
  threshold90C?: number;
  isPreliminary?: boolean;
  preliminaryDays?: number;
  preliminaryNote?: string;
}

interface SstMhwSummaryBlock {
  status: string;
  categoryLabel: string;
  activeStreakDays: number;
  minConsecutiveDays: number;
  currentYearMhwDays: number;
}

interface SstPeakPoint {
  year: number;
  doy: number;
  dateLabel: string;
  anomalyC: number;
  anomalyF?: number;
}

interface SstRegionExtras {
  id?: string;
  yearStart?: number;
  yearEnd?: number;
  latest?: SstLatestBlock;
  mhw?: SstMhwSummaryBlock;
  currentYearPeak?: SstPeakPoint;
  isNewAllTimeRecord?: boolean;
}

export interface NormalizedSstInfo {
  regionKey: string;
  cleanName: string;
  yearStart: number;
  currentYear: number;
  latestDoy: number;
  latestAnomalyC: number;
  latestSstC: number;
  latestDateLabel: string;
  latestShortDate: string;
  isPreliminary: boolean;
  preliminaryDays: number;
  preliminaryNote: string;
  oldRecord: SstPeakPoint;
  currentYearPeak: SstPeakPoint;
  isNewAllTimeRecord: boolean;
  mhwCategory: string;
  mhwCategoryLabel: string;
  mhwStreakDays: number;
  mhwThresholdC: number;
  mhwImpactNote: string;
  currentYearMhwDays: number | null;
}

interface ChartLayout {
  width: number;
  height: number;
  compact: boolean;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  plotW: number;
  plotH: number;
  yMin: number;
  yMax: number;
  step: number;
  primaryTicks: number[];
  secondaryTicks: Array<{ val: number; primaryEquiv: number; label: string }>;
  insetBox: {
    boxX: number;
    boxY: number;
    boxW: number;
    boxH: number;
    mapX: number;
    mapY: number;
    mapW: number;
    mapH: number;
    vbMinX: number;
    vbMinY: number;
    vbW: number;
    vbH: number;
    captionLines: string[];
  };
  legendBox: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  doyToX: (doy: number) => number;
  anomCToY: (c: number) => number;
  valToY: (valInPrimary: number) => number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const MONTH_STARTS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334] as const;
const MONTH_NAMES_ID = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des'
] as const;

const PAPER_BG = '#F6F4EE';
const PAPER_CARD = '#FFFCF5';
const PAPER_INK = '#1C2421';
const PAPER_MUTED = '#525D57';
const PAPER_GRID = '#E2DFD3';
const PAPER_ZERO = '#9A9484';
const PAPER_FRAME = '#CFC8B6';
const INSET_LAND = '#D8CEBA';
const INSET_LAND_STROKE = '#8F8571';
const INSET_CORAL_FILL = 'rgba(194, 102, 74, 0.32)';
const INSET_CORAL_STROKE = '#B94E34';
const CRIMSON = '#B92B27';
const P90_COLOR = '#C27A58';
const HIST_STROKE = 'rgba(148, 142, 126, 0.36)';

const FONT_SANS = '"Overused Grotesk", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const HALO_STYLE = `paint-order: stroke; stroke: ${PAPER_BG}; stroke-width: 3px; stroke-linejoin: round;`;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function toPrimaryUnit(val: number, unit: SstUnit): number {
  return unit === 'F' ? val * 1.8 : val;
}

function formatAxisTick(val: number, includeUnit?: SstUnit): string {
  const rounded = Math.abs(val) < 1e-6 ? 0 : val;
  const numStr = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(1).replace('.', ',');
  const signed = rounded > 0 ? `+${numStr}` : numStr;
  return includeUnit ? `${signed}°${includeUnit}` : signed;
}

export function formatAbsTemp(c: number, unit: SstUnit): string {
  if (!Number.isFinite(c)) return `– °${unit}`;
  const val = unit === 'F' ? c * 1.8 + 32 : c;
  return `${val.toFixed(1).replace('.', ',')} °${unit}`;
}

export function formatMhwStreakSummary(
  activeStreakDays: number,
  currentYearMhwDays: number | null | undefined,
  currentYear: number
): string {
  const safeStreak = Number.isFinite(activeStreakDays) ? Math.max(0, Math.round(activeStreakDays)) : 0;
  const hasYearDays = typeof currentYearMhwDays === 'number' && Number.isFinite(currentYearMhwDays);
  const yrDays = hasYearDays ? Math.max(0, Math.round(currentYearMhwDays)) : 0;

  if (hasYearDays && safeStreak > yrDays) {
    const prevYears = Math.max(1, Math.ceil((safeStreak - yrDays) / 365));
    const startYear = currentYear - prevYears;
    return `Beruntun ${safeStreak} hari (sejak ${startYear}) · ${yrDays} hari di ${currentYear}`;
  }
  if (safeStreak > 0) {
    return hasYearDays
      ? `Beruntun ${safeStreak} hari · ${yrDays} hari di ${currentYear}`
      : `Beruntun ${safeStreak} hari`;
  }
  return `Total ${yrDays} hari di ${currentYear}`;
}

export function formatDoyShort(doy: number): string {
  const safeDoy = clamp(Math.round(doy), 0, 364);
  for (let m = 0; m < 12; m++) {
    const start = MONTH_STARTS[m];
    const len = MONTH_DAYS[m];
    if (safeDoy < start + len) {
      const day = safeDoy - start + 1;
      return `${day} ${MONTH_NAMES_ID[m]}`;
    }
  }
  return '31 Des';
}

function formatDoyWithYear(doy: number, year: number): string {
  return `${formatDoyShort(doy)} ${year}`;
}

function stripLeadingZeroDate(label: string): string {
  return label.replace(/^0(\d)\s+/, '$1 ');
}

export function normalizeSstInfo(data: SstRegionData): NormalizedSstInfo {
  const raw = data as SstRegionData & SstRegionExtras;
  const yearNums = Object.keys(data.years)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);

  const yearStart = raw.yearStart ?? yearNums[0] ?? 1982;
  const currentYear = data.currentYear || raw.yearEnd || yearNums[yearNums.length - 1] || 2026;
  const curSeries = data.years[String(currentYear)] ?? [];

  let fallbackLatestDoy = 0;
  for (let i = curSeries.length - 1; i >= 0; i--) {
    const v = curSeries[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      fallbackLatestDoy = i;
      break;
    }
  }

  const latestDoy =
    raw.latest && Number.isFinite(raw.latest.doy)
      ? clamp(raw.latest.doy, 0, 364)
      : fallbackLatestDoy;

  const seriesLatest = curSeries[latestDoy];
  const latestAnomalyC =
    raw.latest && Number.isFinite(raw.latest.anomalyC)
      ? raw.latest.anomalyC
      : Number.isFinite(data.latestAnomalyC)
        ? data.latestAnomalyC
        : typeof seriesLatest === 'number' && Number.isFinite(seriesLatest)
          ? seriesLatest
          : 0;

  const latestSstC =
    raw.latest && Number.isFinite(raw.latest.sstC)
      ? raw.latest.sstC
      : Number.isFinite(data.latestSstC)
        ? data.latestSstC
        : Number.NaN;

  const latestDateLabel = stripLeadingZeroDate(
    raw.latest?.dateLabel || formatDoyWithYear(latestDoy, currentYear)
  );
  const latestShortDate = formatDoyShort(latestDoy);

  const isPreliminary = raw.latest?.isPreliminary ?? data.isPreliminary ?? true;
  const preliminaryDays = raw.latest?.preliminaryDays ?? data.preliminaryDays ?? 14;
  const preliminaryNote =
    raw.latest?.preliminaryNote ??
    `${preliminaryDays} hari terakhir berstatus preliminary (NRT OISST v2.1)`;

  let peakDoy = latestDoy;
  let peakVal = latestAnomalyC;
  if (curSeries.length > 0) {
    let best = Number.NEGATIVE_INFINITY;
    let bestIdx = 0;
    for (let i = 0; i < curSeries.length; i++) {
      const val = curSeries[i];
      if (typeof val === 'number' && Number.isFinite(val) && val > best) {
        best = val;
        bestIdx = i;
      }
    }
    if (Number.isFinite(best)) {
      peakDoy = bestIdx;
      peakVal = best;
    }
  }

  const currentYearPeak: SstPeakPoint = raw.currentYearPeak
    ? {
        year: raw.currentYearPeak.year,
        doy: clamp(raw.currentYearPeak.doy, 0, 364),
        dateLabel: stripLeadingZeroDate(raw.currentYearPeak.dateLabel),
        anomalyC: raw.currentYearPeak.anomalyC,
        anomalyF: raw.currentYearPeak.anomalyF
      }
    : {
        year: currentYear,
        doy: peakDoy,
        dateLabel: formatDoyWithYear(peakDoy, currentYear),
        anomalyC: peakVal
      };

  const oldRecord: SstPeakPoint = {
    year: data.oldRecord.year,
    doy: clamp(data.oldRecord.doy, 0, 364),
    dateLabel: stripLeadingZeroDate(data.oldRecord.dateLabel),
    anomalyC: data.oldRecord.anomalyC
  };

  const isNewAllTimeRecord =
    typeof raw.isNewAllTimeRecord === 'boolean'
      ? raw.isNewAllTimeRecord
      : currentYearPeak.anomalyC > oldRecord.anomalyC;

  const mhwCategory = data.mhwStatus?.category || raw.mhw?.status || 'none';
  const mhwCategoryLabel =
    data.mhwStatus?.label || raw.mhw?.categoryLabel || 'Normal (Di Bawah Ambang MHW)';
  const mhwStreakDays = data.mhwStatus?.consecutiveDays ?? raw.mhw?.activeStreakDays ?? 0;
  const mhwThresholdC =
    data.mhwStatus?.thresholdC ??
    raw.latest?.threshold90C ??
    (Number.isFinite(data.threshold90?.[latestDoy]) ? data.threshold90[latestDoy] : 0);
  const mhwImpactNote = data.mhwStatus?.impactNote || '';
  const currentYearMhwDays = raw.mhw?.currentYearMhwDays ?? null;

  const cleanName = (data.name || '').replace(/\s*\((Benchmark|Demo)\)\s*$/i, '').trim();

  return {
    regionKey: data.key || raw.id || 'selatan-jawa-bali',
    cleanName,
    yearStart,
    currentYear,
    latestDoy,
    latestAnomalyC,
    latestSstC,
    latestDateLabel,
    latestShortDate,
    isPreliminary,
    preliminaryDays,
    preliminaryNote,
    oldRecord,
    currentYearPeak,
    isNewAllTimeRecord,
    mhwCategory,
    mhwCategoryLabel,
    mhwStreakDays,
    mhwThresholdC,
    mhwImpactNote,
    currentYearMhwDays
  };
}

export function buildSstHeadline(infoOrData: NormalizedSstInfo | SstRegionData): string {
  const info = 'cleanName' in infoOrData ? infoOrData : normalizeSstInfo(infoOrData);

  if (info.regionKey === 'global-ocean') {
    return info.isNewAllTimeRecord
      ? 'Rekor Hangat Lautan Dunia (60°S–60°N)'
      : 'Anomali Suhu Lautan Dunia (60°S–60°N)';
  }
  if (info.regionKey === 'indian-ocean-iod') {
    return info.isNewAllTimeRecord
      ? 'Rekor Hangat Samudra Hindia Tropis (IOD)'
      : 'Anomali Suhu Samudra Hindia Tropis (IOD)';
  }

  if (info.isNewAllTimeRecord) {
    return `Anomali Suhu Laut Terhangat Tercatat — ${info.cleanName}`;
  }
  if (/^(laut|lautan|samudra)\s+/i.test(info.cleanName)) {
    return `Anomali Suhu ${info.cleanName}`;
  }
  return `Anomali Suhu Laut ${info.cleanName}`;
}

function parseViewBox(viewBox?: string): {
  minX: number;
  minY: number;
  width: number;
  height: number;
} {
  const parts = (viewBox || '0 0 120 120')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (
    parts.length >= 4 &&
    parts.slice(0, 4).every((n) => Number.isFinite(n)) &&
    parts[2] > 0 &&
    parts[3] > 0
  ) {
    return { minX: parts[0], minY: parts[1], width: parts[2], height: parts[3] };
  }
  return { minX: 0, minY: 0, width: 120, height: 120 };
}

let sharedCaptionMeasureCtx: CanvasRenderingContext2D | null | undefined;

function getCaptionTextMeasurer(fontSpec: string): (text: string) => number {
  if (typeof document !== 'undefined') {
    if (sharedCaptionMeasureCtx === undefined) {
      const c = document.createElement('canvas');
      sharedCaptionMeasureCtx = c.getContext('2d');
    }
    if (sharedCaptionMeasureCtx) {
      const mCtx = sharedCaptionMeasureCtx;
      mCtx.font = fontSpec;
      return (t: string): number => mCtx.measureText(t).width * 1.04;
    }
  }
  return (t: string): number => t.length * 4.85;
}

function truncateToWidth(
  text: string,
  maxWidth: number,
  measure: (s: string) => number
): string {
  const trimmed = text.trim();
  if (!trimmed || measure(trimmed) <= maxWidth) return trimmed;
  let out = trimmed;
  while (out.length > 3 && measure(`${out.replace(/[,;(\s–-]+$/g, '')}…`) > maxWidth) {
    out = out.slice(0, -1).trimEnd();
  }
  return `${out.replace(/[,;(\s–-]+$/g, '')}…`;
}

function wrapCaptionTwoLines(
  text: string,
  maxWidth: number,
  measure: (s: string) => number
): string[] {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (!clean) return [];
  if (measure(clean) <= maxWidth) return [clean];

  const words = clean.split(' ');
  if (words.length === 1) {
    return [truncateToWidth(words[0], maxWidth, measure)];
  }

  let bestLines: [string, string] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let k = 1; k < words.length; k++) {
    const l1 = words.slice(0, k).join(' ');
    const l2 = words.slice(k).join(' ');
    const w1 = measure(l1);
    const w2 = measure(l2);
    if (w1 <= maxWidth && w2 <= maxWidth) {
      const score = Math.max(w1, w2) + 0.15 * Math.abs(w1 - w2);
      if (score < bestScore) {
        bestScore = score;
        bestLines = [l1, l2];
      }
    }
  }
  if (bestLines) return bestLines;

  let line1 = '';
  let splitIdx = 0;
  for (let i = 0; i < words.length; i++) {
    const cand = line1 ? `${line1} ${words[i]}` : words[i];
    if (measure(cand) <= maxWidth || !line1) {
      line1 = cand;
      splitIdx = i + 1;
    } else {
      break;
    }
  }
  line1 = truncateToWidth(line1, maxWidth, measure);
  const rest = words.slice(splitIdx).join(' ');
  if (!rest) return [line1];
  const line2 = truncateToWidth(rest, maxWidth, measure);
  return [line1, line2];
}

function computeChartLayout(
  width: number,
  height: number,
  data: SstRegionData,
  opts: { unit: SstUnit; showP90: boolean; measureCaptionText?: (text: string) => number }
): ChartLayout {
  const { unit } = opts;
  const info = normalizeSstInfo(data);
  const compact = width < 560;
  const benchmarkYears = data.benchmarkYears ?? [];
  const threshold90 = data.threshold90 ?? [];

  const padLeft = compact ? 54 : 64;
  const padRight = compact ? 50 : 60;
  const padTop = 30;
  const padBottom = compact ? 28 : 34;
  const plotLeft = padLeft;
  const plotRight = Math.max(plotLeft + 120, width - padRight);
  const plotTop = padTop;
  const plotBottom = Math.max(plotTop + 120, height - padBottom);
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;

  // Scan actual min/max across all years + threshold90 so zero curves clip
  let rawMinC = -1.5;
  let rawMaxC = 1.5;
  for (const arr of Object.values(data.years)) {
    for (const val of arr) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        if (val < rawMinC) rawMinC = val;
        if (val > rawMaxC) rawMaxC = val;
      }
    }
  }
  for (const th of threshold90) {
    if (Number.isFinite(th) && th > rawMaxC) rawMaxC = th;
  }
  if (Number.isFinite(info.oldRecord.anomalyC)) {
    rawMaxC = Math.max(rawMaxC, info.oldRecord.anomalyC);
  }
  if (Number.isFinite(info.latestAnomalyC)) {
    rawMaxC = Math.max(rawMaxC, info.latestAnomalyC);
  }

  const rawMin = toPrimaryUnit(rawMinC, unit);
  const rawMax = toPrimaryUnit(rawMaxC, unit);
  const span = rawMax - rawMin;

  let step = 1;
  if (unit === 'C') {
    step = span > 11 ? 2 : 1;
  } else {
    step = span > 10 ? 2 : 1;
  }

  const bottomPad = unit === 'F' ? 0.55 : 0.3;
  const topPad = unit === 'F' ? 1.7 : 0.95;

  let yMin = Math.floor((rawMin - bottomPad) / step) * step;
  let yMax = Math.ceil((rawMax + topPad) / step) * step;
  if (yMin > -step) yMin = -step;
  if (yMax < 2 * step) yMax = 2 * step;

  const primaryTicks: number[] = [];
  for (let v = yMin; v <= yMax + 1e-6; v += step) {
    primaryTicks.push(Number(v.toFixed(2)));
  }

  const secFactor = unit === 'C' ? 1.8 : 1 / 1.8;
  const secMin = yMin * secFactor;
  const secMax = yMax * secFactor;
  let secStep = unit === 'C' ? 2 : 1;
  if ((secMax - secMin) / secStep > 12) secStep *= 2;

  const secStart = Math.ceil((secMin + 1e-6) / secStep) * secStep;
  const secEnd = Math.floor((secMax - 1e-6) / secStep) * secStep;
  const secondaryTicks: Array<{ val: number; primaryEquiv: number; label: string }> = [];
  for (let sv = secStart; sv <= secEnd + 1e-6; sv += secStep) {
    const cleanSv = Math.abs(sv) < 1e-6 ? 0 : Number(sv.toFixed(2));
    const equiv = cleanSv / secFactor;
    secondaryTicks.push({
      val: cleanSv,
      primaryEquiv: equiv,
      label: formatAxisTick(cleanSv)
    });
  }

  const doyToX = (doy: number): number => plotLeft + (clamp(doy, 0, 364) / 364) * plotW;
  const valToY = (val: number): number =>
    plotBottom - ((val - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;
  const anomCToY = (c: number): number => valToY(toPrimaryUnit(c, unit));

  // Legend sizing
  const benchCount = Math.min(4, benchmarkYears.length);
  const legendItems = 2 + benchCount + (opts.showP90 ? 1 : 0);
  const legendRowH = compact ? 13 : 17;
  const legendW = compact ? 126 : 178;
  const legendH = (compact ? 10 : 12) + legendItems * legendRowH;
  const legendBox = {
    x: plotLeft + (compact ? 6 : 14),
    y: plotTop + (compact ? 5 : 10),
    w: legendW,
    h: legendH
  };

  // Inset map proportional sizing (from viewBox aspect) and collision-aware horizontal placement
  const vb = parseViewBox(data.insetMap?.viewBox);
  const maxMapH = compact ? 52 : Math.round(clamp(plotH * 0.21, 62, 82));
  const maxMapW = compact
    ? Math.min(92, Math.max(48, plotW - legendBox.w - 28))
    : Math.round(clamp(plotW * 0.17, 112, 152));
  const insetScale = Math.min(maxMapW / vb.width, maxMapH / vb.height);
  const mapW = Math.max(40, Math.round(vb.width * insetScale));
  const mapH = Math.max(36, Math.round(vb.height * insetScale));

  const minInsetX = legendBox.x + legendBox.w + (compact ? 8 : 16);
  const maxInsetRight = Math.max(minInsetX + mapW + 10, plotRight - (compact ? 36 : 108));
  const availableInsetW = Math.max(mapW + 12, maxInsetRight - minInsetX);

  const captionFont = `500 8.5px ${FONT_MONO}`;
  const measurer = opts.measureCaptionText ?? getCaptionTextMeasurer(captionFont);
  const captionRaw = (data.insetMap?.caption || data.latRangeLabel || '').trim();

  let captionLines: string[] = [];
  let boxW = mapW + 10;
  if (!compact) {
    const maxBoxW = Math.min(availableInsetW, Math.max(mapW + 16, 232));
    const maxTextW = Math.max(60, maxBoxW - 16);
    captionLines = wrapCaptionTwoLines(captionRaw, maxTextW, measurer);
    const neededCaptionW =
      captionLines.length > 0 ? Math.max(...captionLines.map(measurer)) + 16 : 0;
    const minBoxW = captionLines.length > 0 ? Math.max(mapW + 14, 140) : mapW + 12;
    boxW = clamp(Math.ceil(Math.max(mapW + 14, neededCaptionW)), minBoxW, maxBoxW);
  }
  const boxH = 5 + mapH + (captionLines.length > 0 ? Math.ceil(5 + captionLines.length * 11.5 + 4) : 5);
  const boxY = plotTop + (compact ? 6 : 10);

  const maxInsetX = Math.max(minInsetX, plotRight - boxW - (compact ? 36 : 108));
  const candidateFracs = [0.43, 0.50, 0.36, 0.56];
  let chosenInsetX = clamp(plotLeft + plotW * 0.44 - boxW / 2, minInsetX, maxInsetX);
  let bestOverlapScore = Number.POSITIVE_INFINITY;

  const checkHighlightYears = [
    info.currentYear,
    ...benchmarkYears.map((b) => b.year),
    info.oldRecord.year
  ];

  for (const frac of candidateFracs) {
    const cx = clamp(plotLeft + plotW * frac - boxW / 2, minInsetX, maxInsetX);
    const d0 = clamp(Math.floor(((cx - plotLeft) / plotW) * 364), 0, 364);
    const d1 = clamp(Math.ceil(((cx + boxW - plotLeft) / plotW) * 364), 0, 364);
    let score = 0;
    const insetBottomY = boxY + boxH + 10;
    for (const yr of checkHighlightYears) {
      const arr = data.years[String(yr)];
      if (!arr) continue;
      for (let d = d0; d <= d1; d++) {
        const v = arr[d];
        if (typeof v === 'number' && Number.isFinite(v)) {
          const py = anomCToY(v);
          if (py < insetBottomY) {
            score += insetBottomY - py;
          }
        }
      }
    }
    if (score < bestOverlapScore) {
      bestOverlapScore = score;
      chosenInsetX = cx;
    }
  }

  const boxX = Math.round(chosenInsetX);
  const mapX = Math.round(boxX + (boxW - mapW) / 2);
  const mapY = boxY + 5;

  return {
    width,
    height,
    compact,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    plotW,
    plotH,
    yMin,
    yMax,
    step,
    primaryTicks,
    secondaryTicks,
    insetBox: {
      boxX,
      boxY,
      boxW,
      boxH,
      mapX,
      mapY,
      mapW,
      mapH,
      vbMinX: vb.minX,
      vbMinY: vb.minY,
      vbW: vb.width,
      vbH: vb.height,
      captionLines
    },
    legendBox,
    doyToX,
    anomCToY,
    valToY
  };
}

function drawSvgPathOnCanvas(ctx: CanvasRenderingContext2D, pathStr: string): void {
  if (typeof Path2D !== 'undefined') {
    try {
      ctx.fill(new Path2D(pathStr));
      return;
    } catch {
      // Fallback below
    }
  }
  const tokens = pathStr.match(/[MLZmlz]|-?\d+(?:\.\d+)?/g);
  if (!tokens) return;
  ctx.beginPath();
  let i = 0;
  let cmd = 'M';
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[MLZmlz]$/.test(t)) {
      cmd = t.toUpperCase();
      if (cmd === 'Z') ctx.closePath();
      i++;
      continue;
    }
    const x = Number.parseFloat(t);
    const y = Number.parseFloat(tokens[i + 1] ?? '0');
    i += 2;
    if (cmd === 'M') {
      ctx.moveTo(x, y);
      cmd = 'L';
    } else if (cmd === 'L') {
      ctx.lineTo(x, y);
    }
  }
  ctx.fill();
}

function strokeSvgPathOnCanvas(ctx: CanvasRenderingContext2D, pathStr: string): void {
  if (typeof Path2D !== 'undefined') {
    try {
      ctx.stroke(new Path2D(pathStr));
      return;
    } catch {
      // Fallback below
    }
  }
  const tokens = pathStr.match(/[MLZmlz]|-?\d+(?:\.\d+)?/g);
  if (!tokens) return;
  ctx.beginPath();
  let i = 0;
  let cmd = 'M';
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[MLZmlz]$/.test(t)) {
      cmd = t.toUpperCase();
      if (cmd === 'Z') ctx.closePath();
      i++;
      continue;
    }
    const x = Number.parseFloat(t);
    const y = Number.parseFloat(tokens[i + 1] ?? '0');
    i += 2;
    if (cmd === 'M') {
      ctx.moveTo(x, y);
      cmd = 'L';
    } else if (cmd === 'L') {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

function drawBackgroundSpaghettiCanvas(
  ctx: CanvasRenderingContext2D,
  layout: ChartLayout,
  data: SstRegionData,
  info: NormalizedSstInfo
): void {
  const excluded = new Set<number>([
    info.currentYear,
    ...(data.benchmarkYears ?? []).map((b) => b.year)
  ]);

  ctx.save();
  ctx.beginPath();
  ctx.rect(layout.plotLeft, layout.plotTop, layout.plotW, layout.plotH);
  ctx.clip();

  ctx.strokeStyle = HIST_STROKE;
  ctx.lineWidth = layout.compact ? 0.8 : 0.95;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const yearEntries = Object.entries(data.years).sort(
    (a, b) => Number.parseInt(a[0], 10) - Number.parseInt(b[0], 10)
  );

  for (const [yrStr, arr] of yearEntries) {
    const yr = Number.parseInt(yrStr, 10);
    if (excluded.has(yr)) continue;
    ctx.beginPath();
    let drawing = false;
    for (let d = 0; d < arr.length && d < 365; d++) {
      const v = arr[d];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        drawing = false;
        continue;
      }
      const x = layout.doyToX(d);
      const y = layout.anomCToY(v);
      if (!drawing) {
        ctx.moveTo(x, y);
        drawing = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

interface CalloutGeometry {
  oldRec: {
    rx: number;
    ry: number;
    lx: number;
    ly: number;
    anchor: 'start' | 'end';
    labelText: string;
  };
  hero: {
    hx: number;
    hy: number;
    tx: number;
    ty: number;
    anchor: 'start' | 'end';
    primaryText: string;
    secondaryText: string;
  };
}

function computeCalloutGeometry(
  layout: ChartLayout,
  data: SstRegionData,
  info: NormalizedSstInfo,
  unit: SstUnit
): CalloutGeometry {
  const secUnit: SstUnit = unit === 'C' ? 'F' : 'C';

  // Hero callout for latest point
  const hx = layout.doyToX(info.latestDoy);
  const hy = layout.anomCToY(info.latestAnomalyC);
  const primaryText = formatTempDelta(info.latestAnomalyC, unit);
  const secondaryText = `${formatTempDelta(info.latestAnomalyC, secUnit)} · ${info.latestShortDate}`;
  const estHeroW = Math.max(primaryText.length * 10, secondaryText.length * 7.2) + 12;

  const fitsRight = layout.plotRight - hx >= estHeroW + 10;
  let hAnchor: 'start' | 'end' = fitsRight ? 'start' : 'end';
  let tx = fitsRight ? hx + 11 : hx - 11;
  let ty = fitsRight
    ? clamp(hy - 2, layout.plotTop + 22, layout.plotBottom - 24)
    : clamp(hy - 14, layout.plotTop + 22, layout.plotBottom - 24);
  if (!fitsRight && hy - 14 < layout.plotTop + 22) {
    ty = clamp(hy + 24, layout.plotTop + 22, layout.plotBottom - 24);
  }
  // Double-check horizontal bounds when left-anchored
  if (hAnchor === 'end' && tx - estHeroW < layout.plotLeft + 4) {
    hAnchor = 'start';
    tx = hx + 8;
  }

  // Old record callout
  const rx = layout.doyToX(info.oldRecord.doy);
  const ry = layout.anomCToY(info.oldRecord.anomalyC);
  const oldDeltaLabel = formatTempDelta(info.oldRecord.anomalyC, unit);
  const labelText = `Rekor lama ${oldDeltaLabel} · ${info.oldRecord.dateLabel}`;
  const estOldW = labelText.length * (layout.compact ? 6.2 : 6.8);

  let oldAnchor: 'start' | 'end' = rx > layout.plotLeft + layout.plotW * 0.58 ? 'end' : 'start';
  let lx = oldAnchor === 'end' ? rx - 16 : rx + 16;
  let ly = ry < layout.plotTop + 34 ? ry + 20 : ry - 14;

  const labelL = (anchor: 'start' | 'end', x: number): number =>
    anchor === 'start' ? x : x - estOldW;
  const labelR = (anchor: 'start' | 'end', x: number): number =>
    anchor === 'start' ? x + estOldW : x;

  // Avoid top-left legend box collision
  const legL = layout.legendBox.x - 8;
  const legR = layout.legendBox.x + layout.legendBox.w + 8;
  const legB = layout.legendBox.y + layout.legendBox.h + 10;
  if (ly < legB && labelR(oldAnchor, lx) > legL && labelL(oldAnchor, lx) < legR) {
    if (rx < legR) {
      if (legR + 12 + estOldW <= layout.plotRight - 8 && legR - rx < 160) {
        oldAnchor = 'start';
        lx = legR + 8;
      } else {
        ly = Math.max(ry + 22, legB + 12);
      }
    } else if (oldAnchor === 'end') {
      oldAnchor = 'start';
      lx = rx + 16;
    }
  }

  // Avoid inset box collision
  if (data.insetMap) {
    const insetL = layout.insetBox.boxX - 10;
    const insetR = layout.insetBox.boxX + layout.insetBox.boxW + 10;
    const insetB = layout.insetBox.boxY + layout.insetBox.boxH + 10;
    if (ly < insetB && labelR(oldAnchor, lx) > insetL && labelL(oldAnchor, lx) < insetR) {
      if (rx >= insetL && rx <= insetR) {
        ly = Math.max(ry + 22, insetB + 12);
      } else if (oldAnchor === 'end') {
        oldAnchor = 'start';
        lx = rx + 16;
      } else {
        oldAnchor = 'end';
        lx = rx - 16;
      }
    }
  }

  // Clamp label inside plot frame
  if (oldAnchor === 'start' && lx + estOldW > layout.plotRight - 8) {
    oldAnchor = 'end';
    lx = rx - 16;
  } else if (oldAnchor === 'end' && lx - estOldW < layout.plotLeft + 8) {
    oldAnchor = 'start';
    lx = rx + 16;
  }
  ly = clamp(ly, layout.plotTop + 18, layout.plotBottom - 16);

  // Avoid hero callout overlap if old record was late in year near latestDoy
  if (Math.abs(ly - ty) < 28 && Math.abs(lx - tx) < 120) {
    ly = clamp(ry + 24, layout.plotTop + 18, layout.plotBottom - 16);
  }

  return {
    oldRec: { rx, ry, lx, ly, anchor: oldAnchor, labelText },
    hero: { hx, hy, tx, ty, anchor: hAnchor, primaryText, secondaryText }
  };
}

interface LabelRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface ReferenceLabelsLayout {
  zero: {
    x: number;
    y: number;
    anchor: 'start' | 'end';
    text: string;
    rect: LabelRect;
  };
  p90: {
    x: number;
    y: number;
    anchor: 'start' | 'middle' | 'end';
    text: string;
  } | null;
}

function rectsOverlap(a: LabelRect, b: LabelRect, padX = 0, padY = 0): boolean {
  return (
    a.x1 < b.x2 + padX &&
    a.x2 > b.x1 - padX &&
    a.y1 < b.y2 + padY &&
    a.y2 > b.y1 - padY
  );
}

function makeTextRect(
  x: number,
  centerY: number,
  width: number,
  height: number,
  anchor: 'start' | 'middle' | 'end'
): LabelRect {
  const x1 = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2;
  const x2 = x1 + width;
  return {
    x1,
    y1: centerY - height / 2,
    x2,
    y2: centerY + height / 2
  };
}

function computeReferenceLabelsLayout(
  layout: ChartLayout,
  data: SstRegionData,
  info: NormalizedSstInfo,
  callouts: CalloutGeometry,
  showP90: boolean
): ReferenceLabelsLayout {
  const { hero, oldRec } = callouts;
  const estHeroW =
    Math.max(hero.primaryText.length * 10, hero.secondaryText.length * 7.2) + 12;
  const heroRect: LabelRect = {
    x1: hero.anchor === 'start' ? hero.tx : hero.tx - estHeroW,
    y1: hero.ty - 17,
    x2: hero.anchor === 'start' ? hero.tx + estHeroW : hero.tx,
    y2: hero.ty + 19
  };
  const heroDotRect: LabelRect = {
    x1: hero.hx - 8,
    y1: hero.hy - 8,
    x2: hero.hx + 8,
    y2: hero.hy + 8
  };

  const estOldW = oldRec.labelText.length * (layout.compact ? 6.2 : 6.8) + 8;
  const oldRecRect: LabelRect = {
    x1: oldRec.anchor === 'start' ? oldRec.lx : oldRec.lx - estOldW,
    y1: oldRec.ly - 9,
    y2: oldRec.ly + 9,
    x2: oldRec.anchor === 'start' ? oldRec.lx + estOldW : oldRec.lx
  };
  const oldDotRect: LabelRect = {
    x1: oldRec.rx - 7,
    y1: oldRec.ry - 7,
    x2: oldRec.rx + 7,
    y2: oldRec.ry + 7
  };

  const legendRect: LabelRect = {
    x1: layout.legendBox.x,
    y1: layout.legendBox.y,
    x2: layout.legendBox.x + layout.legendBox.w,
    y2: layout.legendBox.y + layout.legendBox.h
  };
  const insetRect: LabelRect | null = data.insetMap
    ? {
        x1: layout.insetBox.boxX,
        y1: layout.insetBox.boxY,
        x2: layout.insetBox.boxX + layout.insetBox.boxW,
        y2: layout.insetBox.boxY + layout.insetBox.boxH
      }
    : null;

  const highlightYears = [info.currentYear, ...(data.benchmarkYears ?? []).map((b) => b.year)];

  const scoreRect = (rect: LabelRect): number => {
    let score = 0;
    if (
      rect.x1 < layout.plotLeft + 3 ||
      rect.x2 > layout.plotRight - 3 ||
      rect.y1 < layout.plotTop + 3 ||
      rect.y2 > layout.plotBottom - 3
    ) {
      score += 60000;
    }
    if (rectsOverlap(rect, heroRect, 10, 8) || rectsOverlap(rect, heroDotRect, 6, 6)) {
      score += 20000;
    }
    if (rectsOverlap(rect, oldRecRect, 8, 6) || rectsOverlap(rect, oldDotRect, 6, 6)) {
      score += 20000;
    }
    if (rectsOverlap(rect, legendRect, 8, 8)) {
      score += 20000;
    }
    if (insetRect && rectsOverlap(rect, insetRect, 8, 8)) {
      score += 20000;
    }

    const d0 = clamp(Math.floor(((rect.x1 - layout.plotLeft) / layout.plotW) * 364), 0, 364);
    const d1 = clamp(Math.ceil(((rect.x2 - layout.plotLeft) / layout.plotW) * 364), 0, 364);
    for (const yr of highlightYears) {
      const arr = data.years[String(yr)];
      if (!arr) continue;
      const maxD = yr === info.currentYear ? Math.min(d1, info.latestDoy) : d1;
      for (let d = d0; d <= maxD; d++) {
        const v = arr[d];
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const py = layout.anomCToY(v);
        if (py >= rect.y1 - 3 && py <= rect.y2 + 3) {
          score += yr === info.currentYear ? 45 : 22;
        }
      }
    }
    return score;
  };

  // 1. Baseline ("1991–2020 rata-rata") — bottom-left clear of upper anomalies & P90
  const zeroY = layout.valToY(0);
  const zeroText = `${data.baselinePeriod || '1991–2020'} rata-rata`;
  const zeroW = zeroText.length * 6.45 + 8;
  const zeroH = 12;

  const zeroCandidates: Array<{ x: number; y: number; anchor: 'start' | 'end'; bias: number }> = [
    { x: layout.plotLeft + 8, y: zeroY + 10, anchor: 'start', bias: 0 },
    { x: layout.plotLeft + 8, y: zeroY - 9, anchor: 'start', bias: 8 },
    { x: layout.plotRight - 8, y: zeroY + 10, anchor: 'end', bias: 20 },
    { x: layout.plotRight - 8, y: zeroY - 9, anchor: 'end', bias: 28 }
  ];

  let bestZero = {
    x: zeroCandidates[0].x,
    y: zeroCandidates[0].y,
    anchor: zeroCandidates[0].anchor,
    text: zeroText,
    rect: makeTextRect(zeroCandidates[0].x, zeroCandidates[0].y, zeroW, zeroH, zeroCandidates[0].anchor)
  };
  let bestZeroScore = Number.POSITIVE_INFINITY;

  for (const cand of zeroCandidates) {
    const rect = makeTextRect(cand.x, cand.y, zeroW, zeroH, cand.anchor);
    let s = cand.bias;
    if (
      rect.x1 < layout.plotLeft + 3 ||
      rect.x2 > layout.plotRight - 3 ||
      rect.y1 < layout.plotTop + 3 ||
      rect.y2 > layout.plotBottom - 3
    ) {
      s += 60000;
    }
    if (rectsOverlap(rect, heroRect, 12, 10) || rectsOverlap(rect, heroDotRect, 8, 8)) {
      s += 30000;
    }
    if (rectsOverlap(rect, oldRecRect, 10, 8) || rectsOverlap(rect, oldDotRect, 8, 8)) {
      s += 30000;
    }
    if (rectsOverlap(rect, legendRect, 8, 8)) {
      s += 30000;
    }
    if (insetRect && rectsOverlap(rect, insetRect, 8, 8)) {
      s += 30000;
    }
    if (s < bestZeroScore) {
      bestZeroScore = s;
      bestZero = { x: cand.x, y: cand.y, anchor: cand.anchor, text: zeroText, rect };
    }
  }

  // 2. Hobday P90 ("Ambang MHW P90") — right half (e.g. DOY ~295 / Okt–Nov) clear of baseline & callouts
  const threshold90 = data.threshold90 ?? [];
  if (!showP90 || !Array.isArray(threshold90) || threshold90.length === 0) {
    return { zero: bestZero, p90: null };
  }

  const p90Text = 'Ambang MHW P90';
  const p90W = p90Text.length * 6.35 + 8;
  const p90H = 12;
  const candidateDoys = [295, 270, 345, 240, 325, 205, 165, 60];

  let bestP90: ReferenceLabelsLayout['p90'] = null;
  let bestP90Score = Number.POSITIVE_INFINITY;

  for (const doy of candidateDoys) {
    const th = threshold90[doy];
    if (typeof th !== 'number' || !Number.isFinite(th)) continue;
    const x = layout.doyToX(doy);
    const anchors: Array<'start' | 'middle' | 'end'> =
      doy >= 290 ? ['end', 'middle'] : doy >= 180 ? ['middle', 'end'] : ['start', 'middle'];

    for (const anchor of anchors) {
      const probeRect = makeTextRect(x, layout.anomCToY(th), p90W, p90H, anchor);
      const d0 = clamp(Math.floor(((probeRect.x1 - layout.plotLeft) / layout.plotW) * 364), 0, 364);
      const d1 = clamp(Math.ceil(((probeRect.x2 - layout.plotLeft) / layout.plotW) * 364), 0, 364);

      let minSegmentY = layout.anomCToY(th);
      let maxSegmentY = minSegmentY;
      for (let d = d0; d <= d1; d++) {
        const v = threshold90[d];
        if (typeof v === 'number' && Number.isFinite(v)) {
          const py = layout.anomCToY(v);
          if (py < minSegmentY) minSegmentY = py;
          if (py > maxSegmentY) maxSegmentY = py;
        }
      }

      const verticalChoices = [
        { y: minSegmentY - 9, bias: 0 },
        { y: maxSegmentY + 10, bias: 16 }
      ];

      for (const vc of verticalChoices) {
        const rect = makeTextRect(x, vc.y, p90W, p90H, anchor);
        let s = scoreRect(rect) + vc.bias;
        if (rectsOverlap(rect, bestZero.rect, 10, 8)) {
          s += 35000;
        }
        s += doy < 180 ? 70 : Math.abs(doy - 295) * 0.08;
        if (s < bestP90Score) {
          bestP90Score = s;
          bestP90 = { x, y: vc.y, anchor, text: p90Text };
        }
      }
    }
  }

  return { zero: bestZero, p90: bestP90 };
}

/**
 * Standalone Canvas 2D renderer used by PNG card exports (Pilar 2).
 */
export function renderSstToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  data: SstRegionData,
  opts: { unit: SstUnit; showP90: boolean }
): void {
  const { unit, showP90 } = opts;
  const info = normalizeSstInfo(data);
  const benchmarkYears = data.benchmarkYears ?? [];
  const threshold90 = data.threshold90 ?? [];
  const layout = computeChartLayout(width, height, data, {
    ...opts,
    measureCaptionText: (text: string): number => {
      ctx.save();
      ctx.font = `500 8.5px ${FONT_MONO}`;
      const w = ctx.measureText(text).width * 1.04;
      ctx.restore();
      return w;
    }
  });
  const callouts = computeCalloutGeometry(layout, data, info, unit);
  const refLabels = computeReferenceLabelsLayout(layout, data, info, callouts, showP90);
  const secUnit: SstUnit = unit === 'C' ? 'F' : 'C';

  // 1. Paper backdrop
  ctx.save();
  ctx.fillStyle = PAPER_BG;
  ctx.fillRect(0, 0, width, height);

  // 2. Horizontal gridlines & zero baseline
  ctx.font = `500 ${layout.compact ? 10 : 11.5}px ${FONT_MONO}`;
  for (let idx = 0; idx < layout.primaryTicks.length; idx++) {
    const tVal = layout.primaryTicks[idx];
    const y = layout.valToY(tVal);
    const isZero = Math.abs(tVal) < 1e-6;

    ctx.beginPath();
    ctx.strokeStyle = isZero ? PAPER_ZERO : PAPER_GRID;
    ctx.lineWidth = isZero ? 1.35 : 0.9;
    ctx.moveTo(layout.plotLeft, y);
    ctx.lineTo(layout.plotRight, y);
    ctx.stroke();

    // Left Y-axis labels
    const isTop = idx === layout.primaryTicks.length - 1;
    ctx.fillStyle = isZero ? PAPER_INK : PAPER_MUTED;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatAxisTick(tVal, isTop ? unit : undefined), layout.plotLeft - 8, y);
  }

  // Right Y-axis ticks & labels (secondary unit)
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let idx = 0; idx < layout.secondaryTicks.length; idx++) {
    const st = layout.secondaryTicks[idx];
    const y = layout.valToY(st.primaryEquiv);
    const isTop = idx === layout.secondaryTicks.length - 1;
    ctx.beginPath();
    ctx.strokeStyle = PAPER_FRAME;
    ctx.lineWidth = 0.9;
    ctx.moveTo(layout.plotRight, y);
    ctx.lineTo(layout.plotRight + 4, y);
    ctx.stroke();

    ctx.fillStyle = '#6D7670';
    ctx.fillText(
      formatAxisTick(st.val, isTop ? secUnit : undefined),
      layout.plotRight + 8,
      y
    );
  }

  // Axis top captions
  ctx.font = `500 10px ${FONT_MONO}`;
  ctx.fillStyle = PAPER_MUTED;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(`Anomali (°${unit})`, layout.plotLeft, 22);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#6D7670';
  ctx.fillText(`Skala °${secUnit}`, layout.plotRight, 22);

  // 3. Month vertical ticks & labels
  ctx.font = `500 ${layout.compact ? 10 : 11}px ${FONT_MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let m = 0; m < 12; m++) {
    const boundaryX = layout.doyToX(MONTH_STARTS[m]);
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(216, 212, 199, 0.5)';
    ctx.lineWidth = 0.8;
    ctx.moveTo(boundaryX, layout.plotTop);
    ctx.lineTo(boundaryX, layout.plotBottom);
    ctx.stroke();

    ctx.beginPath();
    ctx.strokeStyle = PAPER_FRAME;
    ctx.lineWidth = 1;
    ctx.moveTo(boundaryX, layout.plotBottom);
    ctx.lineTo(boundaryX, layout.plotBottom + 5);
    ctx.stroke();

    const midX = layout.doyToX(MONTH_STARTS[m] + MONTH_DAYS[m] / 2);
    ctx.fillStyle = PAPER_MUTED;
    ctx.fillText(MONTH_NAMES_ID[m], midX, layout.plotBottom + 8);
  }
  // End-of-year right border tick
  ctx.beginPath();
  ctx.strokeStyle = PAPER_FRAME;
  ctx.moveTo(layout.plotRight, layout.plotBottom);
  ctx.lineTo(layout.plotRight, layout.plotBottom + 5);
  ctx.stroke();

  // Plot frame baseline
  ctx.beginPath();
  ctx.strokeStyle = PAPER_FRAME;
  ctx.lineWidth = 1;
  ctx.moveTo(layout.plotLeft, layout.plotBottom);
  ctx.lineTo(layout.plotRight, layout.plotBottom);
  ctx.stroke();

  // 4. All non-benchmark historical years
  drawBackgroundSpaghettiCanvas(ctx, layout, data, info);

  // Zero baseline annotation (drawn above historical spaghetti with paper halo)
  ctx.save();
  ctx.font = `500 10px ${FONT_MONO}`;
  ctx.textAlign = refLabels.zero.anchor === 'end' ? 'right' : 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = PAPER_BG;
  ctx.strokeText(refLabels.zero.text, refLabels.zero.x, refLabels.zero.y);
  ctx.fillStyle = '#5E5A4E';
  ctx.fillText(refLabels.zero.text, refLabels.zero.x, refLabels.zero.y);
  ctx.restore();

  // Clip curves inside plot
  ctx.save();
  ctx.beginPath();
  ctx.rect(layout.plotLeft, layout.plotTop, layout.plotW, layout.plotH);
  ctx.clip();

  // 5. Hobday P90 Threshold
  if (showP90 && Array.isArray(threshold90) && threshold90.length > 0) {
    ctx.save();
    ctx.strokeStyle = P90_COLOR;
    ctx.lineWidth = 1.65;
    ctx.setLineDash([5, 3.5]);
    ctx.beginPath();
    for (let d = 0; d < threshold90.length && d < 365; d++) {
      const th = threshold90[d];
      if (!Number.isFinite(th)) continue;
      const x = layout.doyToX(d);
      const y = layout.anomCToY(th);
      if (d === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 6. Benchmark years
  for (const bench of benchmarkYears) {
    const arr = data.years[String(bench.year)];
    if (!arr) continue;
    ctx.save();
    ctx.strokeStyle = bench.color;
    ctx.lineWidth = 1.85;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    let drawing = false;
    for (let d = 0; d < arr.length && d < 365; d++) {
      const v = arr[d];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        drawing = false;
        continue;
      }
      const x = layout.doyToX(d);
      const y = layout.anomCToY(v);
      if (!drawing) {
        ctx.moveTo(x, y);
        drawing = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // 7. Current year crimson highlight
  const curArr = data.years[String(info.currentYear)] ?? [];
  ctx.save();
  ctx.strokeStyle = CRIMSON;
  ctx.lineWidth = layout.compact ? 2.8 : 3.2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  let curDrawing = false;
  for (let d = 0; d <= info.latestDoy && d < curArr.length; d++) {
    const v = curArr[d];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      curDrawing = false;
      continue;
    }
    const x = layout.doyToX(d);
    const y = layout.anomCToY(v);
    if (!curDrawing) {
      ctx.moveTo(x, y);
      curDrawing = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.restore();

  // Terminal dot
  ctx.save();
  ctx.fillStyle = CRIMSON;
  ctx.strokeStyle = PAPER_BG;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(callouts.hero.hx, callouts.hero.hy, layout.compact ? 4.2 : 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Old record dot + hairline pointer + text
  const { oldRec } = callouts;
  ctx.save();
  ctx.fillStyle = PAPER_BG;
  ctx.strokeStyle = PAPER_INK;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(oldRec.rx, oldRec.ry, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.strokeStyle = '#6A655A';
  ctx.lineWidth = 1;
  ctx.moveTo(oldRec.rx, oldRec.ry);
  ctx.lineTo(oldRec.lx, oldRec.ly);
  ctx.stroke();

  ctx.font = `600 ${layout.compact ? 10 : 11}px ${FONT_SANS}`;
  ctx.textAlign = oldRec.anchor;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = PAPER_BG;
  ctx.strokeText(oldRec.labelText, oldRec.lx + (oldRec.anchor === 'start' ? 3 : -3), oldRec.ly);
  ctx.fillStyle = PAPER_INK;
  ctx.fillText(oldRec.labelText, oldRec.lx + (oldRec.anchor === 'start' ? 3 : -3), oldRec.ly);
  ctx.restore();

  // Hero callout label
  const { hero } = callouts;
  ctx.save();
  ctx.textAlign = hero.anchor;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.font = `700 ${layout.compact ? 14 : 16.5}px ${FONT_MONO}`;
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = PAPER_BG;
  ctx.strokeText(hero.primaryText, hero.tx, hero.ty - 7);
  ctx.fillStyle = CRIMSON;
  ctx.fillText(hero.primaryText, hero.tx, hero.ty - 7);

  ctx.font = `500 ${layout.compact ? 10 : 11}px ${FONT_MONO}`;
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = PAPER_BG;
  ctx.strokeText(hero.secondaryText, hero.tx, hero.ty + 10);
  ctx.fillStyle = PAPER_MUTED;
  ctx.fillText(hero.secondaryText, hero.tx, hero.ty + 10);
  ctx.restore();

  // P90 threshold label placed on clear right-half curve segment with 3px paper halo
  if (refLabels.p90) {
    ctx.save();
    ctx.font = `500 10px ${FONT_MONO}`;
    ctx.textAlign =
      refLabels.p90.anchor === 'end'
        ? 'right'
        : refLabels.p90.anchor === 'middle'
          ? 'center'
          : 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = PAPER_BG;
    ctx.strokeText(refLabels.p90.text, refLabels.p90.x, refLabels.p90.y);
    ctx.fillStyle = '#9F5434';
    ctx.fillText(refLabels.p90.text, refLabels.p90.x, refLabels.p90.y);
    ctx.restore();
  }

  ctx.restore(); // end plot clip

  // 8. Top-left compact legend
  const { legendBox } = layout;
  ctx.save();
  ctx.fillStyle = 'rgba(246, 244, 238, 0.90)';
  ctx.strokeStyle = 'rgba(207, 200, 182, 0.65)';
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  ctx.roundRect(legendBox.x, legendBox.y, legendBox.w, legendBox.h, 2);
  ctx.fill();
  ctx.stroke();

  const rowH = layout.compact ? 13 : 17;
  let ry = legendBox.y + (layout.compact ? 11 : 13);
  const swX1 = legendBox.x + (layout.compact ? 7 : 10);
  const swX2 = legendBox.x + (layout.compact ? 19 : 26);
  const txtX = legendBox.x + (layout.compact ? 24 : 33);
  const legFontSize = layout.compact ? 9 : 10.5;

  // Gray history line
  ctx.strokeStyle = 'rgba(130, 124, 108, 0.72)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(swX1, ry);
  ctx.lineTo(swX2, ry);
  ctx.stroke();
  ctx.font = `500 ${legFontSize}px ${FONT_SANS}`;
  ctx.fillStyle = PAPER_MUTED;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`Tahun lain sejak ${info.yearStart}`, txtX, ry);
  ry += rowH;

  // Benchmark years
  for (const bench of benchmarkYears.slice(0, 4)) {
    ctx.strokeStyle = bench.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(swX1, ry);
    ctx.lineTo(swX2, ry);
    ctx.stroke();
    ctx.font = `600 ${legFontSize}px ${FONT_MONO}`;
    ctx.fillStyle = PAPER_INK;
    ctx.fillText(bench.label, txtX, ry);
    ry += rowH;
  }

  // Current year
  ctx.strokeStyle = CRIMSON;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(swX1, ry);
  ctx.lineTo(swX2, ry);
  ctx.stroke();
  ctx.font = `700 ${legFontSize}px ${FONT_MONO}`;
  ctx.fillStyle = CRIMSON;
  ctx.fillText(`${info.currentYear} (terbaru)`, txtX, ry);
  ry += rowH;

  // P90 if shown
  if (showP90) {
    ctx.save();
    ctx.strokeStyle = P90_COLOR;
    ctx.lineWidth = 1.65;
    ctx.setLineDash([4, 2.5]);
    ctx.beginPath();
    ctx.moveTo(swX1, ry);
    ctx.lineTo(swX2, ry);
    ctx.stroke();
    ctx.restore();
    ctx.font = `500 ${legFontSize}px ${FONT_SANS}`;
    ctx.fillStyle = '#9F5434';
    ctx.fillText('Ambang MHW P90', txtX, ry);
  }
  ctx.restore();

  // 9. Embedded Inset Locator Map (borderless coast silhouette on archival paper)
  if (data.insetMap) {
    const { insetBox } = layout;
    ctx.save();
    ctx.fillStyle = 'rgba(246, 244, 238, 0.72)';
    ctx.beginPath();
    ctx.roundRect(insetBox.boxX, insetBox.boxY, insetBox.boxW, insetBox.boxH, 3);
    ctx.fill();

    const fitScale = Math.min(insetBox.mapW / insetBox.vbW, insetBox.mapH / insetBox.vbH);
    const drawW = insetBox.vbW * fitScale;
    const drawH = insetBox.vbH * fitScale;
    const offX = (insetBox.mapW - drawW) / 2;
    const offY = (insetBox.mapH - drawH) / 2;

    ctx.save();
    ctx.beginPath();
    ctx.rect(insetBox.mapX, insetBox.mapY, insetBox.mapW, insetBox.mapH);
    ctx.clip();
    ctx.translate(insetBox.mapX + offX, insetBox.mapY + offY);
    ctx.scale(fitScale, fitScale);
    ctx.translate(-insetBox.vbMinX, -insetBox.vbMinY);

    // Coastal buffer / region polygon(s) in warm terracotta coral
    ctx.fillStyle = INSET_CORAL_FILL;
    ctx.strokeStyle = INSET_CORAL_STROKE;
    ctx.lineWidth = 1.05;
    for (const d of data.insetMap.bufferPaths || []) {
      drawSvgPathOnCanvas(ctx, d);
      strokeSvgPathOnCanvas(ctx, d);
    }

    // Land polygon(s) on top
    ctx.fillStyle = INSET_LAND;
    ctx.strokeStyle = INSET_LAND_STROKE;
    ctx.lineWidth = 0.95;
    for (const d of data.insetMap.landPaths || []) {
      drawSvgPathOnCanvas(ctx, d);
      strokeSvgPathOnCanvas(ctx, d);
    }
    ctx.restore();

    // Inset micro-caption (unobtrusive mono caption)
    if (insetBox.captionLines.length > 0) {
      ctx.font = `500 8.5px ${FONT_MONO}`;
      ctx.fillStyle = PAPER_MUTED;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const capCenterX = insetBox.boxX + insetBox.boxW / 2;
      const capStartY = insetBox.mapY + insetBox.mapH + 4.5;
      insetBox.captionLines.forEach((line, idx) => {
        ctx.fillText(line, capCenterX, capStartY + idx * 11.5);
      });
    }
    ctx.restore();
  }

  ctx.restore();
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function seriesToSvgPath(
  arr: ReadonlyArray<number | null>,
  maxDoyInclusive: number,
  layout: ChartLayout
): string {
  let dAttr = '';
  let drawing = false;
  const limit = Math.min(arr.length - 1, maxDoyInclusive, 364);
  for (let d = 0; d <= limit; d++) {
    const val = arr[d];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      drawing = false;
      continue;
    }
    const x = layout.doyToX(d).toFixed(1);
    const y = layout.anomCToY(val).toFixed(1);
    dAttr += drawing ? ` L${x},${y}` : ` M${x},${y}`;
    drawing = true;
  }
  return dAttr.trim();
}

function renderSvgOverlay(
  svg: SVGSVGElement,
  layout: ChartLayout,
  data: SstRegionData,
  info: NormalizedSstInfo,
  opts: { unit: SstUnit; showP90: boolean },
  hoverTip: HTMLElement | null,
  stage: HTMLElement
): void {
  const { unit, showP90 } = opts;
  const secUnit: SstUnit = unit === 'C' ? 'F' : 'C';
  const callouts = computeCalloutGeometry(layout, data, info, unit);
  const refLabels = computeReferenceLabelsLayout(layout, data, info, callouts, showP90);

  svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
  svg.replaceChildren();

  // Clip path for chart plot area
  const defs = createSvgEl('defs', {});
  const clipId = 'sst-plot-clip';
  const clipPath = createSvgEl('clipPath', { id: clipId });
  clipPath.appendChild(
    createSvgEl('rect', {
      x: layout.plotLeft,
      y: layout.plotTop,
      width: layout.plotW,
      height: layout.plotH
    })
  );
  defs.appendChild(clipPath);
  svg.appendChild(defs);

  // 1. Horizontal gridlines & Left Y-Axis
  const gridGroup = createSvgEl('g', { class: 'sst-grid-group' });
  for (let idx = 0; idx < layout.primaryTicks.length; idx++) {
    const tVal = layout.primaryTicks[idx];
    const y = layout.valToY(tVal);
    const isZero = Math.abs(tVal) < 1e-6;
    const isTop = idx === layout.primaryTicks.length - 1;

    gridGroup.appendChild(
      createSvgEl('line', {
        x1: layout.plotLeft,
        y1: y,
        x2: layout.plotRight,
        y2: y,
        stroke: isZero ? PAPER_ZERO : PAPER_GRID,
        'stroke-width': isZero ? 1.35 : 0.9
      })
    );

    const lbl = createSvgEl('text', {
      x: layout.plotLeft - 8,
      y,
      'text-anchor': 'end',
      'dominant-baseline': 'middle',
      fill: isZero ? PAPER_INK : PAPER_MUTED,
      'font-family': FONT_MONO,
      'font-size': layout.compact ? 10 : 11.5,
      'font-weight': isZero ? 600 : 500
    });
    lbl.textContent = formatAxisTick(tVal, isTop ? unit : undefined);
    gridGroup.appendChild(lbl);
  }

  // Right Y-axis (secondary unit)
  for (let idx = 0; idx < layout.secondaryTicks.length; idx++) {
    const st = layout.secondaryTicks[idx];
    const y = layout.valToY(st.primaryEquiv);
    const isTop = idx === layout.secondaryTicks.length - 1;

    gridGroup.appendChild(
      createSvgEl('line', {
        x1: layout.plotRight,
        y1: y,
        x2: layout.plotRight + 4,
        y2: y,
        stroke: PAPER_FRAME,
        'stroke-width': 0.9
      })
    );

    const lbl = createSvgEl('text', {
      x: layout.plotRight + 8,
      y,
      'text-anchor': 'start',
      'dominant-baseline': 'middle',
      fill: '#6D7670',
      'font-family': FONT_MONO,
      'font-size': layout.compact ? 10 : 11.5,
      'font-weight': 500
    });
    lbl.textContent = formatAxisTick(st.val, isTop ? secUnit : undefined);
    gridGroup.appendChild(lbl);
  }

  // Top axis labels
  const leftHead = createSvgEl('text', {
    x: layout.plotLeft,
    y: 22,
    'text-anchor': 'start',
    fill: PAPER_MUTED,
    'font-family': FONT_MONO,
    'font-size': 10,
    'font-weight': 500
  });
  leftHead.textContent = `Anomali (°${unit})`;
  gridGroup.appendChild(leftHead);

  const rightHead = createSvgEl('text', {
    x: layout.plotRight,
    y: 22,
    'text-anchor': 'end',
    fill: '#6D7670',
    'font-family': FONT_MONO,
    'font-size': 10,
    'font-weight': 500
  });
  rightHead.textContent = `Skala °${secUnit}`;
  gridGroup.appendChild(rightHead);

  // Baseline note (with archival paper halo over background spaghetti)
  const zeroLbl = createSvgEl('text', {
    x: refLabels.zero.x,
    y: refLabels.zero.y,
    'text-anchor': refLabels.zero.anchor,
    'dominant-baseline': 'middle',
    fill: '#5E5A4E',
    'font-family': FONT_MONO,
    'font-size': 10,
    'font-weight': 500,
    stroke: PAPER_BG,
    'stroke-width': 3.5,
    'stroke-linejoin': 'round',
    'paint-order': 'stroke',
    style: `paint-order: stroke; stroke: ${PAPER_BG}; stroke-width: 3.5px; stroke-linejoin: round;`
  });
  zeroLbl.textContent = refLabels.zero.text;
  gridGroup.appendChild(zeroLbl);

  // Month dividers & labels
  for (let m = 0; m < 12; m++) {
    const bx = layout.doyToX(MONTH_STARTS[m]);
    gridGroup.appendChild(
      createSvgEl('line', {
        x1: bx,
        y1: layout.plotTop,
        x2: bx,
        y2: layout.plotBottom,
        stroke: 'rgba(216, 212, 199, 0.5)',
        'stroke-width': 0.8
      })
    );
    gridGroup.appendChild(
      createSvgEl('line', {
        x1: bx,
        y1: layout.plotBottom,
        x2: bx,
        y2: layout.plotBottom + 5,
        stroke: PAPER_FRAME,
        'stroke-width': 1
      })
    );
    const midX = layout.doyToX(MONTH_STARTS[m] + MONTH_DAYS[m] / 2);
    const mLbl = createSvgEl('text', {
      x: midX,
      y: layout.plotBottom + 18,
      'text-anchor': 'middle',
      fill: PAPER_MUTED,
      'font-family': FONT_MONO,
      'font-size': layout.compact ? 10 : 11,
      'font-weight': 500
    });
    mLbl.textContent = MONTH_NAMES_ID[m];
    gridGroup.appendChild(mLbl);
  }
  gridGroup.appendChild(
    createSvgEl('line', {
      x1: layout.plotLeft,
      y1: layout.plotBottom,
      x2: layout.plotRight,
      y2: layout.plotBottom,
      stroke: PAPER_FRAME,
      'stroke-width': 1
    })
  );
  gridGroup.appendChild(
    createSvgEl('line', {
      x1: layout.plotRight,
      y1: layout.plotBottom,
      x2: layout.plotRight,
      y2: layout.plotBottom + 5,
      stroke: PAPER_FRAME,
      'stroke-width': 1
    })
  );
  svg.appendChild(gridGroup);

  // 2. Curves group (clipped to plot area)
  const plotGroup = createSvgEl('g', { 'clip-path': `url(#${clipId})` });
  const threshold90 = data.threshold90 ?? [];
  const benchmarkYears = data.benchmarkYears ?? [];

  // Hobday P90 dashed line
  if (showP90 && Array.isArray(threshold90) && threshold90.length > 0) {
    const p90D = seriesToSvgPath(threshold90, 364, layout);
    if (p90D) {
      plotGroup.appendChild(
        createSvgEl('path', {
          d: p90D,
          fill: 'none',
          stroke: P90_COLOR,
          'stroke-width': 1.65,
          'stroke-dasharray': '4 3',
          'stroke-linecap': 'round',
          opacity: 0.94
        })
      );
    }
  }

  // Benchmark years
  for (const bench of benchmarkYears) {
    const arr = data.years[String(bench.year)];
    if (!arr) continue;
    const dAttr = seriesToSvgPath(arr, 364, layout);
    if (!dAttr) continue;
    plotGroup.appendChild(
      createSvgEl('path', {
        d: dAttr,
        fill: 'none',
        stroke: bench.color,
        'stroke-width': 1.85,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round'
      })
    );
  }

  // Current year crimson line
  const curArr = data.years[String(info.currentYear)] ?? [];
  const curD = seriesToSvgPath(curArr, info.latestDoy, layout);
  if (curD) {
    plotGroup.appendChild(
      createSvgEl('path', {
        d: curD,
        fill: 'none',
        stroke: CRIMSON,
        'stroke-width': layout.compact ? 2.8 : 3.2,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round'
      })
    );
  }

  // Old record pointer + dot + label
  const { oldRec, hero } = callouts;
  plotGroup.appendChild(
    createSvgEl('line', {
      x1: oldRec.rx,
      y1: oldRec.ry,
      x2: oldRec.lx,
      y2: oldRec.ly,
      stroke: '#6A655A',
      'stroke-width': 1
    })
  );
  plotGroup.appendChild(
    createSvgEl('circle', {
      cx: oldRec.rx,
      cy: oldRec.ry,
      r: 3.2,
      fill: PAPER_BG,
      stroke: PAPER_INK,
      'stroke-width': 1.4
    })
  );
  const oldLbl = createSvgEl('text', {
    x: oldRec.lx + (oldRec.anchor === 'start' ? 3 : -3),
    y: oldRec.ly,
    'text-anchor': oldRec.anchor,
    'dominant-baseline': 'middle',
    fill: PAPER_INK,
    'font-family': FONT_SANS,
    'font-size': layout.compact ? 10 : 11,
    'font-weight': 600,
    stroke: PAPER_BG,
    'stroke-width': 4.5,
    'stroke-linejoin': 'round',
    'paint-order': 'stroke',
    style: HALO_STYLE
  });
  oldLbl.textContent = oldRec.labelText;
  plotGroup.appendChild(oldLbl);

  // Terminal dot + hero label
  plotGroup.appendChild(
    createSvgEl('circle', {
      cx: hero.hx,
      cy: hero.hy,
      r: layout.compact ? 4.2 : 5,
      fill: CRIMSON,
      stroke: PAPER_BG,
      'stroke-width': 2
    })
  );
  const heroPrimary = createSvgEl('text', {
    x: hero.tx,
    y: hero.ty - 7,
    'text-anchor': hero.anchor,
    'dominant-baseline': 'middle',
    fill: CRIMSON,
    'font-family': FONT_MONO,
    'font-size': layout.compact ? 14 : 16.5,
    'font-weight': 700,
    stroke: PAPER_BG,
    'stroke-width': 4.5,
    'stroke-linejoin': 'round',
    'paint-order': 'stroke',
    style: HALO_STYLE
  });
  heroPrimary.textContent = hero.primaryText;
  plotGroup.appendChild(heroPrimary);

  const heroSecondary = createSvgEl('text', {
    x: hero.tx,
    y: hero.ty + 10,
    'text-anchor': hero.anchor,
    'dominant-baseline': 'middle',
    fill: PAPER_MUTED,
    'font-family': FONT_MONO,
    'font-size': layout.compact ? 10 : 11,
    'font-weight': 500,
    stroke: PAPER_BG,
    'stroke-width': 4.5,
    'stroke-linejoin': 'round',
    'paint-order': 'stroke',
    style: HALO_STYLE
  });
  heroSecondary.textContent = hero.secondaryText;
  plotGroup.appendChild(heroSecondary);

  if (refLabels.p90) {
    const p90Text = createSvgEl('text', {
      x: refLabels.p90.x,
      y: refLabels.p90.y,
      'text-anchor': refLabels.p90.anchor,
      'dominant-baseline': 'middle',
      fill: '#9F5434',
      'font-family': FONT_MONO,
      'font-size': 10,
      'font-weight': 500,
      stroke: PAPER_BG,
      'stroke-width': 3,
      'stroke-linejoin': 'round',
      'paint-order': 'stroke',
      style: HALO_STYLE
    });
    p90Text.textContent = refLabels.p90.text;
    plotGroup.appendChild(p90Text);
  }

  svg.appendChild(plotGroup);

  // 3. Top-left compact legend
  const { legendBox } = layout;
  const legendG = createSvgEl('g', { class: 'sst-legend' });
  legendG.appendChild(
    createSvgEl('rect', {
      x: legendBox.x,
      y: legendBox.y,
      width: legendBox.w,
      height: legendBox.h,
      rx: 2,
      fill: 'rgba(246, 244, 238, 0.90)',
      stroke: 'rgba(207, 200, 182, 0.65)',
      'stroke-width': 0.85
    })
  );

  const rowH = layout.compact ? 13 : 17;
  let ry = legendBox.y + (layout.compact ? 11 : 13);
  const swX1 = legendBox.x + (layout.compact ? 7 : 10);
  const swX2 = legendBox.x + (layout.compact ? 19 : 26);
  const txtX = legendBox.x + (layout.compact ? 24 : 33);
  const legFontSize = layout.compact ? 9 : 10.5;

  const addLegendEntry = (
    color: string,
    strokeW: number,
    text: string,
    optsEntry: { mono?: boolean; bold?: boolean; dashed?: boolean; textColor?: string } = {}
  ): void => {
    const line = createSvgEl('line', {
      x1: swX1,
      y1: ry,
      x2: swX2,
      y2: ry,
      stroke: color,
      'stroke-width': strokeW,
      'stroke-linecap': 'round'
    });
    if (optsEntry.dashed) line.setAttribute('stroke-dasharray', '4 2.5');
    legendG.appendChild(line);

    const lbl = createSvgEl('text', {
      x: txtX,
      y: ry,
      'dominant-baseline': 'middle',
      fill: optsEntry.textColor ?? PAPER_INK,
      'font-family': optsEntry.mono ? FONT_MONO : FONT_SANS,
      'font-size': legFontSize,
      'font-weight': optsEntry.bold ? 700 : 500
    });
    lbl.textContent = text;
    legendG.appendChild(lbl);
    ry += rowH;
  };

  addLegendEntry('rgba(130, 124, 108, 0.72)', 1.3, `Tahun lain sejak ${info.yearStart}`, {
    textColor: PAPER_MUTED
  });
  for (const bench of benchmarkYears.slice(0, 4)) {
    addLegendEntry(bench.color, 2, bench.label, { mono: true, bold: true });
  }
  addLegendEntry(CRIMSON, 3, `${info.currentYear} (terbaru)`, {
    mono: true,
    bold: true,
    textColor: CRIMSON
  });
  if (showP90) {
    addLegendEntry(P90_COLOR, 1.65, 'Ambang MHW P90', {
      dashed: true,
      textColor: '#9F5434'
    });
  }
  svg.appendChild(legendG);

  // 4. Embedded Inset Locator Map (borderless coast silhouette on archival paper)
  if (data.insetMap) {
    const { insetBox } = layout;
    const insetG = createSvgEl('g', { class: 'sst-inset-map' });
    insetG.appendChild(
      createSvgEl('rect', {
        x: insetBox.boxX,
        y: insetBox.boxY,
        width: insetBox.boxW,
        height: insetBox.boxH,
        rx: 3,
        fill: 'rgba(246, 244, 238, 0.72)'
      })
    );

    const innerSvg = createSvgEl('svg', {
      x: insetBox.mapX,
      y: insetBox.mapY,
      width: insetBox.mapW,
      height: insetBox.mapH,
      viewBox: data.insetMap.viewBox || '0 0 120 120',
      preserveAspectRatio: 'xMidYMid meet'
    });
    for (const d of data.insetMap.bufferPaths || []) {
      innerSvg.appendChild(
        createSvgEl('path', {
          d,
          fill: INSET_CORAL_FILL,
          stroke: INSET_CORAL_STROKE,
          'stroke-width': 1.05
        })
      );
    }
    for (const d of data.insetMap.landPaths || []) {
      innerSvg.appendChild(
        createSvgEl('path', {
          d,
          fill: INSET_LAND,
          stroke: INSET_LAND_STROKE,
          'stroke-width': 0.95
        })
      );
    }
    insetG.appendChild(innerSvg);

    if (insetBox.captionLines.length > 0) {
      const capCenterX = insetBox.boxX + insetBox.boxW / 2;
      const capStartY = insetBox.mapY + insetBox.mapH + 13;
      const cap = createSvgEl('text', {
        x: capCenterX,
        y: capStartY,
        'text-anchor': 'middle',
        fill: PAPER_MUTED,
        'font-family': FONT_MONO,
        'font-size': 8.5,
        'font-weight': 500,
        'letter-spacing': '0.02em'
      });
      insetBox.captionLines.forEach((line, idx) => {
        const tspan = createSvgEl('tspan', {
          x: capCenterX,
          dy: idx === 0 ? 0 : 11.5
        });
        tspan.textContent = line;
        cap.appendChild(tspan);
      });
      insetG.appendChild(cap);
    }
    svg.appendChild(insetG);
  }

  // 5. Interactive Hover Crosshair & Active Dots
  const hoverG = createSvgEl('g', {
    class: 'sst-hover-layer',
    style: 'display:none; pointer-events:none;'
  });
  const crosshair = createSvgEl('line', {
    x1: 0,
    y1: layout.plotTop,
    x2: 0,
    y2: layout.plotBottom,
    stroke: PAPER_INK,
    'stroke-width': 1,
    'stroke-dasharray': '3 2',
    opacity: 0.5
  });
  hoverG.appendChild(crosshair);

  const benchDots = new Map<number, SVGCircleElement>();
  for (const bench of benchmarkYears) {
    const dot = createSvgEl('circle', {
      cx: 0,
      cy: 0,
      r: 3.4,
      fill: bench.color,
      stroke: PAPER_CARD,
      'stroke-width': 1.4,
      style: 'display:none;'
    });
    hoverG.appendChild(dot);
    benchDots.set(bench.year, dot);
  }

  const curDot = createSvgEl('circle', {
    cx: 0,
    cy: 0,
    r: 4.5,
    fill: CRIMSON,
    stroke: PAPER_CARD,
    'stroke-width': 1.8,
    style: 'display:none;'
  });
  hoverG.appendChild(curDot);
  svg.appendChild(hoverG);

  const updateHover = (clientX: number): void => {
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * layout.width;
    if (svgX < layout.plotLeft - 6 || svgX > layout.plotRight + 6) {
      hideHover();
      return;
    }
    const clampedX = clamp(svgX, layout.plotLeft, layout.plotRight);
    const doy = clamp(
      Math.round(((clampedX - layout.plotLeft) / layout.plotW) * 364),
      0,
      364
    );
    const snapX = layout.doyToX(doy);

    hoverG.style.display = 'block';
    crosshair.setAttribute('x1', String(snapX));
    crosshair.setAttribute('x2', String(snapX));

    const curVal = curArr[doy];
    const hasCur = doy <= info.latestDoy && typeof curVal === 'number' && Number.isFinite(curVal);
    if (hasCur) {
      curDot.style.display = 'block';
      curDot.setAttribute('cx', String(snapX));
      curDot.setAttribute('cy', String(layout.anomCToY(curVal)));
    } else {
      curDot.style.display = 'none';
    }

    const benchLines: Array<{ bench: SstBenchmarkYear; val: number }> = [];
    for (const bench of benchmarkYears) {
      const dot = benchDots.get(bench.year);
      const val = data.years[String(bench.year)]?.[doy];
      if (dot && typeof val === 'number' && Number.isFinite(val)) {
        dot.style.display = 'block';
        dot.setAttribute('cx', String(snapX));
        dot.setAttribute('cy', String(layout.anomCToY(val)));
        benchLines.push({ bench, val });
      } else if (dot) {
        dot.style.display = 'none';
      }
    }

    if (!hoverTip) return;
    const p90Val = threshold90[doy];
    const p90Known = Number.isFinite(p90Val);
    const aboveP90 = hasCur && p90Known && curVal > p90Val;

    // Build crisp tooltip content safely via DOM nodes
    hoverTip.replaceChildren();
    const head = document.createElement('div');
    head.style.cssText = 'font-weight:700;margin-bottom:4px;color:#1C2421;';
    head.textContent = formatDoyShort(doy);
    hoverTip.appendChild(head);

    const addTipRow = (dotColor: string, label: string, valText: string, bold = false): void => {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:12px;line-height:1.4;';
      const left = document.createElement('span');
      left.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';
      const sw = document.createElement('span');
      sw.style.cssText = `display:inline-block;width:8px;height:2.5px;border-radius:1px;background:${dotColor};`;
      const lbl = document.createElement('span');
      lbl.textContent = label;
      left.append(sw, lbl);

      const right = document.createElement('span');
      right.style.fontWeight = bold ? '700' : '500';
      if (bold) right.style.color = dotColor;
      right.textContent = valText;
      row.append(left, right);
      hoverTip.appendChild(row);
    };

    if (hasCur) {
      addTipRow(
        CRIMSON,
        String(info.currentYear),
        `${formatTempDelta(curVal, unit)} (${formatTempDelta(curVal, secUnit)})`,
        true
      );
    } else {
      addTipRow(CRIMSON, String(info.currentYear), 'Belum tersedia', false);
    }

    if (p90Known) {
      const p90Tag = hasCur ? (aboveP90 ? ' · > P90' : ' · normal') : '';
      addTipRow(P90_COLOR, 'P90 Hobday', `${formatTempDelta(p90Val, unit)}${p90Tag}`);
    }

    for (const { bench, val } of benchLines) {
      addTipRow(bench.color, bench.label, formatTempDelta(val, unit));
    }

    hoverTip.hidden = false;
    const stageRect = stage.getBoundingClientRect();
    const tipRect = hoverTip.getBoundingClientRect();
    const relX = (snapX / layout.width) * rect.width + (rect.left - stageRect.left);
    const placeLeft = snapX > layout.plotLeft + layout.plotW * 0.62;
    const leftPx = placeLeft
      ? Math.max(12, relX - tipRect.width - 14)
      : Math.min(stageRect.width - tipRect.width - 12, relX + 14);

    hoverTip.style.left = `${Math.round(leftPx)}px`;
    hoverTip.style.top = '16px';
  };

  const hideHover = (): void => {
    hoverG.style.display = 'none';
    if (hoverTip) hoverTip.hidden = true;
  };

  svg.addEventListener('pointermove', (e) => updateHover(e.clientX));
  svg.addEventListener('pointerdown', (e) => updateHover(e.clientX));
  svg.addEventListener('pointerleave', hideHover);
}

/**
 * Creates and manages the Pilar 2 Editorial Marine Heatwave SST Chart controller.
 */
export function createSstController(): {
  loadAndMount(regionKey?: string): Promise<void>;
  setRegion(regionKey: string): Promise<void>;
  setUnit(unit: SstUnit): void;
  setShowP90(show: boolean): void;
  getState(): SstState;
} {
  const state: SstState = {
    regionKey: 'selatan-jawa-bali',
    regionData: null,
    unit: 'C',
    showP90: true
  };

  const cache = new Map<string, SstRegionData>();
  let activeAbort: AbortController | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let rafDrawId = 0;

  // Dedicated inner wrapper inside #sst-chart-stage so #sst-hover-tip stays intact
  let plotWrap: HTMLDivElement | null = null;
  let bgCanvas: HTMLCanvasElement | null = null;
  let overlaySvg: SVGSVGElement | null = null;

  const ensureStageShell = (stage: HTMLElement): {
    wrap: HTMLDivElement;
    canvas: HTMLCanvasElement;
    svg: SVGSVGElement;
    hoverTip: HTMLElement | null;
  } => {
    const hoverTip = document.getElementById(DOM_IDS.sstHoverTip);
    if (!plotWrap || !stage.contains(plotWrap)) {
      plotWrap = document.createElement('div');
      plotWrap.className = 'sst-plot-wrap';
      plotWrap.style.cssText = 'position:relative;width:100%;';

      bgCanvas = document.createElement('canvas');
      bgCanvas.style.cssText =
        'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;';

      overlaySvg = document.createElementNS(SVG_NS, 'svg');
      overlaySvg.style.cssText =
        'position:relative;width:100%;height:100%;display:block;cursor:crosshair;touch-action:pan-y;';

      plotWrap.append(bgCanvas, overlaySvg);
      if (hoverTip && hoverTip.parentElement === stage) {
        stage.insertBefore(plotWrap, hoverTip);
      } else {
        stage.appendChild(plotWrap);
      }
    }

    if (!resizeObserver) {
      resizeObserver = new ResizeObserver(() => {
        if (rafDrawId) cancelAnimationFrame(rafDrawId);
        rafDrawId = requestAnimationFrame(() => {
          rafDrawId = 0;
          drawChart();
        });
      });
      resizeObserver.observe(stage);
    }

    return {
      wrap: plotWrap,
      canvas: bgCanvas!,
      svg: overlaySvg!,
      hoverTip
    };
  };

  const syncDomMeta = (): void => {
    // Sync region buttons
    const regionBtns = document.querySelectorAll<HTMLButtonElement>('[data-sst-region]');
    regionBtns.forEach((btn) => {
      const active = btn.dataset.sstRegion === state.regionKey;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    // Sync unit & P90 buttons
    const btnUnit = document.getElementById(DOM_IDS.btnSstUnit);
    if (btnUnit) {
      btnUnit.setAttribute('aria-pressed', state.unit === 'F' ? 'true' : 'false');
      btnUnit.textContent = state.unit === 'C' ? '°C / °F' : '°F / °C';
    }
    const btnP90 = document.getElementById(DOM_IDS.btnSstP90);
    if (btnP90) {
      btnP90.setAttribute('aria-pressed', state.showP90 ? 'true' : 'false');
    }

    if (!state.regionData) return;
    const data = state.regionData;
    const info = normalizeSstInfo(data);
    const secUnit: SstUnit = state.unit === 'C' ? 'F' : 'C';

    const titleEl = document.getElementById(DOM_IDS.sstTitle);
    if (titleEl) {
      titleEl.textContent = buildSstHeadline(info);
    }

    const subtitleEl = document.getElementById(DOM_IDS.sstSubtitle);
    if (subtitleEl) {
      const prelimPart = info.isPreliminary
        ? ` · ${info.preliminaryDays} hari terakhir preliminary`
        : '';
      subtitleEl.textContent = `${
        data.subtitle ||
        `Kurva harian zona penyangga pesisir 75 km terhadap klimatologi ${data.baselinePeriod || '1991–2020'}`
      }${prelimPart} · ${data.source}`;
    }

    const latestCard = document.getElementById(DOM_IDS.sstCardLatest);
    if (latestCard) {
      const valEl = latestCard.querySelector('.sst-card-value');
      const noteEl = latestCard.querySelector('.sst-card-note');
      if (valEl) {
        valEl.textContent = `${formatTempDelta(info.latestAnomalyC, state.unit)} (${formatTempDelta(
          info.latestAnomalyC,
          secUnit
        )})`;
      }
      if (noteEl) {
        const sstPart = Number.isFinite(info.latestSstC)
          ? ` · SST aktual ${formatAbsTemp(info.latestSstC, state.unit)}`
          : '';
        const prelimTxt = info.isPreliminary ? ` · ${info.preliminaryNote}` : '';
        noteEl.textContent = `${info.latestDateLabel}${sstPart}${prelimTxt}`;
      }
    }

    const mhwCard = document.getElementById(DOM_IDS.sstCardMhw);
    if (mhwCard) {
      const valEl = mhwCard.querySelector('.sst-card-value');
      const noteEl = mhwCard.querySelector('.sst-card-note');
      if (valEl) {
        valEl.textContent = info.mhwCategoryLabel;
      }
      if (noteEl) {
        const streakSummary = formatMhwStreakSummary(
          info.mhwStreakDays,
          info.currentYearMhwDays,
          info.currentYear
        );
        const threshTxt = `Ambang P90 ${formatTempDelta(info.mhwThresholdC, state.unit)}.`;
        const impactTxt = info.mhwImpactNote ? ` ${info.mhwImpactNote}` : '';
        noteEl.textContent = `${streakSummary} · ${threshTxt}${impactTxt}`;
      }
    }

    const recordCard = document.getElementById(DOM_IDS.sstCardRecord);
    if (recordCard) {
      const valEl = recordCard.querySelector('.sst-card-value');
      const noteEl = recordCard.querySelector('.sst-card-note');
      if (valEl) {
        if (info.isNewAllTimeRecord) {
          valEl.textContent = `${formatTempDelta(
            info.currentYearPeak.anomalyC,
            state.unit
          )} (${info.currentYearPeak.dateLabel})`;
        } else {
          valEl.textContent = `${formatTempDelta(info.oldRecord.anomalyC, state.unit)} (${
            info.oldRecord.dateLabel
          })`;
        }
      }
      if (noteEl) {
        if (info.isNewAllTimeRecord) {
          noteEl.textContent = `Rekor baru sepanjang masa (${info.yearStart}–${info.currentYear}), melampaui rekor lama ${formatTempDelta(
            info.oldRecord.anomalyC,
            state.unit
          )} pada ${info.oldRecord.dateLabel}.`;
        } else {
          noteEl.textContent = `Rekor historis ${info.yearStart}–${
            info.currentYear - 1
          }. Puncak ${info.currentYear} sejauh ini ${formatTempDelta(
            info.currentYearPeak.anomalyC,
            state.unit
          )} (${info.currentYearPeak.dateLabel}).`;
        }
      }
    }
  };

  const drawChart = (): void => {
    const stage = document.getElementById(DOM_IDS.sstChartStage);
    if (!stage || !state.regionData) return;

    const { wrap, canvas, svg, hoverTip } = ensureStageShell(stage);
    const stageWidth = stage.clientWidth;
    const cs = typeof window !== 'undefined' ? window.getComputedStyle(stage) : null;
    const hPad = cs
      ? (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0)
      : 0;
    // Skip painting if hidden (width 0); ResizeObserver triggers immediately on reveal
    const width =
      stageWidth > 60
        ? Math.round(stageWidth - hPad)
        : Math.max(320, Math.min(1060, (typeof window !== 'undefined' ? window.innerWidth : 960) - 48));
    const compact = width < 560;
    const height = compact
      ? Math.round(clamp(width * 0.72, 310, 420))
      : Math.round(clamp(width * 0.47, 420, 520));

    wrap.style.height = `${height}px`;

    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const ctx = canvas.getContext('2d');
    const info = normalizeSstInfo(state.regionData);
    const layout = computeChartLayout(width, height, state.regionData, {
      unit: state.unit,
      showP90: state.showP90
    });

    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = PAPER_BG;
      ctx.fillRect(0, 0, width, height);
      drawBackgroundSpaghettiCanvas(ctx, layout, state.regionData, info);
    }

    renderSvgOverlay(
      svg,
      layout,
      state.regionData,
      info,
      { unit: state.unit, showP90: state.showP90 },
      hoverTip,
      stage
    );
  };

  const loadRegionData = async (regionKey: string): Promise<void> => {
    state.regionKey = regionKey;
    syncDomMeta();

    const cached = cache.get(regionKey);
    if (cached) {
      state.regionData = cached;
      syncDomMeta();
      drawChart();
      return;
    }

    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;

    try {
      const resp = await fetch(`/data/sst/${encodeURIComponent(regionKey)}.json`, {
        signal: controller.signal
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} saat memuat data SST ${regionKey}`);
      }
      const parsed = (await resp.json()) as SstRegionData;
      if (controller.signal.aborted) return;

      cache.set(regionKey, parsed);
      state.regionData = parsed;
      syncDomMeta();
      drawChart();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      const subtitleEl = document.getElementById(DOM_IDS.sstSubtitle);
      if (subtitleEl) {
        subtitleEl.textContent = `Gagal memuat seri NOAA OISST v2.1 untuk wilayah ${regionKey}.`;
      }
      throw err;
    }
  };

  return {
    async loadAndMount(regionKey = 'selatan-jawa-bali'): Promise<void> {
      await loadRegionData(regionKey);
    },
    async setRegion(regionKey: string): Promise<void> {
      await loadRegionData(regionKey);
    },
    setUnit(unit: SstUnit): void {
      if (state.unit === unit) return;
      state.unit = unit;
      syncDomMeta();
      drawChart();
    },
    setShowP90(show: boolean): void {
      if (state.showP90 === show) return;
      state.showP90 = show;
      syncDomMeta();
      drawChart();
    },
    getState(): SstState {
      return { ...state };
    }
  };
}
