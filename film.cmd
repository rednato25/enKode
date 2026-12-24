@echo off
rem film.py - encode x264/x265 from VapourSynth (film.cmd new "remux.mkv", film.cmd test, film.cmd encode, ...)
setlocal
set "PY=%LOCALAPPDATA%\Python\pythoncore-3.14-64\python.exe"
if not exist "%PY%" set "PY=python"
"%PY%" "%~dp0film.py" %*
