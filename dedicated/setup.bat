@echo off
setlocal
cd /d "%~dp0" || exit /b 1
"%~dp0node.exe" "%~dp0provision.mjs" %*
set "setupStatus=%errorlevel%"
if "%~1"=="" pause
exit /b %setupStatus%
