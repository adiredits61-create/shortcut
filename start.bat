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
REM The port comes from SHORTCUT_PORT in .env (same as docker-compose.yml).
set "PORT=8080"
for /f "usebackq tokens=1,* delims==" %%A in (".env") do if /i "%%A"=="SHORTCUT_PORT" set "PORT=%%B"

REM If another program already listens on the port, the browser would show
REM that program (a blank page) instead of ShortCut. Stop with a clear message,
REM unless the program on the port is ShortCut itself (a second run).
set "OURS="
for /f %%I in ('docker ps -q --filter "name=^shortcut-ui$" --filter "status=running" 2^>nul') do set "OURS=1"
if defined OURS goto build
netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul
if errorlevel 1 goto build
echo.
echo Port %PORT% is already used by another program.
echo Open .env, set SHORTCUT_PORT to a free port (for example 8090), then run start.bat again.
pause
exit /b 1

:build
echo Building and starting (the first time takes 10-20 minutes)...
docker compose up -d --build
if errorlevel 1 goto failed
echo.
echo Ready: http://localhost:%PORT%
start http://localhost:%PORT%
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
