# End-to-end auth test against a running Worker.
#   Local:  npx wrangler dev --port 8799   then   .\scripts\test-auth.ps1
#   Live:   .\scripts\test-auth.ps1 -Base https://core-insights.<you>.workers.dev
# Creates two throwaway companies each run.
param([string]$Base = "http://127.0.0.1:8799")

$ErrorActionPreference = "Stop"
$script:fails = 0
function Call($session, $method, $path, $body, [string]$contentType = "application/json") {
  $args = @{ Uri = "$Base$path"; Method = $method; WebSession = $session; UseBasicParsing = $true }
  if ($null -ne $body) { $args.Body = ($body | ConvertTo-Json -Compress); $args.ContentType = $contentType }
  try { $r = Invoke-WebRequest @args; return @{ code = [int]$r.StatusCode; json = ($r.Content | ConvertFrom-Json) } }
  catch { $resp = $_.Exception.Response; if (-not $resp) { throw }
          return @{ code = [int]$resp.StatusCode; json = $null } }
}
function Check($name, $actual, $expected) {
  if ($actual -eq $expected) { "PASS  $name" } else { "FAIL  $name (got $actual, expected $expected)"; $script:fails++ }
}

$run = [guid]::NewGuid().ToString("N").Substring(0, 8)
$a = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$b = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$anon = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$pw = "Correct-horse-42"

$r = Call $a POST /api/auth/signup @{ login = "owner.a.$run@example.com"; password = $pw; fullName = "Owner A"; companyNameAr = "شركة أ"; companyNameEn = "Company A $run" }
Check "signup A" $r.code 201
$coA = $r.json.company.id

$r = Call $a GET /api/auth/me $null
Check "me after signup" $r.code 200
Check "me lists 1 company as owner" "$($r.json.companies.Count)/$($r.json.companies[0].role)" "1/owner"

$r = Call $a GET "/api/c/$coA/customers" $null
Check "owner reads own company" $r.code 200

$r = Call $b POST /api/auth/signup @{ login = "owner.b.$run@example.com"; password = $pw; fullName = "Owner B"; companyNameAr = "شركة ب"; companyNameEn = "Company B $run" }
Check "signup B" $r.code 201
$r = Call $b GET "/api/c/$coA/customers" $null
Check "B cannot read company A" $r.code 403

$r = Call $anon GET "/api/c/$coA/customers" $null
Check "anonymous cannot read company A" $r.code 401

$r = Call $anon POST /api/auth/signup @{ login = "OWNER.A.$run@example.com"; password = $pw; fullName = "x"; companyNameAr = "x"; companyNameEn = "x" }
Check "duplicate email (any case) rejected" $r.code 409

$r = Call $anon POST /api/auth/signup @{ login = "short.$run@example.com"; password = "short"; fullName = "x"; companyNameAr = "x"; companyNameEn = "x" }
Check "weak password rejected" $r.code 400

$r = Call $a POST /api/auth/logout @{}
Check "logout" $r.code 200
$r = Call $a GET /api/auth/me $null
Check "me after logout" $r.code 401

$r = Call $a POST /api/auth/login @{ login = "owner.a.$run@example.com"; password = "wrong-password" }
Check "wrong password" $r.code 401
$r = Call $a POST /api/auth/login @{ login = "owner.a.$run@example.com"; password = $pw }
Check "correct password" $r.code 200
$r = Call $a GET "/api/c/$coA/customers" $null
Check "reads again after login" $r.code 200

$r = Call $a POST /api/auth/logout @{} "text/plain"
Check "non-JSON POST blocked (CSRF guard)" $r.code 415

$lock = "lock.$run@example.com"
$codes = 1..11 | ForEach-Object { (Call $anon POST /api/auth/login @{ login = $lock; password = "nope-nope-nope" }).code }
Check "10 failures then locked" "$($codes[9])/$($codes[10])" "401/429"

if ($script:fails) { "`n$script:fails FAILED"; exit 1 } else { "`nALL PASSED" }
