@echo off
rem --- Keep this file pure ASCII. ---
rem Same reason as Start-WorkBabby.cmd: cmd decodes a .cmd file with the *console* code
rem page (936 on zh-CN Windows), not UTF-8. A non-ASCII character at the end of a line
rem swallows the trailing CR, so the next line loses its "rem" and the comment text is
rem executed as a command. Hence: ASCII comments only, no chcp.
rem
rem Source-tree dev entry for CodeBabby (profile codebuddy-cn, domestic edition). All
rem four products share one native launcher binary; the product is selected by --profile
rem because scripts\profile-id.txt in the source tree stays workbuddy-cn. Running it from
rem the repository root makes the daemon load scripts\daemon.js and scripts\inject.js from
rem source, so edits are live.
rem
rem Build the launcher with:
rem   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-windows-native.ps1 -OutputPath CodeBabbyLauncher.exe
rem
rem Layout: this file sits under scripts\ and reaches the repository root via the parent
rem directory is checked as a fallback so the same script also works from scripts\.
rem %%~fI normalises the path so scripts\.. is never passed to the launcher.
setlocal
for %%I in ("%~dp0.") do set "APPDIR=%%~fI"
if not exist "%APPDIR%\CodeBabbyLauncher.exe" (
  for %%I in ("%~dp0..") do set "APPDIR=%%~fI"
)
if not exist "%APPDIR%\CodeBabbyLauncher.exe" (
  echo ERROR: CodeBabbyLauncher.exe not found in "%~dp0" or its parent directory.
  echo        Build it first: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-windows-native.ps1 -OutputPath CodeBabbyLauncher.exe
  if /i not "%WBSWITCH_NO_PAUSE%"=="1" pause
  exit /b 1
)
rem --profile is required: without it the launcher reads scripts\profile-id.txt and would
rem start WorkBabby. The launcher resolves --app-dir from its own location, and the
rem daemon then refuses to fall back to WorkBabbyLauncher.exe while profile-id.txt says
rem workbuddy-cn, which is exactly why this product-named copy must exist.
start "" "%APPDIR%\CodeBabbyLauncher.exe" --profile codebuddy-cn
