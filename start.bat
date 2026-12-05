@echo off
title WA Whitelist Bot
cd /d "%~dp0"
:loop
node src/index.js
if %errorlevel%==2 (
  echo.
  echo [!] Bot berhenti permanen (sesi logout / konfigurasi salah). Periksa pesan di atas.
  pause
  exit /b 2
)
echo.
echo [!] Bot terputus. Restart otomatis dalam 5 detik... (tutup jendela ini untuk berhenti)
timeout /t 5 /nobreak >nul
goto loop
