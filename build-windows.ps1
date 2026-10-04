# Voice Garden - build the Windows installer on a Windows PC.
# Double-click build-windows.bat (it runs this script), or in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
# First run installs uv and Node.js with winget if they're missing, and takes a
# few minutes. The result is desktop\dist\Voice-Garden-Setup-<version>.exe.
# (No Windows PC handy? GitHub > Actions > "Build desktop apps" builds it too.)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
              [Environment]::GetEnvironmentVariable("Path", "User") + ";" +
              "$env:USERPROFILE\.local\bin"
}
function Need($cmd, $wingetId) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
    Write-Host "Installing $wingetId ..."
    winget install --id $wingetId -e --accept-source-agreements --accept-package-agreements
    Refresh-Path
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
      throw "$cmd still not found - close this window and run the script again."
    }
  }
}
function Run($what) {
  & $what[0] $what[1..($what.Length - 1)]
  if ($LASTEXITCODE -ne 0) { throw "Failed: $($what -join ' ')" }
}

Refresh-Path
Need uv astral-sh.uv
Need npm OpenJS.NodeJS.LTS

Write-Host "1/4  Python dependencies" -ForegroundColor Magenta
Run @("uv", "sync")

Write-Host "2/4  Building the analysis engine (PyInstaller)" -ForegroundColor Magenta
Run @("uv", "run", "--with", "pyinstaller", "pyinstaller", "voice-garden-server.spec", "--noconfirm",
      "--distpath", "build/pyinstaller", "--workpath", "build/pyinstaller-work")
Run @("uv", "run", "python", "scripts/smoke_test_server.py", "build/pyinstaller/voice-garden-server/voice-garden-server")

Write-Host "3/4  Building the dashboard" -ForegroundColor Magenta
Push-Location dashboard-react
Run @("npm", "ci", "--no-audit", "--no-fund")
Run @("npm", "run", "build")
Pop-Location

Write-Host "4/4  Packaging the installer (Electron)" -ForegroundColor Magenta
Push-Location desktop
Run @("npm", "ci", "--no-audit", "--no-fund")
Run @("npx", "electron-builder", "--win", "--publish", "never")
Pop-Location

$setup = Get-ChildItem desktop\dist\*.exe | Sort-Object LastWriteTime | Select-Object -Last 1
Write-Host ""
Write-Host "Built: $($setup.FullName)" -ForegroundColor Green
Write-Host "Your takes live in %APPDATA%\Voice Garden\ - installing a new version never touches them."
$yn = Read-Host "Run the installer now? [y/N]"
if ($yn -match '^[Yy]') { Start-Process $setup.FullName } else { explorer.exe /select,"$($setup.FullName)" }
