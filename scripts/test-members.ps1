# End-to-end test for invitations and member management.
#   Local:  npx wrangler dev --port 8799   then   .\scripts\test-members.ps1
#   Live:   .\scripts\test-members.ps1 -Base https://core-insights.<you>.workers.dev
# Creates throwaway users/companies with @example.com logins each run.
param([string]$Base = "http://127.0.0.1:8799")

$ErrorActionPreference = "Stop"
$script:fails = 0
function NewSession { New-Object Microsoft.PowerShell.Commands.WebRequestSession }
function Call($session, $method, $path, $body) {
  $args = @{ Uri = "$Base$path"; Method = $method; WebSession = $session; UseBasicParsing = $true }
  if ($null -ne $body) { $args.Body = ([System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress))); $args.ContentType = "application/json; charset=utf-8" }
  try { $r = Invoke-WebRequest @args; return @{ code = [int]$r.StatusCode; json = ($r.Content | ConvertFrom-Json) } }
  catch { $resp = $_.Exception.Response; if (-not $resp) { throw }; return @{ code = [int]$resp.StatusCode; json = $null } }
}
function Check($name, $actual, $expected) {
  if ("$actual" -eq "$expected") { "PASS  $name" } else { "FAIL  $name (got $actual, expected $expected)"; $script:fails++ }
}
function TokenOf($r) { ($r.json.inviteUrl -split '#')[1] }

$run = [guid]::NewGuid().ToString("N").Substring(0, 8)
$pw = "Correct-horse-42"
$owner = NewSession; $outsider = NewSession; $acc = NewSession; $anon = NewSession

$r = Call $owner POST /api/auth/signup @{ login = "owner.$run@example.com"; password = $pw; fullName = "Owner"; companyNameAr = "شركة"; companyNameEn = "Co $run" }
Check "owner signup" $r.code 201
$co = $r.json.company.id
$ownerId = $r.json.user.id
$r = Call $outsider POST /api/auth/signup @{ login = "outsider.$run@example.com"; password = $pw; fullName = "Outsider"; companyNameAr = "أخرى"; companyNameEn = "Other $run" }
Check "outsider signup" $r.code 201

# --- invite validation
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "acc.$run@example.com"; role = "accountant" }
Check "invite accountant" $r.code 201
$accToken = TokenOf $r
Check "invite link has a 64-char token in the fragment" $accToken.Length 64
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "ACC.$run@example.com"; role = "accountant" }
Check "duplicate open invite rejected" $r.code 409
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "rep.$run@example.com"; role = "rep" }
Check "rep invite without rep record rejected" $r.code 400
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "rep.$run@example.com"; role = "rep"; repId = "no-such-rep" }
Check "rep invite with unknown rep rejected" $r.code 400
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "x.$run@example.com"; role = "superuser" }
Check "unknown role rejected" $r.code 400
$r = Call $owner GET "/api/c/$co/invitations" $null
Check "one open invitation listed" @($r.json).Count 1

# --- accept as a new person
$r = Call $anon GET "/api/auth/invite/$accToken" $null
Check "preview: role and no account yet" "$($r.json.role)/$($r.json.accountExists)" "accountant/False"
$r = Call $acc POST /api/auth/accept-invite @{ token = $accToken; fullName = "Accountant"; password = "short" }
Check "accept with weak password rejected" $r.code 400
$r = Call $acc POST /api/auth/accept-invite @{ token = $accToken; fullName = "Accountant"; password = $pw }
Check "accept invite (new account)" $r.code 201
$r = Call $acc GET /api/auth/me $null
Check "accountant is signed in with role accountant" "$($r.json.companies.Count)/$($r.json.companies[0].role)" "1/accountant"
$accId = $r.json.user.id
$r = Call $acc GET "/api/c/$co/customers" $null
Check "accountant can read company data" $r.code 200
$r = Call $acc GET "/api/c/$co/members" $null
Check "accountant cannot list members" $r.code 403
$r = Call $acc POST "/api/c/$co/invitations" @{ login = "y.$run@example.com"; role = "viewer" }
Check "accountant cannot invite" $r.code 403
$r = Call $anon POST /api/auth/accept-invite @{ token = $accToken; fullName = "Again"; password = $pw }
Check "used invite cannot be reused" $r.code 404

# --- invite someone who already has an account
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "outsider.$run@example.com"; role = "viewer" }
Check "invite existing user" $r.code 201
$outToken = TokenOf $r
$r = Call $anon GET "/api/auth/invite/$outToken" $null
Check "preview: account exists" $r.json.accountExists "True"
$r = Call $anon POST /api/auth/accept-invite @{ token = $outToken }
Check "existing account must be signed in to accept" $r.code 401
$r = Call $acc POST /api/auth/accept-invite @{ token = $outToken }
Check "another signed-in user cannot accept it" $r.code 401
$r = Call $outsider POST /api/auth/accept-invite @{ token = $outToken }
Check "existing user accepts while signed in" $r.code 201
$r = Call $outsider GET /api/auth/me $null
Check "existing user now has 2 companies" $r.json.companies.Count 2

# --- member management
$r = Call $owner GET "/api/c/$co/members" $null
Check "owner lists 3 members" @($r.json).Count 3
$r = Call $owner PATCH "/api/c/$co/members/$ownerId" @{ role = "accountant" }
Check "last owner cannot demote themselves" $r.code 409
$r = Call $owner PATCH "/api/c/$co/members/$ownerId" @{ active = $false }
Check "last owner cannot deactivate themselves" $r.code 409
$r = Call $owner PATCH "/api/c/$co/members/$accId" @{ active = $false }
Check "owner deactivates accountant" $r.code 200
$r = Call $acc GET "/api/c/$co/customers" $null
Check "deactivated member loses access" $r.code 403

# --- revoke
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "+201001234567"; role = "warehouse" }
Check "invite by phone" $r.code 201
$whId = $r.json.id; $whToken = TokenOf $r
$r = Call $owner DELETE "/api/c/$co/invitations/$whId" @{}
Check "revoke invitation" $r.code 200
$r = Call $anon GET "/api/auth/invite/$whToken" $null
Check "revoked invite no longer works" $r.code 404
$r = Call $owner DELETE "/api/c/$co/invitations/$whId" @{}
Check "revoking twice is not found" $r.code 404

# --- re-invite a deactivated member
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "acc.$run@example.com"; role = "sales_manager" }
Check "re-invite deactivated member" $r.code 201
$r = Call $acc POST /api/auth/accept-invite @{ token = (TokenOf $r) }
Check "member re-accepts" $r.code 201
$r = Call $acc GET /api/auth/me $null
Check "member is back with the new role" $r.json.companies[0].role "sales_manager"

# --- isolation
$r = Call $outsider GET "/api/c/$co/members" $null
Check "viewer cannot manage members" $r.code 403

if ($script:fails) { "`n$script:fails FAILED"; exit 1 } else { "`nALL PASSED" }
