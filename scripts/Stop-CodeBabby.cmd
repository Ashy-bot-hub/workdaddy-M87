@echo off
rem --- Keep this file pure ASCII, for the same reason as Start-CodeBabby.cmd. ---
rem
rem Stops the CodeBabby lifecycle started from the source tree (daemon + watchdog of
rem this profile only). It never touches the CodeBuddy CN client process itself.
setlocal
for %%I in ("%~dp0.") do set "APPDIR=%%~fI"
if not exist "%APPDIR%\CodeBabbyLauncher.exe" (
  for %%I in ("%~dp0..") do set "APPDIR=%%~fI"
)
if not exist "%APPDIR%\CodeBabbyLauncher.exe" (
  echo ERROR: CodeBabbyLauncher.exe not found in "%~dp0" or its parent directory.
  if /i not "%WBSWITCH_NO_PAUSE%"=="1" pause
  exit /b 1
)
rem --app-dir must be the install root (%APPDIR%), never the script directory: the
rem launcher builds AppDir\scripts\runtime\node\node.exe from it and refuses to stop a
rem lifecycle whose node does not match.
"%APPDIR%\CodeBabbyLauncher.exe" --stop-lifecycle --profile codebuddy-cn --app-dir "%APPDIR%"
