@echo off
setlocal
cd /d "%~dp0"
if not defined PORT set "PORT=3000"
echo.
echo   Starship Navigator
echo   http://127.0.0.1:%PORT%/
echo.
echo   Keep this window open while using the site. Press Ctrl+C to stop.
echo.
node --env-file-if-exists=.env server/index.mjs
if errorlevel 1 pause
