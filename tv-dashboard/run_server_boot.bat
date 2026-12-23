@echo off
REM Started by Windows Task Scheduler when the PC turns on (no login needed).
REM Runs only the dashboard server (no window). Messages go to logs\server.log.
REM If the server ever stops (error, crash), it is started again within a minute.
cd /d "%~dp0"
REM The scheduled task itself ends right away (Windows stops tasks that run longer than 3 days);
REM the server loop below keeps running on its own.
if /i "%~1"=="loop" goto main
start "TV server boot" /b cmd /c ""%~f0" loop"
exit /b 0
:main
REM Korean messages in the log: always UTF-8 (otherwise Python crashes when writing to the log file)
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "PY=python"
if exist "%~dp0python\python.exe" set "PY=%~dp0python\python.exe"
if not exist "%~dp0logs" mkdir "%~dp0logs"
:again
REM Already answering (e.g. started by start_tv.bat)? Then just check again in a minute.
where curl >nul 2>nul && curl -s -o nul http://localhost:8080/api/config && goto later
echo ==== %date% %time% server start >> "%~dp0logs\server.log"
"%PY%" server.py >> "%~dp0logs\server.log" 2>&1
echo ==== %date% %time% server stopped (code %errorlevel%) >> "%~dp0logs\server.log"
:later
REM wait about 60 seconds (ping works without a console window; timeout does not)
ping -n 61 127.0.0.1 >nul
goto again
