@echo off
:: Use this if the internet stops working after Donut Blocker closed unexpectedly.
:: It restores the DNS settings recorded by Donut Blocker. Run as administrator.
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
start "" /wait "%~dp0DonutBlocker.exe" --restore-dns
if errorlevel 1 (
  echo Donut Blocker could not restore its recorded DNS settings.
  pause
  exit /b 1
)
echo.
echo Done. Donut Blocker's saved DNS settings were restored.
pause
