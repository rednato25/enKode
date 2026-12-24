@echo off
REM Drop a .mkv or a folder of .mkv files onto me: removes the muxed cover
REM and applies the IMDB/TMDB tags (and TVDB for series).
REM Argument order: file, IMDb, TMDb, TVDB, then optional title, season, episode count.
REM Film:   tags.bat "film.mkv" tt8178634 movie/579974
REM Series: tags.bat "folder" tt0068028 tv/39837 273179
setlocal
if "%~1"=="" echo Drop the .mkv or the folder onto me. & pause & exit /b 1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\_engines\09-tags.ps1" -Path "%~1" -Imdb "%~2" -Tmdb "%~3" -Tvdb "%~4" -Title "%~5" -Season "%~6" -Parts "%~7"
echo.
pause
