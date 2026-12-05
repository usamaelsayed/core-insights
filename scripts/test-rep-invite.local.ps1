# LOCAL-only test: a rep invited with a login sees only customers in their bricks.
# Seeds reps and customers straight into the local D1 database (there is no API for them yet).
#   npx wrangler dev --port 8799   then   .\scripts\test-rep-invite.local.ps1
$Base = "http://127.0.0.1:8799"
$ErrorActionPreference = "Stop"; $env:CI = '1'; $script:fails = 0
function Call($session, $method, $path, $body) {
  $args = @{ Uri = "$Base$path"; Method = $method; WebSession = $session; UseBasicParsing = $true }
  if ($null -ne $body) { $args.Body = ([System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress))); $args.ContentType = "application/json; charset=utf-8" }
  try { $r = Invoke-WebRequest @args; return @{ code = [int]$r.StatusCode; json = ($r.Content | ConvertFrom-Json) } }
  catch { $resp = $_.Exception.Response; if (-not $resp) { throw }; return @{ code = [int]$resp.StatusCode; json = $null } }
}
function Check($name, $actual, $expected) {
  if ("$actual" -eq "$expected") { "PASS  $name" } else { "FAIL  $name (got $actual, expected $expected)"; $script:fails++ }
}

$run = [guid]::NewGuid().ToString("N").Substring(0, 8)
$owner = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$rep = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$r = Call $owner POST /api/auth/signup @{ login = "o.$run@example.com"; password = "Correct-horse-42"; fullName = "Owner"; companyNameAr = "ش"; companyNameEn = "RepCo $run" }
$co = $r.json.company.id

$sql = "INSERT INTO regions VALUES ('rg-$run','$co','R'); INSERT INTO territories VALUES ('t-$run','$co','rg-$run','T');" +
  "INSERT INTO bricks (id, company_id, territory_id, code) VALUES ('b1-$run','$co','t-$run','B1'), ('b2-$run','$co','t-$run','B2');" +
  "INSERT INTO reps (id, company_id, code, name) VALUES ('rep-$run','$co','r1','Rep One');" +
  "INSERT INTO rep_brick_assignments VALUES ('a-$run','$co','rep-$run','b1-$run','2020-01-01',NULL);" +
  "INSERT INTO customers (id, company_id, code, name, brick_id) VALUES ('c1-$run','$co','c1','Mine','b1-$run'), ('c2-$run','$co','c2','Not mine','b2-$run');"
npx wrangler d1 execute core_insights --local --command $sql 2>&1 | Out-Null

$r = Call $owner POST "/api/c/$co/invitations" @{ login = "rep.$run@example.com"; role = "rep"; repId = "rep-$run" }
Check "invite rep linked to rep record" $r.code 201
$token = ($r.json.inviteUrl -split '#')[1]
$r = Call $rep POST /api/auth/accept-invite @{ token = $token; fullName = "Rep One"; password = "Correct-horse-42" }
Check "rep accepts" $r.code 201
$r = Call $owner GET "/api/c/$co/customers" $null
Check "owner sees both customers" @($r.json).Count 2
$r = Call $rep GET "/api/c/$co/customers" $null
Check "rep sees only the customer in their brick" "$(@($r.json).Count)/$($r.json[0].name)" "1/Mine"
$r = Call $owner POST "/api/c/$co/invitations" @{ login = "rep2.$run@example.com"; role = "rep"; repId = "rep-$run" }
Check "second login for the same rep rejected" $r.code 409

if ($script:fails) { "`n$script:fails FAILED"; exit 1 } else { "`nALL PASSED" }
