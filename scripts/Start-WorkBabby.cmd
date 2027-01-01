@echo off
rem --- Keep this file pure ASCII. ---
rem cmd decodes a .cmd file with the *console* code page (936 on zh-CN Windows), not
rem UTF-8. A non-ASCII character at the end of a line swallows the trailing CR, so the
rem next line loses its "rem" and the comment text is executed as a command
rem ("'...' is not recognized"). An earlier "chcp 65001" is not reliable because cmd
rem keeps decoding the already-open batch file with the original code page.
rem Hence: ASCII comments only, no chcp.
rem
rem This script has two real layouts:
rem   1) portable ZIP root: it sits next to WorkBabbyLauncher.exe
rem   2) source tree scripts\: the launcher lives one level up (repository root)
rem Check the script's own directory first, then its parent. Checking the parent
rem first would point --app-dir at the outer install when the portable package is
rem extracted into another WorkBabby directory.
rem %%~fI normalises the path so scripts\.. is never passed to the launcher.
setlocal
for %%I in ("%~dp0.") do set "APPDIR=%%~fI"
if not exist "%APPDIR%\WorkBabbyLauncher.exe" (
  for %%I in ("%~dp0..") do set "APPDIR=%%~fI"
)
if not exist "%APPDIR%\WorkBabbyLauncher.exe" (
  echo ERROR: WorkBabbyLauncher.exe not found in "%~dp0" or its parent directory.
  echo        Please reinstall WorkBabby, or run it from the extracted folder root.
  if /i not "%WBSWITCH_NO_PAUSE%"=="1" pause
  exit /b 1
)
start "" "%APPDIR%\WorkBabbyLauncher.exe"
