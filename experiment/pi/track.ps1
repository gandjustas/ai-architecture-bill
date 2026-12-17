# track.ps1 <RootPid> <StopFile> <ListFile> [Port]: пока нет StopFile, раз в 2 с собирает потомков RootPid (включая осиротевших:
# у них ParentProcessId остаётся равным умершему родителю, который уже в наборе). По StopFile убивает всех собранных,
# кто ещё жив и чьё время создания совпадает (защита от повторного использования pid). Только потомки запуска шага.
param([int]$RootPid, [string]$StopFile, [string]$ListFile, [int]$Port = 0)
$known = @{}   # pid -> creation date
$known[$RootPid] = $null
function Scan {
  $all = Get-CimInstance Win32_Process
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($p in $all) {
      if ($p.ProcessId -eq $PID -or $p.ProcessId -eq $RootPid) { continue }
      if ($known.ContainsKey([int]$p.ProcessId)) { continue }
      if ($known.ContainsKey([int]$p.ParentProcessId)) {
        $known[[int]$p.ProcessId] = $p.CreationDate; $changed = $true
        Add-Content -Path $ListFile -Value ("{0} {1} {2}" -f $p.ProcessId, $p.Name, $p.CreationDate.ToString('o'))
      }
    }
  }
}
while (-not (Test-Path $StopFile)) { Scan; Start-Sleep -Milliseconds 500 }
Scan
foreach ($k in @($known.Keys)) {
  if ($k -eq $RootPid -or $k -eq $PID -or $null -eq $known[$k]) { continue }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$k" -ErrorAction SilentlyContinue
  if ($proc -and $proc.CreationDate -eq $known[$k] -and $proc.Name -notin @('powershell.exe','pwsh.exe','conhost.exe')) {
    Add-Content -Path $ListFile -Value ("KILL {0} {1}" -f $k, $proc.Name)
    Stop-Process -Id $k -Force -ErrorAction SilentlyContinue
  }
}

# Процесс, слушающий порт сценария (порт выделен только этому сценарию, занят может быть только сервером агента).
if ($Port -gt 0) {
  foreach ($c in (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)) {
    Add-Content -Path $ListFile -Value ("KILL-PORT {0} port={1}" -f $c.OwningProcess, $Port)
    Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
  }
}
