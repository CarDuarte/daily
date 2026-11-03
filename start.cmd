@echo off
rem Starts Daily on this computer and opens it in your browser. Keep this window open while you use it.
setlocal
cd /d "%~dp0"
title Daily

where node >nul 2>nul || (
  echo Node.js is not installed. Install version 24 from https://nodejs.org and run this again.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing dependencies. This only happens the first time...
  call npm install
  if errorlevel 1 goto failed
)

echo Building the app...
call npm run build --silent
if errorlevel 1 (
  if not exist "dist\index.html" goto failed
  echo The build failed, so the previous build is starting instead.
)

node server\index.js --prod --open
if errorlevel 1 pause
exit /b

:failed
echo.
echo Something went wrong. See the messages above.
pause
exit /b 1
