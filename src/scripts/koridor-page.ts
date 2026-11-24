/**
 * Client controller for /koridor/ (Coastal Policy & Government Briefing):
 *   - Switches between 9 Indonesian Corridors, 10 Global Watchpoints, and US West Coast
 *   - Hydrates 4 executive KPI cells + Swiss comparison table from coastal-peaks.json
 *   - Wires unit toggle (m / ft) and "Cetak Briefing PDF" (window.print())
 */

import {
  classifyRobRisk,
  classifyWaveBmkg,
  formatBroadcastClock,
  formatWaveCompass,
  formatWaveRange,
  formatWaveValue,
  type CoastalPeakCorridor,
  type CoastalPeaksFile,
  type UnitSystem,
  type WaveManifest,
} from './ocean-shared';

type KoridorRegion = 'indonesia' | 'global' | 'us-west-coast';

interface CorridorExtras {
  peakDirDeg?: number;
  meanSeaLevel7dM?: number;
}

const REGION_TZ_LABELS: Record<KoridorRegion, string> = {
  indonesia: 'ZONA WAKTU: WIB (ASIA/JAKARTA)',
  global: 'ZONA WAKTU: UTC (GLOBAL)',
  'us-west-coast': 'ZONA WAKTU: ET (AMERICA/NEW_YORK)',
};

const REGION_NAMES: Record<KoridorRegion, string> = {
  indonesia: '9 KORIDOR INDONESIA',
  global: '10 TITIK PANTAU DUNIA',
  'us-west-coast': 'PANTAI BARAT AS',
};

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function formatIdDecimal(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '–';
  return value.toFixed(decimals).replace('.', ',');
}

function resolveRegionFromSearch(search: string): KoridorRegion {
  const raw = new URLSearchParams(search).get('region')?.trim() ?? '';
  if (raw === 'global' || raw === 'us-west-coast' || raw === 'indonesia') {
    return raw;
  }
  return 'indonesia';
}

function syncRegionUrl(region: KoridorRegion): void {
  const url = new URL(window.location.href);
  if (region === 'indonesia') {
    url.searchParams.delete('region');
  } else {
    url.searchParams.set('region', region);
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

function formatCoords(lonLat: [number, number]): string {
  const [lon, lat] = lonLat;
  const latStr = `${Math.abs(lat).toFixed(2).replace('.', ',')}° ${lat >= 0 ? 'LU' : 'LS'}`;
  const lonStr = `${Math.abs(lon).toFixed(2).replace('.', ',')}° ${lon >= 0 ? 'BT' : 'BB'}`;
  return `${latStr} · ${lonStr}`;
}

function setKpi(cardId: string, valText: string, noteText: string): void {
  const card = byId<HTMLElement>(cardId);
  if (!card) return;
  const v = card.querySelector<HTMLElement>('.koridor-kpi-v');
  const n = card.querySelector<HTMLElement>('.koridor-kpi-note');
  if (v) v.textContent = valText;
  if (n) n.textContent = noteText;
}

function buildRow(
  corridor: CoastalPeakCorridor & CorridorExtras,
  region: KoridorRegion,
  unit: UnitSystem
): HTMLTableRowElement {
  const bmkg = classifyWaveBmkg(corridor.peakHs);
  const rob = classifyRobRisk(corridor.totalCoastalSurgeM);
  const hmax = Number.isFinite(corridor.hmax) && corridor.hmax > 0 ? corridor.hmax : bmkg.hmaxMeters;
  const peakClock = formatBroadcastClock(corridor.peakTimeIso, region);
  const tideAnom = corridor.tideAnomalyM ?? Math.max(0, corridor.totalCoastalSurgeM - corridor.waveSetupM);

  const tr = document.createElement('tr');

  // 1. Koridor
  const tdName = document.createElement('td');
  const nameMain = document.createElement('span');
  nameMain.className = 'koridor-name-main';
  nameMain.textContent = corridor.name;
  const nameSub = document.createElement('span');
  nameSub.className = 'koridor-name-sub num';
  nameSub.textContent = `${corridor.shortName} · ${formatCoords(corridor.samplePoint)}`;
  tdName.append(nameMain, nameSub);

  // 2. Hs Puncak + proportional inline wave bar (0..6 m scale)
  const tdHs = document.createElement('td');
  tdHs.className = 'num';
  const hsMain = document.createElement('span');
  hsMain.className = 'koridor-val-strong';
  hsMain.textContent = formatWaveValue(corridor.peakHs, unit);
  tdHs.appendChild(hsMain);

  const waveBarTrack = document.createElement('div');
  waveBarTrack.className = 'koridor-hs-track';
  waveBarTrack.setAttribute('aria-hidden', 'true');
  const waveBarFill = document.createElement('span');
  waveBarFill.className = 'koridor-hs-fill';
  const barPct = Math.max(4, Math.min(100, (Math.max(0, corridor.peakHs) / 6) * 100));
  waveBarFill.style.width = `${barPct.toFixed(1)}%`;
  waveBarFill.style.background = bmkg.color;
  waveBarTrack.appendChild(waveBarFill);
  tdHs.appendChild(waveBarTrack);

  if (Math.abs(corridor.rangeMaxHs - corridor.rangeMinHs) >= 0.15) {
    const hsRange = document.createElement('span');
    hsRange.className = 'koridor-val-sub';
    hsRange.textContent = formatWaveRange(corridor.rangeMinHs, corridor.rangeMaxHs, unit);
    tdHs.appendChild(hsRange);
  }

  // 3. Hmax (1,86x)
  const tdHmax = document.createElement('td');
  tdHmax.className = 'num';
  const hmaxMain = document.createElement('span');
  hmaxMain.className = 'koridor-val-strong';
  hmaxMain.textContent = `~${formatWaveValue(hmax, unit)}`;
  const hmaxSub = document.createElement('span');
  hmaxSub.className = 'koridor-val-sub';
  hmaxSub.textContent = '1,86× Rayleigh';
  tdHmax.append(hmaxMain, hmaxSub);

  // 4. Periode Tp
  const tdTp = document.createElement('td');
  tdTp.className = 'num';
  const tpMain = document.createElement('span');
  tpMain.className = 'koridor-val-strong';
  tpMain.textContent = `${formatIdDecimal(corridor.peakTp, 1)} dtk`;
  tdTp.appendChild(tpMain);
  if (typeof corridor.peakDirDeg === 'number' && Number.isFinite(corridor.peakDirDeg)) {
    const dirSub = document.createElement('span');
    dirSub.className = 'koridor-val-sub';
    dirSub.textContent = `Dari ${formatWaveCompass(corridor.peakDirDeg)}`;
    tdTp.appendChild(dirSub);
  }

  // 5. Waktu Puncak
  const tdTime = document.createElement('td');
  tdTime.className = 'num';
  const daySpan = document.createElement('span');
  daySpan.className = 'koridor-val-strong';
  daySpan.textContent = peakClock.dayDate;
  const hourSpan = document.createElement('span');
  hourSpan.className = 'koridor-val-sub';
  hourSpan.textContent = peakClock.timeStr;
  tdTime.append(daySpan, hourSpan);

  // 6. Kategori BMKG Maritim (quiet tinted hairline indicator; ::before dot rendered by CSS)
  const tdBmkg = document.createElement('td');
  const bmkgPill = document.createElement('span');
  bmkgPill.className = 'status-pill';
  bmkgPill.dataset.bmkg = corridor.bmkgKey;
  bmkgPill.textContent = bmkg.label;
  const bmkgRange = document.createElement('span');
  bmkgRange.className = 'koridor-val-sub num';
  bmkgRange.textContent = bmkg.rangeLabel;
  tdBmkg.append(bmkgPill, bmkgRange);

  // 7. Anomali Pasut + Wave Setup (Total Surge & Status Rob)
  const tdSurge = document.createElement('td');
  const surgeWrap = document.createElement('div');
  surgeWrap.className = 'koridor-surge-stack';

  const surgeTotal = document.createElement('span');
  surgeTotal.className = 'koridor-val-strong num';
  surgeTotal.textContent = `Surge ${formatIdDecimal(corridor.totalCoastalSurgeM, 2)} m`;

  const surgeParts = document.createElement('span');
  surgeParts.className = 'koridor-val-sub num';
  surgeParts.textContent =
    `Pasut +${formatIdDecimal(tideAnom, 2)}m · Setup ${formatIdDecimal(corridor.waveSetupM, 2)}m`;

  const robPill = document.createElement('span');
  robPill.className = 'status-pill rob-pill';
  robPill.dataset.rob = corridor.robRisk;
  robPill.textContent = corridor.robRisk === 'siaga' ? 'Siaga Rob' : rob.label;

  surgeWrap.append(surgeTotal, surgeParts, robPill);
  tdSurge.appendChild(surgeWrap);

  // 8. Saran Keselamatan Pelayaran
  const tdAdvice = document.createElement('td');
  tdAdvice.className = 'koridor-advice-cell';
  const adviceSpan = document.createElement('span');
  adviceSpan.textContent = bmkg.safetyAdvice;
  tdAdvice.appendChild(adviceSpan);
  if (corridor.robRisk !== 'rendah') {
    const robNote = document.createElement('span');
    robNote.className = 'koridor-rob-note';
    robNote.textContent =
      corridor.robRisk === 'siaga'
        ? 'Waspadai limpasan rob ke permukiman dan tambak pantai.'
        : 'Pantau genangan pasang tinggi pada dermaga rendah.';
    tdAdvice.appendChild(robNote);
  }

  // 9. Buka di Peta
  const tdMap = document.createElement('td');
  tdMap.className = 'no-print';
  const mapLink = document.createElement('a');
  mapLink.className = 'koridor-map-link';
  mapLink.href = `/peta/?view=flat&region=${encodeURIComponent(region)}&focus=${encodeURIComponent(corridor.id)}`;
  mapLink.textContent = 'Buka Peta →';
  tdMap.appendChild(mapLink);

  tr.append(tdName, tdHs, tdHmax, tdTp, tdTime, tdBmkg, tdSurge, tdAdvice, tdMap);
  return tr;
}

async function initKoridorPage(): Promise<void> {
  const tabsWrap = byId<HTMLElement>('koridor-tabs');
  const btnUnit = byId<HTMLButtonElement>('btn-koridor-unit');
  const btnPrint = byId<HTMLButtonElement>('btn-print-briefing');
  const tbody = byId<HTMLTableSectionElement>('koridor-table-body');
  const runBadge = byId<HTMLElement>('koridor-run-badge');
  const tzNote = byId<HTMLElement>('koridor-tz-note');
  const telemetryLeft = byId<HTMLElement>('felt-telemetry-left');

  let activeRegion: KoridorRegion = resolveRegionFromSearch(window.location.search);
  let unit: UnitSystem = 'm';
  let manifest: (WaveManifest & { attribution?: string }) | null = null;
  const cache = new Map<KoridorRegion, CoastalPeaksFile>();

  const updateTabStates = (): void => {
    const btns = tabsWrap?.querySelectorAll<HTMLButtonElement>('[data-koridor-region]');
    btns?.forEach((btn) => {
      const selected = btn.dataset.koridorRegion === activeRegion;
      btn.setAttribute('aria-selected', String(selected));
    });
    if (tzNote) {
      tzNote.textContent = REGION_TZ_LABELS[activeRegion];
    }
  };

  const renderData = (peaks: CoastalPeaksFile): void => {
    const corridors = peaks.corridors ?? [];
    if (corridors.length === 0) {
      setKpi('koridor-kpi-wave', '–', 'Belum ada data koridor untuk wilayah ini.');
      setKpi('koridor-kpi-rob', '–', '–');
      setKpi('koridor-kpi-dist', '–', '–');
      return;
    }

    let topWave = corridors[0];
    let topRob = corridors[0];
    let siagaCount = 0;
    let waspadaCount = 0;
    let rendahCount = 0;

    for (const c of corridors) {
      if (c.peakHs > topWave.peakHs) topWave = c;
      if (c.totalCoastalSurgeM > topRob.totalCoastalSurgeM) topRob = c;
      if (c.robRisk === 'siaga') siagaCount += 1;
      else if (c.robRisk === 'waspada') waspadaCount += 1;
      else rendahCount += 1;
    }

    const waveBmkg = classifyWaveBmkg(topWave.peakHs);
    const topHmax = topWave.hmax || waveBmkg.hmaxMeters;
    setKpi(
      'koridor-kpi-wave',
      formatWaveValue(topWave.peakHs, unit),
      `${topWave.name} · Hmax ~${formatWaveValue(topHmax, unit)} (${waveBmkg.label})`
    );

    const robClass = classifyRobRisk(topRob.totalCoastalSurgeM);
    setKpi(
      'koridor-kpi-rob',
      `${formatIdDecimal(topRob.totalCoastalSurgeM, 2)} m`,
      `${topRob.name} · ${robClass.label}`
    );

    setKpi(
      'koridor-kpi-dist',
      `${siagaCount} Siaga · ${waspadaCount} Waspada`,
      `${rendahCount} koridor Rob Rendah (total ${corridors.length} koridor)`
    );

    const genIso = (peaks as CoastalPeaksFile & { generatedAt?: string }).generatedAt || manifest?.generatedAt;
    if (genIso) {
      const clock = formatBroadcastClock(genIso, activeRegion);
      setKpi(
        'koridor-kpi-run',
        manifest?.runId ?? 'RUN TERKINI',
        `Diperbarui ${clock.dayDate}, ${clock.timeStr} · ${manifest?.attribution ?? 'NOAA GFS-Wave / Open-Meteo'}`
      );
      if (runBadge) {
        runBadge.textContent = `${REGION_NAMES[activeRegion]} · ${clock.dayDate} ${clock.timeStr}`;
      }
    }

    if (telemetryLeft) {
      telemetryLeft.textContent =
        `BRIEFING ${REGION_NAMES[activeRegion]} · ${corridors.length} KORIDOR · PUNCAK ${formatWaveValue(topWave.peakHs, unit)}`;
    }

    if (tbody) {
      tbody.replaceChildren(...corridors.map((c) => buildRow(c, activeRegion, unit)));
    }
  };

  const loadRegion = async (region: KoridorRegion): Promise<void> => {
    activeRegion = region;
    updateTabStates();
    syncRegionUrl(region);

    const cached = cache.get(region);
    if (cached) {
      renderData(cached);
      return;
    }

    if (tbody) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 9;
      td.className = 'num koridor-loading-cell';
      td.textContent = `Memuat data ${REGION_NAMES[region]}…`;
      tr.appendChild(td);
      tbody.replaceChildren(tr);
    }

    try {
      const resp = await fetch(`/data/waves/${encodeURIComponent(region)}/coastal-peaks.json`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const parsed = (await resp.json()) as CoastalPeaksFile;
      cache.set(region, parsed);
      if (activeRegion === region) {
        renderData(parsed);
      }
    } catch {
      if (tbody && activeRegion === region) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 9;
        td.className = 'num koridor-loading-cell';
        td.textContent = `Gagal memuat matriks koridor untuk wilayah ${region}.`;
        tr.appendChild(td);
        tbody.replaceChildren(tr);
      }
    }
  };

  tabsWrap?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-koridor-region]');
    const next = btn?.dataset.koridorRegion;
    if (next === 'indonesia' || next === 'global' || next === 'us-west-coast') {
      void loadRegion(next);
    }
  });

  btnUnit?.addEventListener('click', () => {
    unit = unit === 'm' ? 'ft' : 'm';
    btnUnit.setAttribute('aria-pressed', String(unit === 'ft'));
    btnUnit.textContent = unit === 'm' ? 'Satuan: m / ft' : 'Satuan: ft / m';
    const current = cache.get(activeRegion);
    if (current) renderData(current);
  });

  btnPrint?.addEventListener('click', () => {
    window.print();
  });

  manifest = await fetch('/data/waves/manifest.json')
    .then((r) => (r.ok ? (r.json() as Promise<WaveManifest & { attribution?: string }>) : null))
    .catch(() => null);

  await loadRegion(activeRegion);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void initKoridorPage(), { once: true });
} else {
  void initKoridorPage();
}
