// Konfigurasi PM2: restart otomatis, anti memory-leak, jalan setelah reboot VPS
module.exports = {
  apps: [
    {
      name: 'wa-bot',
      script: 'src/index.js',
      cwd: __dirname,
      autorestart: true,
      max_restarts: 1000,
      min_uptime: '30s',
      exp_backoff_restart_delay: 2000, // jeda restart naik bertahap jika crash terus
      max_memory_restart: '400M',
      kill_timeout: 5000,
      // Exit code 2 = sesi logout / konfigurasi salah -> JANGAN restart otomatis
      stop_exit_codes: [2],
      time: true,
      env: { NODE_ENV: 'production' },
    },
  ],
};
