@echo off
setlocal
pushd "%~dp0" || exit /b 1
node scripts\start.mjs
set "result=%errorlevel%"
popd
if not defined CI if not "%result%"=="0" pause
exit /b %result%
