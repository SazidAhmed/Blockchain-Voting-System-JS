@echo off
REM Docker Start Script for Voting System (Windows)
REM This script helps you start the entire voting system with Docker
REM Assumes .env file in project root with all required env vars.

set COMPOSE_FILE=infra\docker\docker-compose.yml
set ENV_FILE=.env

echo ==========================================
echo University Blockchain Voting System
echo Docker Quick Start Script (Windows)
echo ==========================================
echo.

REM Check if Docker is installed
docker --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker is not installed!
    echo Please install Docker Desktop from: https://www.docker.com/products/docker-desktop
    pause
    exit /b 1
)

REM Check if Docker Compose is installed
docker compose --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker Compose is not installed!
    pause
    exit /b 1
)

REM Check if Docker daemon is running
docker info >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker daemon is not running!
    echo Please start Docker Desktop
    pause
    exit /b 1
)

echo [OK] Docker is installed and running
echo.

REM Check if .env file exists
if not exist %ENV_FILE% (
    echo [WARNING] %ENV_FILE% not found. Creating from .env.example...
    if exist .env.example (
        copy .env.example %ENV_FILE%
        echo [OK] %ENV_FILE% created
        goto need_secrets
    ) else (
        echo [ERROR] .env.example not found!
        pause
        exit /b 1
    )
)

REM Placeholder secrets would become the real database passwords on first start
findstr /r /c:"^[A-Z0-9_]*=change-me" %ENV_FILE% >nul
if not errorlevel 1 goto need_secrets

REM Show menu
echo What would you like to do?
echo 1) Start all services (first time / rebuild)
echo 2) Start all services (already built)
echo 3) Stop all services
echo 4) View logs
echo 5) Restart services
echo 6) Clean up (remove containers and volumes)
echo.
set "choice="
set /p choice="Enter your choice (1-6): "

if "%choice%"=="1" goto build_start
if "%choice%"=="2" goto start
if "%choice%"=="3" goto stop
if "%choice%"=="4" goto logs
if "%choice%"=="5" goto restart
if "%choice%"=="6" goto cleanup
goto invalid

:build_start
echo.
echo [INFO] Building and starting all services...
echo This may take 5-10 minutes on first run...
echo.
docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% up --build -d
if errorlevel 1 goto failed
echo.
echo [OK] All services started!
echo.
echo Services are now running (default ports unless customized in .env):
echo   - Frontend:     http://localhost:5173
echo   - Admin Panel:  http://localhost:5174
echo   - Backend API:  http://localhost:3000
echo   - Blockchain:   http://localhost:3001
echo   - phpMyAdmin:   http://localhost:8080
echo.
echo First admin (deletes nothing, prints a random password once):
echo   docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% exec -e ADMIN_ID=ADMIN001 -e ADMIN_EMAIL=admin@example.edu backend npm run admin:create
echo.
echo Run health check: docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% ps
goto end

:start
echo.
echo [INFO] Starting all services...
docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% up -d
if errorlevel 1 goto failed
echo.
echo [OK] All services started!
echo.
echo Services are now running (default ports):
echo   - Frontend:     http://localhost:5173
echo   - Admin Panel:  http://localhost:5174
echo   - Backend API:  http://localhost:3000
echo   - Blockchain:   http://localhost:3001
echo   - phpMyAdmin:   http://localhost:8080
goto end

:stop
echo.
echo [INFO] Stopping all services...
docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% down
echo [OK] All services stopped!
goto end

:logs
echo.
echo [INFO] Viewing logs (Ctrl+C to exit)...
echo.
docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% logs -f
goto end

:restart
echo.
echo [INFO] Restarting all services...
docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% restart
echo [OK] All services restarted!
goto end

:cleanup
echo.
echo [WARNING] This will delete all data (database, blockchain, etc.)
set "confirm="
set /p confirm="Are you sure? (yes/no): "
if "%confirm%"=="yes" (
    echo.
    echo [INFO] Cleaning up...
    docker compose -f %COMPOSE_FILE% --env-file %ENV_FILE% down -v
    echo [OK] Cleanup complete!
) else (
    echo Cancelled.
)
goto end

:invalid
echo [ERROR] Invalid choice
goto end

:failed
echo.
echo [ERROR] Docker Compose failed, see the messages above.
pause
exit /b 1

:need_secrets
echo.
echo [ERROR] %ENV_FILE% has no generated secrets yet. Nothing was started.
echo In Git Bash, from the project folder, run:
echo   bash infra/scripts/generate-secrets.sh .env
echo Then run this script again.
pause
exit /b 1

:end
echo.
echo ==========================================
echo For more commands, see DOCKER_SETUP.md
echo ==========================================
pause
