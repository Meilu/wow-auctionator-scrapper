@echo off
rem Upload your SavedVariables to GitHub right now (the scheduled task does this every 10 minutes)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0sync-data.ps1" -Force
if errorlevel 1 type "%~dp0sync-data.log"
pause
