@echo off
setlocal
"%~dp0node.exe" "%~dp0backup.mjs" restore %*
exit /b %errorlevel%
