# Sistem Desain & Pengalaman Masyarakat â€” `ocean.transbulent.id`

**Sudut Pandang:** UI/UX Designer & Kebutuhan Masyarakat Umum (*Informatif, Keren, Eyecatching, Mantap*)  
**Prinsip Utama:** Memadukan ketegangan visual siaran cuaca kelas dunia (*Broadcast Dark*) dengan kewibawaan editorial kertas arsip (*Editorial Paper* khas `transbulent.id`).

---

## 1. Estetika Dwimuka (*Dual-Surface System*)

Agar kedua referensi (video gelombang malam-dramatis & gambar grafik arsip krem) terasa seperti **satu produk utuh** dan bukan dua situs yang ditempel paksa, sistem desain memakai dua permukaan terkoordinasi:

| Permukaan | Dipakai Pada | Palet Permukaan & Teks | Karakteristik |
| --- | --- | --- | --- |
| **A. *Broadcast Dark*** | **Peta Gelombang & Sorot Pesisir (Pilar 1)** | Daratan `#0E1216`, batas admin `#2A333E`, lautan dasar `#070D14`, kartu HUD `#11171F` (`rgba(17,23,31,0.88)` + border halus `1px #2B3644`), teks `#F3F6FA`, teks sekunder `#9FB0C3` | Kontras maksimum agar spektrum gelombang dan pita pesisir menyala seperti layar ruang kendali maritim. |
| **B. *Editorial Paper*** | **Dossier Anomali Suhu Laut / *Marine Heatwave* (Pilar 2) & Metodologi** | Kertas arsip `#F7F5EE` (selaras `--paper: #fffcf5` dan `--ground: #f4f1e8` di `transbulent.id`), tinta utama `#1C2421`, tinta sekunder `#5E6862`, garis grid halus `#E0DDD2`, aksen merah rekor `#B92B27`, penanda tahun pembanding `#D4891A` / `#3B74A6` / `#4D7344` | Tenang, otoritatif, ramah mata untuk membaca kurva iklim 45 tahun dan anotasi ilmiah. |

---

## 2. Tipografi (*Self-Hosted* OFL, Tanpa CDN Eksternal)

Seluruh berkas font `.woff2` di-host mandiri di `apps/ocean/public/fonts/`:

| Peran | Jenis Huruf | Penggunaan |
| --- | --- | --- |
| **Tajuk Editorial & Judul Cerita** | `Newsreader` | Judul grafik *Marine Heatwave* (*"Anomali Suhu Laut Terhangat..."*), subjudul ilmiah, catatan metodologi. |
| **Tajuk Siaran, UI & Peta** | `Schibsted Grotesk` | Kartu judul siaran kiri atas (*"GELOMBANG TINGGI Â· SELATAN JAWA"*), label koridor pantai Babak 2, tombol navigasi (seragam dengan `apps/fire` & `apps/quake`). |
| **Angka, Koordinat & Jam Tayang** | `IBM Plex Mono` | Wajib `font-variant-numeric: tabular-nums` agar angka `2,5â€“4,0 m`, `+5,9Â°C`, dan jam `SEL Â· 24 NOV Â· 13.00 WIB` **tidak bergoyang (*jitter*)** saat animasi diputar. |

---

## 3. Palet Warna Peta Gelombang & Aksesibilitas

### 3.1 Skala Siaran (*Broadcast Ramp* â€” Terkalibrasi Meter)
Terinspirasi langsung dari kontras tinggi StormCat5 namun dikalibrasi untuk satuan meter dan kategori BMKG Maritim:
- `0,0 â€“ 0,5 m` (Tenang): `#16324F` â†’ `#1E5683`
- `0,5 â€“ 1,25 m` (Rendah): `#1A7FBF` â†’ `#18A89E`
- `1,25 â€“ 2,5 m` (Sedang): `#2EC46B` â†’ `#B8D92B`
- `2,5 â€“ 4,0 m` (Tinggi): `#F5A623` â†’ `#F25C19`
- `4,0 â€“ 6,0 m` (Sangat Tinggi): `#D92626` â†’ `#9E0B22`
- `6,0 â€“ 8,0+ m` (Ekstrem): `#7A1FA2` â†’ `#D946EF`

### 3.2 Mode Aman Buta Warna (1-Klik)
Tersedia tombol sakelar cepat di bilah legenda untuk beralih seketika ke skala perseptual seragam **Fabio Crameri (`batlow` / `hawaii`)** bagi pengguna dengan defisiensi penglihatan warna maupun keperluan publikasi jurnal.

---

## 4. Pengalaman Masyarakat Umum ("3-Detik Paham" & Siap Sebar)

Agar web benar-benar terasa **informatif, keren, *eyecatching*, dan mantap** bagi warga non-teknis:

1. **Aturan 3-Detik Paham:**
   - Saat membuka halaman, pengguna langsung melihat **animasi gelombang hidup** + **1 baris status ringkas di kartu atas** (misalnya: *"Puncak 3,5â€“4,2 m mengarah ke Selatan Jawaâ€“Bali pada Jum 27 Nov"*).
   - Klik lokasi pantai mana pun â†’ muncul kartu ringkas berbahasa manusia:
     - **Status:** Pil warna (`TINGGI Â· 3,2 m`).
     - **Peringatan Gelombang Sesaat:** *"Gelombang tunggal tertinggi dapat mencapai ~5,9 m"*.
     - **Saran Praktis:** *"Tidak disarankan untuk perahu nelayan kecil & aktivitas berenang di pantai terbuka."*
2. **Pemilih Cepat *"Cek Wilayah / Pantai Saya"*:**
   - Baris pil cepat di bagian atas/bawah untuk melompat langsung dengan animasi kamera mulus ke: `Seluruh Indonesia`, `Selatan Jawa & Bali`, `Barat Sumatra`, `Selat Sunda`, `Natuna`, `Banda & Maluku`, serta `US West Coast (Demo)`.
3. **Tombol *"Mode Cerita 20 Detik"*:**
   - Memutar otomatis rangkaian siaran **Babak 1 (12 detik perjalanan gelombang menuju darat) â†’ jeda dramatis 0,5 detik â†’ Babak 2 (8 detik sorotan pita pantai bercahaya & label puncak per koridor)**. Pengguna merasa seperti menonton video dokumenter pendek yang bisa di-pause kapan saja!
4. **Mesin Ekspor Kartu Laporan (*Share Engine*):**
   - Tombol **"Unduh Kartu (PNG)"** memberi pilihan dua rasio instan:
     - `16:9` (Lanskap â€” presentasi, X/Twitter, laporan media).
     - `4:5` (Potret â€” status WhatsApp & Instagram).
   - Gambar yang dihasilkan sudah rapi berisi tajuk, visual peta/grafik aktif, legenda satuan, tanggal pembaruan, serta atribusi `ocean.transbulent.id Â· Data: NOAA/Open-Meteo`.
5. **Tata Letak Mobile-First:**
   - Di layar ponsel, peta mengisi **80%+ tinggi layar**. Legenda dan kontrol waktu menyatu dalam *dock* tipis di bawah; detail titik & pemilih wilayah tampil dalam *bottom sheet* yang bisa ditarik naik-turun.

---

## 5. Pagar Anti-*AI-Slop*

- **Dilarang** memakai gradien ungu-biru neon generik pada tombol atau kartu UI.
- **Dilarang** memakai *glassmorphism* berlebihan pada setiap kotak hingga mengaburkan peta.
- **Dilarang** memakai emoji (`ðŸŒŠ`, `ðŸ”¥`, `âš ï¸`) sebagai pengganti ikon antarmuka â€” gunakan ikon vektor garis tipis konsisten (Phosphor/SVG kustom `1.5px`).
- **Dilarang** menumpuk *dashboard* berisikan 10 grafik kecil di atas peta; satu kanvas satu fokus utama dengan jarak antar elemen yang disiplin (*grid 8 pt*).
- **Wajib** lolos rasio kontras **WCAG AA** pada seluruh teks peta maupun halaman editorial.
- **Arsitektur Sistem v3 (*Anti-AI-Slop*):** Seluruh gradien pelangi `--ocean-grad`, peluru persegi *eyebrow*, blok sorot kuning, kartu SaaS generik, dan lencana status berlebihan telah dihapus; digantikan oleh tipografi `Overused Grotesk` + `Newsreader` (bobot `400`/`500`) + `IBM Plex Mono` (`tabular-nums`), beranda *full-bleed abyssal* (`#050911`), partikel WebGL2 terklip di bawah poligon daratan, `24` koridor pantai presisi `shapely` Natural Earth `10m`, layer administratif tersembunyi (`34` Provinsi & `519` Kab/Kota menyala saat diklik), `36` pelabuhan + evaluasi 3 kelas kapal nelayan, serta overlay satelit NASA GIBS.

---

## 6. Arsitektur 5 Halaman *Unslop* & Keputusan Format Raster

### 6.1 Sintesis Referensi & Alur Kerja Multi-Persona
Setelah audit dan rancang ulang arsitektur pengalaman pengguna, situs diorganisasikan menjadi **5 halaman terpadu** yang dihubungkan oleh **`OceanFloatingDock`** (dapat dipindah sisi *bawah / kiri / kanan* di mode kertas, serta pil atas ringkas di ruang peta) dan ***Command Spotlight*** (`/`, pintasan angka `1â€“5`):

1. **`/` (*Beranda â€” Lobby Editorial* Â· Terinspirasi *Felt* & `transbulent.id`):** Pita telemetri CRS `EPSG:4326` di puncak halaman, pratinjau Globe 3D hidup berpusat pada Indonesia, metrik puncak 7 hari & rob, serta pintu masuk cepat untuk **Masyarakat**, **Peneliti**, dan **Mitra Pemerintah**.
2. **`/peta/` (*Peta & Globe* Â· Sintesis *earth.nullschool.net*, *Ventusky* & *Felt*):** Kanvas WebGL2 penuh dengan sakelar proyeksi **`GLOBE 3D | PETA DATAR`**, *streamlines* arah gelombang 60 fps (`globe-engine.ts` + `particle-flow.ts`), bilah pencarian *combobox* Ventusky kiri atas, rel lapisan kiri, bilah skala warna vertikal kanan, linimasa bawah 56 langkah, Sorot Pesisir Babak 2, laci meteogram multi-model 16 hari, serta ekspor kartu PNG (`16:9` / `4:5`) & video klip WebM 20 detik.
3. **`/analisis/` (*Anomali Suhu Laut*):** Jurnal klimatologi harian NOAA OISST v2.1 (`1982â€“2026`) berlatar `#F7F5EE` dengan kurva tahun berjalan, ambang P90 Hobday dkk. (2016), peta sisipan 75 km di dalam kanvas grafik, halo pembacaan angka, dan ekspor PNG.
4. **`/koridor/` (*Briefing Koridor RI & Rob*):** Matriks risiko $1\text{ px}$ Swiss (*9 Koridor Indonesia khusus*, *10 Titik Pantau Dunia*, dan *Pantai Barat AS*) yang menampilkan $H_s$, $H_{\max} \approx 1{,}86\,H_s$, anomali pasang surut + *wave setup*, status Banjir Rob, saran keselamatan pelayaran, serta tata letak cetak PDF A4 *Policy Brief*.
5. **`/metode/` (*Metodologi & Sitasi*):** Penjelasan fisika gelombang Rayleigh, formulasi *coastal surge*, definisi *Marine Heatwave*, dan atribusi dataset terbuka.

### 6.2 Keputusan Teknis Format Gambar: Mengapa PNG *Lossless* Dipertahankan (Bukan `.jxl`)
- **Dekode *Cross-Browser* & OS:** Browser berbasis Chromium di Windows dan Android (Chrome/Edge) belum menjamin dekode `.jxl` aktif secara bawaan di seluruh perangkat pengguna tanpa konfigurasi eksperimental, berbeda dengan PNG yang universal di Windows, macOS, Linux, iOS, dan Android.
- **Integritas Kanal Numerik WebGL2:** Tekstur prakiraan gelombang (`0.png`â€“`55.png`) mengodekan nilai kuantitatif langsung ke kanal `RGBA8` (`R = Hs`, `G = Tp`, `B = Î¸p`, `A = masker laut`). PNG menjamin kompresi *lossless* bit-persis dengan dukungan langsung WebGL `texImage2D` tanpa artefak kuantisasi.
- **Ekspor Klien & OpenGraph:** API peramban `HTMLCanvasElement.toBlob()` pada engine ekspor kartu (`card-export.ts`) mendukung `image/png` secara natif, dan kartu pratinjau tautan OpenGraph (`og-ocean.png`) pada WhatsApp, X, dan Telegram mensyaratkan PNG/JPEG/WebP dan menolak `.jxl`.
