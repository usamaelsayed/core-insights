# Creates your account and company on the live app (until the web screens exist).
#   .\scripts\signup.ps1
# Asks for everything in this window; the password is never shown or stored.
param([string]$Base = "https://core-insights.usamaelsayed101.workers.dev")
$ErrorActionPreference = "Stop"

$login = Read-Host "Email or phone"
$fullName = Read-Host "Your full name"
$nameAr = Read-Host "Company name in Arabic (press Enter for: هورايزون فارما)"
if (-not $nameAr) { $nameAr = "هورايزون فارما" }
$nameEn = Read-Host "Company name in English (press Enter for: Horizon Pharma)"
if (-not $nameEn) { $nameEn = "Horizon Pharma" }
do {
  $p1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host "Password (10+ characters)" -AsSecureString)))
  $p2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host "Repeat password" -AsSecureString)))
  if ($p1 -ne $p2) { "Passwords do not match, try again." } elseif ($p1.Length -lt 10) { "Too short, try again." }
} until ($p1 -eq $p2 -and $p1.Length -ge 10)

$body = [System.Text.Encoding]::UTF8.GetBytes((@{ login = $login; password = $p1; fullName = $fullName; companyNameAr = $nameAr; companyNameEn = $nameEn } | ConvertTo-Json -Compress))
$p1 = $null; $p2 = $null
try {
  $r = Invoke-WebRequest -Uri "$Base/api/auth/signup" -Method POST -Body $body -ContentType "application/json; charset=utf-8" -UseBasicParsing
  $j = [System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json
  "`nAccount created. Company: $($j.company.nameEn)  (id $($j.company.id))"
  "Next: .\scripts\import.ps1 -Login $login"
} catch {
  "`nSignup failed: $($_.ErrorDetails.Message)"
}
