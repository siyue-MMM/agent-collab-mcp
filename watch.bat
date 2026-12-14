@echo off
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js from https://nodejs.org/
  pause
  exit /b 1
)
node "%~dp0watch-inbox.mjs" %*
echo.
pause
