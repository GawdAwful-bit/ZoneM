@echo off
setlocal DisableDelayedExpansion
"%~dp0node.exe" "%~dp0master.mjs" start
if errorlevel 1 pause
