@echo off
setlocal DisableDelayedExpansion
"%~dp0node.exe" "%~dp0master.mjs" stop
if errorlevel 1 pause
