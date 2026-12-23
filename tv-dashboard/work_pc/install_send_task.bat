@echo off
REM Run once on MY WORK PC (the PC with Outlook that can open \\kr-s-0000006).
REM (no administrator needed) It asks for the dashboard mailbox address, sends the schedule once now
REM as a test, then checks every hour (only while I am logged in) and mails it only when it changed.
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
schtasks /create /tn "TV dashboard schedule mail" /tr "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%~dp0send_schedule.ps1\"" /sc hourly /f
if errorlevel 1 (echo. & echo  Could not create the task. Send a photo of this window. & pause & exit /b)
echo.
echo  OK - check Outlook "Sent Items": a mail with the schedule file attached.
echo  From now on it is sent by itself within an hour after the file is saved.
echo  Log: send_log.txt    To undo: schtasks /delete /tn "TV dashboard schedule mail" /f
pause
