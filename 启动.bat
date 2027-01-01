@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PY="
python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY (py -3 -c "import sys" >nul 2>nul && set "PY=py -3")
if not defined PY (
  echo [错误] 没有找到可用的 Python 3.10+。
  echo.
  echo 解决办法：安装 Python（https://www.python.org/downloads/），
  echo 安装时务必勾选 "Add python.exe to PATH"，然后重新运行本脚本。
  echo.
  pause
  exit /b 1
)
title Route Deck Core - 代理调度中心
echo 正在启动代理调度中心... 浏览器将自动打开管理台（关闭本窗口即停止服务）。
echo.
%PY% server.py --open
echo.
echo 服务已退出。如果上方有报错信息，请把它截图反馈。
pause
