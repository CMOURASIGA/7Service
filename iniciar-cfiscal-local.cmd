@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo CFISCAL_LOCAL_BLOCKED=node_22_required
  echo Instale Node.js 22 apenas com sua autorizacao, depois execute novamente.
  exit /b 2
)
node "%~dp0scripts\cfiscal-windows-local.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
exit /b %EXIT_CODE%
