@echo off
setlocal
set "PASS="
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   局域网模式：手机、平板也能写。
echo   请先设一个密码（同一网络下用它进入）。
echo.
set /p PASS=  密码：
if not defined PASS (
  echo   没设密码，已取消。
  pause
  exit /b
)
echo.
echo   启动中……手机请连同一个 Wi-Fi，用下面显示的地址。
echo.
node server.js --host 0.0.0.0
echo.
echo   写作台已停止。按任意键关闭窗口。
pause >nul
