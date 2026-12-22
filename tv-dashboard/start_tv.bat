@echo off
REM TV dashboard: starts the server and opens Edge full screen.
REM Uses the bundled python\python.exe (offline package) if present, otherwise python from PATH.
cd /d "%~dp0"
set "PY=python"
if exist "%~dp0python\python.exe" set "PY=%~dp0python\python.exe"
REM If the server is already running (started at power-on by install_boot_task.bat), just open Edge.
where curl >nul 2>nul && curl -s -o nul http://localhost:8080/api/config && goto open
REM Close a server left running from before (old version), then start a fresh one.
taskkill /f /t /fi "WINDOWTITLE eq TV server*" >nul 2>nul
REM The server window stays open if the server stops, so the error message can be read.
start "TV server" /min cmd /k ""%PY%" server.py"
REM Wait until the server answers (up to 60 seconds) before opening Edge.
where curl >nul 2>nul || (timeout /t 10 /nobreak >nul & goto open)
set /a N=0
:wait
curl -s -o nul http://localhost:8080/api/config && goto open
set /a N+=1
if %N% GEQ 30 goto fail
timeout /t 2 /nobreak >nul
goto wait
:fail
echo.
echo  The dashboard server did not start.
echo  Open the "TV server" window on the taskbar and send a photo of the message.
echo.
pause
exit /b
:open
start "" msedge --kiosk http://localhost:8080 --edge-kiosk-type=fullscreen --no-first-run
