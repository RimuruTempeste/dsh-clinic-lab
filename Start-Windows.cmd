@echo off
setlocal
cd /d "%~dp0"
if exist "win-runtime\node_modules\electron\dist\electron.exe" (
  start "" "%~dp0win-runtime\node_modules\electron\dist\electron.exe" "%~dp0plugin\desktop.cjs"
  exit /b
)
where node >nul 2>&1 || (echo Please install Node.js 24 first. & pause & exit /b 1)
node runtime\start.cjs
if errorlevel 1 pause
