@echo off
setlocal
cd /d "%~dp0"
call npm run android:debug
if errorlevel 1 goto :erro
echo.
echo APK: android\app\build\outputs\apk\debug\app-debug.apk
pause
exit /b 0
:erro
echo Nao foi possivel gerar o APK. Verifique Android Studio, SDK e Java 21.
pause
exit /b 1
