@echo off
rem NetRoute CLI wrapper for Windows PowerShell 5.1+
rem Usage examples:
rem   netroute.cmd adapters --json
rem   netroute.cmd routes list --json
rem   netroute.cmd routes add --destination 10.20.0.0/16 --interface-index 7 --next-hop 10.0.0.1 --metric 15 --persistent 1
rem   netroute.cmd rules add --name "OpenAI via Tailscale" --match-type domain --match api.openai.com --interface-index 23
rem   netroute.cmd rules update --id r5d6e7f8 --name "OpenAI" --match-type domain --match api.openai.com --interface-index 23
rem   netroute.cmd rules test --target api.openai.com
rem   netroute.cmd rules apply
rem   netroute.cmd diagnose --target 1.1.1.1
setlocal enabledelayedexpansion
set "SCRIPT=%~dp0netroute.ps1"
set "ARGS="
set "JSON="
if "%~1"=="" goto :usage
set "COMMAND=%~1"
shift
set "ACTION="
if not "%~1"=="" (
  if not "%~1"=="--json" if not "%~1"=="-json" if not "%~1"=="--force" if not "%~1"=="-force" (
    set "ACTION=%~1"
    shift
  )
)
:loop
if "%~1"=="" goto :run
set "ARG=%~1"
if /i "!ARG!"=="--json" (set "JSON=1") else if /i "!ARG!"=="-json" (set "JSON=1") else if /i "!ARG!"=="--force" (set "ARGS=!ARGS! -Force") else (
  set "KEY=!ARG!"
  set "KEY=!KEY:--=-!"
  set "VAL=%~2"
  set "ARGS=!ARGS! !KEY! "!VAL!""
  shift
)
shift
goto :loop
:run
if defined JSON (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -Command "%COMMAND%" -Action "%ACTION%" !ARGS! -Json
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -Command "%COMMAND%" -Action "%ACTION%" !ARGS!
)
exit /b %errorlevel%
:usage
echo NetRoute CLI
echo   netroute.cmd adapters [--json]
echo   netroute.cmd routes list^|add^|delete^|update^|snapshot^|restore^|export^|import [options] [--json]
echo   netroute.cmd rules list^|add^|update^|delete^|toggle^|reorder^|apply^|refresh^|clear^|test [options] [--json]
echo   netroute.cmd diagnose [--target IP] [--json]
echo Run as Administrator for routes/rules changes.
exit /b 0
