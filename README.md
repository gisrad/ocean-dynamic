<div align="center">

# Ocean Dynamic (`ocean.transbulent.id`)

**Open-Source Global & Indonesian Ocean Observatory — 3D WebGL2 Globe, 7-Day NOAA GFS-Wave Forecast, Coastal Rob Impact Mapping, Fishermen Safety Windows, NASA GIBS Satellite Imagery & 1982–2026 Marine Heatwave Dossier**

[![Live Observatory](https://img.shields.io/badge/Live_Demo-ocean.transbulent.id-00E5C3?style=flat-square)](https://ocean.transbulent.id)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)
[![Astro](https://img.shields.io/badge/Astro-5.16-FF5D01?style=flat-square)](https://astro.build)
[![MapLibre GL](https://img.shields.io/badge/MapLibre_GL-WebGL2-396CB9?style=flat-square)](https://maplibre.org)
[![Cloudflare Workers](https://img.shields.io/badge/Edge-Cloudflare_Workers_+_D1_+_R2-F38020?style=flat-square)](https://workers.cloudflare.com)

[Live Map & 3D Globe](https://ocean.transbulent.id/peta/) · [Marine Heatwave 1982–2026](https://ocean.transbulent.id/analisis/) · [Indonesian Corridor Brief](https://ocean.transbulent.id/koridor/) · [Methodology](https://ocean.transbulent.id/metode/)

</div>

---

## Visual Showcase

<table>
  <tr>
    <td width="50%">
      <img src="docs/media/hero.png" alt="Ocean Dynamic full-bleed abyssal 3D globe hero and 9-corridor Indonesian dispatch" />
      <p align="center"><sub><strong>Abyssal Editorial Lobby (<code>/</code>):</strong> Live rotating 3D Orthographic Globe + Indonesian 9-corridor dispatch &amp; OISST summary</sub></p>
    </td>
    <td width="50%">
      <img src="docs/media/globe-3d.png" alt="Interactive 60 fps Orthographic 3D Globe centered on Indonesia" />
      <p align="center"><sub><strong>3D Orthographic Globe (<code>/peta/?view=globe</code>):</strong> Custom WebGL2 sphere with 1,400 vector-masked wave streamlines</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/media/indonesia-impact.png" alt="Interactive hidden regency impact overlay, coastal corridors, fishing ports and fishermen safety windows" />
      <p align="center"><sub><strong>Civic Regency Impact &amp; Fishermen Safety (<code>/peta/?view=flat</code>):</strong> Click-to-reveal Indonesian Kab/Kota impact polygons, nearest KKP fishing ports, vessel safety classes, and Google Maps handoff</sub></p>
    </td>
    <td width="50%">
      <img src="docs/media/marine-heatwave.png" alt="45-year NOAA OISST v2.1 daily SST anomaly spaghetti chart" />
      <p align="center"><sub><strong>Marine Heatwave Dossier (<code>/analisis/</code>):</strong> 45-year daily NOAA OISST v2.1 curves, Hobday et al. (2016) P90 threshold &amp; 75 km coastal inset</sub></p>
    </td>
  </tr>
</table>

---

## Core Capabilities

- **Dual Projection Wave Spatial Workspace (`/peta/`):**
  - **Orthographic 3D Globe (`globe-engine.ts`)**: Custom 60 fps WebGL2 shader projection with horizon-clipped Natural Earth coastlines, borders, and `1,400` animated wave streamlines.
  - **Vector-Masked Flat Map (`wave-layer.ts` + `particle-flow.ts`)**: Dual-layer global raster (`-180°..+180°`, `540×220`) overlaid cleanly with high-resolution Indonesia & US West Coast grids (`RGBA8` encoded `Hs / Tp / Dir`), plus WebGL `CustomLayerInterface` streamlines rendered **strictly beneath `ocean-land-fill`** so 0 particle pixels leak across islands or continents.
  - **24 Coastline-Exact Wave Corridors (`build_accurate_corridors.py`)**: Extracted directly from Natural Earth `10m` landmasses via `shapely` offshore buffering (`land_hit=False`) across `9` Indonesian corridors, `5` US West Coast corridors, and `10` global watchpoints.
  - **Switchable Colormaps & Story Mode**: StormCat5/BMKG high-contrast broadcast ramp, colorblind-safe Fabio Crameri (`batlow`), `20s` 2-act automated story sequence, `16:9` / `4:5` PNG report cards, and client-side WebM video recording (`card-export.ts`).
- **Civic & Maritime Intelligence for Indonesia:**
  - **Invisible-Until-Clicked Administrative Polygons (`34` Provinces, `519` Kab/Kota)**: Zero visual clutter at rest; clicking any Indonesian landmass or corridor illuminates affected coastal regencies (`terdampak`), shows associated corridor wave peaks & tidal surge (`rob`), lists nearby ports, and links directly to **Google Maps**.
  - **36 Curated Fishing Ports & Ferry Crossings (`id-ports.json`)**: Live 7-day wave safety evaluation across three vessel classes — Small Boats (`< 5 GT`), Medium Fishing Vessels (`5–30 GT`), and Ferry / Cargo ships (`evaluateVesselSafety()`).
  - **Live Multi-Model Point Meteogram (`/api/point`)**: Click any ocean coordinate to compare 16-day `NCEP GFS-Wave` vs `ECMWF WAM` series alongside astronomical tide anomalies and wave setup (`0.15 × Hs`).
  - **NASA EOSDIS GIBS Satellite Layers**: On-demand WMTS overlays for global `GHRSST_L4_MUR_Sea_Surface_Temperature` (`~1 km`) and `VIIRS_NOAA21_Chlorophyll_a` (`~4 km`).
- **45-Year Marine Heatwave Dossier (`/analisis/`):**
  - Daily Sea Surface Temperature anomaly analysis (`1982–2026` vs WMO `1991–2020` baseline) across `7` regions (`Global Ocean 60°S–60°N`, `Selatan Jawa–Bali`, `Barat Sumatra`, `Laut Natuna Utara`, `Raja Ampat–Banda`, `Tropical Indian Ocean IOD`, benchmark `California Coast`) using cosine-latitude weighting and Hobday et al. (2016) P90 seasonal thresholds.
- **Printable A4 Coastal Risk Matrix (`/koridor/`) & Reproducible Methods (`/metode/`):**
  - Swiss `1px`-hairline operational table combining Rayleigh $H_{\max} \approx 1.86\,H_s$, dynamic tide + wave setup (`Total Coastal Surge`), BMKG classifications, and print-ready A4 PDF briefing layout.

---

## Architecture

```mermaid
flowchart LR
  subgraph Pipelines["Python Pipelines (6h / Daily)"]
    W["ocean_ingest_wave.py\n(Open-Meteo / GFS-Wave / CMEMS)"] --> PNG["56 RGBA8 PNG Frames\n+ coastal-peaks.json"]
    S["ocean_ingest_sst.py\n(NOAA OISST v2.1 1982–present)"] --> SST["7 Regional Climatology JSONs\n+ Hobday P90"]
    G["build_world_land_mask.py\nbuild_accurate_corridors.py\nbuild_admin_impact_layer.py"] --> GEO["world-land.geojson\n24 Offshore Corridors\nIDN ADM1/ADM2 GeoJSON"]
  end

  subgraph Edge["Cloudflare Edge (Worker + D1 + R2)"]
    PNG --> R2[(R2 Bucket)]
    SST --> R2
    GEO --> R2
    WKR["worker/src/index.js\n(/data/*, /api/point, /api/health, 6h cron)"] <--> R2
    WKR <--> D1[(D1 SQLite)]
    OM["Open-Meteo Marine API"] --> WKR
  end

  subgraph Web["Astro + WebGL2 Client"]
    WKR --> APP["/, /peta/, /analisis/, /koridor/, /metode/\nGlobe 3D + MapLibre WebGL2 + Canvas SST"]
    NASA["NASA EOSDIS GIBS WMTS\n(MUR SST & VIIRS Chl-a)"] --> APP
  end
```

---

## Project Structure

```text
ocean-dynamic/
├── src/
│   ├── layouts/OceanLayout.astro        # Unified paper/abyssal shell, SEO JSON-LD & Dock
│   ├── pages/                           # 5 routes: /, /peta/, /analisis/, /koridor/, /metode/, /404
│   ├── scripts/
│   │   ├── globe-engine.ts              # Custom 60 fps Orthographic WebGL2 3D Globe
│   │   ├── wave-layer.ts                # Dual global+regional WebGL2 RGBA8 wave shader
│   │   ├── particle-flow.ts             # MapLibre CustomLayer WebGL streamlines under land
│   │   ├── land-mask.ts                 # Multi-grid bitfield land mask from world-land.geojson
│   │   ├── coastal-act2.ts              # Act 2 shoreline highlights, story mode & callouts
│   │   ├── point-drawer.ts              # Multi-model meteogram, vessel windows & admin impact
│   │   ├── sst-chart.ts                 # Hybrid HiDPI Canvas + SVG 1982–2026 SST chart
│   │   └── card-export.ts               # PNG 16:9 / 4:5 poster & WebM video recorder
│   └── styles/ocean-v2.css              # Archival paper + abyssal dark design system
├── public/
│   ├── data/geo/id-ports.json           # 36 Indonesian ports & ferry crossings
│   ├── favicon.svg
│   └── og-ocean.png
├── scripts/                             # Reproducible Python data & geometry pipelines
├── worker/                              # Cloudflare Worker API, D1 schema & Node unit tests
├── docs/                                # PRD, architecture, science, design system & roadmap
├── wrangler.example.toml                # Sanitized Cloudflare Workers configuration template
└── CITATION.cff
```

---

## Quick Start

### 1. Generate Geospatial & Model Data
```bash
python -m venv .venv
source .venv/bin/activate  # On Windows: .venv\Scripts\activate
pip install -r scripts/requirements.txt

# 1) Build combined Natural Earth 50m/10m land mask & borders
python scripts/build_world_land_mask.py

# 2) Extract 24 strictly-offshore coastline corridors
python scripts/build_accurate_corridors.py

# 3) Build hidden Indonesian ADM1 (34 provinces) & ADM2 (519 regencies) impact polygons
python scripts/build_admin_impact_layer.py

# 4) Ingest 7-day wave forecast frames (56 steps × regions) & OISST v2.1 archive
python scripts/ocean_ingest_wave.py --source open-meteo
python scripts/ocean_ingest_sst.py --incremental
```

> **Note:** Heavy raster frames (`*.png`) and large GeoJSON products (`world-land.geojson`, `id-kabkota.geojson`) are generated by the scripts above and gitignored by default to keep this repository lightweight and fast to clone. Also drop `IBM Plex Mono`, `Newsreader`, and `Overused Grotesk` `.woff2` files into `public/fonts/` if hosting fonts locally.

### 2. Run Frontend & Worker Tests Locally
```bash
npm install
npm run test:worker
npm run dev
```
Open `http://127.0.0.1:4326/` to inspect the site locally.

### 3. Deploy to Cloudflare Workers + D1 + R2
Copy `wrangler.example.toml` to `wrangler.toml`, create your own D1 database and R2 bucket, apply `worker/schema.sql`, sync `public/data/*` to R2, and run:
```bash
npm run build
npx wrangler deploy
```

---

## Scientific Sources & Attribution

- **Wave Model:** NOAA WAVEWATCH III / NCEP GFS-Wave & ECMWF WAM via [Open-Meteo Marine Weather API](https://open-meteo.com/en/docs/marine-weather-api) (`CC BY 4.0` non-commercial open API) & AWS Open Data.
- **Sea Surface Temperature:** NOAA Optimum Interpolation SST v2.1 ([NOAA NCEI OISST](https://www.ncei.noaa.gov/products/climate-data-records/sea-surface-temperature-optimum-interpolation)) with Hobday et al. (2016) *Marine Heatwave* methodology.
- **Satellite Imagery:** [NASA EOSDIS GIBS](https://earthdata.nasa.gov/eosdis/science-system-description/eosdis-components/gibs) (`GHRSST_L4_MUR_Sea_Surface_Temperature`, `VIIRS_NOAA21_Chlorophyll_a`).
- **Coastlines & Boundaries:** [Natural Earth](https://www.naturalearthdata.com/) (`Public Domain`) & [geoBoundaries](https://www.geoboundaries.org/) (`CC BY 4.0`).
- **Operational Disclaimer:** Model & satellite visualization for scientific exploration and situational awareness; for official Indonesian maritime & coastal warnings always consult [BMKG Maritim](https://maritim.bmkg.go.id/).

---

## License & Citation

Released under the [MIT License](LICENSE). See [`CITATION.cff`](CITATION.cff) if citing this software in research.
