@echo off
title iDroidStack — Android Engine Server
cd /d "%~dp0"
if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
)
echo Starting iDroidStack server...
node server/index.js
pause
