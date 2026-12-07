@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if exist "%ProgramFiles%\nodejs\node.exe" (
  "%ProgramFiles%\nodejs\node.exe" start-local.cjs
) else (
  node start-local.cjs
)
if errorlevel 1 (
  echo.
  pause
  exit /b 1
)
