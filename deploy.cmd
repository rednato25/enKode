@echo off
rem moves _tools_dev to _tools: refuses if an encode is running, runs selftest first
call "%~dp0find-python.cmd"
"%PY%" "%~dp0film.py" deploy %*
pause
