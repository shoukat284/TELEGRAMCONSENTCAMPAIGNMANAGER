@echo off
setlocal
chcp 65001 >nul
title Install Telegram Consent Campaign Manager
cd /d "%~dp0"

echo Telegram Consent Campaign Manager - Install and Run
echo ====================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js was not found.
  echo Install Node.js 24 LTS from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm was not found. Reinstall Node.js with npm included.
  pause
  exit /b 1
)

echo Node version:
node --version
echo npm version:
npm --version
echo.

echo [1/4] Installing required packages...
call npm install
if errorlevel 1 goto :failed

echo.
echo [2/4] Checking JavaScript files...
call npm run check
if errorlevel 1 goto :failed

echo.
echo [3/4] Running internal consent-flow tests...
call npm test
if errorlevel 1 goto :failed

echo.
echo [4/4] Starting desktop application...
call npm start
exit /b 0

:failed
echo.
echo INSTALLATION FAILED.
echo Review the error above. Also confirm that the internet connection and npm access are working.
pause
exit /b 1
