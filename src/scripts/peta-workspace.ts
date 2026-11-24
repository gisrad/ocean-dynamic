import type maplibregl from 'maplibre-gl';
import {
  classifyRobRisk,
  classifyWaveBmkg,
  DOM_IDS,
  formatBroadcastClock,
  formatWaveCompass,
  formatWaveValue,
  getColorbarTicks,
  type CoastalPeaksFile,
  type CoastalPeakCorridor,
  type OceanPortItem,
  type UnitSystem,
  type WaveManifest,
  type WavePaletteMode,
  type WaveRegionMeta,
} from './ocean-shared';
import { OrthographicGlobe } from './globe-engine';
import { ensureLandMask } from './land-mask';
import type { WaveWebGLLayer, WaveSample } from './wave-layer';
import type { ParticleFlowController } from './particle-flow';
import type { CoastalAct2Controller } from './coastal-act2';
import { createPointDrawer, type NearbyPortDistance } from './point-drawer';
import {
  exportPngCard,
  recordStoryVideo,
  type WaveExportSnapshot,
} from './card-export';

type SpatialViewMode = 'globe' | 'flat';
type RegionKey = 'indonesia' | 'global' | 'us-west-coast';
type NasaLayerMode = 'off' | 'sst' | 'chl';
type PortsVisibilityMode = 'auto' | 'on' | 'off';

interface AdminFeatureProps {
  id: string;
  name: string;
  prov?: string;
  level: 'provinsi' | 'kabkota';
  isCoastal: boolean;
  corridorId: string;
  coastLon: number;
  coastLat: number;
}

interface AdminFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    id?: number | string;
    properties: AdminFeatureProps;
    geometry: GeoJSON.Geometry;
  }>;
}

interface PortsFilePayload {
  ports: OceanPortItem[];
}

interface GeoDatasets {
  ports: OceanPortItem[];
  provinsiFc: AdminFeatureCollection;
  kabkotaFc: AdminFeatureCollection;
  portsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point>;
}

interface SpatialSearchItem {
  id: string;
  label: string;
  category: 'Koridor RI' | 'Wilayah' | 'Pelabuhan' | 'Kab/Kota';
  region: RegionKey;
  center: [number, number];
  flatZoom: number;
  globeZoom: number;
  corridorId?: string;
  port?: OceanPortItem;
  kabProps?: AdminFeatureProps;
  keywords: string;
}

const PLAY_ICON_SVG =
  '<svg class="icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="7 5 19 12 7 19 7 5" /></svg>';
const PAUSE_ICON_SVG =
  '<svg class="icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>';

const DEFAULT_TELEMETRY_TEXT =
  'Sentuh perairan untuk bacaan Hs · Tp · Arah secara langsung';

const SPEED_OPTIONS = [0.5, 1, 2] as const;
const BASE_PLAYBACK_FPS = 4.0;
const STORY_PHASE1_MS = 12000;
const STORY_PAUSE_MS = 500;
const STORY_PHASE2_MS = 7500;
const STORY_TOTAL_MS = STORY_PHASE1_MS + STORY_PAUSE_MS + STORY_PHASE2_MS;

const FALLBACK_DARK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'ocean-bg-fallback',
      type: 'background',
      paint: { 'background-color': '#050911' },
    },
  ],
};

const PROVINCE_NAME_ID: Record<string, string> = {
  Aceh: 'Aceh',
  Bali: 'Bali',
  'Bangka-Belitung Islands': 'Kep. Bangka Belitung',
  Banten: 'Banten',
  Bengkulu: 'Bengkulu',
  'Central Java': 'Jawa Tengah',
  'Central Kalimantan': 'Kalimantan Tengah',
  'Central Sulawesi': 'Sulawesi Tengah',
  'East Java': 'Jawa Timur',
  'East Kalimantan': 'Kalimantan Timur',
  'East Nusa Tenggara': 'Nusa Tenggara Timur',
  Gorontalo: 'Gorontalo',
  'Jakarta Special Capital Region': 'DKI Jakarta',
  Jambi: 'Jambi',
  Lampung: 'Lampung',
  Maluku: 'Maluku',
  'North Kalimantan': 'Kalimantan Utara',
  'North Maluku': 'Maluku Utara',
  'North Sulawesi': 'Sulawesi Utara',
  'North Sumatra': 'Sumatra Utara',
  Papua: 'Papua',
  Riau: 'Riau',
  'Riau Islands': 'Kepulauan Riau',
  'South Kalimantan': 'Kalimantan Selatan',
  'South Sulawesi': 'Sulawesi Selatan',
  'South Sumatra': 'Sumatra Selatan',
  'Southeast Sulawesi': 'Sulawesi Tenggara',
  'Special Region of Yogyakarta': 'DI Yogyakarta',
  'West Java': 'Jawa Barat',
  'West Kalimantan': 'Kalimantan Barat',
  'West Nusa Tenggara': 'Nusa Tenggara Barat',
  'West Papua': 'Papua Barat',
  'West Sulawesi': 'Sulawesi Barat',
  'West Sumatra': 'Sumatra Barat',
};

const BASE_SEARCH_CATALOG: readonly SpatialSearchItem[] = [
  {
    id: 'selatan-jateng-diy',
    label: 'Cilacap–DIY / Parangtritis',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [109.8, -8.1],
    flatZoom: 6.4,
    globeZoom: 2.55,
    corridorId: 'selatan-jateng-diy',
    keywords: 'cilacap diy parangtritis yogyakarta jogja kebumen gunungkidul selatan jawa tengah',
  },
  {
    id: 'selat-sunda-banten',
    label: 'Selat Sunda / Pelabuhan Ratu',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [105.8, -6.9],
    flatZoom: 6.8,
    globeZoom: 2.65,
    corridorId: 'selat-sunda-banten',
    keywords: 'selat sunda pelabuhan ratu palabuhanratu banten merak bakauheni anyer ujung kulon sukabumi',
  },
  {
    id: 'bali-lombok-ntt',
    label: 'Bali–Lombok / Kuta',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [116.5, -9.0],
    flatZoom: 6.3,
    globeZoom: 2.5,
    corridorId: 'bali-lombok-ntt',
    keywords: 'bali lombok kuta ntt uluwatu nusa penida sumbawa sumba kupang benoa selat bali',
  },
  {
    id: 'barat-sumatra-mentawai',
    label: 'Mentawai–Bengkulu',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [100.1, -3.1],
    flatZoom: 5.8,
    globeZoom: 2.35,
    corridorId: 'barat-sumatra-mentawai',
    keywords: 'mentawai bengkulu barat sumatra padang bungus siberut enggano pariaman',
  },
  {
    id: 'barat-aceh-nias',
    label: 'Aceh–Nias',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [96.1, 3.2],
    flatZoom: 6.1,
    globeZoom: 2.45,
    corridorId: 'barat-aceh-nias',
    keywords: 'aceh nias banda aceh meulaboh simeulue sabang sibolga sumatra utara hindia',
  },
  {
    id: 'laut-natuna-utara',
    label: 'Natuna Utara',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [107.7, 3.6],
    flatZoom: 6.4,
    globeZoom: 2.5,
    corridorId: 'laut-natuna-utara',
    keywords: 'natuna utara kepri anambas ranai tarempa bintan laut tiongkok selatan',
  },
  {
    id: 'selat-makassar',
    label: 'Selat Makassar',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [118.8, -1.6],
    flatZoom: 6.0,
    globeZoom: 2.4,
    corridorId: 'selat-makassar',
    keywords: 'makassar selat makassar sulawesi kalimantan balikpapan palu majene parepare',
  },
  {
    id: 'laut-banda-raja-ampat',
    label: 'Banda–Raja Ampat',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [129.8, -2.4],
    flatZoom: 6.1,
    globeZoom: 2.4,
    corridorId: 'laut-banda-raja-ampat',
    keywords: 'banda raja ampat maluku ambon sorong papua barat seram tual',
  },
  {
    id: 'selatan-jatim-pacitan',
    label: 'Pacitan–Banyuwangi',
    category: 'Koridor RI',
    region: 'indonesia',
    center: [112.7, -8.5],
    flatZoom: 6.4,
    globeZoom: 2.55,
    corridorId: 'selatan-jatim-pacitan',
    keywords: 'pacitan banyuwangi selatan jawa timur malang jember prigi sendangbiru',
  },
  {
    id: 'global',
    label: 'Dunia (Global)',
    category: 'Wilayah',
    region: 'global',
    center: [105.0, -2.0],
    flatZoom: 1.65,
    globeZoom: 1.05,
    keywords: 'dunia global samudra hindia pasifik atlantik world',
  },
  {
    id: 'indonesia',
    label: 'Indonesia (Khusus)',
    category: 'Wilayah',
    region: 'indonesia',
    center: [110.0, -3.0],
    flatZoom: 4.4,
    globeZoom: 1.75,
    keywords: 'indonesia khusus nusantara nasional',
  },
  {
    id: 'us-west-coast',
    label: 'US West Coast',
    category: 'Wilayah',
    region: 'us-west-coast',
    center: [-125.5, 40.5],
    flatZoom: 4.5,
    globeZoom: 1.9,
    keywords: 'us west coast california oregon washington stormcat5 pasifik amerika',
  },
  {
    id: 'north-atlantic',
    label: 'Atlantik Utara',
    category: 'Wilayah',
    region: 'global',
    center: [-18.0, 48.0],
    flatZoom: 3.4,
    globeZoom: 1.75,
    keywords: 'atlantik utara north atlantic irlandia skotlandia eropa badai',
  },
  {
    id: 'japan-pacific',
    label: 'Pasifik Jepang',
    category: 'Wilayah',
    region: 'global',
    center: [142.0, 34.0],
    flatZoom: 3.8,
    globeZoom: 1.85,
    keywords: 'pasifik jepang japan pacific kuroshio tokyo honshu',
  },
];

const FOCUS_ALIASES: Record<string, string> = {
  'selatan-jawa': 'selatan-jateng-diy',
  parangtritis: 'selatan-jateng-diy',
  cilacap: 'selatan-jateng-diy',
  'barat-sumatra': 'barat-sumatra-mentawai',
  mentawai: 'barat-sumatra-mentawai',
  'selat-sunda': 'selat-sunda-banten',
  'pelabuhan-ratu': 'selat-sunda-banten',
  'bali-lombok': 'bali-lombok-ntt',
  kuta: 'bali-lombok-ntt',
  'aceh-nias': 'barat-aceh-nias',
  natuna: 'laut-natuna-utara',
  makassar: 'selat-makassar',
  banda: 'laut-banda-raja-ampat',
  'raja-ampat': 'laut-banda-raja-ampat',
  pacitan: 'selatan-jatim-pacitan',
  'global-us-west': 'us-west-coast',
  'global-north-atlantic': 'north-atlantic',
  'global-east-japan': 'japan-pacific',
};

const REGION_DEFAULTS: Record<
  RegionKey,
  { globeCenter: [number, number]; globeZoom: number; flatCenter: [number, number]; flatZoom: number }
> = {
  indonesia: {
    globeCenter: [110.0, -3.0],
    globeZoom: 1.75,
    flatCenter: [115.0, -3.5],
    flatZoom: 4.4,
  },
  global: {
    globeCenter: [105.0, -2.0],
    globeZoom: 1.05,
    flatCenter: [105.0, -2.0],
    flatZoom: 1.65,
  },
  'us-west-coast': {
    globeCenter: [-125.5, 40.5],
    globeZoom: 1.9,
    flatCenter: [-125.5, 40.5],
    flatZoom: 4.5,
  },
};

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapLon180(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function formatCoordsShort(lon: number, lat: number): string {
  const normLon = wrapLon180(lon);
  const latHem = lat >= 0 ? 'LU' : 'LS';
  const lonHem = normLon >= 0 ? 'BT' : 'BB';
  return `${Math.abs(lat).toFixed(2).replace('.', ',')}°${latHem} ${Math.abs(normLon).toFixed(2).replace('.', ',')}°${lonHem}`;
}

function toIndoProvinceName(raw?: string): string {
  if (!raw) return '';
  return PROVINCE_NAME_ID[raw] ?? raw;
}

function haversineKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((wrapLon180(lon2) - wrapLon180(lon1)) * Math.PI) / 180;
  const rLat1 = (lat1 * Math.PI) / 180;
  const rLat2 = (lat2 * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function getNasaGibsDateIso(): string {
  const d = new Date(Date.now() - 2 * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildNasaGibsTileUrl(layerId: string): string {
  const dateIso = getNasaGibsDateIso();
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layerId}/default/${dateIso}/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png`;
}

function normalizeSearchToken(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/pelabuhan\s*ratu/g, 'palabuhanratu')
    .replace(/pelabuhanratu/g, 'palabuhanratu');
}

function normalizeRegionParam(raw: string | null): RegionKey {
  if (raw === 'global' || raw === 'us-west-coast' || raw === 'indonesia') {
    return raw;
  }
  return 'indonesia';
}

function normalizeViewParam(raw: string | null): SpatialViewMode {
  return raw === 'flat' ? 'flat' : 'globe';
}

function resolveFocusTarget(rawFocus: string | null): SpatialSearchItem | null {
  if (!rawFocus) return null;
  const clean = rawFocus.trim().toLowerCase();
  if (!clean) return null;
  const mappedId = FOCUS_ALIASES[clean] ?? clean;
  return BASE_SEARCH_CATALOG.find((item) => item.id === mappedId) ?? null;
}

function globeToFlatZoom(globeZoom: number): number {
  return clamp(1.65 + (globeZoom - 1.0) * 3.1, 1.35, 8.8);
}

function flatToGlobeZoom(flatZoom: number): number {
  return clamp(1.0 + (flatZoom - 1.65) / 3.1, 0.9, 4.2);
}

function restyleBasemapAndFindFirstSymbol(map: maplibregl.Map): {
  firstSymbolId?: string;
  symbolTextFont?: string[];
} {
  const style = map.getStyle();
  const layers = style?.layers ?? [];
  let firstSymbolId: string | undefined;
  let symbolTextFont: string[] | undefined;

  for (const layer of layers) {
    const id = layer.id;

    if (layer.type === 'background') {
      map.setPaintProperty(id, 'background-color', '#050911');
      continue;
    }

    if (layer.type === 'symbol') {
      const keepLabel = id === 'water_name' || id.startsWith('place_');
      if (!keepLabel) {
        map.setLayoutProperty(id, 'visibility', 'none');
        continue;
      }

      if (!firstSymbolId) {
        firstSymbolId = id;
      }
      if (!symbolTextFont && layer.layout && Array.isArray((layer.layout as Record<string, unknown>)['text-font'])) {
        const fontVal = (layer.layout as Record<string, unknown>)['text-font'] as unknown[];
        if (fontVal.every((v) => typeof v === 'string')) {
          symbolTextFont = fontVal as string[];
        }
      }

      if (id === 'water_name') {
        map.setPaintProperty(id, 'text-color', 'rgba(159, 176, 195, 0.56)');
        map.setPaintProperty(id, 'text-halo-color', 'rgba(5, 9, 17, 0.86)');
        map.setPaintProperty(id, 'text-halo-width', 1.2);
      } else if (id.startsWith('place_')) {
        map.setPaintProperty(id, 'text-color', '#CBD6E2');
        map.setPaintProperty(id, 'text-halo-color', 'rgba(5, 9, 17, 0.92)');
        map.setPaintProperty(id, 'text-halo-width', 1.3);
      }
      continue;
    }

    // Hide all non-symbol OpenFreeMap geometry layers so vector world-land.geojson is the single source of truth
    map.setLayoutProperty(id, 'visibility', 'none');
  }

  return { firstSymbolId, symbolTextFont };
}

let cachedGeoPromise: Promise<GeoDatasets> | null = null;
let cachedGeoDatasets: GeoDatasets | null = null;

function ensureGeoDatasets(): Promise<GeoDatasets> {
  if (cachedGeoDatasets) return Promise.resolve(cachedGeoDatasets);
  if (cachedGeoPromise) return cachedGeoPromise;

  cachedGeoPromise = (async (): Promise<GeoDatasets> => {
    const [portsResp, provResp, kabResp] = await Promise.all([
      fetch('/data/geo/id-ports.json'),
      fetch('/data/geo/id-provinsi.geojson'),
      fetch('/data/geo/id-kabkota.geojson'),
    ]);

    const portsPayload = portsResp.ok
      ? ((await portsResp.json()) as PortsFilePayload)
      : { ports: [] };
    const provFc = provResp.ok
      ? ((await provResp.json()) as AdminFeatureCollection)
      : { type: 'FeatureCollection' as const, features: [] };
    const kabFc = kabResp.ok
      ? ((await kabResp.json()) as AdminFeatureCollection)
      : { type: 'FeatureCollection' as const, features: [] };

    const ports = Array.isArray(portsPayload.ports) ? portsPayload.ports : [];
    const portsGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point> = {
      type: 'FeatureCollection',
      features: ports.map((p, idx) => ({
        type: 'Feature',
        id: idx + 1,
        properties: {
          id: p.id,
          name: p.name,
          kind: p.kind,
          province: p.province,
          regency: p.regency,
          lon: p.lon,
          lat: p.lat,
          oceanLon: p.oceanLon,
          oceanLat: p.oceanLat,
          corridorId: p.corridorId,
          vesselNote: p.vesselNote,
        },
        geometry: {
          type: 'Point',
          coordinates: [p.lon, p.lat],
        },
      })),
    };

    cachedGeoDatasets = {
      ports,
      provinsiFc: provFc,
      kabkotaFc: kabFc,
      portsGeoJson,
    };
    return cachedGeoDatasets;
  })().catch((err) => {
    cachedGeoPromise = null;
    throw err;
  });

  return cachedGeoPromise;
}

function init(): void {
  // Start building high-resolution vector land mask early for both particle trails & sampling
  void ensureLandMask();

  const globeHost = byId<HTMLElement>('globe-host');
  const flatHost = byId<HTMLElement>('flat-host');

  const searchWrap = document.querySelector<HTMLElement>('.ventusky-search');
  const searchInput = byId<HTMLInputElement>('spatial-search-input');
  const searchResultsEl = byId<HTMLElement>('spatial-search-results');

  const btnViewGlobe = byId<HTMLButtonElement>('btn-view-globe');
  const btnViewFlat = byId<HTMLButtonElement>('btn-view-flat');
  const alertChipBtn = byId<HTMLButtonElement>('spatial-alert-chip');
  const alertDotEl = byId<HTMLElement>('spatial-alert-dot');
  const alertTextEl = byId<HTMLElement>('spatial-alert-text');
  const broadcastCardEl = byId<HTMLElement>(DOM_IDS.broadcastCard);
  const btnBroadcastClose = byId<HTMLButtonElement>('btn-broadcast-close');

  const exportMenuBtn = byId<HTMLButtonElement>(DOM_IDS.exportMenuBtn);
  const exportPopover = byId<HTMLElement>(DOM_IDS.exportPopover);
  const btnExport169 = byId<HTMLButtonElement>(DOM_IDS.btnExport169);
  const btnExport45 = byId<HTMLButtonElement>(DOM_IDS.btnExport45);
  const btnRecordWebm = byId<HTMLButtonElement>(DOM_IDS.btnRecordWebm);

  const headlineTitleEl = byId<HTMLElement>(DOM_IDS.headlineTitle);
  const headlineSubtitleEl = byId<HTMLElement>(DOM_IDS.headlineSubtitle);
  const headlineSummaryEl = byId<HTMLElement>(DOM_IDS.headlineSummary);
  const headlineBmkgPillEl = byId<HTMLElement>(DOM_IDS.headlineBmkgPill);
  const headlineRobPillEl = byId<HTMLElement>(DOM_IDS.headlineRobPill);

  const btnParticles = byId<HTMLButtonElement>(DOM_IDS.btnParticles);
  const btnAct2 = byId<HTMLButtonElement>(DOM_IDS.btnAct2);
  const btnStory = byId<HTMLButtonElement>(DOM_IDS.btnStory);
  const btnPalette = byId<HTMLButtonElement>(DOM_IDS.btnPalette);
  const btnWaveUnit = byId<HTMLButtonElement>(DOM_IDS.btnWaveUnit);

  const btnSpatialLayersToggle = byId<HTMLButtonElement>('btn-spatial-layers-toggle');
  const spatialLayersGroup = byId<HTMLElement>('spatial-layers-group');
  const btnPorts = byId<HTMLButtonElement>('btn-ports');
  const btnAdminLayer = byId<HTMLButtonElement>('btn-admin-layer');
  const btnNasaLayer = byId<HTMLButtonElement>('btn-nasa-layer');
  const btnNasaLabel = byId<HTMLElement>('btn-nasa-label');

  const cursorTelemetryEl = byId<HTMLElement>('cursor-telemetry');

  const colorbarGradientEl = byId<HTMLElement>(DOM_IDS.colorbarGradient);
  const colorbarTicksEl = byId<HTMLElement>(DOM_IDS.colorbarTicks);

  const btnStepPrev = byId<HTMLButtonElement>('btn-step-prev');
  const btnPlay = byId<HTMLButtonElement>(DOM_IDS.btnPlay);
  const btnStepNext = byId<HTMLButtonElement>('btn-step-next');
  const btnSpeed = byId<HTMLButtonElement>(DOM_IDS.btnSpeed);
  const scrubberEl = byId<HTMLInputElement>(DOM_IDS.waveScrubber);
  const scrubberProgressEl = byId<HTMLElement>(DOM_IDS.scrubberProgress);
  const clockDayEl = byId<HTMLElement>(DOM_IDS.clockDay);
  const clockTimeEl = byId<HTMLElement>(DOM_IDS.clockTime);
  const clockSourceEl = byId<HTMLElement>(DOM_IDS.clockSource);

  const recordPillEl = byId<HTMLElement>(DOM_IDS.recordPill);
  const recordProgressTextEl = byId<HTMLElement>(DOM_IDS.recordProgressText);
  const btnRecordCancel = byId<HTMLButtonElement>(DOM_IDS.btnRecordCancel);

  const urlParams = new URLSearchParams(window.location.search);
  const rawInitialFocus = urlParams.get('focus')?.trim().toLowerCase() ?? null;
  const initialFocusItem = resolveFocusTarget(rawInitialFocus);
  const hasExplicitRegion = urlParams.has('region');
  const initialView: SpatialViewMode = normalizeViewParam(urlParams.get('view'));
  const initialRegion: RegionKey = hasExplicitRegion
    ? normalizeRegionParam(urlParams.get('region'))
    : (initialFocusItem?.region ?? 'indonesia');
  const initialAct2Requested = urlParams.get('act2') === '1';

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  let activeView: SpatialViewMode = initialView;
  let manifest: WaveManifest | null = null;
  let activeRegionKey: RegionKey = initialRegion;
  let activePeaks: CoastalPeaksFile | null = null;
  const peaksCache = new Map<string, CoastalPeaksFile>();

  let currentFrame = 0;
  let isPlaying = false;
  let userPausedManually = false;
  let speedIndex = 1;
  let unit: UnitSystem = 'm';
  let palette: WavePaletteMode = 'broadcast';
  let particlesEnabled = true;
  let act2Active = false;
  let userToggledAct2 = false;
  let pendingInitialAct2 = initialAct2Requested;

  // Spatial Layer States
  let portsMode: PortsVisibilityMode = 'auto';
  let adminLayerEnabled = false;
  let nasaMode: NasaLayerMode = 'off';
  let selectedKabId = '';
  let selectedProvId = '';
  let selectedCorridorId = '';
  let hoveredKabFid: number | string | null = null;

  let geoDatasets: GeoDatasets | null = cachedGeoDatasets;
  let dynamicSearchCatalog: SpatialSearchItem[] = [...BASE_SEARCH_CATALOG];

  let playRafId: number | null = null;
  let lastPlayTs = 0;
  let storyCancelFn: (() => void) | null = null;
  let recordCancelFn: (() => void) | null = null;

  let searchOpen = false;
  let searchHighlightIdx = 0;
  let filteredSearchItems: SpatialSearchItem[] = [...BASE_SEARCH_CATALOG];

  let globe: OrthographicGlobe | null = null;
  let flatMap: maplibregl.Map | null = null;
  let flatWaveLayer: WaveWebGLLayer | null = null;
  let flatParticleFlow: ParticleFlowController | null = null;
  let flatCoastalAct2: CoastalAct2Controller | null = null;
  let flatLoaded = false;
  let flatInitializing = false;
  let flatStyleFallbackApplied = false;
  let pendingFlatCamera: { center: [number, number]; zoom: number } | null = null;
  let pageDestroyed = false;

  const setTelemetryText = (txt: string): void => {
    if (cursorTelemetryEl && cursorTelemetryEl.textContent !== txt) {
      cursorTelemetryEl.textContent = txt;
    }
  };

  const resetTelemetryText = (): void => {
    setTelemetryText(DEFAULT_TELEMETRY_TEXT);
  };

  const formatOceanTelemetry = (sample: WaveSample, lon: number, lat: number): string => {
    const bmkg = classifyWaveBmkg(sample.hs);
    return (
      `Hs ${formatWaveValue(sample.hs, unit)} · ` +
      `Hmax ~${formatWaveValue(sample.hs * 1.86, unit)} · ` +
      `Tp ${sample.tp.toFixed(1).replace('.', ',')} dtk · ` +
      `${formatWaveCompass(sample.dir)} · ${bmkg.label} · ${formatCoordsShort(lon, lat)}`
    );
  };

  const getCorridorById = (id?: string): CoastalPeakCorridor | null => {
    if (!id) return null;
    const indo = peaksCache.get('indonesia') ?? activePeaks;
    return indo?.corridors.find((c) => c.id === id) ?? activePeaks?.corridors.find((c) => c.id === id) ?? null;
  };

  const sampleWaveWithCoastalFallback = (lon: number, lat: number): WaveSample | null => {
    const sampler = (x: number, y: number): WaveSample | null =>
      activeView === 'globe'
        ? globe?.sampleAt(x, y, currentFrame) ?? null
        : flatWaveLayer?.sampleAt(x, y, currentFrame) ?? null;

    const direct = sampler(lon, lat);
    if (direct && direct.isOcean) return direct;

    // Probe small spiral around coastal anchor if coarse GFS cell overlaps shoreline
    const radii = [0.15, 0.3, 0.45];
    const angles = [0, 45, 90, 135, 180, 225, 270, 315];
    for (const r of radii) {
      for (const deg of angles) {
        const rad = (deg * Math.PI) / 180;
        const probe = sampler(lon + Math.cos(rad) * r, lat + Math.sin(rad) * r);
        if (probe && probe.isOcean) return probe;
      }
    }
    return null;
  };

  const findNearbyPorts = (
    refLon: number,
    refLat: number,
    corridorId?: string,
    provinceName?: string,
    limit = 4
  ): NearbyPortDistance[] => {
    const ports = geoDatasets?.ports ?? [];
    if (ports.length === 0) return [];
    const normProv = toIndoProvinceName(provinceName).toLowerCase();

    const scored = ports.map((port) => {
      const dist = haversineKm(refLon, refLat, port.lon, port.lat);
      const sameCorridor = Boolean(corridorId && port.corridorId === corridorId);
      const sameProv = Boolean(normProv && port.province.toLowerCase() === normProv);
      return { port, distanceKm: dist, sameCorridor, sameProv };
    });

    const prioritized = scored
      .filter((item) => item.sameCorridor || item.sameProv || item.distanceKm <= 260)
      .sort((a, b) => {
        if (a.sameCorridor !== b.sameCorridor) return a.sameCorridor ? -1 : 1;
        if (a.sameProv !== b.sameProv) return a.sameProv ? -1 : 1;
        return a.distanceKm - b.distanceKm;
      });

    const pool =
      prioritized.length > 0
        ? prioritized
        : [...scored].sort((a, b) => a.distanceKm - b.distanceKm);

    return pool.slice(0, limit).map(({ port, distanceKm }) => ({ port, distanceKm }));
  };

  const countAffectedRegencies = (corridorId?: string): number => {
    if (!corridorId || !geoDatasets) return 0;
    let count = 0;
    for (const ft of geoDatasets.kabkotaFc.features) {
      if (ft.properties?.corridorId === corridorId) count++;
    }
    return count;
  };

  const syncAdminHighlightState = (): void => {
    if (!flatMap || !flatLoaded) return;

    const corridors = peaksCache.get('indonesia')?.corridors ?? activePeaks?.corridors ?? [];
    const colorPairs: string[] = [];
    for (const c of corridors) {
      colorPairs.push(c.id, classifyWaveBmkg(c.peakHs).color);
    }
    const corridorColorExpr = (
      colorPairs.length >= 2
        ? ['match', ['get', 'corridorId'], ...colorPairs, '#38BDF8']
        : '#38BDF8'
    ) as unknown as maplibregl.ExpressionSpecification;

    const kabIdMatch = selectedKabId || '__none__';
    const provIdMatch = selectedProvId || '__none__';
    const corrIdMatch = selectedCorridorId || '__none__';

    if (flatMap.getLayer('id-kabkota-fill')) {
      flatMap.setPaintProperty('id-kabkota-fill', 'fill-color', corridorColorExpr);
      flatMap.setPaintProperty('id-kabkota-fill', 'fill-opacity', [
        'case',
        ['==', ['get', 'id'], kabIdMatch],
        0.4,
        ['==', ['get', 'corridorId'], corrIdMatch],
        0.28,
        ['boolean', ['feature-state', 'hovered'], false],
        0.18,
        [
          'case',
          ['!=', ['get', 'corridorId'], ''],
          adminLayerEnabled ? 0.24 : 0,
          ['==', ['get', 'isCoastal'], true],
          adminLayerEnabled ? 0.08 : 0,
          0,
        ],
      ] as unknown as maplibregl.ExpressionSpecification);
    }

    if (flatMap.getLayer('id-kabkota-line')) {
      flatMap.setPaintProperty('id-kabkota-line', 'line-color', corridorColorExpr);
      flatMap.setPaintProperty('id-kabkota-line', 'line-opacity', [
        'case',
        ['==', ['get', 'id'], kabIdMatch],
        0.85,
        ['==', ['get', 'corridorId'], corrIdMatch],
        0.55,
        ['boolean', ['feature-state', 'hovered'], false],
        0.45,
        adminLayerEnabled ? 0.32 : 0,
      ] as unknown as maplibregl.ExpressionSpecification);
    }

    if (flatMap.getLayer('id-provinsi-fill')) {
      flatMap.setPaintProperty('id-provinsi-fill', 'fill-color', corridorColorExpr);
      flatMap.setPaintProperty('id-provinsi-fill', 'fill-opacity', [
        'case',
        ['==', ['get', 'id'], provIdMatch],
        0.24,
        ['==', ['get', 'corridorId'], corrIdMatch],
        0.16,
        adminLayerEnabled
          ? ['case', ['!=', ['get', 'corridorId'], ''], 0.12, 0]
          : 0,
      ] as unknown as maplibregl.ExpressionSpecification);
    }

    if (flatMap.getLayer('id-provinsi-line')) {
      flatMap.setPaintProperty('id-provinsi-line', 'line-opacity', [
        'case',
        ['==', ['get', 'id'], provIdMatch],
        0.65,
        ['==', ['get', 'corridorId'], corrIdMatch],
        0.45,
        adminLayerEnabled ? 0.45 : 0,
      ] as unknown as maplibregl.ExpressionSpecification);
    }
  };

  const syncPortsLayerState = (): void => {
    btnPorts?.setAttribute('aria-pressed', String(portsMode === 'on'));
    if (!flatMap || !flatLoaded) return;

    const vis = portsMode === 'off' ? 'none' : 'visible';
    const circleMinZoom = portsMode === 'on' ? 0 : 5.2;
    const labelMinZoom = portsMode === 'on' ? 5.0 : 5.8;

    if (flatMap.getLayer('id-ports-circle')) {
      flatMap.setLayoutProperty('id-ports-circle', 'visibility', vis);
      flatMap.setLayerZoomRange('id-ports-circle', circleMinZoom, 24);
    }
    if (flatMap.getLayer('id-ports-label')) {
      flatMap.setLayoutProperty('id-ports-label', 'visibility', vis);
      flatMap.setLayerZoomRange('id-ports-label', labelMinZoom, 24);
    }
  };

  const syncNasaLayerState = (): void => {
    btnNasaLayer?.setAttribute('aria-pressed', String(nasaMode !== 'off'));
    if (btnNasaLabel) {
      btnNasaLabel.textContent =
        nasaMode === 'sst'
          ? 'NASA: SST 1km'
          : nasaMode === 'chl'
            ? 'NASA: Klorofil-a'
            : 'Citra NASA';
    }
    if (!flatMap || !flatLoaded) return;

    if (flatMap.getLayer('nasa-sst-layer')) {
      flatMap.setLayoutProperty(
        'nasa-sst-layer',
        'visibility',
        nasaMode === 'sst' ? 'visible' : 'none'
      );
    }
    if (flatMap.getLayer('nasa-chl-layer')) {
      flatMap.setLayoutProperty(
        'nasa-chl-layer',
        'visibility',
        nasaMode === 'chl' ? 'visible' : 'none'
      );
    }
  };

  const rebuildDynamicSearchCatalog = (datasets: GeoDatasets): void => {
    const portItems: SpatialSearchItem[] = datasets.ports.map((port) => ({
      id: `port:${port.id}`,
      label: port.name,
      category: 'Pelabuhan',
      region: 'indonesia',
      center: [port.lon, port.lat],
      flatZoom: 8.2,
      globeZoom: 2.9,
      corridorId: port.corridorId || undefined,
      port,
      keywords: `${port.name} ${port.regency} ${port.province} ${port.kind} ${port.vesselNote} pelabuhan nelayan`,
    }));

    const kabItems: SpatialSearchItem[] = datasets.kabkotaFc.features.map((ft) => {
      const p = ft.properties;
      const provId = toIndoProvinceName(p.prov);
      return {
        id: `kab:${p.id}`,
        label: provId ? `${p.name}, ${provId}` : p.name,
        category: 'Kab/Kota',
        region: 'indonesia',
        center: [p.coastLon, p.coastLat],
        flatZoom: 7.4,
        globeZoom: 2.75,
        corridorId: p.corridorId || undefined,
        kabProps: p,
        keywords: `${p.name} ${p.prov ?? ''} ${provId} ${p.corridorId} kabupaten kota pesisir`,
      };
    });

    // Prioritize coastal Kab/Kota before inland Kab/Kota in default order
    kabItems.sort((a, b) => {
      const ac = a.kabProps?.corridorId ? 2 : a.kabProps?.isCoastal ? 1 : 0;
      const bc = b.kabProps?.corridorId ? 2 : b.kabProps?.isCoastal ? 1 : 0;
      return bc - ac;
    });

    dynamicSearchCatalog = [...BASE_SEARCH_CATALOG, ...portItems, ...kabItems];
    if (searchOpen && searchInput) {
      renderSearchResults(searchInput.value);
    }
  };

  const loadAndBindGeoDatasets = async (): Promise<GeoDatasets | null> => {
    try {
      const datasets = await ensureGeoDatasets();
      geoDatasets = datasets;
      rebuildDynamicSearchCatalog(datasets);

      if (flatMap && flatLoaded) {
        const provSrc = flatMap.getSource('id-provinsi-src') as maplibregl.GeoJSONSource | undefined;
        provSrc?.setData(datasets.provinsiFc as unknown as GeoJSON.FeatureCollection);

        const kabSrc = flatMap.getSource('id-kabkota-src') as maplibregl.GeoJSONSource | undefined;
        kabSrc?.setData(datasets.kabkotaFc as unknown as GeoJSON.FeatureCollection);

        const portsSrc = flatMap.getSource('id-ports-src') as maplibregl.GeoJSONSource | undefined;
        portsSrc?.setData(datasets.portsGeoJson);

        syncAdminHighlightState();
        syncPortsLayerState();
      }
      return datasets;
    } catch {
      return null;
    }
  };

  const openPortDrawer = async (
    port: OceanPortItem,
    sampleOverride?: WaveSample | null
  ): Promise<void> => {
    if (!geoDatasets) {
      await loadAndBindGeoDatasets();
    }
    selectedKabId = '';
    selectedProvId = '';
    selectedCorridorId = port.corridorId || '';
    syncAdminHighlightState();

    const sample = sampleOverride ?? sampleWaveWithCoastalFallback(port.oceanLon, port.oceanLat);
    const corridor = getCorridorById(port.corridorId);
    const nearbyPorts = findNearbyPorts(port.lon, port.lat, port.corridorId, port.province, 5).filter(
      (item) => item.port.id !== port.id
    );

    setBroadcastPopoverOpen(false);
    pointDrawer.openForPort(port, sample, unit, getCurrentIsoUtc(), {
      corridor,
      nearbyPorts: nearbyPorts.slice(0, 3),
      onSelectPort: (nextPort) => {
        void openPortDrawer(nextPort);
        if (activeView === 'flat' && flatMap) {
          flatMap.flyTo({ center: [nextPort.lon, nextPort.lat], zoom: 8.2, duration: 800, essential: true });
        } else if (activeView === 'globe' && globe) {
          globe.flyTo({ center: [nextPort.lon, nextPort.lat], zoom: 2.85, duration: 800 });
        }
      },
    });
  };

  const openAdminDrawer = async (
    props: AdminFeatureProps,
    clickLon: number,
    clickLat: number
  ): Promise<void> => {
    if (!geoDatasets) {
      await loadAndBindGeoDatasets();
    }
    if (props.level === 'kabkota') {
      selectedKabId = props.id;
      selectedProvId = '';
    } else {
      selectedKabId = '';
      selectedProvId = props.id;
    }
    selectedCorridorId = props.corridorId || '';
    syncAdminHighlightState();

    const sample = sampleWaveWithCoastalFallback(props.coastLon, props.coastLat);
    const corridor = getCorridorById(props.corridorId);
    const provIndo =
      props.level === 'provinsi'
        ? toIndoProvinceName(props.name)
        : toIndoProvinceName(props.prov);
    const displayName =
      props.level === 'provinsi' ? `Provinsi ${provIndo}` : props.name;
    const nearbyPorts = findNearbyPorts(
      props.coastLon,
      props.coastLat,
      props.corridorId,
      props.level === 'provinsi' ? props.name : props.prov,
      4
    );

    setBroadcastPopoverOpen(false);
    pointDrawer.openForAdmin(
      {
        name: displayName,
        level: props.level,
        province: props.level === 'kabkota' ? provIndo : undefined,
        corridorId: props.corridorId || undefined,
        corridor,
        isCoastal: props.isCoastal,
        coastLon: props.coastLon,
        coastLat: props.coastLat,
        clickLon,
        clickLat,
        affectedRegenciesCount: countAffectedRegencies(props.corridorId),
        nearbyPorts,
        onSelectPort: (port) => {
          void openPortDrawer(port);
          if (activeView === 'flat' && flatMap) {
            flatMap.flyTo({ center: [port.lon, port.lat], zoom: 8.2, duration: 800, essential: true });
          } else if (activeView === 'globe' && globe) {
            globe.flyTo({ center: [port.lon, port.lat], zoom: 2.85, duration: 800 });
          }
        },
      },
      sample,
      unit,
      getCurrentIsoUtc()
    );
  };

  const pointDrawer = createPointDrawer({
    onClose() {
      selectedKabId = '';
      selectedProvId = '';
      selectedCorridorId = '';
      syncAdminHighlightState();
    },
  });

  const getActiveRegionMeta = (): WaveRegionMeta | null =>
    manifest?.regions[activeRegionKey] ?? null;

  const getCurrentIsoUtc = (): string | undefined => {
    const meta = getActiveRegionMeta();
    if (!meta || meta.timestamps.length === 0) return undefined;
    const idx = Math.max(0, Math.min(meta.timestamps.length - 1, Math.round(currentFrame)));
    return meta.timestamps[idx];
  };

  const getOverlayRegionForActive = (m: WaveManifest, regionKey: RegionKey): WaveRegionMeta | null => {
    const globalKey = m.globalRegion || 'global';
    if (regionKey === globalKey) {
      return m.regions.indonesia ?? null;
    }
    return m.regions[regionKey] ?? null;
  };

  const updateScrubberProgress = (loaded: number, total: number): void => {
    if (!scrubberProgressEl || total <= 0) return;
    const pct = Math.max(0, Math.min(100, (loaded / total) * 100));
    scrubberProgressEl.style.width = `${pct.toFixed(1)}%`;
  };

  const renderClock = (): void => {
    const meta = getActiveRegionMeta();
    if (!meta) return;
    const iso = getCurrentIsoUtc();
    if (!iso) return;
    const { dayDate, timeStr } = formatBroadcastClock(iso, meta.key);
    if (clockDayEl) clockDayEl.textContent = dayDate;
    if (clockTimeEl) clockTimeEl.textContent = timeStr;
    if (clockSourceEl) {
      clockSourceEl.textContent =
        manifest?.source === 'gfs-s3'
          ? 'NOAA GFS-Wave 0,25°'
          : 'NOAA GFS-Wave · Open-Meteo';
    }
  };

  const renderHeadline = (): void => {
    const peaks = activePeaks;
    if (!peaks) return;
    const h = peaks.headline;
    const bmkg = classifyWaveBmkg(h.peakHs);
    const hmaxMeters = Number.isFinite((h as { hmax?: number }).hmax)
      ? (h as { hmax?: number }).hmax!
      : bmkg.hmaxMeters;
    const rob = classifyRobRisk(
      (h as { maxCoastalSurgeM?: number }).maxCoastalSurgeM ??
        (h.robRisk === 'siaga' ? 1.45 : h.robRisk === 'waspada' ? 0.95 : 0.4)
    );

    const shortCorridor =
      (h as { topCorridorShort?: string }).topCorridorShort || h.peakCorridorName;
    if (alertDotEl) {
      alertDotEl.dataset.bmkg = h.bmkgKey;
    }
    if (alertTextEl) {
      alertTextEl.textContent = `${bmkg.label} · ${formatWaveValue(h.peakHs, unit)} · ${shortCorridor}`;
    }

    if (headlineTitleEl) {
      headlineTitleEl.textContent = h.title;
    }
    if (headlineSubtitleEl) {
      headlineSubtitleEl.textContent =
        `Puncak ${formatWaveValue(h.peakHs, unit)} ` +
        `(Hmax ~${formatWaveValue(hmaxMeters, unit)}) · ${h.peakCorridorName}`;
    }
    if (headlineSummaryEl) {
      const peakClock = formatBroadcastClock(h.peakTimeIso, peaks.region);
      headlineSummaryEl.textContent =
        `Gelombang puncak ${formatWaveValue(h.peakHs, unit)} ` +
        `(Hmax ~${formatWaveValue(hmaxMeters, unit)}, kategori ${bmkg.label}) ` +
        `mengarah ke ${h.peakCorridorName} pada ${peakClock.dayDate}, ${peakClock.timeStr}.`;
    }
    if (headlineBmkgPillEl) {
      headlineBmkgPillEl.dataset.bmkg = h.bmkgKey;
      headlineBmkgPillEl.textContent = `BMKG · ${bmkg.label}`;
    }
    if (headlineRobPillEl) {
      headlineRobPillEl.dataset.rob = h.robRisk;
      headlineRobPillEl.textContent =
        h.robRisk === 'siaga'
          ? 'Rob · Siaga'
          : h.robRisk === 'waspada'
            ? 'Rob · Waspada'
            : `Rob · ${rob.risk === 'rendah' ? 'Rendah' : rob.label}`;
    }
  };

  const renderColorbarTicks = (): void => {
    if (!colorbarTicksEl) return;
    const labels = [...getColorbarTicks(unit)].reverse();
    const spans = Array.from(colorbarTicksEl.querySelectorAll('span'));
    if (spans.length === labels.length) {
      spans.forEach((span, i) => {
        span.textContent = labels[i];
      });
    } else {
      colorbarTicksEl.replaceChildren(
        ...labels.map((txt) => {
          const span = document.createElement('span');
          span.textContent = txt;
          return span;
        })
      );
    }
  };

  const setBroadcastPopoverOpen = (open: boolean): void => {
    if (!broadcastCardEl || !alertChipBtn) return;
    broadcastCardEl.hidden = !open;
    alertChipBtn.setAttribute('aria-expanded', String(open));
  };

  const closeExportPopover = (): void => {
    if (exportPopover) exportPopover.hidden = true;
    exportMenuBtn?.setAttribute('aria-expanded', 'false');
  };

  const updateUrlParams = (updates: Record<string, string | null>): void => {
    try {
      const nextUrl = new URL(window.location.href);
      for (const [key, val] of Object.entries(updates)) {
        if (val === null) nextUrl.searchParams.delete(key);
        else nextUrl.searchParams.set(key, val);
      }
      window.history.replaceState(null, '', nextUrl.toString());
    } catch {
      // Ignore history errors in restricted contexts
    }
  };

  const applyFrame = (nextFrame: number): void => {
    const meta = getActiveRegionMeta();
    const maxIdx = Math.max(0, (meta?.frameCount ?? 56) - 1);
    const clamped = clamp(nextFrame, 0, maxIdx);
    currentFrame = clamped;

    globe?.setFrame(clamped);
    flatWaveLayer?.setFrame(clamped);

    if (scrubberEl) {
      scrubberEl.max = String(maxIdx);
      scrubberEl.value = clamped.toFixed(2);
    }
    renderClock();
  };

  const stopPlaybackLoop = (): void => {
    if (playRafId !== null) {
      cancelAnimationFrame(playRafId);
      playRafId = null;
    }
  };

  const playbackTick = (now: number): void => {
    if (!isPlaying) {
      playRafId = null;
      return;
    }
    const meta = getActiveRegionMeta();
    if (!meta || meta.frameCount <= 1) {
      playRafId = null;
      return;
    }

    const dtSec = lastPlayTs > 0 ? Math.min(0.1, (now - lastPlayTs) / 1000) : 0;
    lastPlayTs = now;
    const maxIdx = meta.frameCount - 1;
    const step = dtSec * BASE_PLAYBACK_FPS * SPEED_OPTIONS[speedIndex];
    const next = currentFrame + step;
    applyFrame(next > maxIdx ? next - maxIdx : next);

    playRafId = requestAnimationFrame(playbackTick);
  };

  const setPlaying = (nextPlaying: boolean): void => {
    isPlaying = nextPlaying;
    if (btnPlay) {
      btnPlay.setAttribute('aria-pressed', String(nextPlaying));
      btnPlay.innerHTML = nextPlaying ? PAUSE_ICON_SVG : PLAY_ICON_SVG;
    }
    if (nextPlaying) {
      lastPlayTs = performance.now();
      if (playRafId === null) {
        playRafId = requestAnimationFrame(playbackTick);
      }
    } else {
      stopPlaybackLoop();
    }
  };

  const setAct2 = (nextActive: boolean, immediate = false): void => {
    act2Active = nextActive;
    btnAct2?.setAttribute('aria-pressed', String(nextActive));

    const corridors = activePeaks?.corridors ?? [];
    if (globe) {
      globe.setCorridors(corridors, nextActive, unit, immediate);
    }
    if (flatLoaded && flatCoastalAct2) {
      if (nextActive && corridors.length > 0) {
        flatCoastalAct2.activate(corridors, unit);
      } else {
        flatCoastalAct2.deactivate(immediate);
      }
    }
  };

  const syncEngineRegions = (): void => {
    if (!manifest) return;
    const globalKey = manifest.globalRegion || 'global';
    const globalMeta = manifest.regions[globalKey];
    const overlayMeta = getOverlayRegionForActive(manifest, activeRegionKey);

    if (globe) {
      globe.setLimits(manifest.hsMax, manifest.tpMax);
      if (globalMeta) globe.setGlobalRegion(globalMeta);
      globe.setOverlayRegion(overlayMeta);
      globe.setPalette(palette);
      globe.setUnit(unit);
      globe.setFrame(currentFrame);
      if (activeView === 'globe') {
        const prog = globe.getLoadProgress();
        updateScrubberProgress(prog.loaded, prog.total);
      }
    }

    if (flatLoaded && flatWaveLayer) {
      flatWaveLayer.setLimits(manifest.hsMax, manifest.tpMax);
      if (globalMeta) flatWaveLayer.setGlobalRegion(globalMeta);
      flatWaveLayer.setOverlayRegion(overlayMeta);
      flatWaveLayer.setPalette(palette);
      flatWaveLayer.setFrame(currentFrame);
      if (activeView === 'flat') {
        const prog = flatWaveLayer.getLoadProgress();
        updateScrubberProgress(prog.loaded, prog.total);
      }
    }
  };

  const loadPeaksForRegion = async (regionKey: string): Promise<CoastalPeaksFile | null> => {
    const cached = peaksCache.get(regionKey);
    if (cached) return cached;
    const meta = manifest?.regions[regionKey];
    const url = meta?.coastalPeaksUrl || `/data/waves/${regionKey}/coastal-peaks.json`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const parsed = (await resp.json()) as CoastalPeaksFile;
    peaksCache.set(regionKey, parsed);
    return parsed;
  };

  const handleOpenCorridorDrawer = async (corridor: CoastalPeakCorridor): Promise<void> => {
    if (!geoDatasets) {
      await loadAndBindGeoDatasets();
    }
    const [lon, lat] = corridor.samplePoint;
    const sample = sampleWaveWithCoastalFallback(lon, lat);

    selectedKabId = '';
    selectedProvId = '';
    selectedCorridorId = corridor.id;
    syncAdminHighlightState();

    const nearbyPorts = findNearbyPorts(lon, lat, corridor.id, undefined, 4);
    const affectedCount = countAffectedRegencies(corridor.id);

    setBroadcastPopoverOpen(false);
    pointDrawer.openForAdmin(
      {
        name: corridor.name,
        level: 'koridor',
        corridorId: corridor.id,
        corridor,
        isCoastal: true,
        coastLon: lon,
        coastLat: lat,
        clickLon: lon,
        clickLat: lat,
        affectedRegenciesCount: affectedCount,
        nearbyPorts,
        onSelectPort: (port) => {
          void openPortDrawer(port);
          if (activeView === 'flat' && flatMap) {
            flatMap.flyTo({ center: [port.lon, port.lat], zoom: 8.2, duration: 800, essential: true });
          } else if (activeView === 'globe' && globe) {
            globe.flyTo({ center: [port.lon, port.lat], zoom: 2.85, duration: 800 });
          }
        },
      },
      sample,
      unit,
      getCurrentIsoUtc()
    );
  };

  const ensureGlobeInitialized = (
    centerOverride?: [number, number],
    zoomOverride?: number
  ): OrthographicGlobe => {
    if (globe) return globe;
    if (!globeHost) {
      throw new Error('Wadah #globe-host tidak ditemukan.');
    }

    const defaults = REGION_DEFAULTS[activeRegionKey];
    const startCenter = centerOverride ?? initialFocusItem?.center ?? defaults.globeCenter;
    const startZoom = zoomOverride ?? initialFocusItem?.globeZoom ?? defaults.globeZoom;

    const instance = new OrthographicGlobe({
      container: globeHost,
      initialCenter: startCenter,
      initialZoom: startZoom,
      hsMax: manifest?.hsMax ?? 12.0,
      tpMax: manifest?.tpMax ?? 25.0,
      onHover(info) {
        if (activeView !== 'globe') return;
        if (!info) {
          pointDrawer.hideHover();
          resetTelemetryText();
          return;
        }
        pointDrawer.updateHover(
          info.sample,
          { lng: info.lon, lat: info.lat },
          { x: info.x, y: info.y },
          unit
        );
        setTelemetryText(formatOceanTelemetry(info.sample, info.lon, info.lat));
      },
      onClick(info) {
        if (activeView !== 'globe') return;
        selectedKabId = '';
        selectedProvId = '';
        selectedCorridorId = '';
        setBroadcastPopoverOpen(false);
        const nearby = findNearbyPorts(info.lon, info.lat, undefined, undefined, 1)[0];
        const nearPort = nearby && nearby.distanceKm <= 220 ? nearby : null;
        pointDrawer.openAt(info.lon, info.lat, info.sample, unit, getCurrentIsoUtc(), {
          nearestPort: nearPort,
          corridor: nearPort ? getCorridorById(nearPort.port.corridorId) : null,
          onSelectPort: (port) => {
            void openPortDrawer(port);
          },
        });
      },
      onProgress(loaded, total) {
        if (activeView === 'globe') {
          updateScrubberProgress(loaded, total);
        }
      },
      onFirstFrame() {
        if (
          activeView === 'globe' &&
          !prefersReducedMotion &&
          !userPausedManually &&
          !isPlaying &&
          !storyCancelFn
        ) {
          setPlaying(true);
        }
      },
      onSelectCorridor: (corridor) => {
        void handleOpenCorridorDrawer(corridor);
      },
    });

    instance.setParticlesEnabled(activeView === 'globe' ? particlesEnabled : false);
    instance.setPalette(palette);
    instance.setUnit(unit);
    globe = instance;

    if (manifest) {
      syncEngineRegions();
    }
    if (activePeaks && act2Active) {
      instance.setCorridors(activePeaks.corridors, true, unit, true);
    }

    return instance;
  };

  const ensureFlatMapInitialized = async (
    centerOverride?: [number, number],
    zoomOverride?: number
  ): Promise<void> => {
    const defaults = REGION_DEFAULTS[activeRegionKey];
    pendingFlatCamera = {
      center: centerOverride ?? initialFocusItem?.center ?? defaults.flatCenter,
      zoom: zoomOverride ?? initialFocusItem?.flatZoom ?? defaults.flatZoom,
    };

    if (flatMap || flatInitializing) return;
    flatInitializing = true;

    // Kick off GeoDatasets download in parallel with MapLibre module imports
    const geoPromise = loadAndBindGeoDatasets();

    let maplibreglMod: typeof import('maplibre-gl');
    let waveLayerMod: typeof import('./wave-layer');
    let particleFlowMod: typeof import('./particle-flow');
    let coastalAct2Mod: typeof import('./coastal-act2');

    try {
      [maplibreglMod, waveLayerMod, particleFlowMod, coastalAct2Mod] = await Promise.all([
        import('maplibre-gl'),
        import('./wave-layer'),
        import('./particle-flow'),
        import('./coastal-act2'),
      ]);
    } catch {
      flatInitializing = false;
      return;
    }

    if (pageDestroyed) {
      flatInitializing = false;
      return;
    }

    const maplibreglLib =
      (maplibreglMod as unknown as { default?: typeof maplibreglMod }).default ?? maplibreglMod;
    const { WaveWebGLLayer } = waveLayerMod;
    const { createParticleFlow } = particleFlowMod;
    const { createCoastalAct2Controller } = coastalAct2Mod;

    const targetCam = pendingFlatCamera ?? {
      center: defaults.flatCenter,
      zoom: defaults.flatZoom,
    };

    const map: maplibregl.Map = new maplibreglLib.Map({
      container: DOM_IDS.oceanMap,
      style: 'https://tiles.openfreemap.org/styles/dark',
      center: targetCam.center,
      zoom: targetCam.zoom,
      renderWorldCopies: true,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      attributionControl: { compact: true },
    });

    flatMap = map;

    map.on('styleimagemissing', (e) => {
      if (!map.hasImage(e.id)) {
        map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
      }
    });

    map.addControl(
      new maplibreglLib.NavigationControl({ showCompass: true, visualizePitch: false }),
      'top-right'
    );

    map.on('error', (ev) => {
      const sourceErr = (ev as unknown as { sourceId?: string }).sourceId;
      if (!flatLoaded && !flatStyleFallbackApplied && !sourceErr) {
        flatStyleFallbackApplied = true;
        map.setStyle(FALLBACK_DARK_STYLE);
      }
    });

    const waveLayer = new WaveWebGLLayer({
      hsMax: manifest?.hsMax ?? 12.0,
      tpMax: manifest?.tpMax ?? 25.0,
      onProgress(loaded, total) {
        if (activeView === 'flat') {
          updateScrubberProgress(loaded, total);
        }
      },
      onFirstFrame() {
        if (
          activeView === 'flat' &&
          !prefersReducedMotion &&
          !userPausedManually &&
          !isPlaying &&
          !storyCancelFn
        ) {
          setPlaying(true);
        }
      },
    });
    flatWaveLayer = waveLayer;

    // WebGL CustomLayer particle flow (no external #particle-canvas element!)
    flatParticleFlow = createParticleFlow(map, (lon, lat) =>
      waveLayer.sampleAt(lon, lat, currentFrame)
    );

    flatCoastalAct2 = createCoastalAct2Controller({
      map,
      waveLayer,
      particleFlow: flatParticleFlow,
      onAct2Change(active) {
        if (activeView === 'flat') {
          btnAct2?.setAttribute('aria-pressed', String(active));
        }
      },
      onSelectCorridor: (corridor) => {
        void handleOpenCorridorDrawer(corridor);
      },
    });

    const clearHoveredKab = (): void => {
      if (hoveredKabFid !== null && map.getSource('id-kabkota-src')) {
        map.setFeatureState({ source: 'id-kabkota-src', id: hoveredKabFid }, { hovered: false });
        hoveredKabFid = null;
      }
    };

    const queryHitBox = (
      pt: maplibregl.Point,
      layers: string[],
      padPx = 5
    ): maplibregl.MapGeoJSONFeature[] => {
      const existing = layers.filter((id) => Boolean(map.getLayer(id)));
      if (existing.length === 0) return [];
      const bbox: [maplibregl.PointLike, maplibregl.PointLike] = [
        [pt.x - padPx, pt.y - padPx],
        [pt.x + padPx, pt.y + padPx],
      ];
      return map.queryRenderedFeatures(bbox, { layers: existing });
    };

    map.on('mousemove', (e) => {
      if (activeView !== 'flat') return;

      // 1. Port marker hover
      if (portsMode !== 'off') {
        const portHits = queryHitBox(e.point, ['id-ports-circle'], 6);
        if (portHits.length > 0) {
          clearHoveredKab();
          pointDrawer.hideHover();
          map.getCanvas().style.cursor = 'pointer';
          const props = portHits[0].properties as Record<string, string>;
          setTelemetryText(
            `Pelabuhan: ${props.name || 'Pelabuhan'} (${props.regency || ''}) · Klik untuk jendela melaut nelayan`
          );
          return;
        }
      }

      // 2. Act 2 corridor line hover
      if (act2Active) {
        const corrHits = queryHitBox(e.point, ['coastal-core'], 5);
        if (corrHits.length > 0) {
          clearHoveredKab();
          pointDrawer.hideHover();
          map.getCanvas().style.cursor = 'pointer';
          const shortName = (corrHits[0].properties as Record<string, string>)?.shortName || 'Koridor Pesisir';
          setTelemetryText(
            `Koridor ${shortName} · Klik untuk cek dampak Kab/Kota & pelabuhan`
          );
          return;
        }
      }

      // 3. Indonesian Kab/Kota or Provinsi or Global Landmass hover
      const kabHits = map.getLayer('id-kabkota-fill')
        ? map.queryRenderedFeatures(e.point, { layers: ['id-kabkota-fill'] })
        : [];
      if (kabHits.length > 0) {
        const feat = kabHits[0];
        if (feat.id !== undefined && feat.id !== hoveredKabFid) {
          clearHoveredKab();
          hoveredKabFid = feat.id;
          map.setFeatureState({ source: 'id-kabkota-src', id: feat.id }, { hovered: true });
        }
        pointDrawer.hideHover();
        map.getCanvas().style.cursor = 'pointer';
        const props = feat.properties as unknown as AdminFeatureProps;
        const provId = toIndoProvinceName(props.prov);
        setTelemetryText(
          `Daratan Indonesia · ${props.name}${provId ? `, ${provId}` : ''} · Klik untuk cek dampak & pelabuhan`
        );
        return;
      }

      clearHoveredKab();

      const provHits = map.getLayer('id-provinsi-fill')
        ? map.queryRenderedFeatures(e.point, { layers: ['id-provinsi-fill'] })
        : [];
      if (provHits.length > 0) {
        pointDrawer.hideHover();
        map.getCanvas().style.cursor = 'pointer';
        const props = provHits[0].properties as unknown as AdminFeatureProps;
        setTelemetryText(
          `Daratan Indonesia · Prov. ${toIndoProvinceName(props.name)} · Klik untuk cek dampak & pelabuhan`
        );
        return;
      }

      const landHits = map.getLayer('ocean-land-fill')
        ? map.queryRenderedFeatures(e.point, { layers: ['ocean-land-fill'] })
        : [];
      if (landHits.length > 0) {
        pointDrawer.hideHover();
        map.getCanvas().style.cursor = '';
        setTelemetryText(
          `Daratan · ${formatCoordsShort(e.lngLat.lng, e.lngLat.lat)} · Klik perairan untuk bacaan gelombang`
        );
        return;
      }

      // 4. Ocean hover
      const sample = waveLayer.sampleAt(e.lngLat.lng, e.lngLat.lat, currentFrame);
      pointDrawer.updateHover(sample, e.lngLat, e.point, unit);
      if (sample && sample.isOcean) {
        map.getCanvas().style.cursor = 'crosshair';
        setTelemetryText(formatOceanTelemetry(sample, e.lngLat.lng, e.lngLat.lat));
      } else {
        map.getCanvas().style.cursor = '';
        resetTelemetryText();
      }
    });

    map.on('mouseout', () => {
      clearHoveredKab();
      pointDrawer.hideHover();
      map.getCanvas().style.cursor = '';
      resetTelemetryText();
    });

    map.on('click', (e) => {
      if (activeView !== 'flat') return;

      // Priority 1: Act 2 corridor line clicked
      if (act2Active) {
        const corrHits = queryHitBox(e.point, ['coastal-core', 'coastal-glow'], 6);
        if (corrHits.length > 0) {
          const cid = String((corrHits[0].properties as Record<string, unknown>)?.id ?? '');
          const corridor = getCorridorById(cid);
          if (corridor) {
            void handleOpenCorridorDrawer(corridor);
            return;
          }
        }
      }

      // Priority 2: Port marker clicked
      if (portsMode !== 'off') {
        const portHits = queryHitBox(e.point, ['id-ports-circle'], 7);
        if (portHits.length > 0) {
          const pid = String((portHits[0].properties as Record<string, unknown>)?.id ?? '');
          const port = geoDatasets?.ports.find((p) => p.id === pid);
          if (port) {
            void openPortDrawer(port);
            return;
          }
        }
      }

      // Priority 3: Landmass clicked (Kab/Kota -> Provinsi -> Non-Indonesia land fallback)
      const kabHits = map.getLayer('id-kabkota-fill')
        ? map.queryRenderedFeatures(e.point, { layers: ['id-kabkota-fill'] })
        : [];
      if (kabHits.length > 0) {
        const raw = kabHits[0].properties as Record<string, unknown>;
        const props: AdminFeatureProps = {
          id: String(raw.id ?? ''),
          name: String(raw.name ?? ''),
          prov: raw.prov ? String(raw.prov) : undefined,
          level: 'kabkota',
          isCoastal: raw.isCoastal === true || raw.isCoastal === 'true',
          corridorId: String(raw.corridorId ?? ''),
          coastLon: Number(raw.coastLon ?? e.lngLat.lng),
          coastLat: Number(raw.coastLat ?? e.lngLat.lat),
        };
        void openAdminDrawer(props, e.lngLat.lng, e.lngLat.lat);
        return;
      }

      const provHits = map.getLayer('id-provinsi-fill')
        ? map.queryRenderedFeatures(e.point, { layers: ['id-provinsi-fill'] })
        : [];
      if (provHits.length > 0) {
        const raw = provHits[0].properties as Record<string, unknown>;
        const props: AdminFeatureProps = {
          id: String(raw.id ?? ''),
          name: String(raw.name ?? ''),
          level: 'provinsi',
          isCoastal: raw.isCoastal === true || raw.isCoastal === 'true',
          corridorId: String(raw.corridorId ?? ''),
          coastLon: Number(raw.coastLon ?? e.lngLat.lng),
          coastLat: Number(raw.coastLat ?? e.lngLat.lat),
        };
        void openAdminDrawer(props, e.lngLat.lng, e.lngLat.lat);
        return;
      }

      const landHits = map.getLayer('ocean-land-fill')
        ? map.queryRenderedFeatures(e.point, { layers: ['ocean-land-fill'] })
        : [];
      if (landHits.length > 0) {
        setTelemetryText(
          `Daratan di luar wilayah administrasi Indonesia (${formatCoordsShort(e.lngLat.lng, e.lngLat.lat)}) — klik perairan untuk inspeksi.`
        );
        return;
      }

      // Priority 4: Ocean point clicked
      const sample = waveLayer.sampleAt(e.lngLat.lng, e.lngLat.lat, currentFrame);
      if (!sample || !sample.isOcean) return;

      selectedKabId = '';
      selectedProvId = '';
      selectedCorridorId = '';
      syncAdminHighlightState();

      const nearby = findNearbyPorts(e.lngLat.lng, e.lngLat.lat, undefined, undefined, 1)[0];
      const nearPort = nearby && nearby.distanceKm <= 180 ? nearby : null;
      setBroadcastPopoverOpen(false);
      pointDrawer.openAt(e.lngLat.lng, e.lngLat.lat, sample, unit, getCurrentIsoUtc(), {
        nearestPort: nearPort,
        corridor: nearPort ? getCorridorById(nearPort.port.corridorId) : null,
        onSelectPort: (port) => {
          void openPortDrawer(port);
          flatMap?.flyTo({ center: [port.lon, port.lat], zoom: 8.2, duration: 800, essential: true });
        },
      });
    });

    map.once('load', () => {
      flatLoaded = true;
      flatInitializing = false;
      if (activeView === 'flat') {
        map.resize();
        if (pendingFlatCamera) {
          map.jumpTo({
            center: pendingFlatCamera.center,
            zoom: pendingFlatCamera.zoom,
          });
        }
      }

      const { firstSymbolId, symbolTextFont } = restyleBasemapAndFindFirstSymbol(map);
      const hasGlyphs = Boolean(map.getStyle()?.glyphs);

      // Register all sources before layer insertion
      if (!map.getSource('nasa-sst-src')) {
        map.addSource('nasa-sst-src', {
          type: 'raster',
          tiles: [buildNasaGibsTileUrl('GHRSST_L4_MUR_Sea_Surface_Temperature')],
          tileSize: 256,
          maxzoom: 7,
          attribution: 'NASA EOSDIS GIBS',
        });
      }

      if (!map.getSource('nasa-chl-src')) {
        map.addSource('nasa-chl-src', {
          type: 'raster',
          tiles: [buildNasaGibsTileUrl('VIIRS_NOAA21_Chlorophyll_a')],
          tileSize: 256,
          maxzoom: 7,
          attribution: 'NASA EOSDIS GIBS',
        });
      }

      if (!map.getSource('ocean-land-mask')) {
        map.addSource('ocean-land-mask', {
          type: 'geojson',
          data: '/data/geo/world-land.geojson',
        });
      }

      if (!map.getSource('ocean-country-borders')) {
        map.addSource('ocean-country-borders', {
          type: 'geojson',
          data: '/data/geo/world-borders.geojson',
        });
      }

      if (!map.getSource('coastal-corridors')) {
        map.addSource('coastal-corridors', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
      }

      if (!map.getSource('id-provinsi-src')) {
        map.addSource('id-provinsi-src', {
          type: 'geojson',
          data: (geoDatasets?.provinsiFc ?? {
            type: 'FeatureCollection',
            features: [],
          }) as unknown as GeoJSON.FeatureCollection,
        });
      }

      if (!map.getSource('id-kabkota-src')) {
        map.addSource('id-kabkota-src', {
          type: 'geojson',
          data: (geoDatasets?.kabkotaFc ?? {
            type: 'FeatureCollection',
            features: [],
          }) as unknown as GeoJSON.FeatureCollection,
        });
      }

      if (!map.getSource('id-ports-src')) {
        map.addSource('id-ports-src', {
          type: 'geojson',
          data: geoDatasets?.portsGeoJson ?? { type: 'FeatureCollection', features: [] },
        });
      }

      // STRICT BOTTOM-TO-TOP LAYER STACK BEFORE firstSymbolId:
      // 1. waveLayer
      if (!map.getLayer(waveLayer.id)) {
        map.addLayer(waveLayer, firstSymbolId);
      }

      // 2. nasa-sst-layer & nasa-chl-layer
      if (!map.getLayer('nasa-sst-layer')) {
        map.addLayer(
          {
            id: 'nasa-sst-layer',
            type: 'raster',
            source: 'nasa-sst-src',
            layout: { visibility: 'none' },
            paint: { 'raster-opacity': 0.55 },
          },
          firstSymbolId
        );
      }
      if (!map.getLayer('nasa-chl-layer')) {
        map.addLayer(
          {
            id: 'nasa-chl-layer',
            type: 'raster',
            source: 'nasa-chl-src',
            layout: { visibility: 'none' },
            paint: { 'raster-opacity': 0.55 },
          },
          firstSymbolId
        );
      }

      // 3. flatParticleFlow (WebGL CustomLayer strictly BELOW ocean-land-fill!)
      if (flatParticleFlow && !map.getLayer(flatParticleFlow.id)) {
        map.addLayer(flatParticleFlow, firstSymbolId);
      }

      // 4. coastal-glow (blurred Act 2 glow UNDER ocean-land-fill so world-land laser-cuts its inner edge!)
      if (!map.getLayer('coastal-glow')) {
        map.addLayer(
          {
            id: 'coastal-glow',
            type: 'line',
            source: 'coastal-corridors',
            layout: {
              visibility: 'none',
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': ['get', 'color'],
              'line-width': 14,
              'line-blur': 8,
              'line-opacity': 0.82,
            },
          },
          firstSymbolId
        );
      }

      // 5. ocean-land-fill (#0B1018, fill-opacity: 1.0)
      if (!map.getLayer('ocean-land-fill')) {
        map.addLayer(
          {
            id: 'ocean-land-fill',
            type: 'fill',
            source: 'ocean-land-mask',
            paint: {
              'fill-color': '#0B1018',
              'fill-opacity': 1.0,
            },
          },
          firstSymbolId
        );
      }

      // 6. id-provinsi-fill & id-provinsi-line (hidden at rest, illuminates interactively)
      if (!map.getLayer('id-provinsi-fill')) {
        map.addLayer(
          {
            id: 'id-provinsi-fill',
            type: 'fill',
            source: 'id-provinsi-src',
            paint: {
              'fill-color': '#38BDF8',
              'fill-opacity': 0,
            },
          },
          firstSymbolId
        );
      }
      if (!map.getLayer('id-provinsi-line')) {
        map.addLayer(
          {
            id: 'id-provinsi-line',
            type: 'line',
            source: 'id-provinsi-src',
            paint: {
              'line-color': '#4F6782',
              'line-width': 1.0,
              'line-opacity': 0,
            },
          },
          firstSymbolId
        );
      }

      // 7. id-kabkota-fill & id-kabkota-line (hidden at rest, illuminates on click/corridor/hover/toggle)
      if (!map.getLayer('id-kabkota-fill')) {
        map.addLayer(
          {
            id: 'id-kabkota-fill',
            type: 'fill',
            source: 'id-kabkota-src',
            paint: {
              'fill-color': '#38BDF8',
              'fill-opacity': 0,
            },
          },
          firstSymbolId
        );
      }
      if (!map.getLayer('id-kabkota-line')) {
        map.addLayer(
          {
            id: 'id-kabkota-line',
            type: 'line',
            source: 'id-kabkota-src',
            paint: {
              'line-color': '#38BDF8',
              'line-width': 0.9,
              'line-opacity': 0,
            },
          },
          firstSymbolId
        );
      }

      // 8. ocean-shoreline-line (#263647, 1.0px)
      if (!map.getLayer('ocean-shoreline-line')) {
        map.addLayer(
          {
            id: 'ocean-shoreline-line',
            type: 'line',
            source: 'ocean-land-mask',
            layout: {
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': '#263647',
              'line-width': 1.0,
              'line-opacity': 0.9,
            },
          },
          firstSymbolId
        );
      }

      // 9. ocean-borders-line (#1C2836, 0.8px)
      if (!map.getLayer('ocean-borders-line')) {
        map.addLayer(
          {
            id: 'ocean-borders-line',
            type: 'line',
            source: 'ocean-country-borders',
            layout: {
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': '#1C2836',
              'line-width': 0.8,
              'line-opacity': 0.8,
            },
          },
          firstSymbolId
        );
      }

      // 10. coastal-core (crisp 2.6px neon line ABOVE shorelines)
      if (!map.getLayer('coastal-core')) {
        map.addLayer(
          {
            id: 'coastal-core',
            type: 'line',
            source: 'coastal-corridors',
            layout: {
              visibility: 'none',
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': ['get', 'color'],
              'line-width': 2.6,
              'line-opacity': 0.96,
            },
          },
          firstSymbolId
        );
      }

      // 11. id-ports-circle & id-ports-label (36 fishing/ferry ports)
      if (!map.getLayer('id-ports-circle')) {
        map.addLayer(
          {
            id: 'id-ports-circle',
            type: 'circle',
            source: 'id-ports-src',
            minzoom: 5.2,
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['zoom'],
                4,
                3.6,
                7,
                5.4,
                10,
                7.2,
              ],
              'circle-color': [
                'match',
                ['get', 'kind'],
                'pps',
                '#18A89E',
                'ppn',
                '#38BDF8',
                'ppp',
                '#2EC46B',
                'ferry',
                '#F5A623',
                'niaga',
                '#CBD5E1',
                '#18A89E',
              ],
              'circle-stroke-color': '#050911',
              'circle-stroke-width': 1.5,
              'circle-opacity': 0.94,
            },
          },
          firstSymbolId
        );
      }

      if (hasGlyphs && !map.getLayer('id-ports-label')) {
        const labelLayout: maplibregl.SymbolLayerSpecification['layout'] = {
          'text-field': ['get', 'name'],
          'text-size': 10.5,
          'text-offset': [0, 1.05],
          'text-anchor': 'top',
          'text-allow-overlap': false,
        };
        if (symbolTextFont && symbolTextFont.length > 0) {
          labelLayout['text-font'] = symbolTextFont;
        }
        map.addLayer(
          {
            id: 'id-ports-label',
            type: 'symbol',
            source: 'id-ports-src',
            minzoom: 5.8,
            layout: labelLayout,
            paint: {
              'text-color': '#E2E8F0',
              'text-halo-color': 'rgba(5, 9, 17, 0.92)',
              'text-halo-width': 1.25,
            },
          },
          firstSymbolId
        );
      }

      syncEngineRegions();
      syncAdminHighlightState();
      syncPortsLayerState();
      syncNasaLayerState();
      flatParticleFlow?.resize();
      flatParticleFlow?.setEnabled(activeView === 'flat' && particlesEnabled);
      if (activeView === 'flat' && act2Active && activePeaks) {
        flatCoastalAct2?.activate(activePeaks.corridors, unit);
      }
      void geoPromise.then(() => {
        syncAdminHighlightState();
        syncPortsLayerState();
      });
    });
  };

  const switchProjection = (nextView: SpatialViewMode): void => {
    if (activeView === nextView || recordCancelFn) return;
    if (storyCancelFn) {
      storyCancelFn();
    }

    pointDrawer.hideHover();
    setBroadcastPopoverOpen(false);
    resetTelemetryText();

    let carryCenter: [number, number] | undefined;
    let carryFlatZoom: number | undefined;
    let carryGlobeZoom: number | undefined;

    if (activeView === 'globe' && globe) {
      const gv = globe.getView();
      carryCenter = [gv.lon, gv.lat];
      carryFlatZoom = globeToFlatZoom(gv.zoom);
      globe.setParticlesEnabled(false);
    } else if (activeView === 'flat' && flatMap) {
      const fc = flatMap.getCenter();
      carryCenter = [fc.lng, fc.lat];
      carryGlobeZoom = flatToGlobeZoom(flatMap.getZoom());
      flatParticleFlow?.setEnabled(false);
      flatCoastalAct2?.deactivate(true);
    }

    activeView = nextView;
    btnViewGlobe?.setAttribute('aria-pressed', String(nextView === 'globe'));
    btnViewFlat?.setAttribute('aria-pressed', String(nextView === 'flat'));
    updateUrlParams({ view: nextView });

    if (nextView === 'globe') {
      if (flatHost) flatHost.hidden = true;
      if (globeHost) globeHost.hidden = false;

      const g = ensureGlobeInitialized(carryCenter, carryGlobeZoom);
      requestAnimationFrame(() => {
        g.resize();
        if (carryCenter) {
          g.setView(carryCenter[0], carryCenter[1], carryGlobeZoom);
        }
        g.setPalette(palette);
        g.setUnit(unit);
        g.setFrame(currentFrame);
        g.setParticlesEnabled(particlesEnabled);
        g.setCorridors(activePeaks?.corridors ?? [], act2Active, unit, true);
        const prog = g.getLoadProgress();
        updateScrubberProgress(prog.loaded, prog.total);
      });
    } else {
      if (globeHost) globeHost.hidden = true;
      if (flatHost) flatHost.hidden = false;

      if (!flatMap) {
        void ensureFlatMapInitialized(carryCenter, carryFlatZoom);
      } else {
        if (carryCenter) {
          pendingFlatCamera = {
            center: carryCenter,
            zoom: carryFlatZoom ?? REGION_DEFAULTS[activeRegionKey].flatZoom,
          };
        }
        requestAnimationFrame(() => {
          flatMap?.resize();
          if (carryCenter) {
            flatMap?.jumpTo({
              center: carryCenter,
              zoom: carryFlatZoom ?? REGION_DEFAULTS[activeRegionKey].flatZoom,
            });
          }
          flatParticleFlow?.resize();
          flatParticleFlow?.setEnabled(particlesEnabled);
          flatWaveLayer?.setPalette(palette);
          flatWaveLayer?.setFrame(currentFrame);
          if (flatLoaded) {
            syncAdminHighlightState();
            syncPortsLayerState();
            syncNasaLayerState();
            if (act2Active && activePeaks) {
              flatCoastalAct2?.activate(activePeaks.corridors, unit);
            } else {
              flatCoastalAct2?.deactivate(true);
            }
            if (flatWaveLayer) {
              const prog = flatWaveLayer.getLoadProgress();
              updateScrubberProgress(prog.loaded, prog.total);
            }
          }
        });
      }
    }
  };

  const switchRegionAndFly = async (
    targetRegion: RegionKey,
    targetCenter: [number, number],
    targetFlatZoom: number,
    targetGlobeZoom: number,
    focusParam?: string | null
  ): Promise<void> => {
    const prevRegionKey = activeRegionKey;
    const regionChanged = prevRegionKey !== targetRegion;
    const wasAct2 = act2Active;

    activeRegionKey = targetRegion;
    updateUrlParams({
      region: targetRegion,
      focus: focusParam ?? null,
    });

    if (regionChanged) {
      storyCancelFn?.();
      pointDrawer.close();
      if (wasAct2) {
        setAct2(false, true);
      }
      const resetClock = targetRegion === 'us-west-coast' || prevRegionKey === 'us-west-coast';
      applyFrame(resetClock ? 0 : currentFrame);
      syncEngineRegions();
    } else {
      renderClock();
    }

    if (activeView === 'globe' && globe) {
      globe.flyTo({
        center: targetCenter,
        zoom: targetGlobeZoom,
        duration: 950,
      });
    } else if (activeView === 'flat' && flatMap) {
      flatMap.flyTo({
        center: targetCenter,
        zoom: targetFlatZoom,
        duration: 950,
        essential: true,
      });
    } else if (activeView === 'flat') {
      pendingFlatCamera = { center: targetCenter, zoom: targetFlatZoom };
    }

    if (regionChanged || !activePeaks) {
      const peaks = await loadPeaksForRegion(targetRegion).catch(() => null);
      if (peaks && activeRegionKey === targetRegion) {
        activePeaks = peaks;
        renderHeadline();
        syncAdminHighlightState();
        if (wasAct2) {
          setAct2(true);
        }
      }
    }
  };

  const runStorySequence = (hooks?: {
    onFrame?: () => void;
    onAct2Start?: () => void;
    onComplete?: () => void;
    onCancel?: () => void;
  }): (() => void) => {
    storyCancelFn?.();
    userPausedManually = true;
    setPlaying(false);
    btnStory?.setAttribute('aria-pressed', 'true');

    const meta = getActiveRegionMeta();
    const frameCount = meta?.frameCount ?? 56;
    const corridors = activePeaks?.corridors ?? [];

    if (activeView === 'flat' && flatLoaded && flatCoastalAct2) {
      const cancelInner = flatCoastalAct2.startStoryMode({
        frameCount,
        corridors,
        getUnit: () => unit,
        setFrame: applyFrame,
        onFrame: hooks?.onFrame,
        onAct2Start() {
          act2Active = true;
          btnAct2?.setAttribute('aria-pressed', 'true');
          hooks?.onAct2Start?.();
        },
        onComplete() {
          storyCancelFn = null;
          btnStory?.setAttribute('aria-pressed', 'false');
          hooks?.onComplete?.();
        },
        onCancel() {
          storyCancelFn = null;
          btnStory?.setAttribute('aria-pressed', 'false');
          hooks?.onCancel?.();
        },
      });
      storyCancelFn = cancelInner;
      return cancelInner;
    }

    let cancelled = false;
    let rafId: number | null = null;
    let act2Triggered = false;
    const totalFrames = Math.max(1, frameCount - 1);

    setAct2(false, true);
    applyFrame(0);
    hooks?.onFrame?.();
    const startTime = performance.now();

    const step = (now: number) => {
      if (cancelled) return;
      const elapsed = now - startTime;

      if (elapsed < STORY_PHASE1_MS) {
        const progress = elapsed / STORY_PHASE1_MS;
        applyFrame(progress * totalFrames);
        hooks?.onFrame?.();
        rafId = requestAnimationFrame(step);
        return;
      }

      if (elapsed < STORY_PHASE1_MS + STORY_PAUSE_MS) {
        applyFrame(totalFrames);
        hooks?.onFrame?.();
        rafId = requestAnimationFrame(step);
        return;
      }

      if (!act2Triggered) {
        act2Triggered = true;
        applyFrame(totalFrames);
        setAct2(true);
        hooks?.onAct2Start?.();
      }

      if (elapsed < STORY_TOTAL_MS) {
        hooks?.onFrame?.();
        rafId = requestAnimationFrame(step);
        return;
      }

      hooks?.onFrame?.();
      storyCancelFn = null;
      btnStory?.setAttribute('aria-pressed', 'false');
      hooks?.onComplete?.();
    };

    rafId = requestAnimationFrame(step);

    const cancel = (): void => {
      if (cancelled) return;
      cancelled = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      storyCancelFn = null;
      btnStory?.setAttribute('aria-pressed', 'false');
      hooks?.onCancel?.();
    };

    storyCancelFn = cancel;
    return cancel;
  };

  const buildWaveSnapshot = (): WaveExportSnapshot => {
    const meta = getActiveRegionMeta();
    const regionName = meta?.name ?? 'Perairan Indonesia';
    const headlineTitle = headlineTitleEl?.textContent?.trim() || 'Prakiraan Gelombang Laut';
    const headlineSubtitle = headlineSubtitleEl?.textContent?.trim() || '';
    const headlineSummary = headlineSummaryEl?.textContent?.trim() || '';
    const clockDay = clockDayEl?.textContent?.trim() || '– · –';
    const clockTime = clockTimeEl?.textContent?.trim() || '–.–– WIB';
    const clockSource = clockSourceEl?.textContent?.trim() || 'NOAA GFS-Wave · Open-Meteo';

    if (activeView === 'globe' && globe) {
      const compositeCanvas = globe.getCompositeCanvas();
      const hostW = Math.max(1, globeHost?.clientWidth || compositeCanvas.width);
      const hostH = Math.max(1, globeHost?.clientHeight || compositeCanvas.height);
      const scaleX = compositeCanvas.width / hostW;
      const scaleY = compositeCanvas.height / hostH;

      return {
        mapCanvas: compositeCanvas,
        particleCanvas: null,
        particlesEnabled: false,
        regionKey: activeRegionKey,
        regionName,
        headlineTitle,
        headlineSubtitle,
        headlineSummary,
        bmkgKey: activePeaks?.headline.bmkgKey ?? 'sedang',
        robRisk: activePeaks?.headline.robRisk ?? 'rendah',
        clockDay,
        clockTime,
        clockSource,
        act2Active: false,
        unit,
        palette,
        corridors: activePeaks?.corridors ?? [],
        projectPoint: (lonLat: [number, number]) => {
          const pt = globe?.project(lonLat) ?? null;
          if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
          return { x: pt.x * scaleX, y: pt.y * scaleY };
        },
      };
    }

    if (!flatMap) {
      throw new Error('Kanvas peta datar belum siap untuk diekspor.');
    }

    // Particles in flat mode are rendered directly inside the MapLibre WebGL canvas below ocean-land-fill
    return {
      mapCanvas: flatMap.getCanvas(),
      particleCanvas: null,
      particlesEnabled,
      regionKey: activeRegionKey,
      regionName,
      headlineTitle,
      headlineSubtitle,
      headlineSummary,
      bmkgKey: activePeaks?.headline.bmkgKey ?? 'sedang',
      robRisk: activePeaks?.headline.robRisk ?? 'rendah',
      clockDay,
      clockTime,
      clockSource,
      act2Active: Boolean(flatCoastalAct2?.isActive()),
      unit,
      palette,
      corridors: activePeaks?.corridors ?? [],
      projectPoint: (lonLat: [number, number]) => {
        if (!flatMap) return null;
        const centerLng = flatMap.getCenter().lng;
        const wrappedLng = lonLat[0] + Math.round((centerLng - lonLat[0]) / 360) * 360;
        const projected = flatMap.project([wrappedLng, lonLat[1]]);
        if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null;
        return { x: projected.x, y: projected.y };
      },
    };
  };

  // Search Combobox Controls (Koridor RI + Wilayah + Pelabuhan + Kab/Kota)
  const filterSearchCatalog = (query: string): SpatialSearchItem[] => {
    const clean = normalizeSearchToken(query);
    const tokens = clean.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      const topPorts = dynamicSearchCatalog.filter((x) => x.category === 'Pelabuhan').slice(0, 6);
      return [...BASE_SEARCH_CATALOG, ...topPorts];
    }
    const matches = dynamicSearchCatalog.filter((item) => {
      const haystack = normalizeSearchToken(`${item.label} ${item.category} ${item.keywords}`);
      return tokens.every((tok) => haystack.includes(tok));
    });
    return matches.slice(0, 24);
  };

  const closeSearchResults = (): void => {
    if (!searchResultsEl || !searchInput) return;
    searchOpen = false;
    searchResultsEl.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false');
  };

  const updateSearchHighlight = (): void => {
    if (!searchResultsEl) return;
    const buttons = searchResultsEl.querySelectorAll<HTMLButtonElement>('button[data-search-id]');
    buttons.forEach((btn, idx) => {
      const selected = idx === searchHighlightIdx;
      btn.setAttribute('aria-selected', String(selected));
      if (selected) btn.scrollIntoView({ block: 'nearest' });
    });
  };

  const selectSearchItem = (item: SpatialSearchItem): void => {
    closeSearchResults();
    if (searchInput) {
      searchInput.value = item.label;
      searchInput.blur();
    }

    const focusParam =
      item.port ||
      item.kabProps ||
      item.id === 'indonesia' ||
      item.id === 'global' ||
      item.id === 'us-west-coast'
        ? null
        : item.id;

    if (item.corridorId) {
      selectedCorridorId = item.corridorId;
      selectedKabId = item.kabProps?.id ?? '';
      selectedProvId = '';
      syncAdminHighlightState();
    }

    void switchRegionAndFly(
      item.region,
      item.center,
      item.flatZoom,
      item.globeZoom,
      focusParam
    ).then(() => {
      if (item.port) {
        if (portsMode === 'auto') {
          portsMode = 'on';
          syncPortsLayerState();
        }
        void openPortDrawer(item.port);
      } else if (item.kabProps) {
        void openAdminDrawer(item.kabProps, item.kabProps.coastLon, item.kabProps.coastLat);
      } else if (item.corridorId) {
        const corridor = getCorridorById(item.corridorId);
        if (corridor) {
          void handleOpenCorridorDrawer(corridor);
        }
      }
    });
  };

  function renderSearchResults(query: string): void {
    if (!searchResultsEl) return;
    filteredSearchItems = filterSearchCatalog(query);
    searchHighlightIdx = 0;
    searchResultsEl.replaceChildren();

    if (filteredSearchItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = 'Wilayah, pelabuhan, atau koridor tidak ditemukan.';
      searchResultsEl.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    filteredSearchItems.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.searchId = item.id;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(idx === 0));

      const titleSpan = document.createElement('span');
      titleSpan.className = 'search-item-title';
      titleSpan.textContent = item.label;

      const metaSpan = document.createElement('span');
      metaSpan.className = 'search-item-meta';

      const indoPeaks = peaksCache.get('indonesia');
      const matchedCorridor = item.corridorId
        ? indoPeaks?.corridors.find((c) => c.id === item.corridorId)
        : undefined;

      if (item.category === 'Koridor RI' && matchedCorridor) {
        metaSpan.textContent = formatWaveValue(matchedCorridor.peakHs, unit);
      } else if (item.category === 'Pelabuhan' && item.port) {
        metaSpan.textContent = `Pelabuhan · ${item.port.kind.toUpperCase()}`;
      } else if (item.category === 'Kab/Kota') {
        metaSpan.textContent = matchedCorridor
          ? `Kab/Kota · ${formatWaveValue(matchedCorridor.peakHs, unit)}`
          : 'Kab/Kota';
      } else {
        metaSpan.textContent = item.category;
      }

      btn.appendChild(titleSpan);
      btn.appendChild(metaSpan);

      btn.addEventListener('mouseenter', () => {
        searchHighlightIdx = idx;
        updateSearchHighlight();
      });

      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        selectSearchItem(item);
      });

      fragment.appendChild(btn);
    });

    searchResultsEl.appendChild(fragment);
  }

  const openSearchResults = (): void => {
    if (!searchResultsEl || !searchInput) return;
    searchOpen = true;
    void loadAndBindGeoDatasets();
    renderSearchResults(searchInput.value);
    searchResultsEl.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
  };

  searchInput?.addEventListener('focus', () => {
    openSearchResults();
  });

  searchInput?.addEventListener('input', () => {
    if (!searchOpen) searchOpen = true;
    void loadAndBindGeoDatasets();
    renderSearchResults(searchInput.value);
    if (searchResultsEl) searchResultsEl.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
  });

  searchInput?.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (!searchOpen) {
        openSearchResults();
      } else if (filteredSearchItems.length > 0) {
        searchHighlightIdx = (searchHighlightIdx + 1) % filteredSearchItems.length;
        updateSearchHighlight();
      }
      return;
    }

    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (searchOpen && filteredSearchItems.length > 0) {
        searchHighlightIdx =
          (searchHighlightIdx - 1 + filteredSearchItems.length) % filteredSearchItems.length;
        updateSearchHighlight();
      }
      return;
    }

    if (ev.key === 'Enter') {
      const hit = filteredSearchItems[searchHighlightIdx];
      if (hit) {
        ev.preventDefault();
        selectSearchItem(hit);
      }
      return;
    }

    if (ev.key === 'Escape') {
      ev.preventDefault();
      closeSearchResults();
      searchInput.blur();
    }
  });

  // Projection Switch Buttons
  btnViewGlobe?.addEventListener('click', () => {
    switchProjection('globe');
  });

  btnViewFlat?.addEventListener('click', () => {
    switchProjection('flat');
  });

  // Summary Alert Chip + Popover
  alertChipBtn?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const willOpen = broadcastCardEl ? Boolean(broadcastCardEl.hidden) : false;
    closeExportPopover();
    setBroadcastPopoverOpen(willOpen);
  });

  btnBroadcastClose?.addEventListener('click', () => {
    setBroadcastPopoverOpen(false);
  });

  // Left Layer Rail
  btnParticles?.addEventListener('click', () => {
    particlesEnabled = !particlesEnabled;
    btnParticles.setAttribute('aria-pressed', String(particlesEnabled));
    if (activeView === 'globe') {
      globe?.setParticlesEnabled(particlesEnabled);
    } else {
      flatParticleFlow?.setEnabled(particlesEnabled);
    }
  });

  btnAct2?.addEventListener('click', () => {
    userToggledAct2 = true;
    if (storyCancelFn) {
      storyCancelFn();
    }
    if (!act2Active && !activePeaks) return;
    setAct2(!act2Active);
  });

  btnStory?.addEventListener('click', () => {
    if (recordCancelFn) return;
    if (storyCancelFn) {
      storyCancelFn();
      return;
    }
    runStorySequence();
  });

  btnPalette?.addEventListener('click', () => {
    palette = palette === 'broadcast' ? 'crameri' : 'broadcast';
    btnPalette.setAttribute('aria-pressed', String(palette === 'crameri'));
    if (colorbarGradientEl) {
      colorbarGradientEl.dataset.palette = palette;
    }
    globe?.setPalette(palette);
    flatWaveLayer?.setPalette(palette);
  });

  btnWaveUnit?.addEventListener('click', () => {
    unit = unit === 'm' ? 'ft' : 'm';
    btnWaveUnit.setAttribute('aria-pressed', String(unit === 'ft'));
    renderColorbarTicks();
    renderHeadline();
    globe?.setUnit(unit);
    flatCoastalAct2?.updateUnit(unit);
    pointDrawer.updateUnit(unit);
    if (searchOpen && searchInput) {
      renderSearchResults(searchInput.value);
    }
  });

  // Collapsible spatial layer group + Ports / Admin / NASA toggles
  const setSpatialGroupExpanded = (expanded: boolean): void => {
    btnSpatialLayersToggle?.setAttribute('aria-expanded', String(expanded));
    if (spatialLayersGroup) {
      spatialLayersGroup.hidden = !expanded;
    }
  };
  if (typeof window !== 'undefined' && window.innerWidth <= 720) {
    setSpatialGroupExpanded(false);
  }

  btnSpatialLayersToggle?.addEventListener('click', () => {
    const currentlyExpanded = btnSpatialLayersToggle.getAttribute('aria-expanded') !== 'false';
    setSpatialGroupExpanded(!currentlyExpanded);
  });

  btnPorts?.addEventListener('click', () => {
    portsMode = portsMode === 'on' ? 'off' : 'on';
    if (portsMode === 'on' && activeView === 'globe') {
      switchProjection('flat');
    }
    syncPortsLayerState();
    void loadAndBindGeoDatasets();
  });

  btnAdminLayer?.addEventListener('click', () => {
    adminLayerEnabled = !adminLayerEnabled;
    btnAdminLayer.setAttribute('aria-pressed', String(adminLayerEnabled));
    if (adminLayerEnabled && activeView === 'globe') {
      switchProjection('flat');
    }
    syncAdminHighlightState();
    void loadAndBindGeoDatasets();
  });

  btnNasaLayer?.addEventListener('click', () => {
    nasaMode = nasaMode === 'off' ? 'sst' : nasaMode === 'sst' ? 'chl' : 'off';
    if (nasaMode !== 'off' && activeView === 'globe') {
      switchProjection('flat');
    }
    syncNasaLayerState();
  });

  // Timeline Transport Controls
  const stepFrame = (delta: number): void => {
    if (storyCancelFn) {
      storyCancelFn();
    }
    userPausedManually = true;
    setPlaying(false);
    const meta = getActiveRegionMeta();
    const maxIdx = Math.max(0, (meta?.frameCount ?? 56) - 1);
    const next = clamp(Math.round(currentFrame) + delta, 0, maxIdx);
    applyFrame(next);
  };

  btnStepPrev?.addEventListener('click', () => {
    stepFrame(-1);
  });

  btnStepNext?.addEventListener('click', () => {
    stepFrame(1);
  });

  btnPlay?.addEventListener('click', () => {
    if (storyCancelFn) {
      storyCancelFn();
    }
    userPausedManually = isPlaying;
    setPlaying(!isPlaying);
  });

  btnSpeed?.addEventListener('click', () => {
    speedIndex = (speedIndex + 1) % SPEED_OPTIONS.length;
    const spd = SPEED_OPTIONS[speedIndex];
    if (btnSpeed) {
      btnSpeed.textContent = `${spd === 0.5 ? '0,5' : spd}×`;
    }
  });

  scrubberEl?.addEventListener('input', () => {
    if (storyCancelFn) {
      storyCancelFn();
    }
    userPausedManually = true;
    setPlaying(false);
    const val = Number.parseFloat(scrubberEl.value);
    if (Number.isFinite(val)) {
      applyFrame(val);
    }
  });

  // Export Menu Popover & Actions
  exportMenuBtn?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (!exportPopover) return;
    setBroadcastPopoverOpen(false);
    const willShow = Boolean(exportPopover.hidden);
    exportPopover.hidden = !willShow;
    exportMenuBtn.setAttribute('aria-expanded', String(willShow));
  });

  const handlePngExport = async (aspect: '16:9' | '4:5'): Promise<void> => {
    closeExportPopover();
    await exportPngCard({
      aspect,
      pillar: 'wave',
      waveSnapshot: buildWaveSnapshot(),
    });
  };

  btnExport169?.addEventListener('click', () => {
    void handlePngExport('16:9');
  });

  btnExport45?.addEventListener('click', () => {
    void handlePngExport('4:5');
  });

  btnRecordWebm?.addEventListener('click', () => {
    closeExportPopover();
    if (recordCancelFn) return;

    if (recordPillEl) recordPillEl.hidden = false;
    if (recordProgressTextEl) recordProgressTextEl.textContent = 'Merekam 0 / 20 dtk…';

    recordCancelFn = recordStoryVideo({
      getSnapshot: buildWaveSnapshot,
      startStory: runStorySequence,
      onProgress(sec, total) {
        if (recordProgressTextEl) {
          recordProgressTextEl.textContent = `Merekam ${sec} / ${total} dtk…`;
        }
      },
      onDone() {
        recordCancelFn = null;
        if (recordPillEl) recordPillEl.hidden = true;
      },
      onError(msg) {
        recordCancelFn = null;
        if (recordPillEl) recordPillEl.hidden = true;
        if (alertTextEl) alertTextEl.textContent = msg;
      },
    });
  });

  btnRecordCancel?.addEventListener('click', () => {
    recordCancelFn?.();
  });

  // Global Click Dismissals (Search, Export Popover, Summary Popover)
  document.addEventListener('click', (ev) => {
    const target = ev.target as Node | null;
    if (!target) return;

    if (searchOpen && searchWrap && !searchWrap.contains(target)) {
      closeSearchResults();
    }

    if (
      exportPopover &&
      !exportPopover.hidden &&
      !exportPopover.contains(target) &&
      !exportMenuBtn?.contains(target)
    ) {
      closeExportPopover();
    }

    if (
      broadcastCardEl &&
      !broadcastCardEl.hidden &&
      !broadcastCardEl.contains(target) &&
      !alertChipBtn?.contains(target)
    ) {
      setBroadcastPopoverOpen(false);
    }
  });

  // In-page navigation from Floating Dock Spotlight when already on /peta/
  window.addEventListener('ocean:navigate-target', (ev) => {
    const detail = (ev as CustomEvent<{ href?: string }>).detail;
    const rawHref = detail?.href;
    if (!rawHref) return;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawHref, window.location.origin);
    } catch {
      return;
    }

    if (parsedUrl.pathname !== '/peta/' && parsedUrl.pathname !== '/peta') {
      return;
    }

    ev.preventDefault();
    const targetView = parsedUrl.searchParams.has('view')
      ? normalizeViewParam(parsedUrl.searchParams.get('view'))
      : activeView;
    const focusItem = resolveFocusTarget(parsedUrl.searchParams.get('focus'));
    const targetRegion: RegionKey = parsedUrl.searchParams.has('region')
      ? normalizeRegionParam(parsedUrl.searchParams.get('region'))
      : (focusItem?.region ?? 'indonesia');

    if (targetView !== activeView) {
      switchProjection(targetView);
    }

    const defaults = REGION_DEFAULTS[targetRegion];
    const center =
      focusItem?.center ?? (targetView === 'globe' ? defaults.globeCenter : defaults.flatCenter);
    const flatZoom = focusItem?.flatZoom ?? defaults.flatZoom;
    const globeZoom = focusItem?.globeZoom ?? defaults.globeZoom;
    const focusParam =
      focusItem &&
      focusItem.id !== 'indonesia' &&
      focusItem.id !== 'global' &&
      focusItem.id !== 'us-west-coast'
        ? focusItem.id
        : null;

    void switchRegionAndFly(targetRegion, center, flatZoom, globeZoom, focusParam);
  });

  // Keyboard Shortcuts
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (searchOpen) closeSearchResults();
      if (exportPopover && !exportPopover.hidden) closeExportPopover();
      if (broadcastCardEl && !broadcastCardEl.hidden) setBroadcastPopoverOpen(false);
      return;
    }

    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLInputElement && activeEl.type !== 'range') return;
    if (activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLSelectElement) return;
    if (document.getElementById('ocean-spotlight') && !document.getElementById('ocean-spotlight')!.hidden) {
      return;
    }

    if (ev.code === 'Space') {
      if (activeEl instanceof HTMLButtonElement || activeEl instanceof HTMLAnchorElement) {
        return;
      }
      ev.preventDefault();
      if (storyCancelFn) {
        storyCancelFn();
      }
      userPausedManually = isPlaying;
      setPlaying(!isPlaying);
      return;
    }

    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      if (activeEl === scrubberEl) return;
      ev.preventDefault();
      stepFrame(ev.key === 'ArrowRight' ? 1 : -1);
    }
  });

  // Immediate Engine Boot
  btnViewGlobe?.setAttribute('aria-pressed', String(initialView === 'globe'));
  btnViewFlat?.setAttribute('aria-pressed', String(initialView === 'flat'));
  btnParticles?.setAttribute('aria-pressed', String(particlesEnabled));
  syncPortsLayerState();
  syncNasaLayerState();
  renderColorbarTicks();

  if (initialView === 'globe') {
    if (globeHost) globeHost.hidden = false;
    if (flatHost) flatHost.hidden = true;
    ensureGlobeInitialized();
    // Preload ports + admin catalog gently for search & nearest-port inspection
    void loadAndBindGeoDatasets();
  } else {
    if (globeHost) globeHost.hidden = true;
    if (flatHost) flatHost.hidden = false;
    void ensureFlatMapInitialized();
  }

  // Immediate Parallel Fetch: manifest.json + initial coastal-peaks.json
  void (async () => {
    const [manifestResult, peaksResult] = await Promise.allSettled([
      fetch('/data/waves/manifest.json').then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return (await resp.json()) as WaveManifest;
      }),
      fetch(`/data/waves/${initialRegion}/coastal-peaks.json`).then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return (await resp.json()) as CoastalPeaksFile;
      }),
    ]);

    if (manifestResult.status === 'fulfilled') {
      manifest = manifestResult.value;
      if (!manifest.regions[activeRegionKey]) {
        const fallback = manifest.regions.indonesia
          ? 'indonesia'
          : ((manifest.globalRegion || Object.keys(manifest.regions)[0]) as RegionKey);
        if (fallback) activeRegionKey = fallback;
      }
      syncEngineRegions();
      applyFrame(0);
    } else {
      if (alertTextEl) alertTextEl.textContent = 'Manifes gagal dimuat';
      if (headlineSubtitleEl) {
        headlineSubtitleEl.textContent = 'Gagal memuat manifes prakiraan gelombang.';
      }
    }

    const applyUnlistedInitialFocus = (peaks: CoastalPeaksFile): void => {
      if (initialFocusItem || !rawInitialFocus) return;
      const match = peaks.corridors.find((c) => c.id.toLowerCase() === rawInitialFocus);
      if (!match) return;
      const targetCenter: [number, number] = match.labelAnchor ?? match.samplePoint;
      if (activeView === 'globe' && globe) {
        globe.flyTo({ center: targetCenter, zoom: 2.35, duration: 850 });
      } else if (activeView === 'flat' && flatMap) {
        flatMap.flyTo({ center: targetCenter, zoom: 5.8, duration: 850, essential: true });
      } else if (activeView === 'flat') {
        pendingFlatCamera = { center: targetCenter, zoom: 5.8 };
      }
    };

    if (peaksResult.status === 'fulfilled') {
      const peaks = peaksResult.value;
      peaksCache.set(initialRegion, peaks);
      if (activeRegionKey === initialRegion) {
        activePeaks = peaks;
        renderHeadline();
        syncAdminHighlightState();
        applyUnlistedInitialFocus(peaks);
        if (pendingInitialAct2 && !userToggledAct2) {
          pendingInitialAct2 = false;
          setAct2(true, true);
        }
      }
    } else if (activeRegionKey !== initialRegion) {
      const fallbackPeaks = await loadPeaksForRegion(activeRegionKey).catch(() => null);
      if (fallbackPeaks) {
        activePeaks = fallbackPeaks;
        renderHeadline();
        syncAdminHighlightState();
        applyUnlistedInitialFocus(fallbackPeaks);
        if (pendingInitialAct2 && !userToggledAct2) {
          pendingInitialAct2 = false;
          setAct2(true, true);
        }
      }
    }
  })();

  window.addEventListener(
    'pagehide',
    () => {
      pageDestroyed = true;
      stopPlaybackLoop();
      storyCancelFn?.();
      recordCancelFn?.();
      globe?.destroy();
      flatCoastalAct2?.destroy();
      flatParticleFlow?.destroy();
      flatMap?.remove();
      pointDrawer.destroy();
    },
    { once: true }
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
