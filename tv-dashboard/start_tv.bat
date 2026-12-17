@echo off
REM TV dashboard: starts the server and opens Edge full screen.
REM Uses the bundled python\python.exe (offline package) if present, otherwise python from PATH.
cd /d "%~dp0"
set "PY=python"
if exist "%~dp0python\python.exe" set "PY=%~dp0python\python.exe"
start "TV server" /min "%PY%" server.py
timeout /t 4 /nobreak >nul
start "" msedge --kiosk http://localhost:8080 --edge-kiosk-type=fullscreen --no-first-run
