@echo off
setlocal EnableExtensions

cd /d "%~dp0"
if errorlevel 1 (
    echo Cannot open CreditDev folder.
    pause
    exit /b 1
)

set "PORT=5002"
set "SERVER_FILE=%CD%\server.py"
set "FOUND="
set "LAST_PID="

echo Hostname:
hostname
echo.

rem ponytail: PID comes from the LISTENING port, not a pid file, so there is no stale file to clean up
for /f "tokens=2,4,5" %%A in ('netstat -ano -p tcp') do call :CHECK_LINE %%A %%B %%C
for /f "tokens=2,4,5" %%A in ('netstat -ano -p tcpv6') do call :CHECK_LINE %%A %%B %%C

if not defined FOUND (
    echo No server is listening on port %PORT% on this PC. Nothing was stopped.
)

echo.
echo Done. Press any key to close this window.
pause >nul
endlocal
exit /b 0

:CHECK_LINE
if /i not "%~2"=="LISTENING" exit /b 0
echo %~1| findstr /R /C:":%PORT%$" >nul
if errorlevel 1 exit /b 0
if "%~3"=="%LAST_PID%" exit /b 0
set "FOUND=1"
set "LAST_PID=%~3"
set "SERVER_PID=%~3"

rem Path and PID go through env vars so quotes in the folder name cannot break the PowerShell command.
powershell -NoProfile -Command "$p=Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$env:SERVER_PID) -ErrorAction Stop; if(-not $p){exit 3}; $expected=[IO.Path]::GetFullPath($env:SERVER_FILE).ToLower(); if($p.CommandLine -and $p.CommandLine.ToLower().Contains($expected)){exit 0}; exit 4"
set "RC=%errorlevel%"

if "%RC%"=="3" (
    echo PID %SERVER_PID% is no longer running.
    exit /b 0
)
if "%RC%"=="4" (
    echo PID %SERVER_PID% on port %PORT% is not this CreditDev server. It was not stopped.
    exit /b 0
)
if not "%RC%"=="0" (
    echo Could not verify PID %SERVER_PID% - PowerShell error %RC%. It was not stopped.
    echo Check it in Task Manager and stop it manually if it is CreditDev.
    exit /b 0
)

rem Saves go through a temp file + os.replace, so a forced stop cannot corrupt data.
echo Stopping verified CreditDev server PID %SERVER_PID%...
taskkill /F /PID %SERVER_PID% >nul
if errorlevel 1 (
    echo Failed to stop PID %SERVER_PID%.
) else (
    echo CreditDev server stopped.
)
exit /b 0
