/**
 * Client hydrator for / (Full-Bleed Abyssal Lobby + Archival Paper Dispatch):
 *   - Interactive OrthographicGlobe preview inside #lobby-globe-stage with focus tabs
 *   - Live 3-metric hairline telemetry strip (#kpi-id-wave, #kpi-id-rob, #kpi-global-sst)
 *   - Quiet floating callouts (#lobby-callout-wave, #lobby-callout-sst)
 *   - 9-corridor Indonesian dispatch list with proportional BMKG wave bars (#lobby-corridor-strip)
 *   - 3-column NOAA OISST v2.1 Marine Heatwave editorial spread (#lobby-mhw-spread)
 */

import { mountMiniGlobePreview, type OrthographicGlobe } from './globe-engine';
import {
  classifyRobRisk,
  classifyWaveBmkg,
  formatBroadcastClock,
  formatWaveValue,
  type CoastalPeakCorridor,
  type CoastalPeaksFile,
  type WaveManifest,
} from './ocean-shared';

type GlobeFocusKey = 'indonesia' | 'global' | 'us-west-coast';

interface SstIndexRegion {
  key: string;
  id: string;
  name: string;
  latRangeLabel: string;
  latest: {
    date: string;
    dateLabel: string;
    sstC: number;
    anomalyC: number;
    threshold90C: number;
    isPreliminary: boolean;
  };
  mhw: {
    status: string;
    categoryLabel: string;
    activeStreakDays: number;
    currentYearMhwDays: number;
  };
  oldRecord: {
    year: number;
    dateLabel: string;
    anomalyC: number;
  };
  currentYearPeak: {
    year: number;
    dateLabel: string;
    anomalyC: number;
  };
  isNewAllTimeRecord: boolean;
}

interface SstIndexFile {
  generatedAt: string;
  source: string;
  baseline: string;
  regions: SstIndexRegion[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const FOCUS_PRESETS: Record<
  GlobeFocusKey,
  {
    center: [number, number];
    zoom: number;
    waveLabel: string;
    sstRegionKey: string;
    sstLabel: string;
    linkHref: string;
  }
> = {
  indonesia: {
    center: [110.0, -3.0],
    zoom: 1.45,
    waveLabel: 'Puncak RI · 7 Hari',
    sstRegionKey: 'global-ocean',
    sstLabel: 'OISST · Global 60°S–60°N',
    linkHref: '/peta/?view=globe&region=indonesia',
  },
  global: {
    center: [135.0, 4.0],
    zoom: 1.36,
    waveLabel: 'Puncak Dunia · 7 Hari',
    sstRegionKey: 'global-ocean',
    sstLabel: 'OISST · Global 60°S–60°N',
    linkHref: '/peta/?view=globe&region=global',
  },
  'us-west-coast': {
    center: [-125.5, 40.5],
    zoom: 1.48,
    waveLabel: 'Pantai Barat AS · 7 Hari',
    sstRegionKey: 'california-coast',
    sstLabel: 'OISST · Pesisir California',
    linkHref: '/peta/?view=globe&region=us-west-coast',
  },
};

const MHW_SPREAD_KEYS = ['global-ocean', 'laut-natuna', 'california-coast'] as const;

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function formatIdDecimal(value: number, decimals = 1): string {
  if (!Number.isFinite(value)) return '–';
  return value.toFixed(decimals).replace('.', ',');
}

function formatSignedAnomalyC(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '– °C';
  const sign = value >= 0 ? '+' : '-';
  return `${sign}${Math.abs(value).toFixed(decimals).replace('.', ',')} °C`;
}

function formatCoordsCompact(lonLat: [number, number]): string {
  const [lon, lat] = lonLat;
  const latStr = `${Math.abs(lat).toFixed(2).replace('.', ',')}° ${lat >= 0 ? 'LU' : 'LS'}`;
  const lonStr = `${Math.abs(lon).toFixed(2).replace('.', ',')}° ${lon >= 0 ? 'BT' : 'BB'}`;
  return `${latStr} · ${lonStr}`;
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  }
}

function updateKpiMetric(cardId: string, valueText: string, metaText: string): void {
  const card = byId<HTMLElement>(cardId);
  if (!card) return;
  const valEl = card.querySelector<HTMLElement>('.kpi-value');
  const metaEl = card.querySelector<HTMLElement>('.kpi-meta');
  if (valEl) valEl.textContent = valueText;
  if (metaEl) metaEl.textContent = metaText;
}

function findTopWaveCorridor(corridors: CoastalPeakCorridor[]): CoastalPeakCorridor | null {
  if (corridors.length === 0) return null;
  let best = corridors[0];
  for (const item of corridors) {
    if (
      item.peakHs > best.peakHs ||
      (item.peakHs === best.peakHs && item.rangeMinHs > best.rangeMinHs)
    ) {
      best = item;
    }
  }
  return best;
}

function findTopRobCorridor(corridors: CoastalPeakCorridor[]): CoastalPeakCorridor | null {
  if (corridors.length === 0) return null;
  let best = corridors[0];
  for (const item of corridors) {
    if (item.totalCoastalSurgeM > best.totalCoastalSurgeM) {
      best = item;
    }
  }
  return best;
}

function buildCorridorDispatchRow(corridor: CoastalPeakCorridor): HTMLAnchorElement {
  const bmkg = classifyWaveBmkg(corridor.peakHs);
  const rob = classifyRobRisk(corridor.totalCoastalSurgeM);
  const hmax = corridor.hmax || bmkg.hmaxMeters;
  const peakClock = formatBroadcastClock(corridor.peakTimeIso, 'indonesia');
  const barPct = Math.max(8, Math.min(100, (corridor.peakHs / 6.0) * 100));

  const row = document.createElement('a');
  row.href = `/peta/?view=flat&region=indonesia&focus=${encodeURIComponent(corridor.id)}`;
  row.className = 'corridor-dispatch-row';

  // 1. Koridor + Koordinat
  const nameCol = document.createElement('div');
  nameCol.className = 'dispatch-name-col';

  const nameEl = document.createElement('span');
  nameEl.className = 'dispatch-name';
  nameEl.textContent = corridor.name;

  const subEl = document.createElement('span');
  subEl.className = 'dispatch-sub num';
  subEl.textContent = `${corridor.shortName} · ${formatCoordsCompact(corridor.samplePoint)}`;

  nameCol.append(nameEl, subEl);

  // 2. Proportional BMKG Wave Bar
  const waveCol = document.createElement('div');
  waveCol.className = 'dispatch-wave-col';

  const nums = document.createElement('div');
  nums.className = 'dispatch-wave-nums num';

  const hsSpan = document.createElement('span');
  hsSpan.className = 'dispatch-hs';
  hsSpan.textContent = `Hs ${formatWaveValue(corridor.peakHs, 'm')} · ${bmkg.label}`;

  const hmaxSpan = document.createElement('span');
  hmaxSpan.className = 'dispatch-hmax';
  hmaxSpan.textContent = `Hmax ~${formatWaveValue(hmax, 'm')}`;

  nums.append(hsSpan, hmaxSpan);

  const track = document.createElement('div');
  track.className = 'dispatch-wave-track';
  track.setAttribute('aria-hidden', 'true');

  const fill = document.createElement('div');
  fill.className = 'dispatch-wave-fill';
  fill.style.width = `${barPct.toFixed(1)}%`;
  fill.style.background = bmkg.color;

  track.appendChild(fill);
  waveCol.append(nums, track);

  // 3. Peak Time
  const timeCol = document.createElement('div');
  timeCol.className = 'dispatch-time-col num';

  const daySpan = document.createElement('span');
  daySpan.className = 'dispatch-time-main';
  daySpan.textContent = peakClock.dayDate;

  const hourSpan = document.createElement('span');
  hourSpan.className = 'dispatch-time-sub';
  hourSpan.textContent = peakClock.timeStr;

  timeCol.append(daySpan, hourSpan);

  // 4. Rob Dot Status + Surge
  const robCol = document.createElement('div');
  robCol.className = 'dispatch-rob-col';

  const robDot = document.createElement('span');
  robDot.className = 'rob-dot-inline';
  robDot.dataset.rob = corridor.robRisk;
  robDot.textContent = rob.label;

  const surgeSub = document.createElement('span');
  surgeSub.className = 'dispatch-surge-sub num';
  surgeSub.textContent = `Surge ${formatIdDecimal(corridor.totalCoastalSurgeM, 2)} m`;

  robCol.append(robDot, surgeSub);

  // 5. Action link cue
  const actionCol = document.createElement('div');
  actionCol.className = 'dispatch-action-col';
  actionCol.textContent = 'Buka Peta →';

  row.append(nameCol, waveCol, timeCol, robCol, actionCol);
  return row;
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

function buildMhwSpreadColumn(region: SstIndexRegion): HTMLAnchorElement {
  const col = document.createElement('a');
  col.href = `/analisis/?region=${encodeURIComponent(region.key || region.id)}`;
  col.className = 'mhw-col';

  const head = document.createElement('div');
  head.className = 'mhw-col-head';

  const title = document.createElement('h3');
  title.className = 'mhw-col-title';
  title.textContent = region.name;

  const geo = document.createElement('span');
  geo.className = 'mhw-col-geo num';
  geo.textContent = `${region.latRangeLabel} · ${region.latest.dateLabel}`;

  head.append(title, geo);

  const figures = document.createElement('div');
  figures.className = 'mhw-col-figures';

  const anom = document.createElement('strong');
  anom.className = 'mhw-col-anom num';
  anom.textContent = formatSignedAnomalyC(region.latest.anomalyC, 2);

  const sstAbs = document.createElement('span');
  sstAbs.className = 'mhw-col-sst num';
  sstAbs.textContent = `SST ${formatIdDecimal(region.latest.sstC, 2)} °C`;

  figures.append(anom, sstAbs);

  // Proportional SVG anomaly bar on unified 0 .. 6.0 °C reference scale
  const svgWrap = document.createElement('div');
  svgWrap.className = 'mhw-svg-wrap';

  const W = 240;
  const H = 36;
  const scaleMaxC = 6.0;
  const toX = (c: number): number =>
    Math.max(0, Math.min(W, (Math.max(0, c) / scaleMaxC) * W));

  const latestX = toX(region.latest.anomalyC);
  const p90X = toX(region.latest.threshold90C);
  const recordX = toX(region.oldRecord.anomalyC);

  const barColor =
    region.mhw.status === 'severe' || region.mhw.status === 'extreme'
      ? '#B92B27'
      : region.mhw.status === 'strong'
        ? '#C2410C'
        : region.mhw.status === 'moderate'
          ? '#D97706'
          : '#0F766E';

  const svg = createSvgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: W,
    height: H,
    role: 'img',
    'aria-label': `Anomali ${region.name}: ${formatSignedAnomalyC(region.latest.anomalyC, 2)}, ambang P90 ${formatSignedAnomalyC(region.latest.threshold90C, 2)}, rekor lama ${formatSignedAnomalyC(region.oldRecord.anomalyC, 2)}`,
  });

  // Track
  svg.appendChild(
    createSvgEl('rect', {
      x: 0,
      y: 12,
      width: W,
      height: 6,
      rx: 3,
      fill: 'rgba(17, 22, 27, 0.09)',
    })
  );

  // Active anomaly bar
  svg.appendChild(
    createSvgEl('rect', {
      x: 0,
      y: 12,
      width: Math.max(4, latestX).toFixed(1),
      height: 6,
      rx: 3,
      fill: barColor,
    })
  );

  // Hobday P90 threshold tick
  svg.appendChild(
    createSvgEl('line', {
      x1: p90X.toFixed(1),
      y1: 8,
      x2: p90X.toFixed(1),
      y2: 22,
      stroke: '#11161B',
      'stroke-width': 1.4,
    })
  );

  // Historical record tick
  svg.appendChild(
    createSvgEl('line', {
      x1: recordX.toFixed(1),
      y1: 9,
      x2: recordX.toFixed(1),
      y2: 21,
      stroke: '#5F6975',
      'stroke-width': 1.2,
      'stroke-dasharray': '2 1.5',
    })
  );

  const p90Text = createSvgEl('text', {
    x: 0,
    y: 33,
    fill: '#5F6975',
    'font-family': 'IBM Plex Mono, monospace',
    'font-size': '9.5',
  });
  p90Text.textContent = `P90 ${formatSignedAnomalyC(region.latest.threshold90C, 2)}`;
  svg.appendChild(p90Text);

  const recText = createSvgEl('text', {
    x: W,
    y: 33,
    'text-anchor': 'end',
    fill: '#5F6975',
    'font-family': 'IBM Plex Mono, monospace',
    'font-size': '9.5',
  });
  recText.textContent = `Rekor ${region.oldRecord.year}: ${formatSignedAnomalyC(region.oldRecord.anomalyC, 2)}`;
  svg.appendChild(recText);

  svgWrap.appendChild(svg);

  // Footer
  const foot = document.createElement('div');
  foot.className = 'mhw-col-foot';

  const statusDot = document.createElement('span');
  statusDot.className = 'mhw-status-dot';
  statusDot.dataset.mhw = region.mhw.status || 'none';
  statusDot.textContent =
    region.mhw.activeStreakDays > 0
      ? `${region.mhw.categoryLabel} · ${region.mhw.activeStreakDays} hari`
      : region.mhw.categoryLabel;

  const cta = document.createElement('span');
  cta.className = 'mhw-col-link';
  cta.textContent = 'Kurva 1982–2026 →';

  foot.append(statusDot, cta);

  col.append(head, figures, svgWrap, foot);
  return col;
}

function startMiniGlobeFrameLoop(globe: OrthographicGlobe, frameCount: number): void {
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion || frameCount <= 1) return;

  let frame = 0;
  let lastTs = performance.now();
  const maxIdx = frameCount - 1;

  const tick = (now: number): void => {
    const dtSec = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
    lastTs = now;
    if (!document.hidden) {
      frame += dtSec * 2.2;
      if (frame > maxIdx) frame -= maxIdx;
      globe.setFrame(frame);
    }
    window.requestAnimationFrame(tick);
  };

  window.requestAnimationFrame(tick);
}

async function initHomeLobby(): Promise<void> {
  const globeStage = byId<HTMLElement>('lobby-globe-stage');
  const focusTabsWrap = byId<HTMLElement>('lobby-focus-tabs');
  const globeLinkEl = byId<HTMLAnchorElement>('lobby-globe-link');
  const waveCalloutLabel = byId<HTMLElement>('lobby-callout-wave-label');
  const waveCalloutVal = byId<HTMLElement>('lobby-callout-wave-val');
  const waveCalloutSub = byId<HTMLElement>('lobby-callout-wave-sub');
  const waveCalloutPill = byId<HTMLElement>('lobby-callout-wave-pill');
  const sstCalloutLabel = byId<HTMLElement>('lobby-callout-sst-label');
  const sstCalloutVal = byId<HTMLElement>('lobby-callout-sst-val');
  const sstCalloutMeta = byId<HTMLElement>('lobby-callout-sst-meta');
  const corridorStrip = byId<HTMLElement>('lobby-corridor-strip');
  const mhwSpread = byId<HTMLElement>('lobby-mhw-spread');
  const runStampEl = byId<HTMLElement>('lobby-run-stamp');

  const globePromise: Promise<OrthographicGlobe | null> = globeStage
    ? mountMiniGlobePreview(globeStage).catch(() => null)
    : Promise.resolve(null);

  const [manifest, indoPeaks, globalPeaks, usPeaks, sstIndex] = await Promise.all([
    fetchJson<WaveManifest>('/data/waves/manifest.json'),
    fetchJson<CoastalPeaksFile>('/data/waves/indonesia/coastal-peaks.json'),
    fetchJson<CoastalPeaksFile>('/data/waves/global/coastal-peaks.json'),
    fetchJson<CoastalPeaksFile>('/data/waves/us-west-coast/coastal-peaks.json'),
    fetchJson<SstIndexFile>('/data/sst/index.json'),
  ]);

  const globe = await globePromise;
  if (globe) {
    const count =
      manifest?.regions.indonesia?.frameCount ?? manifest?.regions.global?.frameCount ?? 56;
    startMiniGlobeFrameLoop(globe, count);
  }

  if (manifest) {
    const stamp = formatBroadcastClock(manifest.generatedAt, 'indonesia');
    if (runStampEl) {
      runStampEl.textContent = `RUN ${manifest.runId} · ${stamp.dayDate}, ${stamp.timeStr}`;
    }
  } else if (runStampEl) {
    runStampEl.textContent = 'Data Model Terbuka';
  }

  // Hydrate 3-metric inline strip in abyss hero
  if (indoPeaks && indoPeaks.corridors.length > 0) {
    const topWave = findTopWaveCorridor(indoPeaks.corridors);
    if (topWave) {
      const bmkg = classifyWaveBmkg(topWave.peakHs);
      const hmax = topWave.hmax || bmkg.hmaxMeters;
      updateKpiMetric(
        'kpi-id-wave',
        formatWaveValue(topWave.peakHs, 'm'),
        `${topWave.shortName || topWave.name} · Hmax ~${formatWaveValue(hmax, 'm')} (${bmkg.label})`
      );
    }

    const topRob = findTopRobCorridor(indoPeaks.corridors);
    if (topRob) {
      const rob = classifyRobRisk(topRob.totalCoastalSurgeM);
      updateKpiMetric(
        'kpi-id-rob',
        `${formatIdDecimal(topRob.totalCoastalSurgeM, 2)} m`,
        `${topRob.shortName || topRob.name} · ${rob.label}`
      );
    }

    // Hydrate 9-corridor dispatch list
    if (corridorStrip) {
      const head = document.createElement('div');
      head.className = 'corridor-dispatch-head';
      head.setAttribute('aria-hidden', 'true');
      ['Koridor Nusantara', 'Tinggi Gelombang (Hs / Hmax)', 'Waktu Puncak', 'Status Rob & Surge', ''].forEach(
        (txt) => {
          const span = document.createElement('span');
          span.textContent = txt;
          head.appendChild(span);
        }
      );

      corridorStrip.replaceChildren(head, ...indoPeaks.corridors.map(buildCorridorDispatchRow));
    }
  } else {
    updateKpiMetric('kpi-id-wave', '–', 'Data gelombang RI tidak tersedia');
    updateKpiMetric('kpi-id-rob', '–', 'Data pasang surut tidak tersedia');
    if (corridorStrip) {
      const fallback = document.createElement('div');
      fallback.className = 'lobby-corridor-loading';
      fallback.textContent = 'Data 9 koridor pesisir Indonesia tidak dapat dimuat saat ini.';
      corridorStrip.replaceChildren(fallback);
    }
  }

  if (sstIndex && sstIndex.regions.length > 0) {
    const globalSst =
      sstIndex.regions.find((r) => r.key === 'global-ocean' || r.id === 'global-ocean') ??
      sstIndex.regions[0];

    const anomText = formatSignedAnomalyC(globalSst.latest.anomalyC, 2);
    const streakNote =
      globalSst.mhw.activeStreakDays > 0
        ? ` · ${globalSst.mhw.activeStreakDays} hr`
        : '';

    updateKpiMetric(
      'kpi-global-sst',
      anomText,
      `${globalSst.mhw.categoryLabel}${streakNote}`
    );

    // Hydrate 3-column Marine Heatwave spread
    if (mhwSpread) {
      const selectedRegions = MHW_SPREAD_KEYS.map((k) =>
        sstIndex.regions.find((r) => r.key === k || r.id === k)
      ).filter((item): item is SstIndexRegion => Boolean(item));

      if (selectedRegions.length > 0) {
        mhwSpread.replaceChildren(...selectedRegions.map(buildMhwSpreadColumn));
      }
    }
  } else {
    updateKpiMetric('kpi-global-sst', '–', 'Indeks OISST v2.1 tidak tersedia');
    if (mhwSpread) {
      const fallback = document.createElement('div');
      fallback.className = 'lobby-corridor-loading';
      fallback.style.gridColumn = '1 / -1';
      fallback.textContent = 'Data ringkasan Marine Heatwave NOAA OISST v2.1 sedang tidak tersedia.';
      mhwSpread.replaceChildren(fallback);
    }
  }

  // Interactive Preview Globe Quick-Focus Tabs + Floating Callouts
  const updatePreviewFocus = (focusKey: GlobeFocusKey, flyGlobe: boolean): void => {
    const preset = FOCUS_PRESETS[focusKey];
    const buttons = focusTabsWrap?.querySelectorAll<HTMLButtonElement>('[data-globe-focus]');
    buttons?.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.globeFocus === focusKey));
    });

    if (globeLinkEl) {
      globeLinkEl.href = preset.linkHref;
    }

    if (flyGlobe && globe) {
      if (focusKey === 'global') {
        globe.setOverlayRegion(null);
      } else if (focusKey === 'us-west-coast') {
        globe.setOverlayRegion(manifest?.regions['us-west-coast'] ?? null);
      } else {
        globe.setOverlayRegion(manifest?.regions.indonesia ?? null);
      }
      globe.flyTo({ center: preset.center, zoom: preset.zoom, duration: 750 });
    }

    // Wave Callout
    const sourcePeaks =
      focusKey === 'us-west-coast'
        ? usPeaks ?? globalPeaks
        : focusKey === 'global'
          ? globalPeaks
          : indoPeaks;

    if (waveCalloutLabel) waveCalloutLabel.textContent = preset.waveLabel;

    if (sourcePeaks && sourcePeaks.corridors.length > 0) {
      const topWave = findTopWaveCorridor(sourcePeaks.corridors);
      if (topWave) {
        const bmkg = classifyWaveBmkg(topWave.peakHs);
        const hmax = topWave.hmax || bmkg.hmaxMeters;
        if (waveCalloutVal) waveCalloutVal.textContent = topWave.name;
        if (waveCalloutSub) {
          waveCalloutSub.textContent = `Hs ${formatWaveValue(topWave.peakHs, 'm')} · Hmax ~${formatWaveValue(hmax, 'm')}`;
        }
        if (waveCalloutPill) {
          waveCalloutPill.dataset.bmkg = topWave.bmkgKey;
          waveCalloutPill.textContent = bmkg.label;
        }
      }
    }

    // SST Callout
    if (sstCalloutLabel) sstCalloutLabel.textContent = preset.sstLabel;
    if (sstIndex && sstIndex.regions.length > 0) {
      const sstRegion =
        sstIndex.regions.find(
          (r) => r.key === preset.sstRegionKey || r.id === preset.sstRegionKey
        ) ?? sstIndex.regions[0];
      if (sstCalloutVal) {
        sstCalloutVal.textContent = formatSignedAnomalyC(sstRegion.latest.anomalyC, 2);
      }
      if (sstCalloutMeta) {
        const streak =
          sstRegion.mhw.activeStreakDays > 0
            ? ` · ${sstRegion.mhw.activeStreakDays} hari beruntun`
            : '';
        sstCalloutMeta.textContent = `${sstRegion.mhw.categoryLabel}${streak}`;
      }
    }
  };

  updatePreviewFocus('indonesia', false);

  focusTabsWrap?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-globe-focus]');
    const focusKey = btn?.dataset.globeFocus;
    if (focusKey === 'indonesia' || focusKey === 'global' || focusKey === 'us-west-coast') {
      updatePreviewFocus(focusKey, true);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void initHomeLobby(), { once: true });
} else {
  void initHomeLobby();
}
