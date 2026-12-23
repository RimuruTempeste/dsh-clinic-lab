@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
echo 即将从公开模型仓库下载并校验约 268 MB 的模型文件。不会上传录音。
if exist "win-runtime\node_modules\electron\dist\electron.exe" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%~dp0win-runtime\node_modules\electron\dist\electron.exe" "%~dp0runtime\setup.cjs"
) else (
  where node >nul 2>&1 || (echo Please install Node.js 24 first. & pause & exit /b 1)
  node runtime\setup.cjs
)
if errorlevel 1 (echo 下载未完成，请检查网络后重试。) else (echo 完成后请重新打开助手。)
pause
