@echo off
REM ShortCut: one double-click to set up and start everything (Windows).
cd /d "%~dp0"

where docker >nul 2>nul
if errorlevel 1 goto nodocker

if exist .env goto run
copy .env.example .env >nul
echo.
echo Paste your Google Gemini API key (free: https://aistudio.google.com/app/apikey)
echo or press Enter to skip and add it later in the UI settings:
set "KEY="
set /p KEY=">> "
if "%KEY%"=="" goto run
powershell -NoProfile -Command "(Get-Content .env) -replace '^GEMINI_API_KEY=.*', 'GEMINI_API_KEY=%KEY%' | Set-Content .env"

:run
echo Building and starting (the first time takes 10-20 minutes)...
docker compose up -d --build
if errorlevel 1 goto failed
echo.
echo Ready: http://localhost:8080
start http://localhost:8080
pause
exit /b 0

:nodocker
echo Docker is not installed. Get Docker Desktop: https://www.docker.com/products/docker-desktop/
pause
exit /b 1

:failed
echo Something went wrong. Is Docker Desktop running?
pause
exit /b 1
