@echo off
title iDroidStack — 4G/5G Public HTTPS Tunnel
cd /d "%~dp0"
echo ========================================================
echo   Starting Free Cloudflare Public Tunnel (4G/5G Access)
echo   Copy the https://xxxx.trycloudflare.com link below
echo   and paste it inside your iDroidStack iPhone app!
echo ========================================================
echo.
if exist "tools\cloudflared.exe" (
  "tools\cloudflared.exe" tunnel --url http://localhost:3000
) else (
  cloudflared tunnel --url http://localhost:3000
)
pause
