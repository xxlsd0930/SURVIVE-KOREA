# SURVIVE KOREA 서버를 백그라운드로 켜고, 준비(/api/health 응답)되면 브라우저를 연다.
# -Lan: 같은 공유기 LAN 접속 허용(HOST=0.0.0.0). 기본은 이 PC 전용(127.0.0.1). 포트포워딩·방화벽은 바꾸지 않는다.
param([switch]$Lan, [int]$Port = 8080, [switch]$NoBrowser)
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Node.js 가 설치되어 있지 않습니다. https://nodejs.org 에서 LTS 버전을 설치하세요.'; exit 1 }
if (-not (Test-Path (Join-Path $root 'node_modules'))) { Write-Host '처음 실행: 패키지 설치 중 (npm install)...'; npm install; if ($LASTEXITCODE -ne 0) { exit 1 } }
$pidFile = Join-Path $root 'var\server.pid'
if (Test-Path $pidFile) {
  $old = [int](Get-Content $pidFile -Raw).Trim()
  if (Get-Process -Id $old -ErrorAction SilentlyContinue) { Write-Host "이미 실행 중입니다 (PID $old). 브라우저만 엽니다."; Start-Process "http://localhost:$Port/"; exit 0 }
}
try { Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 1 | Out-Null; Write-Host "포트 $Port 를 다른 프로그램이 쓰고 있습니다. 먼저 종료하세요."; exit 1 } catch { }
Write-Host '빌드 중...'
node build.mjs
if ($LASTEXITCODE -ne 0) { Write-Host '빌드 실패'; exit 1 }
New-Item -ItemType Directory -Force (Join-Path $root 'var') | Out-Null
$env:PORT = "$Port"; $env:HOST = $(if ($Lan) { '0.0.0.0' } else { '127.0.0.1' }); $env:SK_PID_FILE = $pidFile
Remove-Item Env:SK_TEST_HOOKS -ErrorAction SilentlyContinue   # 일반 실행에서는 테스트 훅 끔
$log = Join-Path $root 'var\server.log'
Start-Process -FilePath node -ArgumentList '--no-warnings','dist/server.js' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError (Join-Path $root 'var\server.err.log')
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 500
  try { $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 1; if ($h.ok) { break } } catch { }
}
if (-not $h -or -not $h.ok) { Write-Host "서버가 준비되지 않았습니다. var\server.err.log 를 확인하세요."; exit 1 }
Write-Host "서버 준비 완료 (PID $($h.pid)). 브라우저를 엽니다: http://localhost:$Port/"
if ($Lan) {
  $ips = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' }).IPAddress
  Write-Host "LAN 모드: 같은 공유기 친구는 http://<이 PC IP>:$Port/ 로 접속 ($($ips -join ', ')). Windows 방화벽이 묻는다면 '개인 네트워크'만 허용하세요."
}
if (-not $NoBrowser) { Start-Process "http://localhost:$Port/" }
Write-Host '종료하려면 STOP_GAME.bat 를 실행하세요.'
