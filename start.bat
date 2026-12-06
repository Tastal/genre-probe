@echo off
chcp 65001 >nul
title Genre Probe
echo Starting Genre Probe (loading the model takes a few seconds)...
wsl -d Ubuntu --cd "%~dp0." -- bash ./run.sh
echo.
echo Server stopped.
pause
