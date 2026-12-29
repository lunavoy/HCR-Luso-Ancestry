@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy-vite.ps1"
exit /b %errorlevel%
