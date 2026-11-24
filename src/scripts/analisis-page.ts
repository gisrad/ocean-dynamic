/**
 * Client controller for /analisis/ (Marine Heatwave & NOAA OISST v2.1 Dossier):
 *   - Mounts createSstController() with ?region= query parameter support
 *   - Wires region bar, unit toggle (°C / °F), Hobday P90 toggle, and 16:9 / 4:5 PNG card exports
 *   - Hydrates the 7-region comparison matrix table from /data/sst/index.json
 */

import { exportPngCard } from './card-export';
import { DOM_IDS, type SstUnit } from './ocean-shared';
import { createSstController, formatAbsTemp, formatMhwStreakSummary } from './sst-chart';

const ALLOWED_SST_REGIONS = new Set([
  'global-ocean',
  'selatan-jawa-bali',
  'barat-sumatra',
  'laut-natuna',
  'raja-ampat-banda',
  'indian-ocean-iod',
  'california-coast',
]);

interface SstIndexRegion {
  key: string;
  id: string;
  name: string;
  latRangeLabel: string;
  yearStart?: number;
  yearEnd?: number;
  latest: {
    date: string;
    dateLabel: string;
    sstC: number;
    anomalyC: number;
    threshold90C: number;
    isPreliminary: boolean;
    preliminaryDays: number;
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
  runId?: string;
  generatedAt: string;
  source: string;
  baseline: string;
  defaultRegion: string;
  regions: SstIndexRegion[];
}

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function formatSignedDelta(c: number, unit: SstUnit, decimals = 2): string {
  if (!Number.isFinite(c)) return `– °${unit}`;
  const val = unit === 'F' ? c * 1.8 : c;
  const sign = val >= 0 ? '+' : '-';
  return `${sign}${Math.abs(val).toFixed(decimals).replace('.', ',')} °${unit}`;
}

function resolveRegionFromSearch(search: string): string {
  const param = new URLSearchParams(search).get('region')?.trim() ?? '';
  return ALLOWED_SST_REGIONS.has(param) ? param : 'selatan-jawa-bali';
}

function syncRegionUrl(regionKey: string): void {
  const url = new URL(window.location.href);
  if (regionKey === 'selatan-jawa-bali') {
    url.searchParams.delete('region');
  } else {
    url.searchParams.set('region', regionKey);
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

async function initAnalisisPage(): Promise<void> {
  const regionBar = byId<HTMLElement>(DOM_IDS.sstRegionBar);
  const btnUnit = byId<HTMLButtonElement>(DOM_IDS.btnSstUnit);
  const btnP90 = byId<HTMLButtonElement>(DOM_IDS.btnSstP90);
  const btnExport169 = byId<HTMLButtonElement>(DOM_IDS.btnSstExport);
  const btnExport45 = byId<HTMLButtonElement>('btn-sst-export-45');
  const matrixBody = byId<HTMLTableSectionElement>('sst-comparison-body');
  const matrixStamp = byId<HTMLElement>('sst-matrix-stamp');
  const telemetryLeft = byId<HTMLElement>('felt-telemetry-left');

  const sstController = createSstController();
  let indexData: SstIndexFile | null = null;
  let activeRegion = resolveRegionFromSearch(window.location.search);

  const updateTelemetryStrip = (regionKey: string): void => {
    if (!telemetryLeft || !indexData) return;
    const item = indexData.regions.find((r) => r.key === regionKey || r.id === regionKey);
    if (!item) return;
    telemetryLeft.textContent =
      `${item.name.toUpperCase()} · ${item.latRangeLabel} · OISST ${item.latest.dateLabel}`;
  };

  const renderComparisonTable = (): void => {
    if (!matrixBody) return;
    if (!indexData || indexData.regions.length === 0) {
      const row = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'num sst-table-empty';
      td.textContent = 'Indeks 7 wilayah OISST v2.1 tidak dapat dimuat saat ini.';
      row.appendChild(td);
      matrixBody.replaceChildren(row);
      return;
    }

    const unit = sstController.getState().unit;
    const currentKey = sstController.getState().regionKey;

    const rows = indexData.regions.map((item) => {
      const key = item.key || item.id;
      const isSelected = key === currentKey;

      const tr = document.createElement('tr');
      if (isSelected) tr.className = 'is-active-row';
      tr.dataset.regionKey = key;

      // 1. Wilayah & Zona Penyangga
      const tdName = document.createElement('td');
      const nameSpan = document.createElement('span');
      nameSpan.className = 'sst-region-name';
      nameSpan.textContent = item.name;
      const subSpan = document.createElement('span');
      subSpan.className = 'sst-region-sub num';
      subSpan.textContent = item.latRangeLabel;
      tdName.append(nameSpan, subSpan);

      // 2. SST Terbaru
      const tdSst = document.createElement('td');
      tdSst.className = 'num';
      const sstStrong = document.createElement('strong');
      sstStrong.textContent = formatAbsTemp(item.latest.sstC, unit);
      const dateSub = document.createElement('span');
      dateSub.className = 'sst-region-sub';
      dateSub.textContent = item.latest.isPreliminary
        ? `${item.latest.dateLabel} (preliminary)`
        : item.latest.dateLabel;
      tdSst.append(sstStrong, dateSub);

      // 3. Anomali vs 1991-2020
      const tdAnom = document.createElement('td');
      const anomSpan = document.createElement('span');
      anomSpan.className = `sst-anom-val num ${
        item.latest.anomalyC >= 0.4 ? 'is-hot' : item.latest.anomalyC < 0 ? 'is-cool' : ''
      }`;
      anomSpan.textContent = formatSignedDelta(item.latest.anomalyC, unit, 2);
      tdAnom.appendChild(anomSpan);

      // 4. Ambang P90
      const tdP90 = document.createElement('td');
      tdP90.className = 'num';
      tdP90.textContent = formatSignedDelta(item.latest.threshold90C, unit, 2);

      // 5. Status MHW
      const tdMhw = document.createElement('td');
      const mhwPill = document.createElement('span');
      mhwPill.className = 'mhw-pill';
      mhwPill.dataset.mhw = item.mhw.status || 'none';
      const mhwDot = document.createElement('span');
      mhwDot.className = 'indicator-dot';
      mhwDot.setAttribute('aria-hidden', 'true');
      const mhwText = document.createElement('span');
      mhwText.textContent = item.mhw.categoryLabel;
      mhwPill.append(mhwDot, mhwText);
      const mhwSub = document.createElement('span');
      mhwSub.className = 'sst-mhw-sub num';
      const currentYear = item.yearEnd ?? item.currentYearPeak.year;
      mhwSub.textContent = formatMhwStreakSummary(
        item.mhw.activeStreakDays,
        item.mhw.currentYearMhwDays,
        currentYear
      );
      tdMhw.append(mhwPill, mhwSub);

      // 6. Puncak 2026 vs Rekor Lama
      const tdRec = document.createElement('td');
      tdRec.className = 'num';
      const curPeakWrap = document.createElement('div');
      const curPeakStrong = document.createElement('strong');
      curPeakStrong.textContent = `${formatSignedDelta(item.currentYearPeak.anomalyC, unit, 2)} (${item.currentYearPeak.dateLabel})`;
      curPeakWrap.appendChild(curPeakStrong);
      if (item.isNewAllTimeRecord) {
        const badge = document.createElement('span');
        badge.className = 'sst-record-flag';
        badge.textContent = 'REKOR BARU';
        curPeakWrap.appendChild(badge);
      }
      const oldSub = document.createElement('span');
      oldSub.className = 'sst-region-sub';
      oldSub.textContent = `Rekor lama: ${formatSignedDelta(item.oldRecord.anomalyC, unit, 2)} (${item.oldRecord.dateLabel})`;
      tdRec.append(curPeakWrap, oldSub);

      // 7. Action button
      const tdAct = document.createElement('td');
      const actBtn = document.createElement('button');
      actBtn.type = 'button';
      actBtn.className = 'btn-subtle';
      actBtn.textContent = isSelected ? 'Aktif' : 'Tampilkan';
      actBtn.setAttribute('aria-pressed', String(isSelected));
      actBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void selectRegion(key, true);
      });
      tdAct.appendChild(actBtn);

      tr.addEventListener('click', () => {
        void selectRegion(key, true);
      });

      tr.append(tdName, tdSst, tdAnom, tdP90, tdMhw, tdRec, tdAct);
      return tr;
    });

    matrixBody.replaceChildren(...rows);
  };

  const selectRegion = async (regionKey: string, scrollToChart = false): Promise<void> => {
    const safeKey = ALLOWED_SST_REGIONS.has(regionKey) ? regionKey : 'selatan-jawa-bali';
    activeRegion = safeKey;
    syncRegionUrl(safeKey);
    updateTelemetryStrip(safeKey);
    await sstController.setRegion(safeKey).catch(() => undefined);
    renderComparisonTable();
    if (scrollToChart) {
      byId<HTMLElement>(DOM_IDS.sstChartStage)?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  };

  regionBar?.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-sst-region]');
    const key = btn?.dataset.sstRegion;
    if (!key) return;
    void selectRegion(key, false);
  });

  btnUnit?.addEventListener('click', () => {
    const current = sstController.getState().unit;
    const next: SstUnit = current === 'C' ? 'F' : 'C';
    sstController.setUnit(next);
    renderComparisonTable();
  });

  btnP90?.addEventListener('click', () => {
    const current = sstController.getState().showP90;
    sstController.setShowP90(!current);
  });

  const handleExport = async (
    aspect: '16:9' | '4:5',
    triggerBtn: HTMLButtonElement | null
  ): Promise<void> => {
    const state = sstController.getState();
    if (!state.regionData) return;

    const labelSpan = triggerBtn?.querySelector('span');
    const prevLabel = labelSpan?.textContent ?? '';
    if (triggerBtn) triggerBtn.disabled = true;
    if (labelSpan) labelSpan.textContent = 'Menyiapkan…';

    try {
      await exportPngCard({
        aspect,
        pillar: 'sst',
        sstSnapshot: {
          regionData: state.regionData,
          unit: state.unit,
          showP90: state.showP90,
        },
      });
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
      if (labelSpan) labelSpan.textContent = prevLabel;
    }
  };

  btnExport169?.addEventListener('click', () => {
    void handleExport('16:9', btnExport169);
  });

  btnExport45?.addEventListener('click', () => {
    void handleExport('4:5', btnExport45);
  });

  // Intercept Spotlight navigation targeting /analisis/?region=... in-place
  window.addEventListener('ocean:navigate-target', (ev) => {
    const detail = (ev as CustomEvent<{ href?: string }>).detail;
    if (!detail?.href) return;
    try {
      const targetUrl = new URL(detail.href, window.location.origin);
      if (targetUrl.pathname === '/analisis/' || targetUrl.pathname === '/analisis') {
        ev.preventDefault();
        const nextRegion = resolveRegionFromSearch(targetUrl.search);
        void selectRegion(nextRegion, true);
      }
    } catch {
      // Allow default navigation on malformed href
    }
  });

  const indexPromise = fetch('/data/sst/index.json')
    .then((resp) => (resp.ok ? (resp.json() as Promise<SstIndexFile>) : null))
    .catch(() => null);

  await sstController.loadAndMount(activeRegion).catch(() => undefined);

  indexData = await indexPromise;
  if (indexData) {
    if (matrixStamp) {
      matrixStamp.textContent = `OISST v2.1 · ${indexData.regions.length} WILAYAH · BASELINE ${indexData.baseline}`;
    }
    updateTelemetryStrip(activeRegion);
  }
  renderComparisonTable();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void initAnalisisPage(), { once: true });
} else {
  void initAnalisisPage();
}
