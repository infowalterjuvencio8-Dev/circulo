@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules\leaflet (
  echo A instalar ou actualizar dependencias...
  call npm install
  if errorlevel 1 pause & exit /b 1
)
if not exist .env copy .env.example .env >nul
echo.
echo A iniciar Circulo360 com HTTPS local...
call npm run https
pause
