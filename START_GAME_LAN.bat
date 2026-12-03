@echo off
chcp 65001 >nul
rem LAN(같은 공유기) 친구와 플레이: 서버를 0.0.0.0 에 연다. 포트포워딩/방화벽은 자동 변경하지 않음
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_game.ps1" -Lan
pause
