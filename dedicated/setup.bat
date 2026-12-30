@echo off
cd /d "%~dp0"
"%~dp0node.exe" "%~dp0provision.mjs"
set "setupStatus=%errorlevel%"
pause
exit /b %setupStatus%
