@echo off
rem Homeday AI Worker: removes it from this Windows computer (the running worker, starting at sign-in, the Start
rem menu entry, the homeday-ai-worker command, its data and connections). uninstall.cmd --keep-data keeps them.
chcp 65001 >nul
where node >nul 2>nul || (echo ไม่พบ Node.js & pause & exit /b 1)
set "answer="
set /p "answer=ถอน Homeday AI Worker ออกจากเครื่องนี้ (รวมการเชื่อมต่อ)? (Y/n) "
if /i "%answer:~0,1%"=="n" (echo ยกเลิกแล้ว & pause & exit /b 0)
node "%~dp0bin\homeday-ai-worker.mjs" uninstall %*
echo.
pause
