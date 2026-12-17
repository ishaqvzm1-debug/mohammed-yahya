@echo off
echo Starting Mohammed Yahya mugni Truck Simulator...
cd /d "%~dp0"
start "" "http://localhost:3000"
call npm.cmd run dev
pause
