@echo off
cd /d "%~dp0"
title Phone VR BeamNG Wi-Fi
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js non e' installato. Scaricalo da https://nodejs.org
  pause
  exit /b 1
)
if not exist "node_modules\ws" (
  echo Installo i componenti...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
node server.js --wifi
if errorlevel 1 pause
