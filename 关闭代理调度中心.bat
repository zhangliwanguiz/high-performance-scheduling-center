@echo off
cd /d "%~dp0"
setlocal EnableDelayedExpansion
chcp 936 >nul
title 关闭代理调度中心服务

set "KILLED=0"
set "SCANNED=0"
set "PORT=%~1"

rem 通知启动窗口：这是正常关闭，不是异常退出（避免启动窗口停在报错处）
if not exist "data" mkdir "data" >nul 2>nul
type nul > "data\.stop_requested" 2>nul
set "HADPID=0"
if exist "data\server.pid" set "HADPID=1"

rem ---------- 1) 优先按 data\server.pid 精确关闭 ----------
if exist "data\server.pid" (
  set "PID="
  set /p PID=<"data\server.pid"
  if defined PID (
    echo.
    echo   正在检查代理调度中心进程 PID=!PID! ...
    call :stop_pid !PID! pidfile
  )
)

rem ---------- 2) 再按端口兜底查找（兼容直接命令行启动或旧版本） ----------
if not defined PORT call :detect_port
if not defined PORT set "PORT=2701"

for /f "tokens=5" %%a in ('netstat -ano 2^>nul ^| findstr /i "LISTENING" ^| findstr /c:":%PORT% "') do (
  if not defined DONE_%%a (
    set "SCANNED=1"
    call :stop_pid %%a port
  )
)

if %KILLED%==0 (
  if "%HADPID%"=="1" if not exist "data\server.pid" (
    echo.
    echo   服务已收到停止指令并正常退出。
    if exist "data\.stop_requested" del "data\.stop_requested" >nul 2>nul
    echo.
    pause
    goto :end
  )
  if %SCANNED%==1 (
    echo.
    echo   端口 %PORT% 上监听的进程不是代理调度中心服务，未做处理。
  ) else (
    echo.
    echo   没有发现正在运行的代理调度中心服务（端口 %PORT%）。
  )
  if exist "data\.stop_requested" del "data\.stop_requested" >nul 2>nul
  if exist "data\server.pid" del "data\server.pid" >nul 2>nul
  echo.
  pause
  goto :end
)

echo.
echo   代理调度中心服务已关闭（共结束 %KILLED% 个进程）。
if exist "data\server.pid" del "data\server.pid" >nul 2>nul
rem 给启动窗口一点时间识别正常关闭标记
ping -n 2 127.0.0.1 >nul
if exist "data\.stop_requested" del "data\.stop_requested" >nul 2>nul
echo.
pause
goto :end

rem ================= 子程序：读取配置中的端口 =================
:detect_port
set "PY="
call :find_python
if not defined PY exit /b 0
"%PY%" -X utf8 -c "import json;d=json.load(open('config/router.json',encoding='utf-8'));s=d.get('settings') or {};print(int(s.get('port') or 2701))" > "data\.port.tmp" 2>nul
if exist "data\.port.tmp" (
  set /p PORT=<"data\.port.tmp"
  del "data\.port.tmp" >nul 2>nul
)
exit /b 0

rem ================= 子程序：查找 Python（与启动脚本一致） =================
:find_python
for %%C in (python.exe python3.exe) do (
  if not defined PY (
    for /f "delims=" %%P in ('where %%C 2^>nul') do (
      if not defined PY call :try_python "%%~P"
    )
  )
)
if not defined PY (
  for /f "usebackq delims=" %%P in (`py -3 -c "import sys;print(sys.executable)" 2^>nul`) do (
    if not defined PY call :try_python "%%~P"
  )
)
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

:try_python
if defined PY goto :eof
if "%~1"=="" goto :eof
if not exist "%~1" goto :eof
echo %~1| findstr /i "\\WindowsApps\\" >nul && goto :eof
"%~1" -c "import sys;raise SystemExit(0 if sys.version_info>=(3,8) else 1)" >nul 2>nul
if not errorlevel 1 set "PY=%~1"
goto :eof

rem ================= 子程序：结束某个 PID =================
rem 参数1=PID  参数2=来源（pidfile / port）
:stop_pid
set "PID=%~1"
set "SRC=%~2"
if not defined PID goto :eof
if "%PID%"=="0" goto :eof
if defined DONE_%PID% goto :eof
set "DONE_%PID%=1"

set "IMG="
for /f "tokens=1 delims=," %%n in ('tasklist /FI "PID eq %PID%" /FO CSV /NH 2^>nul') do (
  if not defined IMG set "IMG=%%~n"
)
if not defined IMG goto :eof
echo !IMG! | findstr /i "python" >nul
if errorlevel 1 (
  echo   [跳过] PID=%PID% 未在运行或不是 Python 进程。
  goto :eof
)

rem 用命令行确认目标确实是本调度中心的 server.py，避免误杀其他程序
set "ISOURS="
for /f "usebackq delims=" %%r in (`powershell -NoProfile -Command "$p=Get-CimInstance Win32_Process -Filter 'ProcessId=%PID%';if($p -and $p.CommandLine -match 'server\.py'){'yes'}elseif($p){'no'}else{'gone'}" 2^>nul`) do set "ISOURS=%%r"
if /i "!ISOURS!"=="yes" goto :do_kill
if /i "!ISOURS!"=="gone" goto :eof
if /i "!ISOURS!"=="no" (
  echo   [跳过] PID=%PID% 不是代理调度中心的服务进程。
  goto :eof
)
rem PowerShell 不可用时：按端口找到的 Python 进程直接结束；仅凭 PID 文件则不冒险
if /i not "%SRC%"=="port" (
  echo   [跳过] 无法确认 PID=%PID% 的命令行，为安全起见未结束。
  goto :eof
)

:do_kill
taskkill /PID %PID% /T /F >nul 2>nul
if errorlevel 1 (
  echo   [失败] 无法结束 PID=%PID%（可尝试右键以管理员身份运行本脚本）。
) else (
  echo   [已结束] !IMG! PID=%PID%
  set /a KILLED+=1
)
goto :eof

:end
endlocal
