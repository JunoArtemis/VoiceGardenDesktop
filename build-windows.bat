@echo off
rem Voice Garden - double-click to build the Windows installer (see build-windows.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-windows.ps1"
pause
