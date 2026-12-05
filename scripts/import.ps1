# Imports a converted workbook (see excel-to-import.mjs) into your company.
#   .\scripts\import.ps1 -Login you@example.com
#   .\scripts\import.ps1 -Login you@example.com -Base http://127.0.0.1:8799     (local)
# Asks for your password (never stored), runs a dry run, shows the report, and
# imports only after you type IMPORT. Works only on a company with no data yet.
param(
  [Parameter(Mandatory = $true)][string]$Login,
  [string]$Base = "https://core-insights.usamaelsayed101.workers.dev",
  [string]$File = "imports/horizon.json",
  [string]$CompanyId,
  [string]$Password,   # for automated local tests only
  [switch]$Yes          # skip the confirmation (local tests only)
)
$ErrorActionPreference = "Stop"
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession

function Post($path, [byte[]]$bytes) {
  try {
    $r = Invoke-WebRequest -Uri "$Base$path" -Method POST -WebSession $s -UseBasicParsing -Body $bytes -ContentType "application/json; charset=utf-8"
    return @{ code = [int]$r.StatusCode; json = ([System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json) }
  } catch {
    $resp = $_.Exception.Response; if (-not $resp) { throw }
    $body = $_.ErrorDetails.Message
    $json = $null; if ($body) { try { $json = $body | ConvertFrom-Json } catch {} }
    return @{ code = [int]$resp.StatusCode; json = $json }
  }
}
function Show($rep) {
  "Counts:"; $rep.counts.PSObject.Properties | ForEach-Object { "  {0,-14} {1,8}" -f $_.Name, $_.Value }
  "Totals (EGP):"; $rep.totals.PSObject.Properties | ForEach-Object { "  {0,-18} {1,14:N2}" -f $_.Name, $_.Value }
  if ($rep.warnings.Count) { "Warnings:"; $rep.warnings | ForEach-Object { "  - $_" } }
  if ($rep.errors.Count) { "ERRORS:"; $rep.errors | ForEach-Object { "  x $_" } }
}

if (-not $Password) {
  $sec = Read-Host "Password for $Login" -AsSecureString
  $Password = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
$loginBody = [System.Text.Encoding]::UTF8.GetBytes((@{ login = $Login; password = $Password } | ConvertTo-Json -Compress))
$Password = $null
$r = Post "/api/auth/login" $loginBody
if ($r.code -ne 200) { "Login failed ($($r.code))."; exit 1 }

$me = Invoke-RestMethod -Uri "$Base/api/auth/me" -WebSession $s
$owned = @($me.companies | Where-Object { $_.role -eq "owner" })
if ($CompanyId) { $co = $owned | Where-Object { $_.id -eq $CompanyId } } elseif ($owned.Count -eq 1) { $co = $owned[0] }
if (-not $co) { "Choose a company with -CompanyId:"; $owned | ForEach-Object { "  $($_.id)  $($_.nameEn)" }; exit 1 }
"Company: $($co.nameEn) ($($co.id))"

$bytes = [System.IO.File]::ReadAllBytes((Resolve-Path $File))
"`n=== Dry run ==="
$r = Post "/api/c/$($co.id)/import?dryRun=1" $bytes
Show $r.json
if (-not $r.json.ok) { "`nNothing was imported. Fix the errors above and run again."; exit 1 }

if (-not $Yes) {
  $answer = Read-Host "`nType IMPORT to write this into $($co.nameEn)"
  if ($answer -cne "IMPORT") { "Cancelled. Nothing was imported."; exit 0 }
}
"`n=== Import ==="
$r = Post "/api/c/$($co.id)/import" $bytes
if ($r.code -eq 201) { "Imported."; Show $r.json } else { "Import failed ($($r.code)); nothing was written."; Show $r.json; exit 1 }
