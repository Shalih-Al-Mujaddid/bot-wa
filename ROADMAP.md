# Roadmap pengembangan bot-wa

Arah produk: bot WhatsApp serbaguna untuk penggunaan publik, dengan hak owner/admin tetap dilindungi.

## Prinsip keselamatan perubahan
- Jangan menimpa atau menghapus `.env`, `data/bot.db`, atau `data/session/`.
- Satu instance WhatsApp per sesi; jangan menambah replica bot.
- Perubahan melalui branch dan Pull Request, lalu cek sintaks/build sebelum deploy.
- Jangan mengaktifkan fitur publik sebelum rate limit dan batas beban aktif.

## Tahap 1 — Stabilitas dan akses publik (sedang dikerjakan)
- [x] Tambah mode akses publik melalui `PUBLIC_ACCESS`; command owner tetap owner-only.
- [x] Tambah antrean AI global dengan concurrency dan panjang antrean terbatas.
- [ ] Aktifkan persistent volume Railway pada `/data` setelah memastikan alur migrasi sesi/database.
- [ ] Uji koneksi WhatsApp, DM AI, AI di grup via reply, dan command owner.

## Tahap 2 — AI yang lebih tangguh
- [ ] Failover intent classifier ke provider berikutnya.
- [ ] Cooldown provider yang sedang gagal dan retry terukur.
- [ ] Batas pemakaian AI per nomor dan perlindungan biaya/kuota.
- [ ] Metrik pemakaian provider, latensi, antrean, dan error tanpa mencatat isi chat sensitif.

## Tahap 3 — Operasional dan admin
- [ ] Dashboard status provider, antrean, pengguna aktif, dan kesehatan server.
- [ ] Pengaturan fitur dan limit dari panel admin dengan autentikasi kuat.
- [ ] Backup otomatis database dan sesi terenkripsi, serta prosedur restore teruji.

## Tahap 4 — Fitur serbaguna
- [ ] Audit command, hak akses, dan moderasi grup.
- [ ] Perbaikan/tes downloader audio dan pencarian media.
- [ ] Game, poin, leaderboard, welcome, antilink, dan auto-reply.
- [ ] Dokumentasi command publik dan owner.

## Tahap 5 — Uji skala dan rilis
- [ ] Uji beban antrean dan batas per pengguna.
- [ ] Uji restart/redeploy tanpa kehilangan database atau sesi.
- [ ] Uji regresi seluruh command sebelum rilis.
