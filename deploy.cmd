@echo off
rem moves _tools_dev to _tools: refuses if an encode is running, runs selftest first
set "PY=%LOCALAPPDATA%\Python\pythoncore-3.14-64\python.exe"
if not exist "%PY%" set "PY=python"
"%PY%" "%~dp0film.py" deploy %*
pause
