@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Instale Node.js 22 ou superior. & pause & exit /b 1)
call npm install || goto :erro
call npm run android:init || goto :erro
echo.
echo Projecto Android criado. A abrir Android Studio...
call npx cap open android
exit /b 0
:erro
echo Ocorreu um erro durante a preparacao.
pause
exit /b 1
