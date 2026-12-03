# SURVIVE KOREA 서버만 안전하게 종료한다 (다른 Node.js 프로젝트는 건드리지 않음)
# 1) var/server.pid 의 PID 를 읽고  2) /api/health 가 같은 pid 와 game=survive-korea 를 돌려주는지 확인한 뒤  3) 그 PID 만 종료
param([int]$Port = 8080)
$root = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $root 'var\server.pid'
if (-not (Test-Path $pidFile)) { Write-Host '실행 중인 SURVIVE KOREA 서버 기록(var\server.pid)이 없습니다.'; exit 0 }
$procId = [int](Get-Content $pidFile -Raw).Trim()
$health = $null
try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2 } catch { }
$proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
if (-not $proc) { Write-Host "PID $procId 프로세스가 이미 없습니다. 기록 파일을 지웁니다."; Remove-Item $pidFile -ErrorAction SilentlyContinue; exit 0 }
if ($proc.ProcessName -ne 'node') { Write-Host "PID $procId 는 node 가 아닙니다($($proc.ProcessName)). 안전을 위해 종료하지 않습니다."; exit 1 }
if ($health -and ($health.game -ne 'survive-korea' -or [int]$health.pid -ne $procId)) {
  Write-Host "포트 $Port 의 서버가 기록된 PID 와 다릅니다(health pid=$($health.pid)). 안전을 위해 종료하지 않습니다."; exit 1
}
Stop-Process -Id $procId
Start-Sleep -Milliseconds 800
if (Get-Process -Id $procId -ErrorAction SilentlyContinue) { Stop-Process -Id $procId -Force }
Remove-Item $pidFile -ErrorAction SilentlyContinue
Write-Host "SURVIVE KOREA 서버(PID $procId)를 종료했습니다."
