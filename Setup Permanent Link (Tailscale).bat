@echo off
title iDroidStack — Permanent Free Link Setup (Tailscale)
echo ==============================================================
echo   Installing Tailscale (100%% Free Permanent Link — No Card!)
echo   1. Click YES on Windows permission popup if asked.
echo   2. Sign in with your Gmail in the browser window that opens.
echo   3. Install "Tailscale" app on iPhone & sign in with SAME Gmail.
echo   4. Your permanent link will be shown below!
echo ==============================================================
echo.
where tailscale >nul 2>nul
if %errorlevel% neq 0 (
  winget install --id Tailscale.Tailscale --accept-package-agreements --accept-source-agreements
)
echo.
echo Starting Tailscale login...
"C:\Program Files\Tailscale\tailscale.exe" up
echo.
echo ==============================================================
echo   YOUR PERMANENT FOREVER LINK (Never expires, works on 4G/5G):
for /f "tokens=1" %%i in ('"C:\Program Files\Tailscale\tailscale.exe" ip -4') do (
  echo   http://%%i:3000
)
echo ==============================================================
echo   (Enabling automatic HTTPS via Tailscale Serve...)
"C:\Program Files\Tailscale\tailscale.exe" serve --bg 3000
"C:\Program Files\Tailscale\tailscale.exe" serve status
echo ==============================================================
pause
