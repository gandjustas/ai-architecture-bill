# Ждёт, пока загрузка процессора чужими процессами (всё, кроме движка Strata и простоя) не станет низкой
# $Need минут подряд. Пишет замеры в лог. Ничего не останавливает.
param([double] $MaxOtherPct = 10, [int] $Need = 5, [string] $Log)
$cores = [Environment]::ProcessorCount
$ok = 0
while ($ok -lt $Need) {
  $s = @(); foreach ($i in 1..6) {
    $perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process
    $total = ($perf | ? Name -eq '_Total').PercentProcessorTime
    $idle = ($perf | ? Name -eq 'Idle').PercentProcessorTime
    $eng = ($perf | ? Name -like 'strata-inkling*' | Measure-Object PercentProcessorTime -Sum).Sum
    $s += [math]::Max(0, ($total - $idle - $eng) / $cores)
    Start-Sleep 10
  }
  $avg = [math]::Round(($s | Measure-Object -Average).Average, 1)
  if ($avg -le $MaxOtherPct) { $ok++ } else { $ok = 0 }
  $line = "$(Get-Date -Format HH:mm:ss) other-process CPU $avg% of machine (need <= $MaxOtherPct% for $Need min, have $ok)"
  if ($Log) { Add-Content -Encoding utf8 $Log $line } else { $line }
}
