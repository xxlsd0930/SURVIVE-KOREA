@echo off
chcp 65001 >nul
rem 개발용: 빌드 후 콘솔에서 서버 실행 (Ctrl+C 로 종료). 127.0.0.1 전용
cd /d "%~dp0"
set HOST=127.0.0.1
set SK_TEST_HOOKS=
npm start
