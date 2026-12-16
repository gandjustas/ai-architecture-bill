# Серия через harness Strata (DSH headless) по протоколу experiment/run_oc.sh: одна сессия агента на всю серию,
# шаг 00-start-<сценарий> и изменения 01..10 по одному сообщению, git в рабочей папке, коммит после каждого шага (делает раннер).
# Отличия от run_oc.sh: таймаут 60 мин и детектор цикла на попытку; при нечистом шаге одна повторная попытка
# с откатом рабочей папки к коммиту предыдущего шага И снимка сессии DSH к состоянию до шага; вторая неудача останавливает серию.
# Пример: pwsh -File run-series.ps1 -Scenario simple   (сервер Strata уже поднят на 8095)
param(
  [string] $Scenario = 'simple',
  [string] $Name = 'inklingdsh-default-simple',
  [int] $First = 0, [int] $Last = 10,
  [int] $Port = 8095, [double] $TimeoutMin = 0,   # 0: по умолчанию 60 мин, для hex 90 мин (по просьбе пользователя)
  [string] $PromptsDir = '', [string] $WorkRoot = '', [string] $OutRoot = ''   # только для проверки самого раннера
)
$ErrorActionPreference = 'Stop'
if ($TimeoutMin -le 0) { $TimeoutMin = if ($Scenario -eq 'hex') { 90 } else { 60 } }
$exp = 'D:\Projects\sber-arch-conf-2026\experiment'
$root = Join-Path $exp 'strata-harness'
$policy = Join-Path $root 'policy-files-only.yml'
if (-not $PromptsDir) { $PromptsDir = Join-Path $exp 'prompts' }
if (-not $WorkRoot) { $WorkRoot = Join-Path $exp 'runs' }
if (-not $OutRoot) { $OutRoot = Join-Path $root 'series' }
$work = Join-Path $WorkRoot $Name
$out = Join-Path $OutRoot $Name
$dshHome = Join-Path $out 'dsh-home'
New-Item -ItemType Directory -Force $work, $out, $dshHome, (Join-Path $out 'agents-home'), (Join-Path $out 'failed') | Out-Null
$git = 'git'
Push-Location $work
if (-not (Test-Path .git)) { & $git init -q .; "node_modules/`ndist/`n.env`n" | Set-Content -NoNewline -Encoding ascii .git\info\exclude }
Pop-Location

$base = "http://127.0.0.1:$Port"
$model = ((Invoke-WebRequest -Uri "$base/v1/models" -UseBasicParsing).Content | ConvertFrom-Json).data[0].id
$env:DSH_HOME = $dshHome
$env:DSH_AGENTS_HOME = Join-Path $out 'agents-home'
$env:STRATA_RUN_MODEL = $model
$env:STRATA_RUN_BASE = "$base/v1"
$env:STRATA_RUN_KEY = 'strata-local'
$node = "$env:LOCALAPPDATA\Programs\Strata\node\node.exe"
$bin = "$env:LOCALAPPDATA\Programs\Strata\harness\lib\bin.js"
$sidFile = Join-Path $out 'session-id.txt'

function Write-Log($m) { $line = "[$Name] $(Get-Date -Format HH:mm:ss) $m"; Write-Output $line; Add-Content -Encoding utf8 (Join-Path $out 'series.log') $line }
Write-Log "timeout per try: $TimeoutMin min, context compaction time excluded"

function Invoke-Attempt($nn, $promptFile, $tag) {
  $events = Join-Path $out "$nn.$tag.events.jsonl"; $metricsFile = Join-Path $out "$nn.$tag.metrics.jsonl"
  $seen = @{}
  try { foreach ($r in (((Invoke-WebRequest -Uri "$base/metrics" -UseBasicParsing).Content | ConvertFrom-Json).requests)) { $seen[$r.id] = 1 } } catch { }
  $save = {
    try {
      $m = (Invoke-WebRequest -Uri "$base/metrics" -UseBasicParsing -TimeoutSec 10).Content | ConvertFrom-Json
      foreach ($r in $m.requests) { if (-not $seen.ContainsKey($r.id)) { $seen[$r.id] = 1; ($r | ConvertTo-Json -Compress -Depth 6) | Add-Content -Encoding utf8 $metricsFile } }
    } catch { }
  }
  $argList = @("`"$bin`"", 'headless', '--patch', "`"$policy`"", '--json')
  if (Test-Path $sidFile) { $argList += @('--session-id', (Get-Content $sidFile -Raw).Trim()) }
  $argList += '-'
  $start = Get-Date
  $p = Start-Process -FilePath $node -ArgumentList $argList -WorkingDirectory $work -RedirectStandardInput $promptFile `
    -RedirectStandardOutput $events -RedirectStandardError (Join-Path $out "$nn.$tag.stderr.log") -NoNewWindow -PassThru
  $killed = $null; $sinceMs = [DateTimeOffset]::new($start).ToUnixTimeMilliseconds(); $comp = @{ seconds = 0; count = 0 }; $tick = 0
  while (-not $p.HasExited) {
    Start-Sleep -Seconds 10
    & $save
    # время сжатия контекста DSH в таймаут не входит (по просьбе пользователя); журнал сессии читается раз в 30 с
    if ((++$tick % 3) -eq 0) { try { $comp = (& python -I (Join-Path $root 'tools\compaction_time.py') $dshHome $sinceMs) | ConvertFrom-Json } catch { } }
    if ((((Get-Date) - $start).TotalSeconds - $comp.seconds) / 60 -ge $TimeoutMin) { $killed = "timeout ${TimeoutMin}m (compaction excluded)"; break }
    if (Test-Path $events) {
      $calls = @(Get-Content $events -Encoding utf8 | Where-Object { $_ -match '"type":"tool_call"' } | ForEach-Object {
        $e = $_ | ConvertFrom-Json; "$($e.tool) $($e.input | ConvertTo-Json -Compress -Depth 8)" })
      if ($calls.Count -ge 8 -and (($calls[-8..-1] | Select-Object -Unique).Count -eq 1)) { $killed = 'loop: 8 identical tool calls in a row'; break }
      if ($calls.Count -ge 12 -and (($calls[-12..-1] | Select-Object -Unique).Count -le 3)) { $killed = 'loop: last 12 tool calls use at most 3 distinct calls'; break }
    }
  }
  if ($killed) { & taskkill.exe /PID $p.Id /T /F | Out-Null; Start-Sleep -Seconds 2 }
  $p.WaitForExit(); $end = Get-Date; & $save
  try { $comp = (& python -I (Join-Path $root 'tools\compaction_time.py') $dshHome $sinceMs) | ConvertFrom-Json } catch { }
  [ordered]@{ step = $nn; tag = $tag; model = $model; start = $start.ToString('o'); end = $end.ToString('o')
    wall_s = [math]::Round(($end - $start).TotalSeconds, 1); exit_code = $(if ($killed) { $null } else { $p.ExitCode }); killed = $killed
    timeout_min = $TimeoutMin; compaction_s = $comp.seconds; compactions = $comp.count
  } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $out "$nn.$tag.run.json")
  $check = & python -I (Join-Path $root 'tools\step_check.py') $events (Join-Path $out "$nn.$tag.run.json")
  $ok = ($LASTEXITCODE -eq 0)
  $check | Set-Content -Encoding utf8 (Join-Path $out "$nn.$tag.check.json")
  return @{ ok = $ok; check = ($check | ConvertFrom-Json) }
}

$prompts = @(Get-Item (Join-Path $PromptsDir "00-start-$Scenario.md")) + @(Get-ChildItem $PromptsDir -File | Where-Object { $_.Name -match '^\d\d-.*\.md$' -and $_.Name -notlike '00-*' } | Sort-Object Name)
foreach ($f in $prompts) {
  $nn = $f.Name.Substring(0, 2); $n = [int]$nn
  if ($n -lt $First) { continue }; if ($n -gt $Last) { break }
  if (Test-Path (Join-Path $out "$nn.ok")) { continue }
  # снимок сессии до шага: на повторной попытке сессия возвращается сюда, как и рабочая папка к прошлому коммиту
  $snap = Join-Path $out "snap-before-$nn"; if (Test-Path $snap) { Remove-Item -Recurse -Force $snap }
  Copy-Item -Recurse $dshHome $snap
  $sidBefore = if (Test-Path $sidFile) { Get-Content $sidFile -Raw } else { $null }
  $done = $false
  foreach ($try in 1, 2) {
    $tag = "try$try"
    Write-Log "step $nn $tag start"
    $r = Invoke-Attempt $nn $f.FullName $tag
    if ($r.ok) {
      foreach ($k in 'events.jsonl', 'metrics.jsonl', 'run.json', 'check.json', 'stderr.log') { Copy-Item (Join-Path $out "$nn.$tag.$k") (Join-Path $out "$nn.$k") -Force }
      if (-not (Test-Path $sidFile)) { $r.check.session_id | Set-Content -NoNewline -Encoding ascii $sidFile }
      Push-Location $work
      & $git add -A 2>$null | Out-Null
      & $git -c user.name=exp -c user.email=exp@local commit -q --allow-empty -m "step $nn" | Out-Null
      & $git show --numstat --format= HEAD | Set-Content -Encoding utf8 (Join-Path $out "$nn.numstat")
      Pop-Location
      New-Item -ItemType File (Join-Path $out "$nn.ok") | Out-Null
      Write-Log "step $nn $tag OK ($((Get-Content (Join-Path $out "$nn.run.json") -Raw | ConvertFrom-Json).wall_s) s)"
      $done = $true; break
    }
    Write-Log "step $nn $tag NOT clean: $($r.check | ConvertTo-Json -Compress)"
    # неудачную попытку в серию не коммитим: файлы попытки в failed/, рабочая папка к прошлому коммиту, сессия к снимку
    $fdir = Join-Path $out "failed\$nn-$tag"; New-Item -ItemType Directory -Force $fdir | Out-Null
    Push-Location $work
    & $git status --porcelain | Set-Content -Encoding utf8 (Join-Path $fdir 'git-status.txt')
    & $git diff | Set-Content -Encoding utf8 (Join-Path $fdir 'git-diff.patch')
    if (Test-Path .git\refs\heads) { if ((& $git rev-parse --verify -q HEAD) ) { & $git reset -q --hard HEAD } }
    & $git clean -q -fd
    Pop-Location
    Copy-Item -Recurse $dshHome (Join-Path $fdir 'dsh-home')
    Remove-Item -Recurse -Force $dshHome; Copy-Item -Recurse $snap $dshHome
    if ($sidBefore) { $sidBefore | Set-Content -NoNewline -Encoding ascii $sidFile } elseif (Test-Path $sidFile) { Remove-Item $sidFile }
  }
  if (-not $done) { Write-Log "FAILED at step $nn after 2 tries"; exit 1 }
}
Write-Log 'DONE'
