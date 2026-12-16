@echo off
setlocal
chcp 65001 >nul
title SEPCS Control Center v2.0 - Khoi dong 1 nut
cd /d "%~dp0"

set "ARGS=%*"
if "%ARGS%"=="" set "ARGS=--auto-start"

if exist "%~dp0..\SEPCS_Control_Center.exe" (
    start "" "%~dp0..\SEPCS_Control_Center.exe" %ARGS%
    exit /b 0
)

if exist "%~dp0SEPCS_Control_Center.exe" (
    start "" "%~dp0SEPCS_Control_Center.exe" %ARGS%
    exit /b 0
)

set "PYW_EXE=%LOCALAPPDATA%\Programs\Python\Python311\pythonw.exe"
set "PY_EXE=%LOCALAPPDATA%\Programs\Python\Python311\python.exe"

if not exist "%PY_EXE%" (
    for /f "delims=" %%I in ('where python 2^>nul') do (
        set "PY_EXE=%%I"
        goto :found_py
    )
    echo [LOI] Khong tim thay Python 3.11! Vui long cai dat Python 3.11 tro len.
    pause
    exit /b 1
)

:found_py
if not exist "%PYW_EXE%" (
    for /f "delims=" %%I in ('where pythonw 2^>nul') do (
        set "PYW_EXE=%%I"
        goto :check_deps
    )
    set "PYW_EXE=%PY_EXE%"
)

:check_deps
"%PY_EXE%" -c "import customtkinter, PIL" >nul 2>nul
if %errorlevel% neq 0 (
    echo [SEPCS] Thieu thu vien giao dien (customtkinter / Pillow). Dang cai dat nhanh...
    "%PY_EXE%" -m pip install --quiet customtkinter pillow
    if %errorlevel% neq 0 (
        echo [LOI] Cai dat thu vien that bai. Hay chay: pip install customtkinter pillow
        pause
        exit /b 1
    )
)

start "" "%PYW_EXE%" "%~dp0sepcs_launcher.py" %ARGS%
exit /b 0
