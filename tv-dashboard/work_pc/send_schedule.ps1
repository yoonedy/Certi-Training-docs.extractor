# Runs on MY work PC (the one with Outlook and access to the company file server).
# Once a month (the 30th, see install_send_task.bat) or by send_now.bat: if the newest schedule
# Excel in the shared folder changed (send_now: always), mail it with Outlook
# to the dashboard mailbox, subject "[TV일정] <file name>". The dashboard server reads that mail
# and shows the new schedule. Nothing is sent when the file did not change.
param([switch]$Force)
$ErrorActionPreference = "Stop"
$Here   = Split-Path -Parent $MyInvocation.MyCommand.Path
$Folder = "\\kr-s-0000006\PTUA\Dashboard_Project Schedule"
$ToFile = Join-Path $Here "to_address.txt"     # dashboard mailbox address (one line)
$Last   = Join-Path $Here "last_sent.txt"
$Log    = Join-Path $Here "send_log.txt"
function Log($t) { Add-Content -LiteralPath $Log -Value ("{0:yyyy-MM-dd HH:mm}  {1}" -f (Get-Date), $t) -Encoding UTF8 }
try {
    $To = (Get-Content -LiteralPath $ToFile -Encoding UTF8 -ErrorAction Stop | Where-Object { $_.Trim() } | Select-Object -First 1).Trim()
    if (-not $To) { throw "to_address.txt is empty" }
    $f = Get-ChildItem -LiteralPath $Folder -File |
         Where-Object { $_.Extension -match '^\.xls' -and $_.Name -notlike '~$*' } |
         Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $f) { throw "no Excel file in $Folder" }
    $key = "{0}|{1}" -f $f.Name, $f.LastWriteTimeUtc.Ticks
    if (-not $Force -and (Test-Path -LiteralPath $Last) -and ((Get-Content -LiteralPath $Last -Encoding UTF8) -eq $key)) { exit 0 }
    # copy first, so it also works while someone has the file open
    $tmpDir = Join-Path $env:TEMP "tv-schedule"; New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
    $tmp = Join-Path $tmpDir $f.Name
    Copy-Item -LiteralPath $f.FullName -Destination $tmp -Force
    $ol = New-Object -ComObject Outlook.Application
    $m = $ol.CreateItem(0)
    $m.To = $To
    $m.Subject = "[TV일정] " + $f.Name
    $m.Body = "대시보드 일정 자동 전송`r`n파일: " + $f.Name + "`r`n저장 시각: " + $f.LastWriteTime.ToString("yyyy-MM-dd HH:mm")
    $m.Attachments.Add($tmp) | Out-Null
    $m.Send()
    Set-Content -LiteralPath $Last -Value $key -Encoding UTF8
    Log ("sent " + $f.Name)
} catch {
    Log ("ERROR " + $_.Exception.Message)
    if ($Force) { Write-Host ""; Write-Host ("  ERROR: " + $_.Exception.Message); exit 1 }
}
