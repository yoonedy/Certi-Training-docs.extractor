@echo off
REM Run once on MY WORK PC (the PC with Outlook that can open \\kr-s-0000006).
REM (no administrator needed) It asks for the dashboard mailbox address, sends the schedule once now
REM as a test, then sends it once a month on the 30th at 16:00 (only while I am logged in).
REM If the PC is off or I am logged out at that time, it is sent the next time I log in.
REM February has no 30th: use send_now.bat that month (or any time the schedule must go out now).
cd /d "%~dp0"
if not exist "%~dp0to_address.txt" (
  echo.
  set /p TO= Dashboard mailbox address ^(the Naver address the TV PC reads^): 
  call echo %%TO%%> "%~dp0to_address.txt"
)
echo.
echo  Sending the newest schedule file once now (test)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0send_schedule.ps1" -Force
if errorlevel 1 (echo. & echo  Not sent. Send a photo of this window. & pause & exit /b)
schtasks /create /tn "TV dashboard schedule mail" /tr "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%~dp0send_schedule.ps1\"" /sc monthly /d 30 /st 16:00 /f
if errorlevel 1 (echo. & echo  Could not create the task. Send a photo of this window. & pause & exit /b)
REM run a missed start (PC off / logged out on the 30th) as soon as possible afterwards
powershell -NoProfile -Command "$t = Get-ScheduledTask -TaskName 'TV dashboard schedule mail'; $t.Settings.StartWhenAvailable = $true; Set-ScheduledTask -InputObject $t | Out-Null" 2>nul
if errorlevel 1 echo  (note: could not set "run after a missed start" - the 30th must find the PC on)
echo.
echo  OK - check Outlook "Sent Items": a mail with the schedule file attached.
echo  From now on it is sent by itself every month on the 30th at 16:00 (February: use send_now.bat).
echo  Send right now at any time: double-click send_now.bat
echo  Log: send_log.txt    To undo: schtasks /delete /tn "TV dashboard schedule mail" /f
pause
