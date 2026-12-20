@echo off
rem One-time setup for the online app: uploads your SavedVariables to GitHub and keeps them up to date.
rem See sync-data.ps1 for details. To stop: powershell -File sync-data.ps1 -Uninstall
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0sync-data.ps1" -Install %*
pause
