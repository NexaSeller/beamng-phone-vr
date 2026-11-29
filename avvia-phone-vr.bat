@echo off
cd /d "%~dp0"
title Phone VR BeamNG
where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo Node.js non e' installato. Scaricalo da https://nodejs.org e riavvia BeamNG.
  echo.
  pause
  exit /b 1
)
if not exist "node_modules\ws" (
  echo Installo i componenti, ci vuole un minuto...
  call npm install
  if errorlevel 1 (
    echo.
    echo Installazione non riuscita.
    pause
    exit /b 1
  )
)
node server.js
if errorlevel 1 pause
