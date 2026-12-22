@echo off
REM Run once (right-click > Run as administrator):
REM the dashboard server starts as soon as the PC turns on, even before anyone logs in
REM (for example after a Windows Update restart at night).
REM Windows asks for this account's password once - type it here, it is kept by Windows only.
net session >nul 2>nul || (echo. & echo  Please right-click this file and choose "Run as administrator". & echo. & pause & exit /b)
schtasks /create /tn "TV dashboard server" /tr "\"%~dp0run_server_boot.bat\"" /sc onstart /delay 0000:30 /ru "%USERDOMAIN%\%USERNAME%" /rp * /rl highest /f
if errorlevel 1 (echo. & echo  Could not create the task. Send a photo of this window. & pause & exit /b)
echo.
echo  OK - after the next restart the server starts by itself, even at the login screen.
echo  To undo: schtasks /delete /tn "TV dashboard server" /f
pause
