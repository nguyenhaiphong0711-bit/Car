@echo off
setlocal
chcp 65001 >nul
title SEPCS Control Center - Dung toan bo he thong
cd /d "%~dp0"

set "PY_EXE=%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
if not exist "%PY_EXE%" (
    for /f "delims=" %%I in ('where python 2^>nul') do (
        set "PY_EXE=%%I"
        goto :run_stop
    )
    echo [LOI] Khong tim thay Python de dung tien trinh SEPCS.
    pause
    exit /b 1
)

:run_stop
echo ================================================================
echo   SEPCS LOCAL CONTROL CENTER - DUNG TOAN BO TIEN TRINH
echo ================================================================
"%PY_EXE%" "%~dp0sepcs_launcher.py" --stop-all
echo.
echo [OK] Da dung sach Local Hub, Camera Vision AI va Control Center.
timeout /t 2 >nul
exit /b 0
