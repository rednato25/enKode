@echo off
REM Audacity, two things in one place:
REM   1 = extract a track from MKV as 24-bit WAV and open it
REM   2 = A/B between source and a release (window, alignment, equal level)
REM Drop a .mkv onto me. For A/B, drop both files (source first).
setlocal
set "PY=%LOCALAPPDATA%\Python\pythoncore-3.14-64\python.exe"
if not exist "%PY%" set "PY=python"

if "%~1"=="" echo Drop a .mkv onto me & pause & exit /b 1
if not "%~2"=="" goto ab

choice /c 12 /n /m "1 = track as WAV, 2 = A/B with source [1] "
if errorlevel 2 goto ab

"%PY%" "%~dp0..\_engines\audio_wav.py" "%~1"
echo.
pause
exit /b

:ab
if "%~2"=="" (
    echo.
    set /p "SECOND=Second file (full path): "
) else (
    set "SECOND=%~2"
)

set /p "START=Start in seconds (empty = 25%% of the film): "
set /p "LEN=Length in seconds (empty = 30): "

set "ARGS=-ss %START% -t %LEN%"
if "%START%"=="" set "ARGS=-t %LEN%"
if "%LEN%"=="" (
  if "%START%"=="" ( set "ARGS=" ) else ( set "ARGS=-ss %START%" )
)

"%PY%" "%~dp0..\_engines\qc-ab.py" "%~1" "%SECOND%" %ARGS%
echo.
pause
