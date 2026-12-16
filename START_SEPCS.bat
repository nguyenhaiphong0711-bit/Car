@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo [LOI] Can cai Node.js 20 tro len.
    pause
    exit /b 1
)
if not exist node_modules (
    call npm ci
    if errorlevel 1 exit /b 1
)
echo [SEPCS] React va Express MVC cung mot ung dung.
echo [SEPCS] Mo http://127.0.0.1:3001
call npm run dev
