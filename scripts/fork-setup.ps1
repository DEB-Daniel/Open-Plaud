# Fork setup for Windows (PowerShell 5.1 or newer, Docker Desktop running).
#
# Creates .env with fresh secrets on first run, sets the MP3 export folder,
# then builds and starts the stack with docker-compose.fork.yml.
#
#   powershell -ExecutionPolicy Bypass -File scripts\fork-setup.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\fork-setup.ps1 -ExportDir "D:\Vorlesungen"
#
# Re-running is safe: an existing .env keeps its secrets; only the export
# folder line is updated when -ExportDir is given.

param(
    [string]$ExportDir = (Join-Path $HOME "Documents\Plaud-Export"),
    [string]$AppUrl = "http://localhost:3000",
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

function New-HexSecret([int]$bytes) {
    $buffer = New-Object byte[] $bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($buffer)
    $rng.Dispose()
    return -join ($buffer | ForEach-Object { $_.ToString("x2") })
}

function Set-EnvLine([string]$path, [string]$key, [string]$value) {
    $lines = @()
    if (Test-Path $path) { $lines = @(Get-Content $path) }
    $found = $false
    $out = @(foreach ($line in $lines) {
        if ($line -match "^\s*$key=") { $found = $true; "$key=$value" } else { $line }
    })
    if (-not $found) { $out += "$key=$value" }
    [System.IO.File]::WriteAllLines($path, [string[]]$out, (New-Object System.Text.UTF8Encoding $false))
}

docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Docker Desktop laeuft nicht. Bitte starten und das Skript erneut ausfuehren." -ForegroundColor Red
    exit 1
}

$envPath = Join-Path $repo ".env"
if (-not (Test-Path $envPath)) {
    Write-Host "Erzeuge .env mit neuen Schluesseln ..."
    Set-EnvLine $envPath "APP_URL" $AppUrl
    Set-EnvLine $envPath "BETTER_AUTH_SECRET" (New-HexSecret 32)
    Set-EnvLine $envPath "ENCRYPTION_KEY" (New-HexSecret 32)
    Set-EnvLine $envPath "POSTGRES_PASSWORD" (New-HexSecret 24)
    Set-EnvLine $envPath "AUDIO_EXPORT_TIMEZONE" "Europe/Berlin"
    Set-EnvLine $envPath "AUDIO_EXPORT_BITRATE_KBPS" "64"
} else {
    Write-Host ".env existiert schon, Schluessel bleiben unveraendert."
}

if ($PSBoundParameters.ContainsKey("ExportDir") -or -not (Select-String -Path $envPath -Pattern "^\s*AUDIO_EXPORT_HOST_DIR=" -Quiet)) {
    New-Item -ItemType Directory -Force -Path $ExportDir | Out-Null
    $resolved = (Resolve-Path $ExportDir).Path -replace "\\", "/"
    Set-EnvLine $envPath "AUDIO_EXPORT_HOST_DIR" $resolved
    Write-Host "MP3-Export-Ordner: $resolved"
}

if ($NoStart) { exit 0 }

Write-Host "Baue und starte Open Plaud (beim ersten Mal einige Minuten) ..."
docker compose -f docker-compose.yml -f docker-compose.fork.yml up -d --build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Warte auf $AppUrl/api/health ..."
for ($i = 0; $i -lt 60; $i++) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "$AppUrl/api/health"
        if ($r.StatusCode -eq 200) {
            Write-Host "Fertig. Oeffne $AppUrl im Browser." -ForegroundColor Green
            exit 0
        }
    } catch { }
    Start-Sleep -Seconds 5
}
Write-Host "Open Plaud antwortet noch nicht. Logs: docker logs open-plaud-app" -ForegroundColor Yellow
exit 1
