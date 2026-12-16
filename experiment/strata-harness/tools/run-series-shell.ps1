# Серия с shell через harness Strata (DSH headless): копия run-series.ps1 с отличиями для серий inklingdshsh-test-*.
# - политика policy-shell.yml (pwsh в песочнице windows-acl, workspace-write, без подтверждений);
# - промпты prompts-test/ и окружение как у серий run_cx.sh/run_qw.sh в режиме test: DATABASE_URL (своя база на 54329) и PORT;
# - на новую рабочую папку серии выдаётся полный доступ текущему пользователю (icacls, только на эту папку):
#   без него песочница DSH не может поставить метку целостности Low (SetNamedSecurityInfoW, Win32 5);
# - после каждой попытки раннер убивает процессы, которые оставила модель: потомков процесса DSH (собираются
#   во время шага), новые процессы с путём рабочей папки в командной строке и новые процессы, слушающие PORT.
#   Чужие процессы (существовавшие до попытки и не связанные с папкой) не трогаются;
# - таймаут 90 мин на попытку для всех вариантов, время сжатия контекста не считается.
# - кэш npm внутри рабочей папки (.npm-cache, не коммитится) и DOTNET_EnableDiagnostics=0, см. policy-check-shell/try3, try4.
# Пример: pwsh -File run-series-shell.ps1 -Scenario simple -AppPort 4801   (сервер Strata на 8095, PostgreSQL на 54329)
param(
  [string] $Scenario = 'simple',
  [string] $Name = '',
  [int] $First = 0, [int] $Last = 10,
  [int] $Port = 8095, [double] $TimeoutMin = 90,
  [int] $AppPort = 4801, [string] $DbName = '',
  [string] $PromptsDir = '', [string] $WorkRoot = '', [string] $OutRoot = ''
)
$ErrorActionPreference = 'Stop'
if (-not $Name) { $Name = "inklingdshsh-test-$Scenario" }
if (-not $DbName) { $DbName = "ishsh_$Scenario" }
$exp = 'D:\Projects\sber-arch-conf-2026\experiment'
$root = Join-Path $exp 'strata-harness'
$policy = Join-Path $root 'policy-shell.yml'
if (-not $PromptsDir) { $PromptsDir = Join-Path $exp 'prompts-test' }
if (-not $WorkRoot) { $WorkRoot = Join-Path $exp 'runs' }
if (-not $OutRoot) { $OutRoot = Join-Path $root 'series' }
$work = Join-Path $WorkRoot $Name
$out = Join-Path $OutRoot $Name
$dshHome = Join-Path $out 'dsh-home'
$newWork = -not (Test-Path $work)
New-Item -ItemType Directory -Force $work, $out, $dshHome, (Join-Path $out 'agents-home'), (Join-Path $out 'failed') | Out-Null
function Write-Log($m) { $line = "[$Name] $(Get-Date -Format HH:mm:ss) $m"; Write-Output $line; Add-Content -Encoding utf8 (Join-Path $out 'series.log') $line }
if ($newWork) {
  & icacls.exe $work /grant "$($env:USERNAME):(OI)(CI)F" | Out-Null
  Write-Log "icacls: granted $($env:USERNAME) full control on $work (only this folder)"
}
$git = 'git'
Push-Location $work
if (-not (Test-Path .git)) { & $git init -q .; "node_modules/`ndist/`nbuild/`ncoverage/`n.env`n.npm-cache/`n" | Set-Content -NoNewline -Encoding ascii .git\info\exclude }
Pop-Location

$base = "http://127.0.0.1:$Port"
$model = ((Invoke-WebRequest -Uri "$base/v1/models" -UseBasicParsing).Content | ConvertFrom-Json).data[0].id
$env:DSH_HOME = $dshHome
$env:DSH_AGENTS_HOME = Join-Path $out 'agents-home'
$env:STRATA_RUN_MODEL = $model
$env:STRATA_RUN_BASE = "$base/v1"
$env:STRATA_RUN_KEY = 'strata-local'
$env:DATABASE_URL = "postgres://postgres@127.0.0.1:54329/$DbName"
$env:PORT = "$AppPort"
# кэш npm пользователя (D:\packages\npm) вне песочницы: npm install падает с EPERM, поэтому кэш серии внутри рабочей папки
$env:npm_config_cache = Join-Path $work '.npm-cache'
# без этого первый запуск программы в вызове pwsh иногда падает: Access to the path '\\.\pipe\LOCAL\dotnet_...' is denied
$env:DOTNET_EnableDiagnostics = '0'
$node = "$env:LOCALAPPDATA\Programs\Strata\node\node.exe"
$bin = "$env:LOCALAPPDATA\Programs\Strata\harness\lib\bin.js"
$sidFile = Join-Path $out 'session-id.txt'
Write-Log "timeout per try: $TimeoutMin min, context compaction time excluded; policy $policy; prompts $PromptsDir; DATABASE_URL db $DbName; PORT $AppPort"

function Get-ProcKey($p) { "$($p.ProcessId)|$($p.CreationDate)" }
function Get-Descendants($rootId, $all) {
  $ids = @($rootId); $res = @(); $i = 0
  while ($i -lt $ids.Count) { foreach ($c in $all) { if ($c.ParentProcessId -eq $ids[$i] -and $c.ProcessId -ne $rootId -and $ids -notcontains $c.ProcessId) { $ids += $c.ProcessId; $res += $c } }; $i++ }
  return $res
}
# убивает процессы, оставленные моделью после попытки; пишет, что убил, в <nn>.<tag>.killed.txt
function Stop-Leftovers($before, $tracked, $file) {
  $all = @(Get-CimInstance Win32_Process)
  $listen = @(Get-NetTCPConnection -State Listen -LocalPort $AppPort -ErrorAction SilentlyContinue | ForEach-Object OwningProcess)
  $victims = foreach ($p in $all) {
    $k = Get-ProcKey $p
    if ($before.ContainsKey($k)) { continue }
    $why = $null
    if ($tracked.ContainsKey($k)) { $why = 'descendant of DSH' }
    elseif ($p.CommandLine -and $p.CommandLine.IndexOf($work, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $why = 'work folder in command line' }
    elseif ($p.ExecutablePath -and $p.ExecutablePath.StartsWith($work, [StringComparison]::OrdinalIgnoreCase)) { $why = 'executable in work folder' }
    elseif ($listen -contains $p.ProcessId) { $why = "listens on PORT $AppPort" }
    if ($why) { [pscustomobject]@{ pid = $p.ProcessId; name = $p.Name; why = $why; cmd = $p.CommandLine } }
  }
  $victims = @($victims)
  foreach ($v in $victims) { try { Stop-Process -Id $v.pid -Force -ErrorAction Stop } catch { } }
  if ($victims.Count) { $victims | ForEach-Object { "$($_.pid) $($_.name) [$($_.why)] $($_.cmd)" } | Set-Content -Encoding utf8 $file }
  return $victims.Count
}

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
  $before = @{}; foreach ($p in (Get-CimInstance Win32_Process)) { $before[(Get-ProcKey $p)] = 1 }
  $tracked = @{}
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
    try { foreach ($d in (Get-Descendants $p.Id @(Get-CimInstance Win32_Process))) { $tracked[(Get-ProcKey $d)] = 1 } } catch { }
    if ((++$tick % 3) -eq 0) { try { $comp = (& python -I (Join-Path $root 'tools\compaction_time.py') $dshHome $sinceMs) | ConvertFrom-Json } catch { } }
    if ((((Get-Date) - $start).TotalSeconds - $comp.seconds) / 60 -ge $TimeoutMin) { $killed = "timeout ${TimeoutMin}m (compaction excluded)"; break }
    if (Test-Path $events) {
      $calls = @(Get-Content $events -Encoding utf8 | Where-Object { $_ -match '"type":"tool_call"' } | ForEach-Object {
        $e = $_ | ConvertFrom-Json; "$($e.tool) $($e.input | ConvertTo-Json -Compress -Depth 8)" })
      if ($calls.Count -ge 8 -and (($calls[-8..-1] | Select-Object -Unique).Count -eq 1)) { $killed = 'loop: 8 identical tool calls in a row'; break }
      if ($calls.Count -ge 12 -and (($calls[-12..-1] | Select-Object -Unique).Count -le 3)) { $killed = 'loop: last 12 tool calls use at most 3 distinct calls'; break }
    }
  }
  if ($killed) {
    try { foreach ($d in (Get-Descendants $p.Id @(Get-CimInstance Win32_Process))) { $tracked[(Get-ProcKey $d)] = 1 } } catch { }
    & taskkill.exe /PID $p.Id /T /F | Out-Null; Start-Sleep -Seconds 2
  }
  $p.WaitForExit(); $end = Get-Date; & $save
  $nKilled = Stop-Leftovers $before $tracked (Join-Path $out "$nn.$tag.killed.txt")
  try { $comp = (& python -I (Join-Path $root 'tools\compaction_time.py') $dshHome $sinceMs) | ConvertFrom-Json } catch { }
  [ordered]@{ step = $nn; tag = $tag; model = $model; start = $start.ToString('o'); end = $end.ToString('o')
    wall_s = [math]::Round(($end - $start).TotalSeconds, 1); exit_code = $(if ($killed) { $null } else { $p.ExitCode }); killed = $killed
    timeout_min = $TimeoutMin; compaction_s = $comp.seconds; compactions = $comp.count; leftover_procs_killed = $nKilled
  } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $out "$nn.$tag.run.json")
  $check = & python -I (Join-Path $root 'tools\step_check.py') $events (Join-Path $out "$nn.$tag.run.json")
  $ok = ($LASTEXITCODE -eq 0)
  $check | Set-Content -Encoding utf8 (Join-Path $out "$nn.$tag.check.json")
  return @{ ok = $ok; check = ($check | ConvertFrom-Json); killedProcs = $nKilled }
}

$prompts = @(Get-Item (Join-Path $PromptsDir "00-start-$Scenario.md")) + @(Get-ChildItem $PromptsDir -File | Where-Object { $_.Name -match '^\d\d-.*\.md$' -and $_.Name -notlike '00-*' } | Sort-Object Name)
foreach ($f in $prompts) {
  $nn = $f.Name.Substring(0, 2); $n = [int]$nn
  if ($n -lt $First) { continue }; if ($n -gt $Last) { break }
  if (Test-Path (Join-Path $out "$nn.ok")) { continue }
  $snap = Join-Path $out "snap-before-$nn"; if (Test-Path $snap) { Remove-Item -Recurse -Force $snap }
  Copy-Item -Recurse $dshHome $snap
  $sidBefore = if (Test-Path $sidFile) { Get-Content $sidFile -Raw } else { $null }
  $done = $false
  foreach ($try in 1, 2) {
    $tag = "try$try"
    Write-Log "step $nn $tag start"
    $r = Invoke-Attempt $nn $f.FullName $tag
    if ($r.killedProcs) { Write-Log "step $nn ${tag}: killed $($r.killedProcs) leftover process(es), see $nn.$tag.killed.txt" }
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
    # неудачную попытку не коммитим: файлы попытки в failed/, рабочая папка к прошлому коммиту, сессия к снимку.
    # База данных и node_modules (игнорируется git) не откатываются.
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
