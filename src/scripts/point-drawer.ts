import {
  classifyRobRisk,
  classifyWaveBmkg,
  DOM_IDS,
  evaluateVesselSafety,
  formatWaveCompass,
  formatWaveValue,
  METERS_TO_FEET,
  type CoastalPeakCorridor,
  type OceanPortItem,
  type UnitSystem,
} from './ocean-shared';
import type { WaveSample } from './wave-layer';

export interface NearbyPortDistance {
  port: OceanPortItem;
  distanceKm: number;
}

export interface AdminImpactContext {
  name: string;
  level: 'kabkota' | 'provinsi' | 'koridor';
  province?: string;
  corridorId?: string;
  corridor?: CoastalPeakCorridor | null;
  isCoastal: boolean;
  coastLon: number;
  coastLat: number;
  clickLon: number;
  clickLat: number;
  affectedRegenciesCount?: number;
  nearbyPorts: NearbyPortDistance[];
  onSelectPort?: (port: OceanPortItem) => void;
}

export interface PortDrawerContext {
  corridor?: CoastalPeakCorridor | null;
  nearbyPorts?: NearbyPortDistance[];
  onSelectPort?: (port: OceanPortItem) => void;
}

export interface OceanPointContext {
  nearestPort?: NearbyPortDistance | null;
  corridor?: CoastalPeakCorridor | null;
  onSelectPort?: (port: OceanPortItem) => void;
}

export interface PointDrawerOptions {
  onClose?: () => void;
}

export interface PointDrawerController {
  updateHover(
    sample: WaveSample | null,
    lngLat: { lng: number; lat: number },
    screenPt: { x: number; y: number },
    unit: UnitSystem
  ): void;
  hideHover(): void;
  openAt(
    lon: number,
    lat: number,
    sample: WaveSample | null,
    unit: UnitSystem,
    currentIsoUtc?: string,
    context?: OceanPointContext
  ): void;
  openForPort(
    port: OceanPortItem,
    oceanSample: WaveSample | null,
    unit: UnitSystem,
    currentIsoUtc?: string,
    context?: PortDrawerContext
  ): void;
  openForAdmin(
    adminCtx: AdminImpactContext,
    oceanSample: WaveSample | null,
    unit: UnitSystem,
    currentIsoUtc?: string
  ): void;
  close(): void;
  isOpen(): boolean;
  updateUnit(unit: UnitSystem): void;
  destroy(): void;
}

interface HourlySeriesMap {
  time?: string[];
  [key: string]: Array<number | string | null> | undefined;
}

interface PointApiPayload {
  lat?: number;
  lon?: number;
  timezone?: string;
  timezone_abbreviation?: string;
  hourly?: HourlySeriesMap;
}

interface ParsedPointSeries {
  times: string[];
  gfsHs: Array<number | null>;
  ecmwfHs: Array<number | null>;
  bestHs: Array<number | null>;
  bestTp: Array<number | null>;
  bestDir: Array<number | null>;
  swellHs: Array<number | null>;
  swellTp: Array<number | null>;
  swellDir: Array<number | null>;
  windHs: Array<number | null>;
  seaLevel: Array<number | null>;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const PORT_KIND_LABELS: Record<OceanPortItem['kind'], string> = {
  pps: 'PPS · Samudra',
  ppn: 'PPN · Nusantara',
  ppp: 'PPP · Pantai',
  ferry: 'Lintas Ferry',
  niaga: 'Niaga & Logistik',
};

function byId<T extends Element>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function wrapLon180(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function formatCoordsId(lon: number, lat: number): string {
  const normLon = wrapLon180(lon);
  const latHem = lat >= 0 ? 'LU' : 'LS';
  const lonHem = normLon >= 0 ? 'BT' : 'BB';
  const latStr = Math.abs(lat).toFixed(2).replace('.', ',');
  const lonStr = Math.abs(normLon).toFixed(2).replace('.', ',');
  return `${latStr}° ${latHem} · ${lonStr}° ${lonHem}`;
}

function formatGoogleMapsUrl(lon: number, lat: number): string {
  const normLon = wrapLon180(lon);
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(5)},${normLon.toFixed(5)}`;
}

function formatSignedWave(meters: number, unit: UnitSystem): string {
  if (!Number.isFinite(meters)) return `– ${unit}`;
  const sign = meters < 0 ? '-' : '+';
  return `${sign}${formatWaveValue(Math.abs(meters), unit)}`;
}

function toNullableNumbers(raw: unknown): Array<number | null> {
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  });
}

function hasAnyFinite(arr: Array<number | null>): boolean {
  return arr.some((v) => v !== null && Number.isFinite(v));
}

function pickSeries(
  hourly: HourlySeriesMap,
  baseVar: string,
  suffixOrder: string[]
): Array<number | null> {
  for (const suffix of suffixOrder) {
    const key = suffix ? `${baseVar}_${suffix}` : baseVar;
    const candidate = toNullableNumbers(hourly[key]);
    if (candidate.length > 0 && hasAnyFinite(candidate)) {
      return candidate;
    }
  }
  return [];
}

function findClosestTimeIndex(times: string[], targetIso?: string): number {
  if (times.length === 0) return 0;
  const targetMs = targetIso ? new Date(targetIso).getTime() : Date.now();
  if (!Number.isFinite(targetMs)) return 0;

  let bestIdx = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < times.length; i++) {
    const tMs = new Date(times[i]).getTime();
    if (!Number.isFinite(tMs)) continue;
    const diff = Math.abs(tMs - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function pickValueNear(arr: Array<number | null>, idx: number): number | null {
  if (arr.length === 0) return null;
  if (idx >= 0 && idx < arr.length && arr[idx] !== null) return arr[idx];
  for (let d = 1; d < Math.min(arr.length, 24); d++) {
    if (idx + d < arr.length && arr[idx + d] !== null) return arr[idx + d];
    if (idx - d >= 0 && arr[idx - d] !== null) return arr[idx - d];
  }
  return arr.find((v) => v !== null) ?? null;
}

function maxFinite(arr: Array<number | null>): number | null {
  let maxVal = Number.NEGATIVE_INFINITY;
  for (const val of arr) {
    if (val !== null && Number.isFinite(val) && val > maxVal) {
      maxVal = val;
    }
  }
  return Number.isFinite(maxVal) ? maxVal : null;
}

function meanFiniteSlice(arr: Array<number | null>, limit = 168): number | null {
  let sum = 0;
  let count = 0;
  const end = Math.min(arr.length, limit);
  for (let i = 0; i < end; i++) {
    const val = arr[i];
    if (val !== null && Number.isFinite(val)) {
      sum += val;
      count++;
    }
  }
  return count > 0 ? sum / count : null;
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

export function createPointDrawer(
  options: PointDrawerOptions = {}
): PointDrawerController {
  const hoverEl = byId<HTMLElement>(DOM_IDS.hoverReadout);
  const drawerEl = byId<HTMLElement>(DOM_IDS.pointDrawer);
  const closeBtn = byId<HTMLButtonElement>(DOM_IDS.btnDrawerClose);
  const eyebrowEl = byId<HTMLElement>('drawer-eyebrow');
  const titleEl = byId<HTMLElement>('drawer-title');
  const coordsEl = byId<HTMLElement>(DOM_IDS.drawerCoords);
  const gmapsLinkEl = byId<HTMLAnchorElement>('drawer-gmaps-link');
  const bmkgBadgeEl = byId<HTMLElement>(DOM_IDS.drawerBmkgBadge);
  const hsEl = byId<HTMLElement>(DOM_IDS.drawerHs);
  const hmaxEl = byId<HTMLElement>(DOM_IDS.drawerHmax);
  const tpEl = byId<HTMLElement>(DOM_IDS.drawerTp);
  const dirArrowEl = byId<SVGElement>(DOM_IDS.drawerDirArrow);
  const dirTextEl = byId<HTMLElement>(DOM_IDS.drawerDirText);
  const adviceEl = byId<HTMLElement>(DOM_IDS.drawerAdvice);
  const swellSummaryEl = byId<HTMLElement>(DOM_IDS.drawerSwellSummary);
  const robBadgeEl = byId<HTMLElement>(DOM_IDS.drawerRobBadge);
  const seaLevelEl = byId<HTMLElement>(DOM_IDS.drawerSeaLevel);
  const surgeEl = byId<HTMLElement>(DOM_IDS.drawerSurge);
  const svgContainerEl = byId<HTMLElement>(DOM_IDS.drawerMultimodelSvg);
  const spreadEl = byId<HTMLElement>(DOM_IDS.drawerModelSpread);

  const adminSectionEl = byId<HTMLElement>('drawer-admin-section');
  const adminStatusEl = byId<HTMLElement>('drawer-admin-status');
  const adminNameEl = byId<HTMLElement>('drawer-admin-name');
  const adminCorridorEl = byId<HTMLElement>('drawer-admin-corridor');
  const adminPortsEl = byId<HTMLElement>('drawer-admin-ports');

  const portKindEl = byId<HTMLElement>('drawer-port-kind');
  const portMetaEl = byId<HTMLElement>('drawer-port-meta');
  const vesselSmallCard = byId<HTMLElement>('vessel-small-card');
  const vesselSmallBadge = byId<HTMLElement>('vessel-small-badge');
  const vesselMediumCard = byId<HTMLElement>('vessel-medium-card');
  const vesselMediumBadge = byId<HTMLElement>('vessel-medium-badge');
  const vesselFerryCard = byId<HTMLElement>('vessel-ferry-card');
  const vesselFerryBadge = byId<HTMLElement>('vessel-ferry-badge');

  let open = false;
  let drawerMode: 'ocean' | 'port' | 'admin' = 'ocean';
  let activeUnit: UnitSystem = 'm';
  let activeLon = 0;
  let activeLat = 0;
  let activeSample: WaveSample | null = null;
  let activeTargetIso: string | undefined;
  let activeSeries: ParsedPointSeries | null = null;
  let activePort: OceanPortItem | null = null;
  let activePortContext: PortDrawerContext | undefined;
  let activeOceanContext: OceanPointContext | undefined;
  let activeAdminCtx: AdminImpactContext | null = null;
  let fetchAbort: AbortController | null = null;

  const hideHover = (): void => {
    if (hoverEl) {
      hoverEl.hidden = true;
    }
  };

  const renderPortChips = (
    container: HTMLElement | null,
    ports: NearbyPortDistance[],
    onSelect?: (port: OceanPortItem) => void
  ): void => {
    if (!container) return;
    container.replaceChildren();
    if (ports.length === 0) return;

    const fragment = document.createDocumentFragment();
    for (const item of ports) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'drawer-port-chip';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = item.port.name;
      const distSpan = document.createElement('span');
      distSpan.className = 'drawer-port-chip-dist';
      distSpan.textContent = `${Math.round(item.distanceKm)} km`;
      chip.appendChild(nameSpan);
      chip.appendChild(distSpan);
      chip.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onSelect?.(item.port);
      });
      fragment.appendChild(chip);
    }
    container.appendChild(fragment);
  };

  const renderVesselSafety = (): void => {
    const refHs =
      activeSample && activeSample.isOcean
        ? activeSample.hs
        : activeAdminCtx?.corridor?.peakHs ?? activePortContext?.corridor?.peakHs ?? Number.NaN;

    if (!Number.isFinite(refHs)) {
      if (vesselSmallCard) vesselSmallCard.dataset.tone = 'aman';
      if (vesselSmallBadge) vesselSmallBadge.textContent = '–';
      if (vesselMediumCard) vesselMediumCard.dataset.tone = 'aman';
      if (vesselMediumBadge) vesselMediumBadge.textContent = '–';
      if (vesselFerryCard) vesselFerryCard.dataset.tone = 'aman';
      if (vesselFerryBadge) vesselFerryBadge.textContent = '–';
    } else {
      const safety = evaluateVesselSafety(refHs);
      if (vesselSmallCard) vesselSmallCard.dataset.tone = safety.smallBoat.tone;
      if (vesselSmallBadge) vesselSmallBadge.textContent = safety.smallBoat.label;
      if (vesselMediumCard) vesselMediumCard.dataset.tone = safety.mediumVessel.tone;
      if (vesselMediumBadge) vesselMediumBadge.textContent = safety.mediumVessel.label;
      if (vesselFerryCard) vesselFerryCard.dataset.tone = safety.ferryShip.tone;
      if (vesselFerryBadge) vesselFerryBadge.textContent = safety.ferryShip.label;
    }

    if (drawerMode === 'port' && activePort) {
      if (portKindEl) {
        portKindEl.hidden = false;
        portKindEl.textContent = PORT_KIND_LABELS[activePort.kind] ?? activePort.kind.toUpperCase();
      }
      if (portMetaEl) {
        portMetaEl.hidden = false;
        portMetaEl.textContent = activePort.vesselNote;
      }
    } else if (drawerMode === 'ocean' && activeOceanContext?.nearestPort) {
      const np = activeOceanContext.nearestPort;
      if (portKindEl) {
        portKindEl.hidden = false;
        portKindEl.textContent = `${Math.round(np.distanceKm)} km`;
      }
      if (portMetaEl) {
        portMetaEl.hidden = false;
        portMetaEl.textContent = `Pelabuhan terdekat: ${np.port.name} (${np.port.regency})`;
      }
    } else {
      if (portKindEl) portKindEl.hidden = true;
      if (portMetaEl) portMetaEl.hidden = true;
    }
  };

  const renderAdminSection = (): void => {
    if (!adminSectionEl) return;

    if (drawerMode === 'admin' && activeAdminCtx) {
      adminSectionEl.hidden = false;
      const corridor = activeAdminCtx.corridor;
      const refHs = corridor?.peakHs ?? (activeSample?.isOcean ? activeSample.hs : 0);
      const bmkg = classifyWaveBmkg(refHs);

      if (adminStatusEl) {
        adminStatusEl.dataset.bmkg = corridor ? corridor.bmkgKey : bmkg.key;
        adminStatusEl.textContent = corridor
          ? `Koridor · ${bmkg.label}`
          : activeAdminCtx.isCoastal
            ? `Pesisir · ${bmkg.label}`
            : 'Pedalaman';
      }
      if (adminNameEl) {
        adminNameEl.textContent = activeAdminCtx.province
          ? `${activeAdminCtx.name} · ${activeAdminCtx.province}`
          : activeAdminCtx.name;
      }
      if (adminCorridorEl) {
        if (corridor) {
          const rob = classifyRobRisk(corridor.totalCoastalSurgeM);
          const regText =
            activeAdminCtx.affectedRegenciesCount && activeAdminCtx.affectedRegenciesCount > 0
              ? ` · ${activeAdminCtx.affectedRegenciesCount} Kab/Kota terdampak`
              : '';
          adminCorridorEl.textContent =
            `Terdampak koridor ${corridor.name} — puncak 7 hari ${formatWaveValue(corridor.peakHs, activeUnit)} ` +
            `(Hmax ~${formatWaveValue(corridor.hmax, activeUnit)}) · ${rob.label}${regText}.`;
        } else if (activeAdminCtx.isCoastal) {
          adminCorridorEl.textContent =
            'Wilayah pesisir aktif di luar 9 koridor puncak utama; menampilkan pembacaan gelombang lepas pantai terdekat.';
        } else {
          adminCorridorEl.textContent =
            'Wilayah daratan pedalaman; acuan keselamatan melaut merujuk ke pesisir & pelabuhan terdekat.';
        }
      }
      renderPortChips(adminPortsEl, activeAdminCtx.nearbyPorts, activeAdminCtx.onSelectPort);
      return;
    }

    if (drawerMode === 'port' && activePort && (activePortContext?.corridor || (activePortContext?.nearbyPorts?.length ?? 0) > 0)) {
      adminSectionEl.hidden = false;
      const corridor = activePortContext?.corridor;
      const refHs = corridor?.peakHs ?? (activeSample?.isOcean ? activeSample.hs : 0);
      const bmkg = classifyWaveBmkg(refHs);

      if (adminStatusEl) {
        adminStatusEl.dataset.bmkg = corridor ? corridor.bmkgKey : bmkg.key;
        adminStatusEl.textContent = corridor ? `Koridor · ${bmkg.label}` : `Wilayah · ${bmkg.label}`;
      }
      if (adminNameEl) {
        adminNameEl.textContent = `${activePort.regency} · ${activePort.province}`;
      }
      if (adminCorridorEl) {
        if (corridor) {
          const rob = classifyRobRisk(corridor.totalCoastalSurgeM);
          adminCorridorEl.textContent =
            `Berada pada koridor ${corridor.name} — puncak ${formatWaveValue(corridor.peakHs, activeUnit)} · ${rob.label}.`;
        } else {
          adminCorridorEl.textContent = `Pelabuhan wilayah ${activePort.province}; pantauan gelombang pada sel perairan terdekat.`;
        }
      }
      renderPortChips(
        adminPortsEl,
        activePortContext?.nearbyPorts ?? [],
        activePortContext?.onSelectPort
      );
      return;
    }

    if (drawerMode === 'ocean' && activeOceanContext?.corridor) {
      const corridor = activeOceanContext.corridor;
      const bmkg = classifyWaveBmkg(corridor.peakHs);
      const rob = classifyRobRisk(corridor.totalCoastalSurgeM);
      adminSectionEl.hidden = false;
      if (adminStatusEl) {
        adminStatusEl.dataset.bmkg = corridor.bmkgKey;
        adminStatusEl.textContent = `Koridor · ${bmkg.label}`;
      }
      if (adminNameEl) {
        adminNameEl.textContent = corridor.name;
      }
      if (adminCorridorEl) {
        adminCorridorEl.textContent =
          `Puncak koridor 7 hari ${formatWaveValue(corridor.peakHs, activeUnit)} · ${rob.label}.`;
      }
      renderPortChips(
        adminPortsEl,
        activeOceanContext.nearestPort ? [activeOceanContext.nearestPort] : [],
        activeOceanContext.onSelectPort
      );
      return;
    }

    adminSectionEl.hidden = true;
  };

  const renderHeaderInfo = (): void => {
    if (drawerMode === 'port' && activePort) {
      if (eyebrowEl) eyebrowEl.textContent = 'PELABUHAN & JENDELA MELAUT';
      if (titleEl) {
        titleEl.hidden = false;
        titleEl.textContent = activePort.name;
      }
      if (coordsEl) {
        coordsEl.textContent = `${formatCoordsId(activePort.lon, activePort.lat)} · ${activePort.regency}, ${activePort.province}`;
      }
      if (gmapsLinkEl) {
        gmapsLinkEl.href = formatGoogleMapsUrl(activePort.lon, activePort.lat);
      }
      return;
    }

    if (drawerMode === 'admin' && activeAdminCtx) {
      if (eyebrowEl) {
        eyebrowEl.textContent =
          activeAdminCtx.level === 'koridor'
            ? 'KORIDOR PESISIR & DAMPAK'
            : activeAdminCtx.level === 'provinsi'
              ? 'DAMPAK PROVINSI PESISIR'
              : 'DAMPAK KABUPATEN / KOTA';
      }
      if (titleEl) {
        titleEl.hidden = false;
        titleEl.textContent = activeAdminCtx.name;
      }
      if (coordsEl) {
        const prefix = activeAdminCtx.province ? `${activeAdminCtx.province} · ` : '';
        coordsEl.textContent = `${prefix}Laut ${formatCoordsId(activeAdminCtx.coastLon, activeAdminCtx.coastLat)}`;
      }
      if (gmapsLinkEl) {
        gmapsLinkEl.href = formatGoogleMapsUrl(activeAdminCtx.clickLon, activeAdminCtx.clickLat);
      }
      return;
    }

    if (eyebrowEl) eyebrowEl.textContent = 'INSPEKSI TITIK LAUT';
    if (titleEl) {
      titleEl.hidden = true;
      titleEl.textContent = '–';
    }
    if (coordsEl) {
      coordsEl.textContent = formatCoordsId(activeLon, activeLat);
    }
    if (gmapsLinkEl) {
      gmapsLinkEl.href = formatGoogleMapsUrl(activeLon, activeLat);
    }
  };

  const renderLocalMetrics = (): void => {
    renderHeaderInfo();

    const s = activeSample;
    if (!s || !s.isOcean) {
      if (bmkgBadgeEl) {
        bmkgBadgeEl.dataset.bmkg = 'tenang';
        bmkgBadgeEl.textContent = 'Memuat data titik…';
      }
      if (hsEl) hsEl.textContent = '–';
      if (hmaxEl) hmaxEl.textContent = '–';
      if (tpEl) tpEl.textContent = '–';
      if (dirTextEl) dirTextEl.textContent = '–';
      if (adviceEl) {
        adviceEl.textContent = 'Menghubungkan data titik gelombang Open-Meteo Marine…';
      }
      renderVesselSafety();
      return;
    }

    const bmkg = classifyWaveBmkg(s.hs);
    const propDeg = (s.dir + 180) % 360;

    if (bmkgBadgeEl) {
      bmkgBadgeEl.dataset.bmkg = bmkg.key;
      bmkgBadgeEl.textContent = `${bmkg.label} · ${bmkg.rangeLabel}`;
    }
    if (hsEl) {
      hsEl.textContent = formatWaveValue(s.hs, activeUnit);
    }
    if (hmaxEl) {
      hmaxEl.textContent = `~${formatWaveValue(s.hs * 1.86, activeUnit)}`;
    }
    if (tpEl) {
      tpEl.textContent = `${s.tp.toFixed(1).replace('.', ',')} dtk`;
    }
    if (dirArrowEl) {
      dirArrowEl.style.transform = `rotate(${Math.round(propDeg)}deg)`;
      dirArrowEl.setAttribute('aria-label', `Arah rambat ${Math.round(propDeg)} derajat`);
    }
    if (dirTextEl) {
      dirTextEl.textContent = formatWaveCompass(s.dir);
    }
    if (adviceEl) {
      adviceEl.textContent = bmkg.safetyAdvice;
    }

    renderVesselSafety();
  };

  const renderMultiModelChart = (series: ParsedPointSeries, targetIdx: number): void => {
    if (!svgContainerEl) return;
    svgContainerEl.replaceChildren();

    const gfs = series.gfsHs;
    const ecmwf = series.ecmwfHs;
    const totalLen = Math.max(gfs.length, ecmwf.length);
    if (totalLen < 2) {
      const msg = document.createElement('p');
      msg.className = 'drawer-model-spread';
      msg.style.padding = '16px 12px';
      msg.textContent = 'Deret 16 hari GFS-Wave / ECMWF WAM tidak tersedia di titik ini.';
      svgContainerEl.appendChild(msg);
      if (spreadEl) {
        spreadEl.textContent = 'Sebaran antarmodel: tidak tersedia';
      }
      return;
    }

    const factor = activeUnit === 'ft' ? METERS_TO_FEET : 1;
    let maxMeters = 1.0;
    for (let i = 0; i < totalLen; i++) {
      const g = gfs[i];
      const e = ecmwf[i];
      if (g !== null && g > maxMeters) maxMeters = g;
      if (e !== null && e > maxMeters) maxMeters = e;
    }
    const yCeilingMeters = Math.max(1.5, Math.ceil(maxMeters * 1.18 * 2) / 2);

    const W = 340;
    const H = 122;
    const padL = 34;
    const padR = 10;
    const padT = 10;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const toX = (i: number) => padL + (i / Math.max(1, totalLen - 1)) * plotW;
    const toY = (meters: number) =>
      padT + plotH - (Math.max(0, Math.min(yCeilingMeters, meters)) / yCeilingMeters) * plotH;

    const svg = createSvgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      width: '100%',
      height: '122',
      role: 'img',
      'aria-label': 'Perbandingan 16 hari tinggi gelombang NCEP GFS-Wave dan ECMWF WAM',
    });

    const tickRatios = [0, 0.5, 1];
    for (const ratio of tickRatios) {
      const mVal = yCeilingMeters * ratio;
      const y = toY(mVal);
      svg.appendChild(
        createSvgEl('line', {
          x1: padL,
          y1: y.toFixed(1),
          x2: W - padR,
          y2: y.toFixed(1),
          stroke: 'rgba(159, 176, 195, 0.16)',
          'stroke-width': 1,
        })
      );
      const label = createSvgEl('text', {
        x: padL - 5,
        y: (y + 3).toFixed(1),
        'text-anchor': 'end',
        fill: '#9FB0C3',
        'font-family': 'IBM Plex Mono, monospace',
        'font-size': '9',
      });
      const disp = (mVal * factor).toFixed(mVal * factor >= 10 ? 0 : 1).replace('.', ',');
      label.textContent = ratio === 1 ? `${disp}${activeUnit}` : disp;
      svg.appendChild(label);
    }

    const dayTicks = [0, 4, 8, 12, 16];
    const maxHours = Math.max(1, totalLen - 1);
    for (const day of dayTicks) {
      const hrIdx = Math.min(maxHours, day * 24);
      const x = toX(hrIdx);
      svg.appendChild(
        createSvgEl('line', {
          x1: x.toFixed(1),
          y1: padT,
          x2: x.toFixed(1),
          y2: padT + plotH,
          stroke: 'rgba(159, 176, 195, 0.10)',
          'stroke-width': 1,
        })
      );
      const tLabel = createSvgEl('text', {
        x: x.toFixed(1),
        y: H - 5,
        'text-anchor': day === 0 ? 'start' : day === 16 ? 'end' : 'middle',
        fill: '#9FB0C3',
        'font-family': 'IBM Plex Mono, monospace',
        'font-size': '9',
      });
      tLabel.textContent = day === 0 ? 'H0' : `+${day}h`;
      svg.appendChild(tLabel);
    }

    const upperPts: string[] = [];
    const lowerPts: string[] = [];
    let maxSpread = 0;
    let maxSpreadIdx = -1;
    for (let i = 0; i < totalLen; i++) {
      const g = gfs[i] ?? null;
      const e = ecmwf[i] ?? null;
      if (g !== null && e !== null) {
        const diff = Math.abs(g - e);
        if (diff > maxSpread) {
          maxSpread = diff;
          maxSpreadIdx = i;
        }
        const x = toX(i).toFixed(1);
        upperPts.push(`${x},${toY(Math.max(g, e)).toFixed(1)}`);
        lowerPts.unshift(`${x},${toY(Math.min(g, e)).toFixed(1)}`);
      }
    }
    if (upperPts.length > 1) {
      svg.appendChild(
        createSvgEl('polygon', {
          points: [...upperPts, ...lowerPts].join(' '),
          fill: 'rgba(56, 189, 248, 0.13)',
        })
      );
    }

    const buildPathSegments = (arr: Array<number | null>): string => {
      let d = '';
      let penDown = false;
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v === null || !Number.isFinite(v)) {
          penDown = false;
          continue;
        }
        const cmd = penDown ? 'L' : 'M';
        d += `${cmd}${toX(i).toFixed(1)},${toY(v).toFixed(1)}`;
        penDown = true;
      }
      return d;
    };

    const gfsD = buildPathSegments(gfs);
    if (gfsD) {
      svg.appendChild(
        createSvgEl('path', {
          d: gfsD,
          fill: 'none',
          stroke: '#38BDF8',
          'stroke-width': '1.8',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        })
      );
    }

    const ecmwfD = buildPathSegments(ecmwf);
    if (ecmwfD) {
      svg.appendChild(
        createSvgEl('path', {
          d: ecmwfD,
          fill: 'none',
          stroke: '#F5A623',
          'stroke-width': '1.65',
          'stroke-dasharray': '4 3',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        })
      );
    }

    if (targetIdx >= 0 && targetIdx < totalLen) {
      const tx = toX(targetIdx).toFixed(1);
      svg.appendChild(
        createSvgEl('line', {
          x1: tx,
          y1: padT,
          x2: tx,
          y2: padT + plotH,
          stroke: 'rgba(243, 246, 250, 0.55)',
          'stroke-width': 1,
          'stroke-dasharray': '2 2',
        })
      );
    }

    svgContainerEl.appendChild(svg);

    if (spreadEl) {
      if (maxSpreadIdx >= 0) {
        const spreadDay = Math.floor(maxSpreadIdx / 24) + 1;
        spreadEl.textContent = `Sebaran maks antarmodel: ${formatWaveValue(maxSpread, activeUnit)} (Hari ke-${spreadDay})`;
      } else {
        spreadEl.textContent = 'Sebaran antarmodel: hanya satu model aktif di titik ini';
      }
    }
  };

  const renderFetchedSeries = (series: ParsedPointSeries): void => {
    const targetIdx = findClosestTimeIndex(series.times, activeTargetIso);

    if (!activeSample || !activeSample.isOcean) {
      const hsVal = pickValueNear(series.bestHs, targetIdx);
      const tpVal = pickValueNear(series.bestTp, targetIdx);
      const dirVal = pickValueNear(series.bestDir, targetIdx);
      if (hsVal !== null) {
        activeSample = {
          hs: hsVal,
          tp: tpVal ?? 0,
          dir: dirVal ?? 0,
          isOcean: true,
        };
        renderLocalMetrics();
        renderAdminSection();
      }
    }

    const swellH = pickValueNear(series.swellHs, targetIdx);
    const swellT = pickValueNear(series.swellTp, targetIdx);
    const swellD = pickValueNear(series.swellDir, targetIdx);
    const windH = pickValueNear(series.windHs, targetIdx);
    const peak16 = maxFinite(series.bestHs) ?? maxFinite(series.gfsHs) ?? activeSample?.hs ?? null;

    if (swellSummaryEl) {
      const parts: string[] = [];
      if (swellH !== null) {
        const tpTxt = swellT !== null ? `${swellT.toFixed(1).replace('.', ',')} dtk` : '–';
        const dirTxt = swellD !== null ? formatWaveCompass(swellD) : '–';
        parts.push(`Swell primer ${formatWaveValue(swellH, activeUnit)} (${tpTxt} · ${dirTxt})`);
      }
      if (windH !== null) {
        parts.push(`Wind-sea ${formatWaveValue(windH, activeUnit)}`);
      }
      if (peak16 !== null) {
        parts.push(`Puncak 16 hari ${formatWaveValue(peak16, activeUnit)}`);
      }
      swellSummaryEl.textContent =
        parts.length > 0
          ? parts.join(' · ')
          : 'Komponen swell dan wind-sea tidak tersedia pada sel pesisir ini.';
    }

    const peakSeaLevelM = maxFinite(series.seaLevel);
    const meanSeaLevel7dM = meanFiniteSlice(series.seaLevel, 168);
    const refPeakHs =
      maxFinite(series.bestHs) ?? maxFinite(series.gfsHs) ?? activeSample?.hs ?? 0;
    const waveSetup = 0.15 * refPeakHs;
    const seaLevelLabelEl = seaLevelEl?.parentElement?.querySelector('dt');
    if (seaLevelLabelEl) {
      seaLevelLabelEl.textContent = 'Pasut Dinamis';
    }

    if (peakSeaLevelM !== null) {
      const tideAnomalyM =
        meanSeaLevel7dM !== null
          ? Math.max(0, peakSeaLevelM - meanSeaLevel7dM)
          : Math.max(0, peakSeaLevelM);
      const totalSurgeM = tideAnomalyM + waveSetup;
      const rob = classifyRobRisk(totalSurgeM);
      if (robBadgeEl) {
        robBadgeEl.dataset.rob = rob.risk;
        robBadgeEl.textContent = rob.label;
      }
      if (seaLevelEl) {
        const formattedTide = formatSignedWave(tideAnomalyM, activeUnit);
        seaLevelEl.textContent = formattedTide;
        seaLevelEl.setAttribute('aria-label', `Pasut Dinamis (${formattedTide})`);
      }
      if (surgeEl) {
        surgeEl.textContent = formatWaveValue(totalSurgeM, activeUnit);
      }
    } else {
      const rob = classifyRobRisk(0);
      if (robBadgeEl) {
        robBadgeEl.dataset.rob = rob.risk;
        robBadgeEl.textContent = 'Lepas Pantai';
      }
      if (seaLevelEl) {
        seaLevelEl.textContent = '– (lepas pantai)';
        seaLevelEl.removeAttribute('aria-label');
      }
      if (surgeEl) {
        surgeEl.textContent = `Setup ~${formatWaveValue(waveSetup, activeUnit)}`;
      }
    }

    renderMultiModelChart(series, targetIdx);
  };

  const fetchPointDetail = async (lon: number, lat: number): Promise<void> => {
    fetchAbort?.abort();
    const controller = new AbortController();
    fetchAbort = controller;

    const normLon = wrapLon180(lon);
    const latStr = Math.max(-80, Math.min(80, lat)).toFixed(2);
    const lonStr = normLon.toFixed(2);
    const workerUrl = `/api/point?lat=${encodeURIComponent(latStr)}&lon=${encodeURIComponent(lonStr)}`;
    const directUrl =
      `https://marine-api.open-meteo.com/v1/marine?latitude=${encodeURIComponent(latStr)}&longitude=${encodeURIComponent(lonStr)}` +
      '&hourly=wave_height,wave_period,wave_direction,swell_wave_height,swell_wave_period,swell_wave_direction,wind_wave_height,sea_level_height_msl' +
      '&models=best_match,ncep_gfswave025,ecmwf_wam025&forecast_days=16&timezone=auto';

    let payload: PointApiPayload | null = null;
    try {
      const workerResp = await fetch(workerUrl, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      const ct = workerResp.headers.get('content-type') || '';
      if (workerResp.ok && ct.includes('application/json')) {
        payload = (await workerResp.json()) as PointApiPayload;
      }
    } catch {
      if (controller.signal.aborted) return;
    }

    if (!payload) {
      try {
        const directResp = await fetch(directUrl, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (directResp.ok) {
          payload = (await directResp.json()) as PointApiPayload;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
    }

    if (controller.signal.aborted) return;

    const hourly = payload?.hourly;
    if (!hourly || !Array.isArray(hourly.time)) {
      if (swellSummaryEl) {
        swellSummaryEl.textContent =
          'Gagal memuat deret waktu Open-Meteo untuk titik ini; menampilkan pembacaan medan lokal.';
      }
      if (robBadgeEl) {
        robBadgeEl.dataset.rob = 'rendah';
        robBadgeEl.textContent = 'Tidak tersedia';
      }
      if (spreadEl) {
        spreadEl.textContent = 'Sebaran antarmodel: tidak dapat dimuat';
      }
      return;
    }

    const parsed: ParsedPointSeries = {
      times: hourly.time.map((t) => String(t)),
      gfsHs: pickSeries(hourly, 'wave_height', ['ncep_gfswave025', 'gfs_wave', '']),
      ecmwfHs: pickSeries(hourly, 'wave_height', ['ecmwf_wam025', 'ecmwf_wam']),
      bestHs: pickSeries(hourly, 'wave_height', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        'ecmwf_wam025',
        '',
      ]),
      bestTp: pickSeries(hourly, 'wave_period', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        'ecmwf_wam025',
        '',
      ]),
      bestDir: pickSeries(hourly, 'wave_direction', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        'ecmwf_wam025',
        '',
      ]),
      swellHs: pickSeries(hourly, 'swell_wave_height', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        '',
      ]),
      swellTp: pickSeries(hourly, 'swell_wave_period', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        '',
      ]),
      swellDir: pickSeries(hourly, 'swell_wave_direction', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        '',
      ]),
      windHs: pickSeries(hourly, 'wind_wave_height', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        '',
      ]),
      seaLevel: pickSeries(hourly, 'sea_level_height_msl', [
        'marine_best_match',
        'best_match',
        'ncep_gfswave025',
        '',
      ]),
    };

    activeSeries = parsed;
    renderFetchedSeries(parsed);
  };

  const resetAsyncPlaceholders = (): void => {
    if (swellSummaryEl) {
      swellSummaryEl.textContent =
        'Memuat komponen swell, pasut, dan perbandingan multi-model 16 hari…';
    }
    if (robBadgeEl) {
      robBadgeEl.dataset.rob = 'rendah';
      robBadgeEl.textContent = 'Memuat…';
    }
    if (seaLevelEl) seaLevelEl.textContent = '–';
    if (surgeEl) surgeEl.textContent = '–';
    if (svgContainerEl) svgContainerEl.replaceChildren();
    if (spreadEl) spreadEl.textContent = 'Sebaran antarmodel: memuat…';
  };

  const close = (): void => {
    if (!open) return;
    open = false;
    fetchAbort?.abort();
    fetchAbort = null;
    if (drawerEl) {
      drawerEl.hidden = true;
    }
    options.onClose?.();
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && open) {
      close();
    }
  };

  const onCloseClick = (): void => {
    close();
  };

  closeBtn?.addEventListener('click', onCloseClick);
  window.addEventListener('keydown', onKeyDown);

  return {
    updateHover(sample, lngLat, screenPt, unit): void {
      if (!hoverEl) return;
      if (!sample || !sample.isOcean) {
        hoverEl.hidden = true;
        return;
      }

      const bmkg = classifyWaveBmkg(sample.hs);
      hoverEl.textContent =
        `Hs ${formatWaveValue(sample.hs, unit)} · ` +
        `Tp ${sample.tp.toFixed(1).replace('.', ',')} dtk · ` +
        `${formatWaveCompass(sample.dir)} · ${bmkg.label} (${formatCoordsId(lngLat.lng, lngLat.lat)})`;
      hoverEl.hidden = false;

      const rect = hoverEl.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 12);
      const maxY = Math.max(66, window.innerHeight - rect.height - 12);
      const posX = Math.max(8, Math.min(maxX, screenPt.x + 14));
      const posY = Math.max(66, Math.min(maxY, screenPt.y - 38));
      hoverEl.style.left = `${Math.round(posX)}px`;
      hoverEl.style.top = `${Math.round(posY)}px`;
    },

    hideHover,

    openAt(lon, lat, sample, unit, currentIsoUtc, context): void {
      drawerMode = 'ocean';
      activeLon = wrapLon180(lon);
      activeLat = lat;
      activeSample = sample ? { ...sample } : null;
      activeUnit = unit;
      activeTargetIso = currentIsoUtc;
      activeSeries = null;
      activePort = null;
      activePortContext = undefined;
      activeAdminCtx = null;
      activeOceanContext = context;
      open = true;

      if (drawerEl) drawerEl.hidden = false;

      renderLocalMetrics();
      renderAdminSection();
      resetAsyncPlaceholders();
      void fetchPointDetail(lon, lat);
    },

    openForPort(port, oceanSample, unit, currentIsoUtc, context): void {
      drawerMode = 'port';
      activeLon = wrapLon180(port.oceanLon);
      activeLat = port.oceanLat;
      activeSample = oceanSample ? { ...oceanSample } : null;
      activeUnit = unit;
      activeTargetIso = currentIsoUtc;
      activeSeries = null;
      activePort = port;
      activePortContext = context;
      activeAdminCtx = null;
      activeOceanContext = undefined;
      open = true;

      if (drawerEl) drawerEl.hidden = false;

      renderLocalMetrics();
      renderAdminSection();
      resetAsyncPlaceholders();
      void fetchPointDetail(port.oceanLon, port.oceanLat);
    },

    openForAdmin(adminCtx, oceanSample, unit, currentIsoUtc): void {
      drawerMode = 'admin';
      activeLon = wrapLon180(adminCtx.coastLon);
      activeLat = adminCtx.coastLat;
      activeSample = oceanSample ? { ...oceanSample } : null;
      activeUnit = unit;
      activeTargetIso = currentIsoUtc;
      activeSeries = null;
      activePort = null;
      activePortContext = undefined;
      activeOceanContext = undefined;
      activeAdminCtx = adminCtx;
      open = true;

      if (drawerEl) drawerEl.hidden = false;

      renderLocalMetrics();
      renderAdminSection();
      resetAsyncPlaceholders();
      void fetchPointDetail(adminCtx.coastLon, adminCtx.coastLat);
    },

    close,

    isOpen(): boolean {
      return open;
    },

    updateUnit(unit): void {
      activeUnit = unit;
      if (!open) return;
      renderLocalMetrics();
      renderAdminSection();
      if (activeSeries) {
        renderFetchedSeries(activeSeries);
      }
    },

    destroy(): void {
      fetchAbort?.abort();
      closeBtn?.removeEventListener('click', onCloseClick);
      window.removeEventListener('keydown', onKeyDown);
    },
  };
}
