@echo off
REM Double-click to mail the newest schedule Excel to the dashboard right now (even if it did not change).
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0send_schedule.ps1" -Force
if errorlevel 1 (echo. & echo  Not sent. Send a photo of this window. & pause & exit /b)
echo.
echo  Sent - check Outlook "Sent Items". The TV shows it within about 30 minutes.
pause
