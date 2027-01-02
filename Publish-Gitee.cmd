@echo off
rem One-click local release: build 4 Windows products, force-sync GitHub refs to Gitee,
rem then overwrite the Gitee release for the latest tag.
rem Gitee mirrors Windows packages only; macOS dmgs and Linux debs stay on GitHub.
rem Wait for the CI GitHub Release first; version defaults to daemon.js DAEMON_VERSION.
rem Keep this file ASCII-only: cmd parses .cmd with the OEM code page and UTF-8 text breaks it.
setlocal
node "%~dp0scripts\release-local.js" %*
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if "%EXIT_CODE%"=="0" (
  echo Release finished.
) else (
  echo Release failed, exit code %EXIT_CODE%.
  pause
)
if "%~1"=="" pause
exit /b %EXIT_CODE%
