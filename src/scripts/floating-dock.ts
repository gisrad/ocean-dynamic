type DockEdge = 'bottom' | 'left' | 'right';

type SpotlightCategory =
  | 'Halaman'
  | 'Koridor RI'
  | 'Pelabuhan'
  | 'Samudra Global'
  | 'Klimatologi SST'
  | 'Kab/Kota';

interface SpotlightItem {
  id: string;
  title: string;
  subtitle: string;
  category: SpotlightCategory;
  href: string;
  shortcut?: string;
  keywords: string;
  rankWeight: number;
}

interface RawPortEntry {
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

interface RawPortsFile {
  ports?: RawPortEntry[];
}

interface RawKabkotaFeature {
  properties?: {
    id?: string;
    name?: string;
    prov?: string;
    isCoastal?: boolean;
    corridorId?: string;
    coastLon?: number;
    coastLat?: number;
  };
}

interface RawKabkotaCollection {
  features?: RawKabkotaFeature[];
}

const DOCK_EDGE_STORAGE_KEY = 'ocean_dock_edge';
const DOCK_EDGES: readonly DockEdge[] = ['bottom', 'left', 'right'];
const SCROLL_REVEAL_Y = 260;
const MAX_SEARCH_RESULTS = 28;

const PAGE_SHORTCUTS: Record<string, string> = {
  '1': '/',
  '2': '/peta/',
  '3': '/analisis/',
  '4': '/koridor/',
  '5': '/metode/',
};

const PORT_KIND_LABELS: Record<RawPortEntry['kind'], string> = {
  pps: 'Pelabuhan Perikanan Samudra',
  ppn: 'Pelabuhan Perikanan Nusantara',
  ppp: 'Pelabuhan Perikanan Pantai',
  ferry: 'Pelabuhan Penyeberangan',
  niaga: 'Pelabuhan Niaga & Logistik',
};

const BASE_SPOTLIGHT_INDEX: readonly SpotlightItem[] = [
  // 5 Main Pages
  {
    id: 'page-home',
    title: 'Beranda — Observatorium Eksekutif & Globe',
    subtitle: 'Ringkasan gelombang puncak Nusantara, status rob, dan anomali suhu laut terkini',
    category: 'Halaman',
    href: '/',
    shortcut: '1',
    keywords: 'beranda home lobby utama ringkasan globe ocean',
    rankWeight: 100,
  },
  {
    id: 'page-peta',
    title: 'Peta & Globe — Prakiraan Gelombang 7 Hari',
    subtitle: 'Simulasi WebGL2 partikel gelombang, proyeksi Globe 3D & Datar 2D, inspeksi titik',
    category: 'Halaman',
    href: '/peta/',
    shortcut: '2',
    keywords: 'peta globe 3d map gelombang wave particle gfs ecmwf ventusky',
    rankWeight: 100,
  },
  {
    id: 'page-analisis',
    title: 'Anomali Suhu Laut — OISST v2.1 (1982–Sekarang)',
    subtitle: 'Jurnal klimatologi harian 1982–2026 & deteksi Marine Heatwave ambang P90 Hobday',
    category: 'Halaman',
    href: '/analisis/',
    shortcut: '3',
    keywords: 'analisis anomali suhu laut sst oisst marine heatwave mhw grafik 1982',
    rankWeight: 100,
  },
  {
    id: 'page-koridor',
    title: 'Koridor RI — Matriks Risiko 9 Perairan & Policy Brief',
    subtitle: 'Tabel komparasi Hs, Hmax, pasang surut, surge rob, dan ringkasan siap cetak A4',
    category: 'Halaman',
    href: '/koridor/',
    shortcut: '4',
    keywords: 'koridor ri indonesia bmkg rob banjir pesisir tabel cetak policy brief',
    rankWeight: 100,
  },
  {
    id: 'page-metode',
    title: 'Metode — Fisika Gelombang, Rob & Sitasi Ilmiah',
    subtitle: 'Dokumentasi Rayleigh Hmax, Hobday P90, formula coastal surge & sumber data terbuka',
    category: 'Halaman',
    href: '/metode/',
    shortcut: '5',
    keywords: 'metode metodologi rumus fisika hobday rayleigh bmkg oisst sitasi',
    rankWeight: 100,
  },

  // 9 Indonesian Coastal Corridors
  {
    id: 'corridor-aceh-nias',
    title: 'Barat Aceh – Nias',
    subtitle: 'Samudra Hindia Barat Aceh, Simeulue, hingga Kepulauan Nias',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=barat-aceh-nias',
    keywords: 'barat aceh nias banda aceh meulaboh simeulue sumatra utara hindia',
    rankWeight: 90,
  },
  {
    id: 'corridor-mentawai-bengkulu',
    title: 'Mentawai – Bengkulu',
    subtitle: 'Pesisir Barat Sumatra, Kepulauan Mentawai, Padang hingga Bengkulu',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=barat-sumatra-mentawai',
    keywords: 'mentawai bengkulu barat sumatra padang siberut enggano pariaman',
    rankWeight: 90,
  },
  {
    id: 'corridor-selat-sunda',
    title: 'Selat Sunda / Pelabuhan Ratu',
    subtitle: 'Selat Sunda, Merak–Bakauheni, Selatan Banten, dan Pelabuhan Ratu',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=selat-sunda-banten',
    keywords: 'selat sunda pelabuhan ratu banten anyer carita merak bakauheni ujung kulon sukabumi',
    rankWeight: 90,
  },
  {
    id: 'corridor-selatan-diy',
    title: 'Selatan DIY / Parangtritis / Cilacap',
    subtitle: 'Pesisir Selatan Jawa Tengah – DIY (Cilacap, Kebumen, Parangtritis, Gunungkidul)',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=selatan-jateng-diy',
    keywords: 'selatan diy parangtritis cilacap yogyakarta jogja kebumen pangandaran gunungkidul jateng',
    rankWeight: 90,
  },
  {
    id: 'corridor-pacitan-banyuwangi',
    title: 'Pacitan – Banyuwangi',
    subtitle: 'Pesisir Selatan Jawa Timur (Pacitan, Malang Selatan, Jember, Banyuwangi)',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=selatan-jatim-pacitan',
    keywords: 'pacitan banyuwangi selatan jatim malang trenggalek blitar jember puger g-land',
    rankWeight: 90,
  },
  {
    id: 'corridor-bali-lombok-ntt',
    title: 'Selat Bali – Lombok – Kuta – NTT',
    subtitle: 'Koridor selatan Bali, Lombok, Sumbawa, Sumba, dan Laut Sawu NTT',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=bali-lombok-ntt',
    keywords: 'selat bali lombok kuta ntt gilimanuk uluwatu nusa penida sumbawa sumba kupang labuan bajo',
    rankWeight: 90,
  },
  {
    id: 'corridor-natuna',
    title: 'Laut Natuna Utara',
    subtitle: 'Perairan Kepri, Anambas, Natuna, hingga selatan Laut Tiongkok Selatan',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=laut-natuna-utara',
    keywords: 'laut natuna utara kepri anambas ranai tarempa bintan',
    rankWeight: 90,
  },
  {
    id: 'corridor-makassar',
    title: 'Selat Makassar',
    subtitle: 'Alur laut Kalimantan Timur – Sulawesi Barat & Selatan (ALKI II)',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=selat-makassar',
    keywords: 'selat makassar sulawesi balikpapan samarinda palu majene parepare alki 2',
    rankWeight: 90,
  },
  {
    id: 'corridor-banda-raja-ampat',
    title: 'Laut Banda – Raja Ampat',
    subtitle: 'Maluku Tengah, Kepulauan Banda, Laut Seram, hingga Raja Ampat Papua Barat',
    category: 'Koridor RI',
    href: '/peta/?view=flat&region=indonesia&focus=laut-banda-raja-ampat',
    keywords: 'laut banda raja ampat maluku ambon tual seram sorong papua barat fakfak',
    rankWeight: 90,
  },

  // Global Oceans
  {
    id: 'global-globe',
    title: 'Lautan Dunia (Globe 3D)',
    subtitle: 'Proyeksi bola bumi 3D dengan medan spektrum gelombang global NOAA GFS-Wave',
    category: 'Samudra Global',
    href: '/peta/?view=globe&region=global',
    keywords: 'lautan dunia globe 3d global samudra hindia pasifik atlantik',
    rankWeight: 80,
  },
  {
    id: 'global-us-west',
    title: 'US West Coast / StormCat5',
    subtitle: 'Swell energi tinggi Pasifik Timur Laut dari California hingga Washington',
    category: 'Samudra Global',
    href: '/peta/?view=flat&region=us-west-coast',
    keywords: 'us west coast stormcat5 california oregon washington pasifik amerika',
    rankWeight: 80,
  },
  {
    id: 'global-north-atlantic',
    title: 'Atlantik Utara',
    subtitle: 'Koridor badai ekstratropis antara Atlantik Utara, Irlandia, dan Skotlandia',
    category: 'Samudra Global',
    href: '/peta/?view=flat&region=global&focus=north-atlantic',
    keywords: 'atlantik utara north atlantic eropa irlandia skotlandia badai',
    rankWeight: 80,
  },
  {
    id: 'global-japan-pacific',
    title: 'Pasifik Jepang',
    subtitle: 'Arus Kuroshio dan pesisir timur kepulauan Jepang di Pasifik Barat Laut',
    category: 'Samudra Global',
    href: '/peta/?view=flat&region=global&focus=japan-pacific',
    keywords: 'pasifik jepang japan pacific kuroshio tokyo honshu',
    rankWeight: 80,
  },

  // 7 SST Climate Regions
  {
    id: 'sst-global-ocean',
    title: 'SST: Lautan Dunia 60°S–60°N',
    subtitle: 'Kurva anomali suhu permukaan laut global harian 1982–2026 vs 1991–2020',
    category: 'Klimatologi SST',
    href: '/analisis/?region=global-ocean',
    keywords: 'sst suhu laut dunia global 60s 60n oisst rekor marine heatwave',
    rankWeight: 75,
  },
  {
    id: 'sst-selatan-jawa-bali',
    title: 'SST: Selatan Jawa–Bali',
    subtitle: 'Zona penyangga 75 km pesisir 7.5°–10.0°S (dinamika upwelling & MHW)',
    category: 'Klimatologi SST',
    href: '/analisis/?region=selatan-jawa-bali',
    keywords: 'sst suhu selatan jawa bali upwelling cilacap yogyakarta kuta',
    rankWeight: 75,
  },
  {
    id: 'sst-barat-sumatra',
    title: 'SST: Barat Sumatra',
    subtitle: 'Zona penyangga 75 km pesisir 5.5°S–4.5°N dari Aceh hingga Bengkulu',
    category: 'Klimatologi SST',
    href: '/analisis/?region=barat-sumatra',
    keywords: 'sst suhu barat sumatra aceh padang mentawai bengkulu',
    rankWeight: 75,
  },
  {
    id: 'sst-laut-natuna',
    title: 'SST: Laut Natuna Utara',
    subtitle: 'Wilayah 0.5°–5.5°N · 105°–110°E pemantauan pemanasan laut tropis',
    category: 'Klimatologi SST',
    href: '/analisis/?region=laut-natuna',
    keywords: 'sst suhu laut natuna utara kepri anambas',
    rankWeight: 75,
  },
  {
    id: 'sst-raja-ampat-banda',
    title: 'SST: Laut Banda – Raja Ampat',
    subtitle: 'Wilayah 0.5°N–6.5°S · 126°–133°E ekosistem terumbu karang Wallacea–Papua',
    category: 'Klimatologi SST',
    href: '/analisis/?region=raja-ampat-banda',
    keywords: 'sst suhu banda raja ampat maluku papua arlindo coral bleaching',
    rankWeight: 75,
  },
  {
    id: 'sst-indian-ocean-iod',
    title: 'SST: Samudra Hindia IOD',
    subtitle: 'Kawasan 10°S–10°N · 50°–110°E pemantau fase Indian Ocean Dipole',
    category: 'Klimatologi SST',
    href: '/analisis/?region=indian-ocean-iod',
    keywords: 'sst suhu samudra hindia iod dipole el nino la nina',
    rankWeight: 75,
  },
  {
    id: 'sst-california-coast',
    title: 'SST: Pesisir California',
    subtitle: 'Benchmark historis The Blob & Marine Heatwave Ekstrem 32.5°–42.0°N',
    category: 'Klimatologi SST',
    href: '/analisis/?region=california-coast',
    keywords: 'sst suhu pesisir california benchmark the blob pasifik timur',
    rankWeight: 75,
  },
];

let portItemsCache: SpotlightItem[] | null = null;
let portItemsPromise: Promise<SpotlightItem[]> | null = null;
let kabkotaItemsCache: SpotlightItem[] | null = null;
let kabkotaItemsPromise: Promise<SpotlightItem[]> | null = null;

function buildPortHref(port: RawPortEntry): string {
  const params = new URLSearchParams({
    view: 'flat',
    region: 'indonesia',
    layers: 'ports',
    port: port.id,
    lat: port.oceanLat.toFixed(3),
    lon: port.oceanLon.toFixed(3),
  });
  if (port.corridorId) {
    params.set('focus', port.corridorId);
  }
  return `/peta/?${params.toString()}`;
}

function buildKabkotaHref(
  id: string,
  corridorId: string,
  coastLon: number,
  coastLat: number
): string {
  const params = new URLSearchParams({
    view: 'flat',
    region: 'indonesia',
    kab: id,
    lat: coastLat.toFixed(3),
    lon: coastLon.toFixed(3),
  });
  if (corridorId) {
    params.set('focus', corridorId);
  }
  return `/peta/?${params.toString()}`;
}

async function loadPortItems(): Promise<SpotlightItem[]> {
  if (portItemsCache) return portItemsCache;
  if (!portItemsPromise) {
    portItemsPromise = fetch('/data/geo/id-ports.json')
      .then(async (resp) => {
        if (!resp.ok) return [];
        const data = (await resp.json()) as RawPortsFile;
        const ports = Array.isArray(data.ports) ? data.ports : [];
        portItemsCache = ports.map((port) => {
          const kindLabel = PORT_KIND_LABELS[port.kind] ?? 'Pelabuhan';
          return {
            id: `port-${port.id}`,
            title: port.name,
            subtitle: `${kindLabel} · ${port.regency}, ${port.province}`,
            category: 'Pelabuhan' as const,
            href: buildPortHref(port),
            keywords: `${port.name} ${port.regency} ${port.province} ${port.kind} ${port.vesselNote} pelabuhan dermaga nelayan`,
            rankWeight: 84,
          };
        });
        return portItemsCache;
      })
      .catch(() => []);
  }
  return portItemsPromise;
}

async function loadKabkotaItems(): Promise<SpotlightItem[]> {
  if (kabkotaItemsCache) return kabkotaItemsCache;
  if (!kabkotaItemsPromise) {
    kabkotaItemsPromise = fetch('/data/geo/id-kabkota.geojson')
      .then(async (resp) => {
        if (!resp.ok) return [];
        const data = (await resp.json()) as RawKabkotaCollection;
        const features = Array.isArray(data.features) ? data.features : [];
        const items: SpotlightItem[] = [];
        for (const feat of features) {
          const p = feat.properties;
          if (!p?.id || !p?.name) continue;
          const lon = Number(p.coastLon);
          const lat = Number(p.coastLat);
          if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
          const prov = p.prov ?? 'Indonesia';
          const coastalTag = p.isCoastal ? 'Pesisir' : 'Wilayah';
          const corridorId = p.corridorId ?? '';
          items.push({
            id: `kab-${p.id}`,
            title: p.name,
            subtitle: `${prov} · ${coastalTag}`,
            category: 'Kab/Kota',
            href: buildKabkotaHref(p.id, corridorId, lon, lat),
            keywords: `${p.name} ${prov} ${coastalTag} ${corridorId} kab kota kabupaten`,
            rankWeight: p.isCoastal ? 68 : 54,
          });
        }
        kabkotaItemsCache = items;
        return items;
      })
      .catch(() => []);
  }
  return kabkotaItemsPromise;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function readStoredEdge(): DockEdge {
  try {
    const raw = window.localStorage.getItem(DOCK_EDGE_STORAGE_KEY);
    if (raw === 'bottom' || raw === 'left' || raw === 'right') {
      return raw;
    }
  } catch {
    // Ignore blocked storage in strict privacy contexts
  }
  return 'bottom';
}

function writeStoredEdge(edge: DockEdge): void {
  try {
    window.localStorage.setItem(DOCK_EDGE_STORAGE_KEY, edge);
  } catch {
    // Ignore blocked storage in strict privacy contexts
  }
}

function filterSpotlightItems(query: string): SpotlightItem[] {
  const cleanQuery = query.trim().toLowerCase();
  const tokens = cleanQuery.split(/\s+/).filter((token) => token.length > 0);
  const ports = portItemsCache ?? [];
  const kabkota = kabkotaItemsCache ?? [];

  if (tokens.length === 0) {
    return [...BASE_SPOTLIGHT_INDEX, ...ports.slice(0, 6)];
  }

  const allItems = [...BASE_SPOTLIGHT_INDEX, ...ports, ...kabkota];
  const scored: Array<{ item: SpotlightItem; score: number }> = [];

  for (const item of allItems) {
    const titleLower = item.title.toLowerCase();
    const haystack = `${titleLower} ${item.subtitle} ${item.category} ${item.keywords}`.toLowerCase();
    if (!tokens.every((tok) => haystack.includes(tok))) continue;

    let score = item.rankWeight;
    if (titleLower.startsWith(cleanQuery)) score += 60;
    else if (titleLower.includes(cleanQuery)) score += 32;
    else if (tokens.every((tok) => titleLower.includes(tok))) score += 16;

    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title, 'id'));
  return scored.slice(0, MAX_SEARCH_RESULTS).map((entry) => entry.item);
}

function navigateToHref(href: string): void {
  const evt = new CustomEvent('ocean:navigate-target', {
    detail: { href },
    cancelable: true,
  });
  window.dispatchEvent(evt);
  if (!evt.defaultPrevented) {
    window.location.assign(href);
  }
}

export function initFloatingDock(): void {
  const dock = document.getElementById('ocean-floating-dock');
  if (!dock || dock.dataset.dockInit === '1') return;
  dock.dataset.dockInit = '1';

  const theme = document.documentElement.dataset.theme === 'spatial' ? 'spatial' : 'paper';
  const edgeBtn = document.getElementById('dock-edge-btn') as HTMLButtonElement | null;
  const triggerBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-spotlight-trigger], #dock-search-btn')
  ).filter((btn, idx, arr) => arr.indexOf(btn) === idx);
  const backdrop = document.getElementById('ocean-spotlight') as HTMLElement | null;
  const closeBtn = document.getElementById('spotlight-close-btn') as HTMLButtonElement | null;
  const input = document.getElementById('spotlight-input') as HTMLInputElement | null;
  const resultsEl = document.getElementById('spotlight-results') as HTMLElement | null;

  let currentEdge: DockEdge = 'bottom';
  let spotlightOpen = false;
  let activeIndex = 0;
  let lastTriggerEl: HTMLButtonElement | null = null;
  let visibleItems: SpotlightItem[] = [...BASE_SPOTLIGHT_INDEX];

  const applyPaperEdge = (edge: DockEdge): void => {
    currentEdge = edge;
    dock.classList.remove('dock-bottom', 'dock-left', 'dock-right', 'dock-top-pill');
    dock.classList.add(`dock-${edge}`);
    if (edgeBtn) {
      edgeBtn.title = `Geser posisi dok (${edge})`;
      edgeBtn.setAttribute('aria-label', `Ubah posisi dok melayang (saat ini: ${edge})`);
    }
  };

  const syncScrollVisibility = (): void => {
    if (theme !== 'paper') return;
    if (window.scrollY <= SCROLL_REVEAL_Y) {
      dock.classList.add('is-scroll-hidden');
    } else {
      dock.classList.remove('is-scroll-hidden');
    }
  };

  if (theme === 'paper') {
    applyPaperEdge(readStoredEdge());
    syncScrollVisibility();
    window.addEventListener('scroll', syncScrollVisibility, { passive: true });

    edgeBtn?.addEventListener('click', () => {
      const nextIdx = (DOCK_EDGES.indexOf(currentEdge) + 1) % DOCK_EDGES.length;
      const nextEdge = DOCK_EDGES[nextIdx];
      applyPaperEdge(nextEdge);
      writeStoredEdge(nextEdge);
    });
  } else {
    dock.classList.remove('dock-bottom', 'dock-left', 'dock-right', 'is-scroll-hidden', 'is-hidden');
    dock.classList.add('dock-top-pill');
  }

  const updateExpandedAttrs = (expanded: boolean): void => {
    const val = String(expanded);
    for (const btn of triggerBtns) {
      btn.setAttribute('aria-expanded', val);
    }
  };

  const updateSelectedVisual = (): void => {
    if (!resultsEl) return;
    const links = resultsEl.querySelectorAll<HTMLAnchorElement>('.spotlight-item');
    links.forEach((link, idx) => {
      const selected = idx === activeIndex;
      link.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) {
        link.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const closeSpotlight = (restoreFocus = true): void => {
    if (!backdrop || !spotlightOpen) return;
    spotlightOpen = false;
    backdrop.hidden = true;
    updateExpandedAttrs(false);
    if (restoreFocus) {
      const focusTarget = lastTriggerEl ?? triggerBtns[0] ?? null;
      focusTarget?.focus();
    }
  };

  const renderSpotlightResults = (query: string): void => {
    if (!resultsEl) return;
    visibleItems = filterSpotlightItems(query);
    activeIndex = 0;
    resultsEl.replaceChildren();

    if (visibleItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'spotlight-empty';
      empty.textContent = 'Tidak ada koridor, pelabuhan, kab/kota, atau halaman yang cocok.';
      resultsEl.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    visibleItems.forEach((item, idx) => {
      const link = document.createElement('a');
      link.className = 'spotlight-item';
      link.href = item.href;
      link.setAttribute('role', 'option');
      link.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');

      const main = document.createElement('span');
      main.className = 'spotlight-item-main';

      const titleEl = document.createElement('span');
      titleEl.className = 'spotlight-item-title';
      titleEl.textContent = item.title;

      const subEl = document.createElement('span');
      subEl.className = 'spotlight-item-sub';
      subEl.textContent = item.subtitle;

      main.appendChild(titleEl);
      main.appendChild(subEl);

      const meta = document.createElement('span');
      meta.className = 'spotlight-item-meta';

      if (item.shortcut) {
        const kbd = document.createElement('kbd');
        kbd.className = 'dock-kbd num';
        kbd.textContent = item.shortcut;
        meta.appendChild(kbd);
      }

      const cat = document.createElement('span');
      cat.className = 'spotlight-cat';
      cat.textContent = item.category;
      meta.appendChild(cat);

      link.appendChild(main);
      link.appendChild(meta);

      link.addEventListener('mouseenter', () => {
        activeIndex = idx;
        updateSelectedVisual();
      });

      link.addEventListener('click', (e) => {
        closeSpotlight(false);
        const evt = new CustomEvent('ocean:navigate-target', {
          detail: { href: item.href },
          cancelable: true,
        });
        window.dispatchEvent(evt);
        if (evt.defaultPrevented) {
          e.preventDefault();
        }
      });

      fragment.appendChild(link);
    });

    resultsEl.appendChild(fragment);
  };

  const ensureDynamicIndexes = (): void => {
    if (!portItemsCache) {
      void loadPortItems().then((items) => {
        if (items.length > 0 && spotlightOpen && input) {
          renderSpotlightResults(input.value);
        }
      });
    }
    if (!kabkotaItemsCache) {
      void loadKabkotaItems().then((items) => {
        if (items.length > 0 && spotlightOpen && input && input.value.trim().length > 0) {
          renderSpotlightResults(input.value);
        }
      });
    }
  };

  const openSpotlight = (triggerEl?: HTMLButtonElement | null): void => {
    if (!backdrop || !input) return;
    lastTriggerEl = triggerEl ?? lastTriggerEl;
    spotlightOpen = true;
    backdrop.hidden = false;
    updateExpandedAttrs(true);
    input.value = '';
    renderSpotlightResults('');
    ensureDynamicIndexes();
    window.requestAnimationFrame(() => {
      input.focus();
    });
  };

  for (const btn of triggerBtns) {
    btn.addEventListener('click', () => {
      if (spotlightOpen) {
        closeSpotlight();
      } else {
        openSpotlight(btn);
      }
    });
  }

  closeBtn?.addEventListener('click', () => {
    closeSpotlight();
  });

  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      closeSpotlight();
    }
  });

  input?.addEventListener('input', () => {
    renderSpotlightResults(input.value);
    if (input.value.trim().length > 0) {
      ensureDynamicIndexes();
    }
  });

  input?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (visibleItems.length > 0) {
        activeIndex = (activeIndex + 1) % visibleItems.length;
        updateSelectedVisual();
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (visibleItems.length > 0) {
        activeIndex = (activeIndex - 1 + visibleItems.length) % visibleItems.length;
        updateSelectedVisual();
      }
      return;
    }

    if (e.key === 'Enter') {
      const hit = visibleItems[activeIndex];
      if (hit) {
        e.preventDefault();
        closeSpotlight(false);
        navigateToHref(hit.href);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      closeSpotlight();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && spotlightOpen) {
      e.preventDefault();
      closeSpotlight();
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }

    if (isEditableElement(e.target)) {
      return;
    }

    if (e.key === '/') {
      e.preventDefault();
      if (spotlightOpen) {
        closeSpotlight();
      } else {
        openSpotlight(
          document.getElementById('topbar-search-btn') as HTMLButtonElement | null
        );
      }
      return;
    }

    if (!spotlightOpen && e.key in PAGE_SHORTCUTS) {
      e.preventDefault();
      navigateToHref(PAGE_SHORTCUTS[e.key]);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => initFloatingDock(), { once: true });
} else {
  initFloatingDock();
}
