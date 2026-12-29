@echo off
rem Liga o worker de IA neste PC: o site enfileira, este PC segmenta e treina.
rem Deixe a janela aberta enquanto quiser que a IA trabalhe. Ctrl+C para parar.
cd /d "%~dp0.."
".venv\Scripts\python.exe" scripts\ai_worker.py %*
pause
