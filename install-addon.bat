@echo off
rem Links the AuctionatorScout addon into World of Warcraft (see install-addon.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-addon.ps1" %*
pause
