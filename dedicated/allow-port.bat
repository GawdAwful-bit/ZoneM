@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0allow-port.ps1"
set "firewallStatus=%errorlevel%"
pause
exit /b %firewallStatus%
