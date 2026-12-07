@echo off
rem SPDX-License-Identifier: AGPL-3.0-or-later
rem Copyright (C) 2026 Tatsushi Miyake
rem This program is free software under the GNU AGPL v3 or later. No warranty.
rem Source code and license: https://github.com/Jumbo-TM/saiten-kanri
rem Scoring system launcher (Windows). Keep this file in the same folder as server.js.
rem Double-click to start the server. The admin page opens in the browser automatically.
chcp 65001 >nul
title saiten_kanri1.0
pushd "%~dp0"
if not exist "server.js" goto :noserver
if exist ".\node.exe" goto :usebundled
where node >nul 2>nul
if errorlevel 1 goto :nonode
node server.js
goto :stopped
:usebundled
".\node.exe" server.js
goto :stopped
:noserver
echo [ERROR] server.js was not found next to this file.
echo Keep this file in the same folder as server.js.
goto :end
:nonode
echo [ERROR] Node.js was not found.
echo Put node.exe in this folder, or install Node.js, then try again.
goto :end
:stopped
echo.
echo The server is not running in this window any more.
:end
echo.
echo Press any key to close this window.
pause >nul
popd
