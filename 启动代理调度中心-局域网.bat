@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title Route Deck - AI Proxy Dispatch Center (LAN)
chcp 65001 >nul
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"

rem 追加常见 MinGW/GCC 目录到 PATH，保证编程出题工作台的真编译验证可用
if exist "%LOCALAPPDATA%\Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\mingw64\bin" set "PATH=%LOCALAPPDATA%\Microsoft\WinGet\Packages\BrechtSanders.WinLibs.POSIX.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe\mingw64\bin;%PATH%"
if exist "C:\Program Files\Dev-Cpp\MinGW64\bin" set "PATH=C:\Program Files\Dev-Cpp\MinGW64\bin;%PATH%"

rem ---------- 查找可用的 Python 3.8+ ----------
rem 依次尝试：PATH 中的 python / python3、py 启动器、常见安装目录、WorkBuddy / CodeBuddy 自带 Python
set "PY="
call :find_python
if not defined PY (
  echo.
  echo [ERROR] No working Python 3.8+ found.
  echo Install Python from https://www.python.org/downloads/
  echo and check "Add python.exe to PATH" during setup.
  echo.
  echo Tip: a Python bundled with WorkBuddy / CodeBuddy is also accepted, e.g.
  echo      %%USERPROFILE%%\.workbuddy\binaries\python\versions\3.13.12\python.exe
  echo.
  pause
  exit /b 1
)

rem Pick a non-loopback IPv4 just for the banner (server.py prints the full list)
set "LANIP="
for /f "tokens=2 delims=:" %%a in ('ipconfig 2^>nul ^| findstr /c:"IPv4"') do (
  if not defined LANIP (
    set "T=%%a"
    set "T=!T: =!"
    if not "!T:~0,4!"=="127." if not "!T:~0,8!"=="169.254." set "LANIP=!T!"
  )
)
if not defined LANIP set "LANIP=<this-PC-LAN-IP>"

echo.
echo   Starting Route Deck in LAN mode ... (using "%PY%")
echo   ==================================================
echo   Admin (this PC only) : http://127.0.0.1:2701/
echo   LAN AI API (others)  : http://!LANIP!:2701/v1
echo   ==================================================
echo   Other PCs on the LAN can ONLY call the AI API
echo   (/v1/chat/completions, /v1/completions, /v1/models).
echo   The dashboard, /api/* and all other paths return 404
echo   to LAN clients; management stays local-only.
echo   If they cannot connect, allow python.exe on Private
echo   network in Windows Firewall (or inbound TCP 2701).
echo   Close this window or run the stop .bat to stop the service.
echo.
set "OPEN_FLAG=--open"
if /i "%ROUTE_DECK_NO_BROWSER%"=="1" set "OPEN_FLAG="
"%PY%" -X utf8 server.py --lan %OPEN_FLAG% %*
if exist "data\.stop_requested" (
  del "data\.stop_requested" >nul 2>nul
  endlocal
  exit /b 0
)
if errorlevel 1 (
  echo.
  echo Server exited with an error code. See the message above.
  echo If the service is already running: open http://127.0.0.1:2701/ in your browser,
  echo or run the stop script first and then start again.
  echo Manual run:  "%PY%" -X utf8 server.py --lan
  pause
)
endlocal
exit /b 0

rem ================= 子程序：查找 Python =================
:find_python
rem 1) PATH 中的 python / python3（自动跳过 Windows 应用商店的占位程序）
for %%C in (python.exe python3.exe) do (
  if not defined PY (
    for /f "delims=" %%P in ('where %%C 2^>nul') do (
      if not defined PY call :try_python "%%~P"
    )
  )
)
rem 2) Windows 的 py 启动器（输出真实解释器路径，避免 "py -3" 带空格的问题）
if not defined PY (
  for /f "usebackq delims=" %%P in (`py -3 -c "import sys;print(sys.executable)" 2^>nul`) do (
    if not defined PY call :try_python "%%~P"
  )
)
rem 3) 常见安装目录（含 WorkBuddy / CodeBuddy 自带的 Python 目录）
if not defined PY (
  for %%R in (
    "%LOCALAPPDATA%\Programs\Python"
    "%ProgramFiles%\Python"
    "%ProgramFiles(x86)%\Python"
    "C:\Python"
    "D:\Python"
    "%USERPROFILE%\.workbuddy\binaries\python\versions"
    "%USERPROFILE%\.codebuddy\binaries\python\versions"
  ) do (
    if not defined PY if exist "%%~R" (
      for /d %%D in ("%%~R\*") do (
        if not defined PY if exist "%%~D\python.exe" call :try_python "%%~D\python.exe"
      )
    )
  )
)
rem 4) 旧版常见版本的绝对路径兜底
if not defined PY (
  for %%P in (
    "%LOCALAPPDATA%\Programs\Python\Python314\python.exe"
    "%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
    "%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
    "%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
    "%LOCALAPPDATA%\Programs\Python\Python310\python.exe"
    "%LOCALAPPDATA%\Programs\Python\Python39\python.exe"
    "%LOCALAPPDATA%\Programs\Python\Python38\python.exe"
    "C:\Python314\python.exe" "C:\Python313\python.exe" "C:\Python312\python.exe"
    "C:\Python311\python.exe" "C:\Python310\python.exe"
  ) do (
    if not defined PY if exist "%%~P" call :try_python "%%~P"
  )
)
goto :eof

rem 验证候选解释器确实可用且版本 >= 3.8（WindowsApps 占位 exe 会在这里被排除）
:try_python
if defined PY goto :eof
if "%~1"=="" goto :eof
if not exist "%~1" goto :eof
echo %~1| findstr /i "\\WindowsApps\\" >nul && goto :eof
"%~1" -c "import sys;raise SystemExit(0 if sys.version_info>=(3,8) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=%~1"
goto :eof
