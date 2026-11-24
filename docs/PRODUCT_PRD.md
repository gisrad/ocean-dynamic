# Product Requirements Document (PRD) â€” `ocean.transbulent.id`

**Sudut Pandang:** Google Senior Product Manager  
**Versi:** 1.0 (Fase 0 â€” Cetak Biru)  
**Tanggal:** 2026-11-24

---

## 1. Visi Produk & Posisi Strategis

### Mengapa Tidak Sekadar "Peta Gelombang Biasa"?
Peta prakiraan laut umum (seperti Windy atau viewer meteo standar) unggul bagi pelaut profesional yang terbiasa membaca *layer* mentah, tetapi **gagal menjawab dua kebutuhan krusial dalam 3 detik**:
1. **Cerita dampak pesisir yang langsung terbaca:** Masyarakat dan media ingin langsung melihat *kapan puncaknya* dan *segmen pantai mana yang terdampak berapa meter*, bukan menebak gradasi warna sendiri.
2. **Memori iklim jangka panjang:** Gelombang ekstrem dan suhu laut hangat sering muncul terpisah di berita. Belum ada ruang publik berbahasa Indonesia yang menyatukan **prakiraan gelombang sinematik** dengan **jurnal anomali suhu laut 45 tahun (*Marine Heatwave*)** dalam satu pengalaman editorial yang memukau.

### Pernyataan Visi
> **"Peta Gelombang Sinematik + Jurnal Anomali Laut"** â€” menghadirkan kompleksitas oseanografi terbuka (NOAA, Copernicus, Open-Meteo) menjadi cerita visual sekelas siaran cuaca internasional dan jurnalisme data kelas atas, dengan fokus utama perairan Indonesia serta preset global untuk pembandingan peristiwa ekstrem dunia.

---

## 2. Strategi Domain: `ocean.transbulent.id` + Integrasi di `transbulent.id`

Rekomendasi arsitektur produk: **Subdomain Khusus + Pintu Masuk Terintegrasi di Domain Utama**.

1. **Subdomain Operasional â€” `https://ocean.transbulent.id/`**
   - Mengikuti pola produk pemantauan publik `fire.transbulent.id` dan `quake.transbulent.id`.
   - Memberikan URL singkat yang kuat untuk dibagikan di media sosial, tautan WhatsApp, maupun *embed* berita.
   - Memiliki Cloudflare Worker sendiri (`ocean-transbulent`) dengan batas keamanan CSP, R2, dan D1 terisolasi tanpa membebani situs riset utama.
2. **Integrasi di dalam `https://transbulent.id/`**
   - Menambahkan **kartu sorotan interaktif / jalur masuk langsung** pada beranda `transbulent.id` (misalnya pada bagian keluaran atau bagian baru *Observatorium Dinamika Bumi*: `fire`, `quake`, `ocean`).
   - Menyediakan rute pengalihan atau ringkasan `/ocean` di `transbulent.id` (opsional sesuai keputusan pemilik) agar pengunjung yang mengetik `transbulent.id/ocean` langsung diarahkan mulus ke pengalaman penuh `ocean.transbulent.id`.

---

## 3. Target Persona & *Jobs-to-be-Done* (JTBD)

| Persona | Situasi & Kebutuhan (*Job*) | Kegagalan Solusi Lama | Jawaban `ocean.transbulent.id` |
| --- | --- | --- | --- |
| **A. Masyarakat Umum, Wisatawan & Penikmat Data Visual** | Ingin tahu kondisi pantai akhir pekan ini dan suka membagikan visual alam ekstrem yang keren & informatif ke WA/IG/X. | Tampilan terlalu teknis, penuh angka membingungkan, tidak siap dibagikan. | **Pilar 3 ("3-Detik Paham")** dengan kategori bahasa awam BMKG Maritim + **Mode Cerita 20 Detik** + **Ekspor Kartu PNG** sekali klik. |
| **B. Nelayan, Operator Penyeberangan, Peselancar & Wisata Bahari** | Butuh tahu tinggi gelombang signifikan ($H_s$), estimasi gelombang tunggal tertinggi ($H_{\max}$), periode *swell* ($T_p$), arah gelombang, dan jam puncak per segmen pantai. | Angka $H_s$ sering disalahartikan sebagai gelombang tertinggi; peta statis tidak menunjukkan jam puncak per koridor. | **Babak 2 (*Sorot Pesisir*)** menampilkan rentang puncak per koridor pantai + klik lokasi untuk meteogram 16 hari + peringatan $H_{\max} \approx 1{,}86\,H_s$. |
| **C. Peneliti Kelautan, Jurnalis Sains & Pemerhati Lingkungan** | Butuh grafik anomali suhu permukaan laut (*SST anomaly*) historis sejak 1982, ambang *Marine Heatwave* (risiko pemutihan karang & penguatan badai), dan transparansi metodologi. | Data NetCDF/GRIB mentah sulit diolah cepat; gambar statis tidak bisa diklik atau diganti wilayahnya. | **Pilar 2 (Grafik Spaghetti OISST v2.1)** interaktif dengan tahun pembanding El NiÃ±o/IOD, peta penyangga 75 km, dan kutipan sumber terbuka. |

---

## 4. Spesifikasi Pengalaman Inti (3 Pilar)

### Pilar 1 â€” Gelombang & Sorot Pesisir *(Replikasi + Peningkatan Video StormCat5)*
- **Babak 1 (Medan Gelombang Dinamis):**
  - Peta penuh layar (*viewport* $\ge 80\%$) berlatar daratan gelap arang (`#0E1216`) agar kontur warna gelombang (`0,5 m` hingga `8,0+ m`) menonjol tajam.
  - Animasi temporal mulus 60 fps selama 5â€“7 hari (langkah 3-jam) menggunakan interpolasi shader WebGL2.
  - Kartu judul siaran mengambang (kiri atas), jam prakiraan hidup WIB/UTC (kiri bawah), dan bilah legenda + kontrol waktu di bawah.
  - Interaksi instan: arahkan kursor (*hover*) untuk melihat nilai $H_s$, periode $T_p$, dan arah; klik titik laut mana saja untuk membuka laci meteogram 16 hari (didukung Open-Meteo Marine).
- **Babak 2 (*Mode Ringkasan Pesisir* / *Coastal Climax*):**
  - Dipicu lewat tombol **"Sorot Pesisir"** atau otomatis di akhir putaran **Mode Cerita 20 Detik**.
  - Lapisan raster lautan meredup halus menjadi ~22â€“25% opasitas; pita koridor pantai bercahaya menyala secara berurutan (misalnya: *Barat Acehâ€“Mentawai*, *Selatan Bantenâ€“Sukabumi*, *Selatan DIYâ€“Pacitan*, *Selat Baliâ€“Lombok*, *Laut Natuna Utara*, serta preset global *US West Coast: WA / OR / N.CA / C.CA / S.CA*).
  - Setiap koridor menampilkan kartu panggilan (*callout*) otomatis: nama segmen, rentang tinggi puncak ($H_s$), dan hari/jam puncak.

### Pilar 2 â€” Anomali Suhu Laut & *Marine Heatwave* *(Replikasi + Peningkatan Gambar US Stormwatch)*
- Halaman/tab editorial **Anomali Laut** berlatar kertas arsip hangat (`#F7F5EE`).
- **Grafik Spaghetti Klimatologi (1982â€“sekarang vs rata-rata 1991â€“2020):**
  - Seluruh tahun historis digambar sebagai garis abu-abu tipis beropasitas rendah sehingga membentuk "pita variabilitas alami".
  - 3â€“4 tahun benchmark ekstrem diberi warna terpisah (contoh Indonesia: `1997`, `2015`, `2019`, `2023`; contoh California: `1997`, `2014`, `2015`).
  - Tahun berjalan digambar dengan garis merah tua tebal, titik penutup (*terminal dot*), dan nilai terbaru (`+X,X Â°C / +Y,Y Â°F`, tanggal).
  - Deteksi otomatis rekor lama langsung di dalam grafik (*"Rekor lama +... pada ..."*).
  - **Peta sisipan (*inset map*)** tepat di dalam kanvas grafik yang memperlihatkan poligon zona penyangga 75 km pesisir tempat rata-rata dihitung.
  - Interaktif: *hover* lintas hari membandingkan anomali tahun berjalan vs tahun terpanas historis, tombol tukar satuan `Â°C` / `Â°F`, dan pemilih wilayah laut (WPP/koridor Indonesia + California Benchmark).
  - Penjelasan status ekologis otomatis menggunakan definisi **Hobday dkk. (2016)** (ambang persentil ke-90 $\ge 5$ hari berturut-turut: Kategori Iâ€“IV *Moderate* s.d. *Extreme*).

### Pilar 3 â€” Jembatan Masyarakat ("3-Detik Paham" & Mesin Berbagi)
- **Penerjemah Risiko Bahasa Awam:** Setiap pembacaan $H_s$ otomatis diterjemahkan ke skala keselamatan pelayaran/pantai Indonesia (Tenang, Rendah, Sedang, Tinggi, Sangat Tinggi, Ekstrem) lengkap dengan implikasi praktis (perahu nelayan, tongkang, kapal feri, aktivitas renang pantai).
- **Pemilih Cepat *"Cek Pantai / Wilayah Saya"*:** Dropdown atau pil cepat 8â€“10 koridor pesisir Indonesia + preset global.
- **Mesin Ekspor Kartu Siap Sebar:** Satu tombol **"Unduh Kartu Laporan"** merender tampilan peta gelombang atau grafik *Marine Heatwave* saat ini menjadi gambar PNG bersih beresolusi tinggi (`16:9` untuk X/presentasi atau `4:5` untuk IG/status WhatsApp) lengkap dengan judul, tanggal data, legenda, dan atribusi sumber.

---

## 5. Metrik Keberhasilan (*North Star* & *Guardrails*)

| Kategori | Metrik | Target V1 |
| --- | --- | --- |
| **North Star** | *Meaningful Ocean Sessions* per minggu (pengguna memutar timeline $\ge 5$ detik, membuka Sorot Pesisir, atau mengeksplorasi grafik MHW) | $\ge 60\%$ dari total pengunjung berinteraksi aktif |
| **Viralitas Organik** | Rasio klik/unduh **Kartu Laporan PNG** atau bagikan tautan | $\ge 8\%$ dari sesi aktif |
| **Kecepatan Persepsi** | *First Contentful Paint* (FCP) & waktu muat frame gelombang perdana pada koneksi 4G | FCP $< 1{,}5\text{ detik}$; frame pertama $< 2{,}5\text{ detik}$ |
| **Keandalan Data (*Guardrail*)** | Kesegaran data prakiraan gelombang & SST harian | Keterlambatan prakiraan $< 9\text{ jam}$; SST $< 48\text{ jam}$ (OISST NRT) |
| **Keselamatan Publik (*Guardrail*)** | Kepatuhan atribusi & penafian resmi BMKG Maritim | $100\%$ tampilan dan kartu ekspor mencantumkan sumber model & tautan rujukan BMKG |

---

## 6. Cakupan Bertahap (MVP â†’ V1 â†’ V2) & *Non-Goals*

| Tahap | Cakupan Fitur |
| --- | --- |
| **MVP (Akhir Minggu 2)** | `apps/ocean` lokal + pipeline GFS-Wave Indonesia & US West Coast, animasi WebGL2 60 fps Babak 1, tombol Babak 2 (*Sorot Pesisir* + label puncak), dan klik titik untuk detail Open-Meteo. |
| **V1 Peluncuran (Akhir Minggu 5)** | Tambah Pilar 2 (grafik spaghetti NOAA OISST v2.1 1982â€“sekarang + inset map), *Mode Cerita 20 Detik*, penerjemah risiko awam, mode aman buta warna Crameri, ekspor kartu PNG, deploy `ocean.transbulent.id`, dan kartu integrasi di `transbulent.id`. |
| **V2 (Pasca-Luncur)** | Upgrade resolusi ke Copernicus CMEMS `1/12Â°` (~9 km), partikel vektor arah gelombang GPU, lapisan *King Tide / Pasang Surut & Potensi Rob*, perbandingan multi-model (GFS vs MFWAM), dan ekspor klip video WebM/MP4 langsung di browser. |

### *Non-Goals* (Hal yang Sengaja Tidak Dilakukan pada V1)
- **Bukan sistem peringatan dini resmi negara:** `ocean.transbulent.id` adalah alat visualisasi ilmiah & literasi publik, **bukan pengganti peringatan resmi BMKG Maritim / NOAA NWS**.
- **Tidak membangun backend server Python/TiTiler 24 jam:** Seluruh pemrosesan grid berat dipindah ke batch terjadwal agar biaya tetap mendekati nol dan bebas perawatan VPS.
- **Tidak menyediakan akun berbayar atau fitur komunitas berat di V1:** Fokus penuh pada keandalan visualisasi, kecepatan muat, dan daya bagikan.

---

## 7. Lima Keputusan Pemilik Sebelum Fase 1

Mohon konfirmasi 5 poin berikut sebelum penulisan kode dimulai:

1. **Cakupan Peta Awal (V1):** Apakah V1 memprioritaskan **Indonesia Penuh + 1 Preset Global (US West Coast / California)** sebagai pembanding, atau **Global Penuh** sekaligus (konsekuensi ukuran tekstur lebih besar)? *(Rekomendasi PM: Indonesia Penuh + Preset US West Coast).*
2. **Akses Publik vs Gerbang Login:** Apakah `ocean.transbulent.id` dibuka **publik tanpa login** seperti `fire.transbulent.id` dan `quake.transbulent.id`, atau memakai gerbang autentikasi `shared-auth` seperti `evans.transbulent.id`? *(Rekomendasi PM: Publik penuh agar bisa viral dan dibagikan masyarakat).*
3. **Prioritas Pembangunan Fitur:** Apakah kita meluncurkan **Pilar 1 (Gelombang + Sorot Pesisir)** lebih dulu sebagai rilis awal lalu menyusul **Pilar 2 (Grafik Marine Heatwave)** 1 minggu kemudian, atau rilis serentak keduanya di V1? *(Rekomendasi PM: Rilis berurutan atau V1 serentak dengan 5 minggu total).*
4. **Format Berbagi di V1:** Untuk V1, apakah cukup **Kartu Gambar PNG (16:9 & 4:5) + Tautan Mode Cerita 20 Detik**, sementara ekspor klip video WebM/MP4 ditunda ke V2? *(Rekomendasi PM: Ya, PNG + Mode Cerita di V1, video di V2).*
5. **Pintu Masuk di `transbulent.id`:** Apakah di beranda `transbulent.id` cukup ditambahkan **kartu sorotan menuju `ocean.transbulent.id`**, atau perlu juga rute `/ocean` di `transbulent.id` yang langsung mengalihkan/memuat pratinjau?
