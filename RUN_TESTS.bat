@echo off
chcp 65001 >nul
rem 기본 테스트: 빌드 + 자동 테스트 (npm test). 브라우저·부하 테스트는 포함하지 않음
cd /d "%~dp0"
call npm test
pause
