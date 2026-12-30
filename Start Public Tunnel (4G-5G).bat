@echo off
title iDroidStack — 4G/5G Public HTTPS Tunnel
cd /d "%~dp0"
echo ============================================================
echo   Starting Free 4G/5G Public HTTPS Tunnel (localhost.run)
echo   Copy the https://xxxx.lhr.life URL shown below
echo   and paste it inside your iDroidStack iPhone app!
echo ============================================================
echo.
ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -R 80:localhost:3000 nokey@localhost.run
pause
