@echo off
setlocal
"%~dp0node.exe" "%~dp0backup.mjs" backup %*
exit /b %errorlevel%
