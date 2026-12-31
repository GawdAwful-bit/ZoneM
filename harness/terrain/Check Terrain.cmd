@echo off
setlocal
cd /d "%~dp0"
set "ROOT=%~dp0"
if not exist "%ROOT%ZoneM.exe" set "ROOT=%~dp0..\"
if not exist "%ROOT%ZoneM.exe" goto missing
if not exist "%ROOT%node.exe" goto missing
"%ROOT%node.exe" "%~dp0terrain.mjs" "%ROOT%."
goto done
:missing
echo Extract both files next to ZoneM.exe or in a folder directly beside it.
:done
pause
