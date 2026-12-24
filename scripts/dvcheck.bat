@echo off
REM Says whether baking the EL (FEL) layer into a Dolby Vision remux is worthwhile,
REM or you take only BL + RPU. Drop the remux onto me.
REM Optional second argument: 1080p (default) or 2160p.
setlocal
if "%~1"=="" echo Drop the .mkv remux (or the .mkv_temp folder) onto me. & pause & exit /b 1
if "%~2"=="" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\_engines\15-dvcheck.ps1" -File "%~1"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\_engines\15-dvcheck.ps1" -File "%~1" -Target "%~2"
)
echo.
pause
