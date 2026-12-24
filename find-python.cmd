@echo off
rem Sets PY to the Python of the engine: ENKODE_PYTHON, tool_paths.json, the newest Python of the install manager, or PATH.
if defined ENKODE_PYTHON if exist "%ENKODE_PYTHON%" set "PY=%ENKODE_PYTHON%" & exit /b 0
set "PY="
if exist "%~dp0tool_paths.json" for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "[Console]::OutputEncoding = [Text.Encoding]::Default; try { ([IO.File]::ReadAllText('%~dp0tool_paths.json') | ConvertFrom-Json).python } catch { }"`) do set "PY=%%p"
if defined PY if exist "%PY%" exit /b 0
set "PY="
for /f "delims=" %%d in ('dir /b /ad /o-n "%LOCALAPPDATA%\Python\pythoncore-3.*-64" 2^>nul') do if not defined PY if exist "%LOCALAPPDATA%\Python\%%d\python.exe" set "PY=%LOCALAPPDATA%\Python\%%d\python.exe"
if not defined PY set "PY=python"
exit /b 0
