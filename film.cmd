@echo off
rem film.py - encode x264/x265 from VapourSynth (film.cmd new "remux.mkv", film.cmd test, film.cmd encode, ...)
setlocal
call "%~dp0find-python.cmd"
"%PY%" "%~dp0film.py" %*
