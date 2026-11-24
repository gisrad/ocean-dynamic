# Ilmu Kelautan, Sumber Data & Validasi â€” `ocean.transbulent.id`

**Sudut Pandang:** Peneliti Kelautan & Kualitas Data  
**Tujuan:** Menjamin setiap angka, warna, dan kurva yang tampil indah secara visual tetap **sahih secara oseanografis** dan transparan lisensinya.

---

## 1. Inventaris Sumber Data Terbuka

| Dataset | Variabel Utama | Resolusi Spasial & Temporal | Horizon & Pembaruan | Protokol Akses | Lisensi & Atribusi Wajib |
| --- | --- | --- | --- | --- | --- |
| **NOAA GFS-Wave (WAVEWATCH III)** *(Sumber Utama V1)* | $H_s$, $T_p$, $\theta_p$, partisi *wind-sea* & *swell* primer/sekunder | Global $0{,}25^\circ$ (~27 km); Regional $0{,}16^\circ$ (~18 km); langkah 1â€“3 jam | Prakiraan 16 hari; terbit 4Ã—/hari (`00/06/12/18 UTC`) | AWS Open Data S3 (`noaa-gfs-bdp-pds`) / NOMADS GRIB2 subset tanpa API key | **Public Domain (US Gov)**. Wajib cantumkan: `Data: NOAA GFS-Wave / WAVEWATCH III`. |
| **Copernicus Marine (CMEMS) Global Wave (`GLOBAL_ANALYSISFORECAST_WAV_001_027`)** *(Upgrade V2)* | $H_s$, $V_{hm0}$ *wind-sea* & *swell*, periode, arah Stokes drift | Global $1/12^\circ$ (~9 km); langkah 3 jam | Analisis + prakiraan 10 hari; harian | `copernicusmarine` Python toolbox (gratis registrasi) | **Gratis & terbuka** (termasuk komersial dengan atribusi EU Copernicus Marine Service). |
| **Open-Meteo Marine Weather API** *(Laci Titik Interaktif)* | Prakiraan per jam $H_s$, tinggi/periode/arah *swell* & *wind-wave* | Multi-model (~5â€“25 km tergantung wilayah); per 1 jam | 7â€“16 hari; diperbarui 6 jam | REST JSON (`marine-api.open-meteo.com`), tanpa key untuk non-komersial | **CC BY 4.0** untuk non-komersial (perlu izin/paket berbayar jika dipakai komersial penuh). |
| **NOAA OISST v2.1 (AVHRR Daily High-Res SST)** *(Sumber Pilar 2)* | Suhu permukaan laut harian ($^\circ\text{C}$) & anomali terhadap klimatologi | Global $0{,}25^\circ$ (~27 km); harian | **1 Sep 1981 â€“ sekarang** (14 hari terakhir berstatus *preliminary*) | NOAA NCEI / PSL THREDDS OPeNDAP / HTTPS NetCDF4 | **Public Domain (US Gov)**. Wajib tandai 14 hari terakhir sebagai *preliminary*. |
| **FES2014 / NOAA Tides & Currents** *(Fase V2 â€” Rob/King Tide)* | Elevasi pasang surut astronomis | Harmonik global + stasiun pasang surut | Prediksi multi-tahun | PyTMD / NOAA CO-OPS API | Terbuka (atribusi AVISO+/NOAA). |
| **BMKG Maritim** *(Rujukan Validasi & Skala Publik)* | Kategori klasifikasi tinggi gelombang perairan Indonesia | Wilayah pelayanan maritim Indonesia | Pembaruan harian | Rujukan skala publik & tautan ke situs resmi `maritim.bmkg.go.id` | Digunakan sebagai referensi kategorisasi bahasa awam dan tautan rujukan peringatan resmi. |

---

## 2. Formulasi Ilmiah & Definisi Matematis

### 2.1 Tinggi Gelombang Signifikan ($H_s$) vs Gelombang Tunggal Maksimum ($H_{\max}$)
Di dalam model numerik gelombang, variabel standar adalah **Tinggi Gelombang Signifikan ($H_s$ atau $H_{m0}$)**, yakni rata-rata dari sepertiga gelombang tertinggi dalam satu catatan waktu (atau $4\sqrt{m_0}$ dari spektrum energi).

Masyarakat awam dan nelayan sering mengira angka $H_s = 3\text{ m}$ berarti tidak ada gelombang di atas $3\text{ m}$. Secara statistik Rayleigh untuk laut dalam, gelombang tunggal tertinggi dalam badai berdurasi ~3 jam (~1.000 gelombang) dapat mencapai:

$$H_{\max} \approx 1{,}86 \times H_s \quad (\text{hingga } \sim 2{,}0 \times H_s \text{ pada puncak ekstrem})$$

**Aturan Produk:** Setiap kali pengguna mengklik titik laut atau membaca ringkasan koridor pantai, UI **wajib** menampilkan angka $H_s$ diikuti estimasi $H_{\max}$ secara jelas (contoh: *"Gelombang signifikan 3,0 m Â· Puncak sesaat dapat mencapai ~5,6 m"*).

### 2.2 Penyelarasan Skala Warna dengan Kategori BMKG Maritim
Agar peta tidak hanya keren secara estetika tetapi selaras dengan literasi kebencanaan di Indonesia, ambang batas legenda mengadopsi kategori gelombang maritim Indonesia:

| Rentang $H_s$ (meter) | Kategori Publik | Warna Siaran (*Broadcast*) | Implikasi Praktis |
| --- | --- | --- | --- |
| `< 0,5 m` | **Tenang** | Biru tua ke abu-biru | Aman untuk seluruh aktivitas laut |
| `0,5 â€“ 1,25 m` | **Rendah** | Biru cerah | Relatif aman; perahu kecil tetap waspada angin lokal |
| `1,25 â€“ 2,5 m` | **Sedang** | Hijau â€“ Kuning | Berisiko bagi perahu nelayan kecil & wisata bahari terbuka |
| `2,5 â€“ 4,0 m` | **Tinggi** | Oranye | Berbahaya bagi perahu nelayan & kapal tongkang; waspada wisata pantai |
| `4,0 â€“ 6,0 m` | **Sangat Tinggi** | Merah â€“ Merah Tua | Berbahaya bagi kapal feri & kargo menengah; hindari pelayaran pesisir |
| `> 6,0 m` | **Ekstrem** | Ungu â€“ Magenta | Bahaya pelayaran umum & potensi limpasan gelombang pantai (*wave overtopping*) |

### 2.3 Perhitungan Anomali Suhu Laut Pesisir (NOAA OISST v2.1)
Untuk mereplikasi dan melampaui grafik *US Stormwatch* secara akurat secara ilmiah:
1. **Masker Zona Penyangga Pesisir ($M_R$):** Untuk setiap wilayah $R$ (misalnya `75 km` dari garis pantai koridor), sel grid lautan $i \in M_R$ ditentukan menggunakan jarak geodesik ke garis pantai (Natural Earth 10m / GSHHG) dan dikekang agar sel daratan maupun danau pedalaman dikeluarkan (*sea-only mask*).
2. **Rata-rata Berbobot Luas Kosinus Lintang:** Karena sel grid $0{,}25^\circ$ menyempit menuju kutub, rata-rata suhu wilayah pada hari ke-$d$ dan tahun $y$ wajib memakai pembobot $\cos(\phi_i)$:

$$\bar{T}_R(d, y) = \frac{\sum_{i \in M_R} w_i \, T_i(d, y)}{\sum_{i \in M_R} w_i}, \qquad w_i = \cos(\phi_i) \cdot f_{\text{laut}, i}$$

3. **Klimatologi *Baseline* 30 Tahun (1991â€“2020):** Mengikuti standar WMO/NOAA saat ini, rata-rata klimatologi harian dihitung pada jendela tahun `1991â€“2020`:

$$\bar{T}_{R, \text{clim}}(d) = \frac{1}{30} \sum_{y=1991}^{2020} \bar{T}_R(d, y), \qquad \Delta T_R(d, y) = \bar{T}_R(d, y) - \bar{T}_{R, \text{clim}}(d)$$

*(Catatan teknis: tahun kabisat 29 Feb ditangani dengan memetakan ke indeks hari 365 menggunakan interpolasi hari ke-59 & ke-60 atau menampilkan tahun 365 hari secara konsisten agar kurva `01 Jan â€“ 31 Des` sejajar bersih tanpa pergeseran 1 hari).*

4. **Ambang *Marine Heatwave* (Hobday dkk., 2016):**
   Suatu peristiwa diklasifikasikan sebagai *Marine Heatwave* (MHW) jika $\bar{T}_R(d, y)$ melampaui **persentil ke-90 klimatologi musiman** ($T_{90}(d)$, dihitung dengan jendela bergerak 11 hari dan dihaluskan 31 hari pada periode `1991â€“2020`) selama minimal **5 hari berturut-turut**. Tingkat keparahan dibagi berdasarkan kelipatan jarak di atas ambang ($I = \text{Moderate } (1\text{â€“}2\times)$, $II = \text{Strong } (2\text{â€“}3\times)$, $III = \text{Severe } (3\text{â€“}4\times)$, $IV = \text{Extreme } (>4\times)$).

---

## 3. Definisi Koridor Pesisir Awal

### A. Koridor Perairan Indonesia (Prioritas Utama)
Koridor ini digunakan untuk **Babak 2 (*Sorot Pesisir*)** sekaligus masker rata-rata **Pilar 2 (Anomali Suhu Laut)**:
1. **Barat Aceh â€“ Nias** (Samudra Hindia utara)
2. **Barat Sumatra â€“ Mentawai** (Padangâ€“Bengkuluâ€“Enggano)
3. **Selat Sunda & Selatan Banten â€“ Sukabumi**
4. **Selatan Jawa Tengah & DIY (Cilacap â€“ Kebumen â€“ Kulonprogo â€“ Gunungkidul)**
5. **Selatan Jawa Timur â€“ Pacitan â€“ Banyuwangi**
6. **Selat Bali â€“ Lombok â€“ Selatan Nusa Tenggara**
7. **Laut Natuna Utara & Karimata**
8. **Selat Makassar & Laut Sulawesi**
9. **Laut Banda â€“ Maluku â€“ Raja Ampat**

### B. Preset Benchmark Global (Validasi Referensi)
- **Pantai Barat AS (`US West Coast: 32,5Â°â€“42Â°N` / `WA â€“ OR â€“ CA`):** Disertakan sejak awal sebagai *benchmark* hidup untuk memvalidasi langsung kecocokan visual terhadap Video StormCat5 dan Gambar US Stormwatch (`OISST v2.1` zona 75 km pesisir California).

---

## 4. Pitfall Teknis & Gerbang Validasi Ilmiah

1. **Kebocoran Daratan (*Land-Mask Bleeding*) di Sel Pesisir:**
   Pada grid $0{,}25^\circ$, sel pesisir sering terinterpolasi dengan nilai nol/NaN dari sel daratan saat melakukan *bilinear filtering* di GPU. **Solusi:** Pipeline Python melakukan *1-pixel coastal extrapolation (nearest-valid ocean neighbor fill)* khusus tepat di balik garis pantai sebelum membuat tekstur PNG, lalu garis pantai vektor MapLibre menutup bagian daratannya dengan presisi sub-piksel.
2. **Status *Preliminary* 14 Hari Terakhir OISST v2.1:**
   NOAA OISST v2.1 menerbitkan data NRT (*Near Real-Time*) untuk 14 hari terakhir yang masih dapat berubah sedikit setelah kalibrasi satelit final. **Solusi:** UI wajib menampilkan label `"preliminary"` (seperti pada sudut kiri bawah referensi US Stormwatch) untuk 14 hari terakhir.
3. **Artefak Interpolasi Dekat Garis Tanggal (`180Â°` Antimeridian):**
   Untuk preset global atau Pasifik, tekstur membentang kontinu atau dipotong rapi di bounding box regional agar tidak muncul garis jahitan (*seam*) di shader.
4. **Penafian Resmi (*Disclaimer*):**
   Seluruh halaman aplikasi dan kartu ekspor wajib memuat catatan ringkas: *"Visualisasi berbasis model terbuka (NOAA/Open-Meteo). Untuk keselamatan pelayaran dan peringatan dini resmi di Indonesia, rujuk **BMKG Maritim** (`maritim.bmkg.go.id`)."*
