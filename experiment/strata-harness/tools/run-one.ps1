# Один прогон шага 00 через harness Strata (DeepSeek Harness, профиль headless) на уже запущенном сервере Strata.
# Пример: pwsh -File run-one.ps1 -Cfg sq20-nodraft -N 1 -Port 8095
# Пишет в experiment/strata-harness/<Cfg>-<N>/: work/ (код агента), events.jsonl (поток --json), stderr.log,
# metrics.jsonl (записи /metrics сервера по запросам), run.json (время, код выхода, причина обрыва).
param(
  [Parameter(Mandatory)] [string] $Cfg,
  [Parameter(Mandatory)] [int] $N,
  [int] $Port = 8095,
  [int] $TimeoutMin = 30,
  [string] $Prompt = 'D:\Projects\sber-arch-conf-2026\experiment\prompts\00-start-simple.md'
)
$ErrorActionPreference = 'Stop'
$root = 'D:\Projects\sber-arch-conf-2026\experiment\strata-harness'
$policy = Join-Path $root 'policy-files-only.yml'
$run = Join-Path $root "$Cfg-$N"
if (Test-Path (Join-Path $run 'work')) { if ((Get-ChildItem (Join-Path $run 'work') -Force).Count -gt 0) { throw "work is not empty: $run" } }
New-Item -ItemType Directory -Force (Join-Path $run 'work'), (Join-Path $run 'dsh-home'), (Join-Path $run 'agents-home') | Out-Null

$base = "http://127.0.0.1:$Port"
$model = ((Invoke-WebRequest -Uri "$base/v1/models" -UseBasicParsing).Content | ConvertFrom-Json).data[0].id
$engine = ((Invoke-WebRequest -Uri "$base/metrics" -UseBasicParsing).Content | ConvertFrom-Json).engine

$env:DSH_HOME = Join-Path $run 'dsh-home'
$env:DSH_AGENTS_HOME = Join-Path $run 'agents-home'   # пустая: никаких глобальных AGENTS.md
$env:STRATA_RUN_MODEL = $model
$env:STRATA_RUN_BASE = "$base/v1"
$env:STRATA_RUN_KEY = 'strata-local'                  # локальный сервер без ключа; клиенту нужно хоть какое-то значение

$node = "$env:LOCALAPPDATA\Programs\Strata\node\node.exe"
$bin = "$env:LOCALAPPDATA\Programs\Strata\harness\lib\bin.js"
$events = Join-Path $run 'events.jsonl'
$metricsFile = Join-Path $run 'metrics.jsonl'
$seen = @{}
function Save-Metrics {
  try {
    $m = (Invoke-WebRequest -Uri "$base/metrics" -UseBasicParsing -TimeoutSec 10).Content | ConvertFrom-Json
    foreach ($r in $m.requests) {
      if (-not $seen.ContainsKey($r.id)) { $seen[$r.id] = 1; ($r | ConvertTo-Json -Compress -Depth 6) | Add-Content -Encoding utf8 $metricsFile }
    }
  } catch { }
}
# записи, которые уже были до старта, не наши
try { foreach ($r in (((Invoke-WebRequest -Uri "$base/metrics" -UseBasicParsing).Content | ConvertFrom-Json).requests)) { $seen[$r.id] = 1 } } catch { }

$start = Get-Date
$p = Start-Process -FilePath $node -ArgumentList @("`"$bin`"", 'headless', '--patch', "`"$policy`"", '--json', '-') `
  -WorkingDirectory (Join-Path $run 'work') -RedirectStandardInput $Prompt -RedirectStandardOutput $events `
  -RedirectStandardError (Join-Path $run 'stderr.log') -NoNewWindow -PassThru
$killed = $null
while (-not $p.HasExited) {
  Start-Sleep -Seconds 10
  Save-Metrics
  if (((Get-Date) - $start).TotalMinutes -ge $TimeoutMin) { $killed = "timeout ${TimeoutMin}m"; break }
  if (Test-Path $events) {
    $calls = @(Get-Content $events -Encoding utf8 | Where-Object { $_ -match '"type":"tool_call"' } | ForEach-Object {
      $e = $_ | ConvertFrom-Json; "$($e.tool) $($e.input | ConvertTo-Json -Compress -Depth 8)" })
    if ($calls.Count -ge 8) {
      $last8 = $calls[-8..-1]
      if (($last8 | Select-Object -Unique).Count -eq 1) { $killed = "loop: 8 identical tool calls in a row ($($last8[0].Substring(0,[Math]::Min(120,$last8[0].Length))))"; break }
    }
    if ($calls.Count -ge 12) {
      $last12 = $calls[-12..-1]
      if (($last12 | Select-Object -Unique).Count -le 3) { $killed = "loop: last 12 tool calls use at most 3 distinct calls"; break }
    }
  }
}
if ($killed) { & taskkill.exe /PID $p.Id /T /F | Out-Null; Start-Sleep -Seconds 2 }
$p.WaitForExit()
$end = Get-Date
Save-Metrics
[ordered]@{
  cfg = $Cfg; n = $N; model = $model; port = $Port
  engine_drafting = $engine.drafting; engine_drafter = $engine.drafter; engine_note = $engine.drafting_note
  max_context = $engine.max_context; kv = $engine.kv_dtype; parallel_slots = $engine.batch_slots
  start = $start.ToString('o'); end = $end.ToString('o'); wall_s = [math]::Round(($end - $start).TotalSeconds, 1)
  exit_code = $(if ($killed) { $null } else { $p.ExitCode }); killed = $killed
} | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $run 'run.json')
Get-Content (Join-Path $run 'run.json')
