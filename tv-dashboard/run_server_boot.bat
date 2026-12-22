@echo off
REM Started by Windows Task Scheduler when the PC turns on (no login needed).
REM Runs only the dashboard server (no window). Messages go to logs\server.log.
cd /d "%~dp0"
set "PY=python"
if exist "%~dp0python\python.exe" set "PY=%~dp0python\python.exe"
if not exist "%~dp0logs" mkdir "%~dp0logs"
REM Already running (e.g. started by start_tv.bat)? Then do nothing.
where curl >nul 2>nul && curl -s -o nul http://localhost:8080/api/config && exit /b
echo ==== %date% %time% server start >> "%~dp0logs\server.log"
"%PY%" server.py >> "%~dp0logs\server.log" 2>&1
