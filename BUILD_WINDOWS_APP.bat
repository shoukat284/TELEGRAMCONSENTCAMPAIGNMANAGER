@echo off
setlocal
chcp 65001 >nul
title Build Telegram Consent Campaign Manager
cd /d "%~dp0"

echo Telegram Consent Campaign Manager - Windows Build
echo ===================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Install Node.js 24 LTS first.
  pause
  exit /b 1
)

call npm install
if errorlevel 1 goto :failed
call npm run check
if errorlevel 1 goto :failed
call npm test
if errorlevel 1 goto :failed
call npm run package:win
if errorlevel 1 goto :failed

echo.
echo BUILD COMPLETED.
echo Open this folder:
echo   dist\Telegram Consent Campaign Manager-win32-x64
echo.
echo Run:
echo   Telegram Consent Campaign Manager.exe
explorer "dist\Telegram Consent Campaign Manager-win32-x64"
pause
exit /b 0

:failed
echo.
echo BUILD FAILED. Review the error above.
pause
exit /b 1
