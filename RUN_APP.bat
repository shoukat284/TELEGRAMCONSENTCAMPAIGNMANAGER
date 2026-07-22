@echo off
setlocal
chcp 65001 >nul
title Telegram Consent Campaign Manager
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
  echo The application packages are not installed yet.
  echo Run INSTALL_AND_RUN.bat first.
  pause
  exit /b 1
)

call npm start
endlocal
