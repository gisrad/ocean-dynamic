# Roadmap & Daftar Progres â€” `ocean.transbulent.id`

**Target Total Menuju V1 Produksi:** ~5 Minggu Kerja Efektif (Fase F0â€“F5), dilanjutkan Fase F6â€“F7.  
**Status Saat Ini:** `F0â€“F7 Selesai, Terpasang & Terverifikasi di Produksi Cloudflare` (2026-11-25) â€” `https://ocean.transbulent.id/` dan `https://transbulent.id/` aktif di Cloudflare Workers.

---

## Ringkasan Fase

| Fase | Nama & Fokus | Target Waktu | Status |
| --- | --- | --- | --- |
| **F0** | Cetak Biru Arsitektur, Produk, Sains & Desain | Selesai (2026-11-24) | `[x]` Selesai |
| **F1** | Fondasi Monorepo (`apps/ocean`, `workers/ocean-api`) & Pipeline GFS-Wave | Minggu 1 | `[x]` Selesai |
| **F2** | Mesin Animasi WebGL2 60 FPS + Babak 2 (*Sorot Pesisir*) + Laci Titik | Minggu 2 | `[x]` Selesai |
| **F3** | Pilar 2: Pipeline NOAA OISST v2.1 & Grafik *Marine Heatwave* Editorial | Minggu 3 | `[x]` Selesai |
| **F4** | UX Masyarakat ("3-Detik Paham"), *Mode Cerita 20 Detik* & Ekspor Kartu PNG | Minggu 4 | `[x]` Selesai |
| **F5** | Produksi Cloudflare (`ocean.transbulent.id`), Keamanan & Integrasi `transbulent.id` | Minggu 5 | `[x]` Selesai |
| **F6** | Upgrade V2: CMEMS `1/12Â°`, Partikel Arah GPU, Rob/*King Tide*, Multi-Model, Ekspor Video WebM | Selesai (V2) | `[x]` Selesai |
| **F7** | Cakupan 1 Dunia + Khusus Indonesia & Rancang Ulang 5 Halaman *Unslop* (*Felt Ã— Ventusky Ã— Nullschool Ã— Agri-Dock*) | Selesai (2026-11-25) | `[x]` Selesai |

---

## Rincian Tugas & *Definition of Done* (DoD)

### Fase 1 â€” Fondasi Monorepo & Pipeline Data Gelombang (Minggu 1)
- [x] Buat `apps/ocean` (Astro 5.16.5, TypeScript strict, MapLibre GL 5.6.0, port lokal `4326`, skrip `dev:ocean` di root `package.json`).
- [x] Siapkan font *self-hosted* (`Newsreader`, `Schibsted Grotesk`, `IBM Plex Mono`) di `apps/ocean/public/fonts/`.
- [x] Buat `workers/ocean-api` + `schema.sql` (D1) + bucket R2 `transbulent-ocean-data` + rute proksi `/data/*` dan `/api/health` (terintegrasi pola `sentinel-ingest.js`).
- [x] Tulis skrip Python pipeline (`scripts/ocean_ingest_wave.py`) + workflow GitHub Actions cron 6-jam: ambil Open-Meteo Marine / GFS-Wave / CMEMS untuk bounding box Indonesia + preset US West Coast â†’ hasilkan 56 tekstur PNG `RGBA8` per wilayah + `manifest.json` + `coastal-peaks.json`.
- [x] Jalankan `ocean_ingest_wave.py` secara langsung untuk membundel data prakiraan nyata ke `apps/ocean/public/data/waves/` (menggantikan kebutuhan generator sampel tiruan `bake-replay.mjs`).
- **DoD F1:** `npm run build --workspace apps/ocean` lulus; pipeline menghasilkan 56 frame PNG valid (`16â€“33 KB`/frame) per wilayah + `coastal-peaks.json` dengan ekstrapolasi pantai bersih.

### Fase 2 â€” Mesin Animasi WebGL2 60 FPS & Babak 2 (*Sorot Pesisir*) (Minggu 2)
- [x] Implementasikan `wave-layer.ts`: `MapLibre CustomLayer` WebGL2 dengan reproyeksi Mercatorâ†’Lintang di fragment shader, interpolasi dual-tekstur (`u_texA`, `u_texB`, `u_mix`), LUT warna siaran StormCat5 + toggle LUT *Fabio Crameri*, disisipkan di bawah layer batas daratan vektor MapLibre.
- [x] Implementasikan pemutar waktu (*play/pause*, *scrubber* mulus, pilihan kecepatan `0.5Ã— / 1Ã— / 2Ã—`, jam tayang `tabular-nums` WIB/ET, *progressive frame preloader*).
- [x] Implementasikan **Babak 2 (`coastal-act2.ts`)**: transisi opasitas raster gelombang `0.92 â†’ 0.22`, penyalaan pita koridor pantai bercahaya berurutan, dan kartu panggilan puncak gelombang per segmen (*Indonesia 9 koridor* + *US West Coast 5 koridor*).
- [x] Implementasikan klik/tap titik laut (`point-drawer.ts`): baca nilai instan $H_s, T_p, \theta_p$ lokal + laci meteogram 16 hari dari `/api/point` (dengan fallback langsung Open-Meteo).

### Fase 3 â€” Pilar 2: *Marine Heatwave* & Anomali Suhu Laut OISST v2.1 (Minggu 3)
- [x] Tulis skrip Python historis & harian (`scripts/ocean_ingest_sst.py`) untuk mengolah NOAA OISST v2.1 (`1982â€“sekarang` vs *baseline* `1991â€“2020`) pada masker penyangga 75 km pesisir berbobot $\cos(\phi)$ untuk 4 koridor Indonesia + California `32.5Â°â€“42Â°N` benchmark.
- [x] Hitung ambang persentil ke-90 Hobday dkk. (2016) dan anotasi pemecahan rekor otomatis.
- [x] Bangun komponen grafik spaghetti editorial (`sst-chart.ts`) berlatar `#F7F5EE`: Canvas DPR tinggi untuk garis historis + SVG interaktif untuk tahun sorotan, sumbu ganda `Â°C / Â°F`, garis crosshair *hover*, label rekor otomatis, tag `preliminary` 14 hari terakhir, dan **peta sisipan (*inset map*) zona 75 km** tepat di dalam kanvas grafik.

### Fase 4 â€” UX Masyarakat, *Mode Cerita 20 Detik* & Mesin Berbagi (Minggu 4)
- [x] Tambahkan penerjemah kategori BMKG Maritim + pengingat $H_{\max} \approx 1{,}86\,H_s$ dalam bahasa Indonesia yang jernih pada kartu status dan laci titik.
- [x] Bangun **Mode Cerita 20 Detik** (orkestrasi otomatis Babak 1 12 detik â†’ jeda 0,5 detik â†’ Babak 2 7,5 detik).
- [x] Bangun **Mesin Ekspor Kartu PNG (`card-export.ts`)** untuk peta gelombang maupun grafik *Marine Heatwave* dalam format `16:9` dan `4:5` lengkap dengan judul, timestamp, skala, dan atribusi.
- [x] Audit responsif mobile (*bottom sheet*, minimal 80% kanvas peta di HP), kontras WCAG AA, dan `prefers-reduced-motion` pada CSS; diverifikasi langsung terhadap situs produksi via Playwright Chromium headless (WebGL SwiftShader) di viewport desktop (`1440Ã—900`) dan mobile (`390Ã—844`) tanpa galat konsol maupun *overflow* horizontal.

### Fase 5 â€” Produksi Cloudflare & Integrasi `transbulent.id` (Minggu 5)
- [x] Konfigurasi DNS, D1, R2 & rute Worker `ocean-transbulent` (`ocean.transbulent.id/*` + `custom_domain = true` di atas wildcard `*.transbulent.id/*`), verifikasi CSP ketat, `SOCIAL_CORNER_HTML`, dan HTTPS 308 redirect guard.
- [x] Terapkan pengawasan `sentinel-ingest.js` (`/api/health`, `/api/status`) dan verifikasi seluruh endpoint produksi HTTPS mengembalikan `200 OK`.
- [x] Tambahkan kartu sorotan menuju `https://ocean.transbulent.id/` (bersama `fire.transbulent.id` & `quake.transbulent.id`) pada `apps/transbulent/src/pages/index.astro`, lolos `node scripts/verify-build.mjs`.

### Fase 6 â€” Peningkatan V2 (Sudah Diimplementasikan di V1 Peluncuran)
- [x] Dukungan sumber **Copernicus CMEMS `1/12Â°` (~9 km)** (`--source cmems` pada `scripts/ocean_ingest_wave.py` + workflow GitHub Actions saat `CMEMS_USERNAME`/`CMEMS_PASSWORD` tersedia).
- [x] Sistem partikel vektor arah gelombang/swell (`apps/ocean/src/scripts/particle-flow.ts` â€” *streamlines* 60 fps).
- [x] Lapisan pasang surut & potensi banjir rob (`peakSeaLevelM`, `waveSetupM`, `totalCoastalSurgeM`, `robRisk` pada koridor & laci titik).
- [x] Perbandingan multi-model 16 hari (**NCEP GFS-Wave** vs **ECMWF WAM**) di `point-drawer.ts` + perekam video klip `.webm` 20 detik sisi klien (`recordStoryVideo` di `card-export.ts`).

### Fase 7 â€” Cakupan 1 Dunia + Khusus Indonesia & Rancang Ulang *Unslop* 5 Halaman (Selesai 2026-11-25)
- [x] Bangun geometri daratan gabungan `apps/ocean/public/data/geo/world-land.geojson` (`1.874` poligon Natural Earth `50m` global + `10m` Indonesia) dan `world-borders.geojson` (`390` fitur batas), serta dataset gelombang `global` (`540Ã—220`, `56` frame + `10` titik pantau dunia) dan OISST 7 wilayah (`global-ocean`, `indian-ocean-iod`, `selatan-jawa-bali`, `barat-sumatra`, `laut-natuna`, `raja-ampat-banda`, `california-coast`).
- [x] Bangun mesin **Globe Ortografik 3D WebGL2 (`globe-engine.ts`)** 60 fps berpusat di Indonesia dengan `1.400` *streamlines* terinspirasi `earth.nullschool.net`, lapis ganda raster peta datar (`wave-layer.ts`), dan **partikel WebGL2 `ParticleWebGLLayer`** tepat di bawah poligon daratan `world-land.geojson` (*0 piksel bocor ke daratan*) serta `24` koridor pantai presisi `shapely` Natural Earth `10m`.
- [x] Pecah & rancang ulang antarmuka *anti-AI-slop* (`Overused Grotesk` + `Newsreader` `400/500` + `IBM Plex Mono`) menjadi **5 halaman terpadu** (`/`, `/peta/`, `/analisis/`, `/koridor/`, `/metode/`) mensintesis **Felt**, **Ventusky**, dan **`transbulent.id`** dengan beranda *full-bleed abyssal* (`#050911`), *dock* menyembul otomatis saat gulir, serta tabel risiko $1\text{ px}$ Swiss siap cetak PDF A4.
- [x] Tambahkan fitur civic & observatorium satelit: **layer administratif tersembunyi `geoBoundaries ADM1/ADM2` (`34` Provinsi, `519` Kab/Kota)** yang menyala interaktif saat diklik, **`36` pelabuhan perikanan & lintas penyeberangan (`id-ports.json`)** lengkap dengan jendela melaut 3 kelas kapal + tautan Google Maps, serta overlay ubin **NASA EOSDIS GIBS** (`GHRSST MUR SST` &amp; `VIIRS NOAA-21 Chlorophyll-a`).
- [x] Aktifkan Cloudflare Worker Cron Trigger `0 */6 * * *` pada `workers/ocean-api` (`scheduled()`) dan sinkronkan aset geo & gelombang ke R2 `transbulent-ocean-data`.
- [x] Laksanakan audit visual produksi via Playwright headless (`audit_v4`: `15` tangkapan layar penuh, zoom dekat Sumatraâ€“Banten & Selat Makassar, klik dampak Kab/Kota, NASA GIBS + pelabuhan, dan viewport mobile `390Ã—844`) dengan `0` galat konsol dan `0` *overflow* horizontal.

---

## Status Produksi Cloudflare & GitHub

- **URL Produksi Ocean:** `https://ocean.transbulent.id/` (Worker `ocean-transbulent`, Production Worker Active, Cron `0 */6 * * *`)
- **Repositori Sumber Terbuka:** `https://github.com/gisrad/ocean-dynamic`
- **URL Beranda Payung:** `https://transbulent.id/` (Worker `transbulent`, Production Worker Active)
- **Cloudflare D1:** `ocean-transbulent` (`<D1_DATABASE_ID>`, 3 tabel terpasang)
- **Cloudflare R2 Bucket:** `transbulent-ocean-data`
- **GitHub Repository Secrets untuk Cron Otomatis (`ocean-ingest-wave.yml` & `ocean-ingest-sst.yml`):**
  - `R2_ACCOUNT_ID` (`<CF_ACCOUNT_ID>`)
  - `R2_ACCESS_KEY_ID` & `R2_SECRET_ACCESS_KEY` (token R2 S3 Read/Write)
  - `OCEAN_INGEST_TOKEN` (cocokkan dengan `npx wrangler secret put OCEAN_INGEST_TOKEN --config apps/ocean/wrangler.toml`)
  - *(Opsional V2 CMEMS)* `CMEMS_USERNAME` & `CMEMS_PASSWORD`
