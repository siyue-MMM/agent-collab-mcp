@echo off
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found.
  echo Please install Node.js LTS (v18.17+ or v22+) from https://nodejs.org/
  echo Then double-click setup.bat again.
  pause
  exit /b 1
)
node "%~dp0setup.mjs"
echo.
pause
