# Game Kuis

Game kuis multiplayer berbasis web. Host membuat room, teman join dari HP/PC masing-masing pakai QR atau kode room, lalu semua menjawab bersamaan.

## Cara main

1. Host buka halaman game, isi nama, pilih avatar, kategori, dan jumlah soal, lalu klik **Buat Room**.
2. Teman scan QR di lobby host (atau buka link yang sama lalu masukkan kode room), isi nama + avatar, klik **Gabung**.
3. Setelah semua masuk, host klik **Mulai Kuis**.
4. Host tetap membuka room selama permainan berlangsung.

## Aturan

- Bank soal: 700 soal, 7 kategori (Matematika, Geografi Dunia, Sains dan Kimia, Bahasa Inggris, Kosakata Indonesia, Teknologi dan Komputer, Logika dan Pola Angka), plus mode Campuran.
- 15 detik per soal, semua pemain menjawab bersamaan.
- Poin per soal maksimal 110: jawaban benar dapat 50 poin dasar + sampai 60 poin kecepatan.
- Habis tiap soal, leaderboard tampil lalu soal berikutnya mulai otomatis.
- Di akhir ada podium juara 1-3.

## Teknologi

Halaman statis (HTML/CSS/JS) dengan koneksi peer-to-peer antar browser (PeerJS). Host menjadi pusat room selama permainan; tidak ada server game khusus.
