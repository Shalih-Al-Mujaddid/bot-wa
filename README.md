# WA Whitelist Bot (Node.js + Baileys)

Bot WhatsApp dengan **akses whitelist berbasis nomor HP**. Hanya nomor yang terdaftar di database
(SQLite) yang bisa memakai bot. Nomor baru **tidak** otomatis dapat akses. Hanya owner yang bisa
menambah/menghapus akses.

## Fitur

| Perintah | Siapa | Fungsi |
|---|---|---|
| `.menu` | Terdaftar + Owner | Menu (bagian owner hanya tampil untuk owner) |
| `.ping`, `.info` | Terdaftar + Owner | Cek status bot |
| `.addakses 628xxx [label]` | Owner | Tambah nomor ke whitelist |
| `.delakses 628xxx` | Owner | Hapus nomor dari whitelist |
| `.listakses [halaman]` | Owner | Lihat semua nomor terdaftar |
| `.logakses` | Owner | Riwayat penambahan/penghapusan akses |

Keamanan yang sudah ada:

- **Fail-closed**: jika identitas pengirim tidak bisa dipastikan (mis. ID `@lid` tanpa nomor asli), pesan ditolak.
- **Validasi nomor**: hanya angka, 8–15 digit, `08xx` otomatis jadi `628xx`, dan nomor dicek ke WhatsApp saat `.addakses`.
- **Nomor tak terdaftar diabaikan total** (tidak dibalas) → tidak bisa di-spam, tidak ketahuan bot aktif. Bisa diubah lewat `DENY_REPLY=true`.
- **Owner ada di `.env`**, bukan di database → tidak bisa dihapus lewat `.delakses`, dan tidak bisa ditambah lewat chat.
- **Rate limit** per pengguna, **audit log** perubahan akses, query database memakai *prepared statement*.
- **Auto-reconnect** dengan backoff, **watchdog** (restart proses jika putus >5 menit), dan **PM2** untuk restart otomatis.

## Struktur

```
wa-whitelist-bot/
├─ src/            index.js (bot), commands.js, db.js, config.js, utils.js, adminApi.js
├─ scripts/        akses.js (CLI kelola akses), backup.js (backup DB + sesi)
├─ data/           (dibuat otomatis) bot.db, session/, backups/   ← JANGAN dibagikan
├─ Dockerfile      image produksi (Node 20 + font + healthcheck)
├─ docker-compose.yml   jalankan via Docker dengan volume ./data
├─ railway.toml / render.yaml / fly.toml / Procfile   konfigurasi cloud PaaS
├─ .env.example    template konfigurasi
├─ ecosystem.config.js   konfigurasi PM2 (auto-restart)
└─ start.bat       jalankan di Windows dengan auto-restart
```

## Konsep penting: siapa "bot" dan siapa "owner"?

- **Nomor bot** = akun WhatsApp yang di-login oleh program ini. **Disarankan pakai nomor cadangan/khusus**, bukan nomor utama.
- **Owner** = nomor Anda (di `OWNER_NUMBERS`). Owner mengirim `.addakses` ke **nomor bot** dari WhatsApp pribadinya.
- Pengguna lain cukup chat ke nomor bot. Karena ini WhatsApp biasa, bot bisa dipakai dari **HP maupun laptop**
  (WhatsApp Web / Desktop) — tidak perlu instalasi apa pun di sisi pengguna.
- Jika owner = nomor bot yang sama, kirim perintah lewat chat "Pesan ke diri sendiri" atau chat/grup mana pun
  (pesan Anda sendiri dikenali sebagai owner).

---

## A. Instalasi di Windows 10 (untuk uji coba)

1. Pasang **Node.js LTS 20 atau 22** → https://nodejs.org (centang opsi default).
2. Pasang **Git for Windows** → https://git-scm.com/download/win (**wajib**: salah satu dependensi Baileys diunduh lewat git).
3. Ekstrak folder project, buka folder tersebut → klik bar alamat → ketik `cmd` → Enter.
4. Jalankan:
   ```bat
   npm install
   copy .env.example .env
   notepad .env
   ```
5. Di `.env` isi minimal `OWNER_NUMBERS=628xxxxxxxxxx` (nomor Anda). Untuk login tanpa scan QR, isi juga
   `PAIRING_NUMBER=` dengan nomor bot.
6. Jalankan: `npm start` (atau klik dua kali `start.bat` — otomatis restart jika crash).
7. Login WhatsApp bot:
   - **QR**: HP bot → WhatsApp → *Perangkat tertaut* → *Tautkan perangkat* → scan QR di terminal.
   - **Pairing code** (jika `PAIRING_NUMBER` diisi): *Perangkat tertaut* → *Tautkan dengan nomor telepon* → masukkan kode 8 karakter yang tampil di terminal.
8. Setelah muncul `✅ Terhubung`, kirim `.menu` dari nomor owner ke nomor bot.

> Jika `npm install` gagal pada `better-sqlite3`: pasang *Visual Studio Build Tools* (workload "Desktop development with C++") lalu ulangi, atau pakai Node.js LTS versi 20/22.

---

## B. Hosting 24 jam di VPS (Ubuntu 22.04 / 24.04)

Spesifikasi cukup: 1 vCPU, 1 GB RAM (tambahkan swap 1 GB jika RAM 512 MB). Bot tidak membuka port masuk,
cukup port SSH.

### 1. Siapkan server (login sebagai root pertama kali)
```bash
adduser bot                      # buat user biasa (jangan jalankan bot sebagai root)
usermod -aG sudo bot
ufw allow OpenSSH && ufw enable  # firewall: hanya SSH
apt update && apt install -y git curl unzip build-essential
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt install -y nodejs
npm install -g pm2
```
Setelah itu login sebagai `bot` (`ssh bot@IP_VPS`). Disarankan pakai SSH key dan matikan login password.

### 2. Upload project
Dari Windows (PowerShell), di folder tempat file zip berada:
```powershell
scp wa-whitelist-bot.zip bot@IP_VPS:~
```
Di VPS:
```bash
unzip wa-whitelist-bot.zip && cd wa-whitelist-bot
cp .env.example .env && nano .env && chmod 600 .env
npm install --omit=dev
```

### 3. Login pertama (sekali saja)
Isi `PAIRING_NUMBER` di `.env` (nomor bot) agar tidak perlu scan QR dari terminal VPS:
```bash
node src/index.js
```
Masukkan kode pairing di HP bot. Setelah `✅ Terhubung`, tekan `Ctrl+C`. Sesi tersimpan di `data/session/`.

### 4. Jalankan permanen dengan PM2 (auto-restart)
```bash
pm2 start ecosystem.config.js
pm2 save
pm2 startup          # salin & jalankan perintah sudo yang ditampilkan → bot hidup lagi setelah reboot VPS
pm2 install pm2-logrotate   # cegah log membengkak
```
Perintah harian: `pm2 status`, `pm2 logs wa-bot`, `pm2 restart wa-bot`, `pm2 stop wa-bot`.

Restart otomatis terjadi pada tiga lapis: (1) reconnect internal dengan backoff, (2) watchdog proses,
(3) PM2 + `pm2 startup` saat crash/reboot. Bot **sengaja tidak** di-restart bila sesi di-logout dari HP
atau `.env` salah (exit code 2) supaya tidak looping — lihat log lalu login ulang.

### 5. Backup otomatis (harian)
```bash
crontab -e
# tambahkan (ganti path node dengan hasil `which node`):
0 3 * * * cd /home/bot/wa-whitelist-bot && /usr/bin/node scripts/backup.js >> data/backup.log 2>&1
```
7 backup terakhir disimpan di `data/backups/`. Untuk keamanan lebih, salin berkala ke penyimpanan lain
**dalam keadaan terenkripsi**, karena backup berisi kredensial sesi WhatsApp.

### Memperbarui bot
Ganti file di `src/`, lalu `pm2 restart wa-bot`. Folder `data/` dan `.env` jangan ditimpa.

---

## B2. Hosting Online via Docker & Cloud PaaS (Railway / Fly.io / Render / Koyeb)

Project ini sudah dilengkapi `Dockerfile`, `docker-compose.yml`, `railway.toml`, `render.yaml`, `fly.toml`, dan server HTTP bawaan (`0.0.0.0:$PORT`, endpoint `/health`) agar bot tetap hidup 24 jam di luar localhost.

### Syarat wajib agar bot WhatsApp awet di Cloud:
1. **Persistent Volume wajib dipasang** ke `/data` (set `DATA_DIR=/data`). Tanpa disk persisten, `bot.db` (daftar whitelist) dan `session/` (login WhatsApp) akan hilang tiap redeploy.
2. **Jangan jalankan >1 replika** (gunakan 1 instance saja; dua instance dengan sesi sama akan saling menendang `440 connectionReplaced`).
3. **Matikan sleep / auto-stop**: paket gratis yang menidurkan container saat idle (mis. Render Free Web Service) akan memutus koneksi WhatsApp. Gunakan VPS, Fly.io (`min_machines_running = 1`), Railway, atau layanan always-on lainnya.
4. **Hentikan bot di laptop/PC** sebelum login ulang di server cloud dengan nomor bot yang sama.

### Opsi 1: Docker Compose (VPS / Server sendiri)
```bash
cp .env.example .env
# Edit .env: isi OWNER_NUMBERS, PAIRING_NUMBER (disarankan), ADMIN_API_ENABLED=true, ADMIN_API_TOKEN=...
docker compose up -d --build
docker compose logs -f wa-bot
```

### Opsi 2: Railway (`railway.toml`)
1. Push repo ke GitHub (pastikan `.env` dan `data/` tidak ter-commit — sudah di `.gitignore`).
2. Buat project baru di Railway → **Deploy from GitHub repo** (otomatis memakai `Dockerfile` dan `railway.toml`).
3. Tambahkan **Volume** dan mount ke `/data`.
4. Isi Variables: `OWNER_NUMBERS`, `PAIRING_NUMBER`, `DATA_DIR=/data`, `ADMIN_API_ENABLED=true`, `ADMIN_API_TOKEN=<acak >=24 karakter>`.
5. Buka URL publik Railway Anda → `/panel`, masukkan `ADMIN_API_TOKEN` untuk melihat **kode pairing / QR** dan mengelola whitelist.

### Opsi 3: Fly.io (`fly.toml`)
```bash
fly launch --no-deploy
fly volumes create wa_data --region sin --size 1
fly secrets set OWNER_NUMBERS=628xxx PAIRING_NUMBER=628xxx ADMIN_API_ENABLED=true ADMIN_API_TOKEN=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
fly deploy
```

### Opsi 4: Render (`render.yaml`)
1. Hubungkan repo ke Render Blueprint (membutuhkan paket Starter agar mendukung Persistent Disk `/data` dan tidak sleep).
2. Isi `OWNER_NUMBERS` dan `PAIRING_NUMBER` di environment variables, lalu deploy.

### Opsi 5: ClawCloud Run (Gratis tanpa kartu kredit)
Repo ini sudah memiliki `.github/workflows/docker.yml` yang otomatis mem-build Docker image ke `ghcr.io/<username>/<repo>:latest` setiap push ke `main`/`master`.
1. Login ke GitHub lewat CLI lalu buat & push repo:
   ```powershell
   gh auth login
   gh repo create wa-whitelist-bot --public --source=. --remote=origin --push
   ```
2. Tunggu GitHub Actions selesai (tab **Actions** di GitHub). Setelah selesai, buka tab **Packages** → klik package `wa-whitelist-bot` → **Package settings** → ubah visibility menjadi **Public**.
3. Login ke `run.claw.cloud` dengan akun GitHub (akun >180 hari mendapat kredit $5/bulan berulang) → **App Launchpad → Create App**:
   - **Image Name:** `ghcr.io/USERNAME_GITHUB/wa-whitelist-bot:latest`
   - **CPU / Memory:** `0.2` vCPU / `512` Mi (cukup agar tetap masuk kuota $5/bulan)
   - **Network Port:** `3030` (aktifkan Public Access)
   - **Local Storage (Volume):** mount path `/data` (size `1` GiB)
   - **Environment Variables:** `DATA_DIR=/data`, `HOST=0.0.0.0`, `PORT=3030`, `OWNER_NUMBERS=628xxx`, `PAIRING_NUMBER=628xxx`, `ADMIN_API_ENABLED=true`, `ADMIN_API_TOKEN=<min 24 karakter>`
4. Setelah deploy aktif, buka `https://DOMAIN_CLAWCLOUD/panel`, masukkan `ADMIN_API_TOKEN`, lalu lihat **Pairing Code / QR** untuk menautkan WhatsApp.

---

## C. Mengelola akses & status dari jarak jauh

**1. Lewat WhatsApp (paling mudah)** — dari HP atau laptop mana pun, kirim dari nomor owner ke nomor bot:
```
.addakses 6288242311963 sitampanzen
.delakses 628123456789
.listakses
```

**2. Lewat SSH (jika WhatsApp bermasalah)**
```bash
ssh bot@IP_VPS
cd wa-whitelist-bot
node scripts/akses.js add 6288242311963 sitampanzen
node scripts/akses.js del 628123456789
node scripts/akses.js list
node scripts/akses.js log
```
Perubahan langsung berlaku tanpa restart bot.

**3. Lewat Panel Web & API HTTP (publik / 0.0.0.0)**
- Endpoint publik (tanpa data sensitif):
  - `GET /` atau `GET /health` → status healthcheck JSON (`200 OK`)
  - `GET /panel` → dashboard web untuk melihat status koneksi, QR/Pairing Code, dan kelola whitelist
- Endpoint terproteksi (wajib `ADMIN_API_ENABLED=true` dan `ADMIN_API_TOKEN` ≥ 24 karakter, buat dengan `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`):
  - `GET /status` → status bot & jumlah akses
  - `GET /auth` → kode pairing & QR code (SVG/string) untuk tautkan WhatsApp dari jarak jauh
  - `GET /access`, `POST /access`, `DELETE /access/:number` → kelola whitelist

Contoh akses via `curl` ke domain cloud atau IP server:
```powershell
curl.exe -H "Authorization: Bearer TOKEN" https://DOMAIN_ANDA/status
curl.exe -H "Authorization: Bearer TOKEN" https://DOMAIN_ANDA/access
curl.exe -X POST -H "Authorization: Bearer TOKEN" -H "Content-Type: application/json" -d "{\"number\":\"628123456789\",\"label\":\"Budi\"}" https://DOMAIN_ANDA/access
curl.exe -X DELETE -H "Authorization: Bearer TOKEN" https://DOMAIN_ANDA/access/628123456789
```
> Jika dijalankan di PC lokal dan ingin sementara diakses dari internet tanpa deploy ke cloud, Anda bisa mengarahkan tunnel aman (mis. `cloudflared tunnel --url http://127.0.0.1:3030`) ke server HTTP bot — **jangan** buka router/port tanpa HTTPS & `ADMIN_API_TOKEN` yang kuat.

---

## D. Keamanan sesi & data

- Folder `data/session/` = **kunci akun WhatsApp bot**. Siapa pun yang memilikinya bisa mengambil alih bot. Jangan di-commit, jangan dikirim, izin `700` (otomatis di Linux).
- `.env` berisi token → `chmod 600 .env`. File `.gitignore` sudah mengecualikan `.env` dan `data/`.
- Jalankan sebagai user biasa, aktifkan `ufw`, pakai SSH key, dan jangan buka port API admin ke publik.
- Jika curiga sesi bocor: di HP bot buka *Perangkat tertaut* → keluar dari perangkat, lalu hapus `data/session/` dan login ulang.
- Hanya jalankan **satu** instance per sesi (menjalankan di laptop dan VPS sekaligus dengan sesi yang sama akan saling menendang).
- Pindah dari laptop ke VPS: lebih mudah login ulang di VPS (pairing code) daripada menyalin folder sesi.

## E. Troubleshooting

| Masalah | Solusi |
|---|---|
| `npm install` error git / libsignal | Pasang Git, buka terminal baru, ulangi |
| Owner dibalas "tidak punya akses" / diabaikan | Cek `OWNER_NUMBERS` (format `62…`, tanpa `+`). Lihat log: baris `DITOLAK 628…` menunjukkan nomor yang terbaca bot |
| Log "Pengirim tidak dapat diverifikasi" | WhatsApp mengirim ID `@lid` tanpa nomor asli. Update Baileys (`npm update @whiskeysockets/baileys`) |
| Kode `401 loggedOut` | Sesi dikeluarkan dari HP. Hapus `data/session`, login ulang |
| Kode `440 connectionReplaced` | Ada instance lain memakai sesi yang sama. Matikan yang lain |
| Bot tidak merespons sama sekali | `pm2 logs wa-bot`, cek koneksi internet VPS |

## F. Catatan penting

- Baileys adalah library **tidak resmi**. WhatsApp bisa membatasi/memblokir nomor yang dianggap bot. Gunakan nomor cadangan,
  jangan kirim pesan massal/tidak diminta, dan biarkan `DENY_REPLY=false`.
- Untuk penggunaan bisnis berskala besar, pertimbangkan **WhatsApp Business Platform (Cloud API)** resmi.
