@echo off
cd /d "%~dp0"
where py >nul 2>nul && (py -3 serve.py & pause & exit /b)
python --version >nul 2>nul && (python serve.py & pause & exit /b)
echo SURF needs Python. Install it from https://www.python.org/downloads/ and open this file again.
pause
