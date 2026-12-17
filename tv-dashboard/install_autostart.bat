@echo off
REM Run once: start the TV dashboard automatically when Windows starts.
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
> "%STARTUP%\TV-dashboard.bat" echo @call "%~dp0start_tv.bat"
echo.
echo  OK - TV dashboard will start automatically after reboot.
echo  (To undo: delete TV-dashboard.bat in the Startup folder)
pause
