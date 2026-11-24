/**
 * Shared TypeScript contracts, scientific classifiers, formatting utilities,
 * and strict DOM ID registry for ocean.transbulent.id.
 */

export type UnitSystem = 'm' | 'ft';
export type SstUnit = 'C' | 'F';
export type WavePaletteMode = 'broadcast' | 'crameri';
export type PillarMode = 'wave' | 'sst';

export type BmkgKey =
  | 'tenang'
  | 'rendah'
  | 'sedang'
  | 'tinggi'
  | 'sangat-tinggi'
  | 'ekstrem';

export type RobRisk = 'rendah' | 'waspada' | 'siaga';

export interface WaveRegionMeta {
  key: string;
  name: string;
  bbox: [number, number, number, number];
  center: [number, number];
  zoom: number;
  width: number;
  height: number;
  timezone: string;
  tzLabel: string;
  frameCount: number;
  stepHours: number;
  timestamps: string[];
  framePathTemplate: string;
  coastalPeaksUrl: string;
}

export interface WaveManifest {
  runId: string;
  generatedAt: string;
  source: string;
  hsMax: number;
  tpMax: number;
  globalRegion?: string;
  regions: Record<string, WaveRegionMeta>;
}

export interface CoastalPeakCorridor {
  id: string;
  name: string;
  shortName: string;
  coordinates: [number, number][];
  segments?: [number, number][][];
  samplePoint: [number, number];
  labelAnchor: [number, number];
  labelOffset: [number, number];
  peakHs: number;
  rangeMinHs: number;
  rangeMaxHs: number;
  hmax: number;
  peakTp: number;
  peakTimeIso: string;
  bmkgKey: BmkgKey;
  peakSeaLevelM: number;
  tideAnomalyM?: number;
  waveSetupM: number;
  totalCoastalSurgeM: number;
  robRisk: RobRisk;
}

export interface OceanPortItem {
  id: string;
  name: string;
  kind: 'pps' | 'ppn' | 'ppp' | 'ferry' | 'niaga';
  province: string;
  regency: string;
  lon: number;
  lat: number;
  oceanLon: number;
  oceanLat: number;
  corridorId: string;
  vesselNote: string;
}

export interface VesselSafetyStatus {
  smallBoat: { label: string; tone: 'aman' | 'waspada' | 'tunda' };
  mediumVessel: { label: string; tone: 'aman' | 'waspada' | 'tunda' };
  ferryShip: { label: string; tone: 'aman' | 'waspada' | 'tunda' };
}

export function evaluateVesselSafety(hsMeters: number): VesselSafetyStatus {
  const hs = Number.isFinite(hsMeters) ? hsMeters : 0;
  return {
    smallBoat:
      hs <= 0.8
        ? { label: 'Layak', tone: 'aman' }
        : hs <= 1.25
          ? { label: 'Waspada', tone: 'waspada' }
          : { label: 'Tunda Melaut', tone: 'tunda' },
    mediumVessel:
      hs <= 1.5
        ? { label: 'Layak', tone: 'aman' }
        : hs <= 2.5
          ? { label: 'Waspada', tone: 'waspada' }
          : { label: 'Tunda Melaut', tone: 'tunda' },
    ferryShip:
      hs <= 2.5
        ? { label: 'Normal', tone: 'aman' }
        : hs <= 3.5
          ? { label: 'Waspada', tone: 'waspada' }
          : { label: 'Siaga Sandar', tone: 'tunda' },
  };
}

export interface CoastalPeaksHeadline {
  title: string;
  subtitle: string;
  summary: string;
  peakHs: number;
  peakCorridorId: string;
  peakCorridorName: string;
  peakTimeIso: string;
  bmkgKey: BmkgKey;
  robRisk: RobRisk;
}

export interface CoastalPeaksFile {
  region: string;
  headline: CoastalPeaksHeadline;
  corridors: CoastalPeakCorridor[];
}

export interface SstMhwStatus {
  category: string;
  label: string;
  consecutiveDays: number;
  thresholdC: number;
  impactNote: string;
}

export interface SstOldRecord {
  year: number;
  doy: number;
  dateLabel: string;
  anomalyC: number;
}

export interface SstBenchmarkYear {
  year: number;
  color: string;
  label: string;
}

export interface SstInsetMap {
  viewBox: string;
  landPaths: string[];
  bufferPaths: string[];
  caption: string;
}

export interface SstRegionData {
  key: string;
  name: string;
  subtitle: string;
  latRangeLabel: string;
  source: string;
  baselinePeriod: string;
  preliminaryDays: number;
  latestDate: string;
  isPreliminary: boolean;
  currentYear: number;
  latestAnomalyC: number;
  latestSstC: number;
  mhwStatus: SstMhwStatus;
  oldRecord: SstOldRecord;
  benchmarkYears: SstBenchmarkYear[];
  threshold90: number[];
  years: Record<string, (number | null)[]>;
  insetMap: SstInsetMap;
}

export interface BmkgClassification {
  key: BmkgKey;
  label: string;
  color: string;
  rangeLabel: string;
  hmaxMeters: number;
  safetyAdvice: string;
}

export interface RobClassification {
  risk: RobRisk;
  label: string;
  color: string;
  note: string;
}

export interface BroadcastClockParts {
  dayDate: string;
  timeStr: string;
}

export const METERS_TO_FEET = 3.28084;

export const WAVE_BROADCAST_GRADIENT =
  'linear-gradient(90deg, #16324F 0%, #1E5683 6.25%, #1A7FBF 11%, #18A89E 15.6%, #2EC46B 24%, #B8D92B 31.25%, #F5A623 41%, #F25C19 50%, #D92626 63%, #9E0B22 75%, #7A1FA2 88%, #D946EF 100%)';

export const WAVE_CRAMERI_GRADIENT =
  'linear-gradient(90deg, #011959 0%, #103F60 16%, #246161 32%, #4A754E 48%, #8B873A 64%, #D2965A 80%, #FBB1B2 92%, #FACCFA 100%)';

const BMKG_TIERS: ReadonlyArray<{
  key: BmkgKey;
  maxExclusive: number;
  label: string;
  color: string;
  rangeLabel: string;
  safetyAdvice: string;
}> = [
  {
    key: 'tenang',
    maxExclusive: 0.5,
    label: 'Tenang',
    color: '#1E5683',
    rangeLabel: '0,0 – 0,5 m',
    safetyAdvice:
      'Aman untuk seluruh aktivitas pelayaran, perahu nelayan kecil, dan wisata pantai.'
  },
  {
    key: 'rendah',
    maxExclusive: 1.25,
    label: 'Rendah',
    color: '#18A89E',
    rangeLabel: '0,5 – 1,25 m',
    safetyAdvice:
      'Relatif aman; perahu nelayan kecil tetap mewaspadai hembusan angin lokal.'
  },
  {
    key: 'sedang',
    maxExclusive: 2.5,
    label: 'Sedang',
    color: '#2EC46B',
    rangeLabel: '1,25 – 2,5 m',
    safetyAdvice:
      'Berisiko bagi perahu nelayan kecil dan aktivitas wisata bahari di pantai terbuka.'
  },
  {
    key: 'tinggi',
    maxExclusive: 4.0,
    label: 'Tinggi',
    color: '#F5A623',
    rangeLabel: '2,5 – 4,0 m',
    safetyAdvice:
      'Berbahaya bagi perahu nelayan dan kapal tongkang; tidak disarankan berenang di pantai terbuka.'
  },
  {
    key: 'sangat-tinggi',
    maxExclusive: 6.0,
    label: 'Sangat Tinggi',
    color: '#D92626',
    rangeLabel: '4,0 – 6,0 m',
    safetyAdvice:
      'Berbahaya bagi kapal feri dan kargo menengah; hindari pelayaran dan aktivitas pesisir.'
  },
  {
    key: 'ekstrem',
    maxExclusive: Number.POSITIVE_INFINITY,
    label: 'Ekstrem',
    color: '#D946EF',
    rangeLabel: '≥ 6,0 m',
    safetyAdvice:
      'Bahaya pelayaran umum dan potensi limpasan gelombang pantai (overtopping); tunda seluruh aktivitas laut.'
  }
];

/**
 * Classifies significant wave height Hs (m) into the 6-tier BMKG Maritim public scale
 * and computes Rayleigh deep-water single-wave maximum estimate Hmax = 1.86 * Hs.
 */
export function classifyWaveBmkg(hsMeters: number): BmkgClassification {
  const safeHs = Number.isFinite(hsMeters) && hsMeters > 0 ? hsMeters : 0;
  const tier =
    BMKG_TIERS.find((item) => safeHs < item.maxExclusive) ??
    BMKG_TIERS[BMKG_TIERS.length - 1];

  return {
    key: tier.key,
    label: tier.label,
    color: tier.color,
    rangeLabel: tier.rangeLabel,
    hmaxMeters: +(safeHs * 1.86).toFixed(2),
    safetyAdvice: tier.safetyAdvice
  };
}

/**
 * Classifies combined astronomical sea level and wave setup (total coastal surge in meters)
 * into three coastal inundation (banjir rob) readiness levels.
 */
export function classifyRobRisk(totalSurgeM: number): RobClassification {
  const surge = Number.isFinite(totalSurgeM) ? totalSurgeM : 0;
  if (surge >= 1.35) {
    return {
      risk: 'siaga',
      label: 'Siaga Banjir Rob',
      color: '#D92626',
      note: 'Elevasi muka air laut total tinggi disertai energi gelombang; berisiko limpasan ke permukiman dan tambak pantai.'
    };
  }
  if (surge >= 0.90) {
    return {
      risk: 'waspada',
      label: 'Waspada Rob',
      color: '#F5A623',
      note: 'Kombinasi pasang tinggi dan wave setup berpotensi menggenangi dermaga rendah serta jalan pesisir.'
    };
  }
  return {
    risk: 'rendah',
    label: 'Rob Rendah',
    color: '#18A89E',
    note: 'Muka air pesisir berada pada kisaran pasang surut harian normal.'
  };
}

function formatIdDecimal(value: number, decimals = 1): string {
  return value.toFixed(decimals).replace('.', ',');
}

/**
 * Formats wave height in meters or feet with Indonesian decimal comma, e.g. "3,4 m" or "11,2 ft".
 */
export function formatWaveValue(
  hsMeters: number,
  unit: UnitSystem = 'm'
): string {
  if (!Number.isFinite(hsMeters)) return `– ${unit}`;
  const clamped = Math.max(0, hsMeters);
  const converted = unit === 'ft' ? clamped * METERS_TO_FEET : clamped;
  return `${formatIdDecimal(converted, 1)} ${unit}`;
}

/**
 * Formats a wave height range in meters or feet, e.g. "2,5–4,0 m" or "8,2–13,1 ft".
 */
export function formatWaveRange(
  minM: number,
  maxM: number,
  unit: UnitSystem = 'm'
): string {
  if (!Number.isFinite(minM) || !Number.isFinite(maxM)) return `– ${unit}`;
  const lo = Math.max(0, Math.min(minM, maxM));
  const hi = Math.max(0, Math.max(minM, maxM));
  const factor = unit === 'ft' ? METERS_TO_FEET : 1;
  return `${formatIdDecimal(lo * factor, 1)}–${formatIdDecimal(hi * factor, 1)} ${unit}`;
}

/**
 * Formats sea surface temperature anomaly delta (°C or °F).
 * Note: temperature difference scales by 1.8 for Fahrenheit without +32 offset.
 */
export function formatTempDelta(c: number, unit: SstUnit = 'C'): string {
  if (!Number.isFinite(c)) return `– °${unit}`;
  const delta = unit === 'F' ? c * 1.8 : c;
  const sign = delta >= 0 ? '+' : '-';
  return `${sign}${formatIdDecimal(Math.abs(delta), 1)} °${unit}`;
}

/**
 * Returns calibrated colorbar tick labels for meter or feet display.
 */
export function getColorbarTicks(unit: UnitSystem = 'm'): string[] {
  if (unit === 'ft') {
    return ['0', '1,6', '4,1', '8,2', '13,1', '19,7', '26+ ft'];
  }
  return ['0', '0,5', '1,25', '2,5', '4', '6', '8+ m'];
}

const WEEKDAY_ID: Record<string, string> = {
  Sun: 'MIN',
  Mon: 'SEN',
  Tue: 'SEL',
  Wed: 'RAB',
  Thu: 'KAM',
  Fri: 'JUM',
  Sat: 'SAB'
};

const MONTH_ID = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MEI',
  'JUN',
  'JUL',
  'AGU',
  'SEP',
  'OKT',
  'NOV',
  'DES'
] as const;

/**
 * Formats an ISO UTC timestamp into broadcast clock parts:
 * global -> UTC; US West Coast / California -> ET (America/New_York); Indonesian regions -> WIB (Asia/Jakarta).
 */
export function formatBroadcastClock(
  isoUtc: string,
  regionKey: string
): BroadcastClockParts {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) {
    return { dayDate: '– · –', timeStr: '–.––' };
  }

  const isGlobal = regionKey === 'global' || regionKey === 'global-ocean';
  const isUs =
    !isGlobal &&
    (regionKey === 'us-west-coast' ||
      regionKey === 'california-coast' ||
      regionKey.startsWith('us-'));

  const timeZone = isGlobal ? 'UTC' : isUs ? 'America/New_York' : 'Asia/Jakarta';
  const tzLabel = isGlobal ? 'UTC' : isUs ? 'ET' : 'WIB';

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });

  const parts = formatter.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';

  const weekday = WEEKDAY_ID[lookup('weekday')] ?? lookup('weekday').toUpperCase();
  const day = lookup('day');
  const monthIdx = Number.parseInt(lookup('month'), 10) - 1;
  const month = MONTH_ID[monthIdx] ?? '';
  const hourRaw = lookup('hour');
  const hour = hourRaw === '24' ? '00' : hourRaw.padStart(2, '0');
  const minute = lookup('minute').padStart(2, '0');

  return {
    dayDate: `${weekday} · ${day} ${month}`,
    timeStr: `${hour}.${minute} ${tzLabel}`
  };
}

/**
 * Formats compass bearing in degrees (direction wave comes FROM) to 8-wind Indonesian label.
 */
export function formatWaveCompass(deg: number): string {
  if (!Number.isFinite(deg)) return '–';
  const dirs = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'] as const;
  const norm = ((deg % 360) + 360) % 360;
  const label = dirs[Math.round(norm / 45) % 8];
  return `${Math.round(norm)}° (${label})`;
}

/**
 * Exhaustive DOM element ID registry matching index.astro so Wave 2 modules stay strongly typed.
 */
export const DOM_IDS = {
  tabWave: 'tab-wave',
  tabSst: 'tab-sst',
  exportMenuBtn: 'export-menu-btn',
  exportPopover: 'export-popover',
  btnExport169: 'btn-export-169',
  btnExport45: 'btn-export-45',
  btnRecordWebm: 'btn-record-webm',
  viewWave: 'view-wave',
  oceanMap: 'ocean-map',
  particleCanvas: 'particle-canvas',
  broadcastCard: 'broadcast-card',
  headlineTitle: 'headline-title',
  headlineSubtitle: 'headline-subtitle',
  headlineSummary: 'headline-summary',
  headlineBmkgPill: 'headline-bmkg-pill',
  headlineRobPill: 'headline-rob-pill',
  waveRegionBar: 'wave-region-bar',
  clockCard: 'clock-card',
  clockDay: 'clock-day',
  clockTime: 'clock-time',
  clockSource: 'clock-source',
  waveDock: 'wave-dock',
  btnPlay: 'btn-play',
  btnSpeed: 'btn-speed',
  waveScrubber: 'wave-scrubber',
  scrubberProgress: 'scrubber-progress',
  btnAct2: 'btn-act2',
  btnStory: 'btn-story',
  btnParticles: 'btn-particles',
  btnPalette: 'btn-palette',
  btnWaveUnit: 'btn-wave-unit',
  colorbar: 'colorbar',
  colorbarGradient: 'colorbar-gradient',
  colorbarTicks: 'colorbar-ticks',
  recordPill: 'record-pill',
  recordProgressText: 'record-progress-text',
  btnRecordCancel: 'btn-record-cancel',
  hoverReadout: 'hover-readout',
  pointDrawer: 'point-drawer',
  btnDrawerClose: 'btn-drawer-close',
  drawerCoords: 'drawer-coords',
  drawerBmkgBadge: 'drawer-bmkg-badge',
  drawerHs: 'drawer-hs',
  drawerHmax: 'drawer-hmax',
  drawerTp: 'drawer-tp',
  drawerDirArrow: 'drawer-dir-arrow',
  drawerDirText: 'drawer-dir-text',
  drawerAdvice: 'drawer-advice',
  drawerSwellSummary: 'drawer-swell-summary',
  drawerRobBadge: 'drawer-rob-badge',
  drawerSeaLevel: 'drawer-sea-level',
  drawerSurge: 'drawer-surge',
  drawerMultimodelSvg: 'drawer-multimodel-svg',
  drawerModelSpread: 'drawer-model-spread',
  viewSst: 'view-sst',
  sstRegionBar: 'sst-region-bar',
  btnSstUnit: 'btn-sst-unit',
  btnSstP90: 'btn-sst-p90',
  btnSstExport: 'btn-sst-export',
  sstTitle: 'sst-title',
  sstSubtitle: 'sst-subtitle',
  sstChartStage: 'sst-chart-stage',
  sstHoverTip: 'sst-hover-tip',
  sstCardLatest: 'sst-card-latest',
  sstCardMhw: 'sst-card-mhw',
  sstCardRecord: 'sst-card-record'
} as const;

export type DomIdKey = keyof typeof DOM_IDS;
export type DomIdValue = (typeof DOM_IDS)[DomIdKey];
