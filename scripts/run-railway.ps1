# Run the API or the sign-in service on this computer against the shared Railway development
# database.   .\scripts\run-railway.ps1 api      .\scripts\run-railway.ps1 auth
#
# The Railway settings are read from the gitignored files in apps\api and given only to this one
# run. Your own .env files stay as they are (the tests use them to find your LOCAL database, which
# they create and drop). Nothing secret is printed. This never migrates the database.
param([Parameter(Mandatory = $true)][ValidateSet("api", "auth")][string]$Service)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$file = Join-Path $root ("apps\api\.env.railway." + $(if ($Service -eq "api") { "team-api" } else { "team-auth-limited" }))
if (-not (Test-Path $file)) {
    Write-Error "Missing $file. Ask the backend owner for it through a private channel."
}

$settings = @{}
foreach ($line in Get-Content $file -Encoding utf8) {
    $line = $line.Trim().TrimStart([char]0xFEFF)
    if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
        $name, $value = $line.Split("=", 2)
        $settings[$name.Trim()] = $value.Trim().Trim('"').Trim("'")
    }
}
$server = ([uri]($settings["DATABASE_URL"] -replace "^postgresql(\+asyncpg)?://", "http://")).Host
Write-Host "Starting $Service against the SHARED database on $server. Everyone sees what you change." -ForegroundColor Yellow

$before = @{}
foreach ($name in $settings.Keys) {
    $before[$name] = [Environment]::GetEnvironmentVariable($name)
    [Environment]::SetEnvironmentVariable($name, $settings[$name])
}
Push-Location (Join-Path $root ("apps\" + $Service))
try {
    if ($Service -eq "api") {
        & .\.venv\Scripts\python.exe -m uvicorn heyyerp_api.main:app --reload --app-dir src
    } else {
        npm run dev
    }
} finally {
    # leave this window as it was, so a later command in it does not reach the shared database
    foreach ($name in $before.Keys) { [Environment]::SetEnvironmentVariable($name, $before[$name]) }
    Pop-Location
}
