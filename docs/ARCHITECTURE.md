# Arsitektur Teknis â€” `ocean.transbulent.id`

**Sudut Pandang:** Senior IT Engineer  
**Target Lingkungan:** Monorepo `D:\transbulent.id\` (Astro 5.16.5 + Cloudflare Workers + R2 + D1 + GitHub Actions)

---

## 1. Evaluasi Kritis Usulan Stack Grok vs Realitas Monorepo `transbulent.id`

Usulan Grok (`Next.js + FastAPI + TiTiler + MinIO/S3 + Redis + Celery/VPS`) secara teknis benar untuk perusahaan cuaca komersial berskala besar, tetapi **kurang tepat (*over-engineered* dan boros biaya)** untuk `transbulent.id`:

| Aspek | Usulan Stack Grok | Arsitektur **Transbulent-Native Edge** (Rekomendasi) |
| --- | --- | --- |
| **Framework Frontend** | Next.js (duplikasi stack baru di luar repo) | **Astro 5.16.5 + TypeScript strict + MapLibre GL 5.6.0** (100% konsisten dengan `apps/fire` & `apps/quake`). |
| **Penyajian Raster & Animasi** | TiTiler memotong ubin XYZ dari COG/Zarr per *zoom/pan* (latensi HTTP tinggi saat animasi temporal cepat) | **Pre-baked Temporal Data Textures (PNG/WebP terkuantisasi) + WebGL2 CustomLayer Shader** di GPU browser â†’ scrubbing 60 fps tanpa menunggu ubin jaringan tiap frame! |
| **Backend & Komputasi** | FastAPI + Celery + Redis di VPS berbayar (minimal \$10â€“\$40/bulan, perlu *patching* OS & Docker) | **GitHub Actions (batch Python terjadwal) â†’ Cloudflare R2 (zero egress fee) + Cloudflare Worker (`ocean-api`) + D1** â†’ biaya operasional **~\$0/bulan** dalam kuota gratis/murah Cloudflare. |
| **Ketergantungan Layanan** | Perlu orkestrasi 4â€“5 kontainer | **Zero-server**: 1 repo, 1 Worker statis+API, 1 bucket R2, 1 database D1. |

> **Prinsip Kunci:** Data prakiraan laut berubah setiap 6â€“12 jam, bukan setiap milidetik. Memindahkan pembacaan GRIB2/NetCDF berat ke **batch pipeline GitHub Actions** membuat server publik tidak pernah menyentuh file GRIB ratusan megabyte saat ada lonjakan trafik pengguna.

---

## 2. Diagram Arsitektur Sistem

```mermaid
flowchart LR
    subgraph Upstream["Sumber Data Terbuka"]
        GFS["NOAA GFS-Wave 0.25 deg / CMEMS"]
        OISST["NOAA OISST v2.1 (1982-sekarang)"]
        OM["Open-Meteo Marine API (16 hari)"]
    end

    subgraph Batch["Pipeline Batch Serverless (GitHub Actions)"]
        PY1["Cron 6-Jam: xarray + cfgrib -> Quantized PNG RGBA + coastal-peaks.json"]
        PY2["Cron Harian: NetCDF4 -> sst-anomaly-region.json + mask GeoJSON"]
    end

    subgraph Edge["Cloudflare Edge (ocean.transbulent.id)"]
        R2[("Cloudflare R2\n(Tekstur Gelombang & JSON Iklim)")]
        D1[("Cloudflare D1\n(Metadata Run & Sentinel)")]
        WK["Worker: workers/ocean-api\n(Assets + /api/* + Cache API)"]
    end

    subgraph Browser["Browser Pengguna (apps/ocean)"]
        ML["MapLibre GL 5.6 + WebGL2 CustomLayer\n(Interpolasi Dual-Texture + LUT)"]
        ACT2["Mesin Babak 2: Pita Pesisir & Callout"]
        CHART["Grafik Spaghetti SVG/Canvas + Inset Map"]
        SHARE["Kanvas Ekspor Kartu PNG (16:9 / 4:5)"]
    end

    GFS --> PY1 --> R2
    OISST --> PY2 --> R2
    PY1 --> WK
    PY2 --> WK
    WK --> D1
    R2 --> WK
    OM --> WK
    WK --> ML
    WK --> ACT2
    WK --> CHART
    ML --> SHARE
    CHART --> SHARE
```

---

## 3. Cara Kerja Mesin Animasi WebGL2 60 FPS ("Rasa Video" + Interaktif)

Rahasia mengapa video StormCat5 terlihat begitu mulus sekaligus bisa dibuat interaktif di browser tanpa *lag* adalah **pemisahan data mentah dari pewarnaan (*palette lookup*) langsung di GPU**:

### 3.1 Skema Pengodean Tekstur Data (`RGBA8` / `RGBA16`)
Setiap *timestep* prakiraan (mis. per 3 jam selama 5â€“7 hari = ~40â€“56 frame) dikemas oleh Python menjadi satu gambar PNG terkompresi *lossless* berukuran kecil (misalnya grid `240 Ã— 120` hingga `440 Ã— 200` piksel untuk wilayah Indonesia, ~35â€“70 KB per frame):
- **Channel R (`0â€“255`):** Tinggi gelombang signifikan $H_s$ terkuantisasi (misal rentang $0{,}00\text{ m}$ s.d. $12{,}75\text{ m}$, presisi $0{,}05\text{ m}$ per langkah, atau skala non-linear agar presisi lebih rapat pada gelombang rendahâ€“sedang $0\text{â€“}4\text{ m}$).
- **Channel G (`0â€“255`):** Periode puncak gelombang $T_p$ ($0\text{â€“}25{,}5\text{ detik}$, resolusi $0{,}1\text{ s}$).
- **Channel B (`0â€“255`):** Arah datang gelombang $\theta_p$ ($0^\circ\text{â€“}360^\circ$ dipetakan ke `0â€“254`, nilai `255` untuk tenang/tidak terdefinisi).
- **Channel A (`0` atau `255`):** Masker daratan vs lautan yang telah di-erosi/dilatasi bersih di garis pantai.

### 3.2 Shader Interpolasi Dual-Tekstur + *Color Lookup Table* (LUT)
Di dalam `MapLibre CustomLayerInterface` (`onAdd`, `render`):
1. Browser cukup memuat secara bertahap (*progressive preload*) 40 frame PNG tersebut ke dalam objek `WebGLTexture` (~2 MB total â€” lebih ringan daripada satu file video HD!).
2. Pada setiap frame `requestAnimationFrame`, CPU cukup mengirimkan dua tekstur berdekatan `u_texA` ($t_k$) dan `u_texB` ($t_{k+1}$) serta faktor interpolasi waktu `u_mix` $\in [0, 1]$.
3. *Fragment shader* melakukan:
   - *Bilinear sampling* spasial secara bawaan GPU (`gl.LINEAR`) sehingga grid $0{,}25^\circ$ tampak halus bebas kotak-kotak (*pixelated*).
   - Interpolasi temporal: `h = mix(valA, valB, u_mix)`.
   - Pemetaan warna melalui **1D LUT Texture (`u_lut`, `256 Ã— 1 px`)**:
     - Mode **Siaran Kontur (*Broadcast*)**: *stepped/semi-smooth bands* biru â†’ hijau â†’ kuning â†’ oranye â†’ merah â†’ ungu ala StormCat5.
     - Mode **Aman Buta Warna**: palet *Fabio Crameri* (`batlow` / `hawaii`) â€” berpindah seketika dalam 0 ms cukup dengan menukar tekstur LUT!
4. **Ketajaman Garis Pantai (*Crisp Land Mask*):** Layer custom WebGL2 disisipkan **di bawah** layer poligon daratan & garis batas vektor MapLibre (`map.addLayer(waveLayer, 'land-boundary-top')`). Hasilnya, saat pengguna melakukan *zoom* hingga tingkat kabupaten/teluk, garis pantai dan batas wilayah tetap setajam vektor dan tidak pernah terlihat pecah.

### 3.3 Mesin Transisi Babak 1 â†’ Babak 2 (*Sorot Pesisir*)
- **State machine** memiliki dua mode: `forecast` (Babak 1) dan `coastal-climax` (Babak 2).
- Saat memasuki Babak 2:
  1. Uniform `u_opacity` pada shader gelombang diturunkan mulus dari `0.92` ke `0.22` dalam 600 ms.
  2. Kamera melakukan `map.easeTo()` ke batas koridor pantai yang dipilih.
  3. Layer garis vektor `coastal-corridors` (GeoJSON <30 KB) dinyalakan dengan dua lapis MapLibre `line` (*outer glow* lebar `12px` ber-blur + *core stroke* `4px` berwarna sesuai kategori $H_s$ puncak).
  4. Kartu panggilan (*callout badges*) muncul berurutan (*staggered*) 150 ms per segmen dengan algoritma anti-tumpang-tindih sederhana berdasarkan sudut bounding box.

---

## 4. Arsitektur Pilar 2 â€” Grafik Spaghetti *Marine Heatwave*

Agar grafik klimatologi 45 tahun setajam cetakan editorial dan langsung merespons *hover*:
- **Rendering Hibrid SVG + Canvas:**
  - Data tahunan (`sst-anomaly-<region>.json`, berisi ~45 tahun Ã— 365 hari dalam *int16* skala $0{,}01^\circ\text{C}$ atau array ringkas ~80â€“120 KB terkompresi gzip) digambar ke **HTML5 Canvas ber-DPR tinggi** untuk 40+ garis latar abu-abu tipis (performa sangat cepat bahkan di HP), dan **SVG overlay** untuk 3â€“4 tahun pembanding, garis merah tahun berjalan, titik terminal, garis crosshair *hover*, serta anotasi rekor otomatis.
  - **Peta Sisipan (*Inset Map*):** SVG GeoJSON ringan (`<15 KB`) yang digambar langsung di dalam panel grafik, menyorot zona penyangga 75 km pesisir tempat rata-rata dihitung.
- **Ekspor Kartu PNG Satu Klik:** Baik peta MapLibre (`preserveDrawingBuffer: true` saat ekspor atau *offscreen composite*) maupun kanvas grafik SST dapat digabung ke dalam satu *offscreen Canvas* bersama judul siaran, skala warna, tanggal, dan atribusi untuk menghasilkan PNG siap bagikan tanpa perlu server *headless browser*.

---

## 5. Struktur Monorepo & Konfigurasi Cloudflare

### 5.1 Lokasi Berkas di `D:\transbulent.id\`
```text
D:\transbulent.id\
â”œâ”€â”€ apps\ocean\
â”‚   â”œâ”€â”€ astro.config.mjs
â”‚   â”œâ”€â”€ package.json              # @transbulent/ocean (port 4326)
â”‚   â”œâ”€â”€ wrangler.toml             # ocean-transbulent, custom_domain = true
â”‚   â”œâ”€â”€ public\fonts\             # Newsreader, Schibsted Grotesk, IBM Plex Mono (OFL)
â”‚   â”œâ”€â”€ scripts\bake-replay.mjs   # Generator data sampel lokal untuk dev offline
â”‚   â””â”€â”€ src\
â”‚       â”œâ”€â”€ pages\index.astro     # Pengalaman utama (Peta Gelombang + Tab/Dossier MHW)
â”‚       â””â”€â”€ scripts\
â”‚           â”œâ”€â”€ wave-layer.ts     # WebGL2 MapLibre CustomLayer (dual-tex + LUT)
â”‚           â”œâ”€â”€ coastal-act2.ts   # Orkestrasi Babak 2 & Mode Cerita 20 Detik
â”‚           â”œâ”€â”€ sst-chart.ts      # Grafik spaghetti OISST + inset map
â”‚           â””â”€â”€ card-export.ts    # Mesin ekspor PNG (16:9 & 4:5)
â””â”€â”€ workers\ocean-api\
    â”œâ”€â”€ schema.sql                # Tabel ingest_runs, coastal_summaries, sentinel_state
    â””â”€â”€ src\index.js              # Proxy R2 (/data/*), /api/point (Open-Meteo cache), /api/health
```

### 5.2 Cetak Biru `apps/ocean/wrangler.toml`
```toml
name = "ocean-transbulent"
main = "../../workers/ocean-api/src/index.js"
account_id = "<CF_ACCOUNT_ID>"
compatibility_date = "2026-01-01"
workers_dev = false
preview_urls = false

routes = [
  # Rute spesifik wajib mendahului wildcard *.transbulent.id/* pada Worker utama
  { pattern = "ocean.transbulent.id/*", zone_name = "transbulent.id" },
  { pattern = "ocean.transbulent.id", custom_domain = true }
]

[assets]
directory = "./dist"
binding = "ASSETS"
run_worker_first = true
not_found_handling = "404-page"

[[r2_buckets]]
binding = "OCEAN_R2"
bucket_name = "transbulent-ocean-data"

[[d1_databases]]
binding = "DB"
database_name = "ocean-transbulent"
database_id = "<ISI_SETELAH_D1_CREATE>"
```

---

## 6. Endpoint API, Keamanan, CSP & Anggaran Performa

### 6.1 Kontrak Endpoint Worker (`workers/ocean-api`)
- `GET /data/manifest.json` â€” Daftar frame gelombang aktif (`run_id`, timestamp per frame, bbox, URL tekstur R2, `stale_after`), di-*cache* edge 5 menit.
- `GET /data/frames/<run_id>/<step>.png` â€” Disajikan langsung dari `OCEAN_R2` dengan header `Cache-Control: public, max-age=604800, immutable` (same-origin, zero CORS headache).
- `GET /data/coastal-peaks/<run_id>.json` â€” Ringkasan puncak Babak 2 per koridor pantai.
- `GET /data/sst/<region>.json` â€” Dataset klimatologi OISST v2.1 (di-*cache* edge 6 jam).
- `GET /api/point?lat=...&lon=...` â€” Proxy *rate-limited* ke Open-Meteo Marine API dengan snapping koordinat ke grid $0{,}1^\circ$ dan Edge Cache 3 jam.
- `GET /api/health` â€” Status kesegaran ingest menggunakan pola `workers/sentinel-ingest.js` (`ok` / `degraded` / `stale`).

### 6.2 Keamanan & *Content Security Policy* (CSP)
Mengikuti standar keras `workers/fire-api/src/index.js`:
- Seluruh tekstur data R2 diproksi lewat `/data/*` pada origin yang sama (`'self'`), sehingga **tidak perlu membuka domain eksternal tambahan di CSP**.
- `img-src 'self' data: blob: https://tiles.openfreemap.org`
- `connect-src 'self' https://tiles.openfreemap.org`
- `worker-src 'self' blob:` (dibutuhkan worker MapLibre GL)
- `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security: max-age=31536000`.
- Rahasia unggah GitHub Actions (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `OCEAN_INGEST_TOKEN`) hanya disimpan di GitHub Secrets & Wrangler Secrets, tidak pernah masuk ke repositori atau kode klien.

### 6.3 Anggaran Performa & Degradasi Anggun (*Graceful Degradation*)
- **Bundel JS awal:** `< 180 KB` gzipped (di luar aset data peta/tekstur yang dimuat progresif).
- **FCP:** `< 1,5 detik` pada 4G; frame pertama gelombang tampil `< 2,5 detik`, lalu 39 frame berikutnya dimuat di latar belakang (*background prefetch*).
- **Degradasi Anggun:** Jika batch GitHub Actions terlambat $> 12\text{ jam}$, UI otomatis menampilkan lencana transparan *"Data Terakhir: ... (Tertunda)"* dan tetap menyajikan run terakhir yang valid dari R2. Jika perangkat pengguna tidak mendukung WebGL2, fallback otomatis ke Canvas 2D renderer sederhana atau tampilan Babak 2 (*Sorot Pesisir*).
