# Compares an imported company with the Excel workbook's own totals.
#   .\scripts\reconcile.ps1 -CompanyId <id> [-Remote]
# Needs imports/convert-report.json (written by excel-to-import.mjs).
param([Parameter(Mandatory = $true)][string]$CompanyId, [switch]$Remote)
$ErrorActionPreference = "Stop"; $env:CI = '1'
$where = if ($Remote) { "--remote" } else { "--local" }
$x = (Get-Content imports\convert-report.json -Raw -Encoding utf8 | ConvertFrom-Json).excelTotals
function Q($sql) {
  $one = ($sql -replace '\s+', ' ').Trim()
  $out = npx wrangler d1 execute core_insights $where --json --command $one 2>$null | Out-String
  (($out.Substring($out.IndexOf('['))) | ConvertFrom-Json)[0].results
}

$c = $CompanyId
$t = Q @"
SELECT
 (SELECT COALESCE(SUM(total),0) FROM sales_invoices WHERE company_id='$c' AND status='posted')
 - (SELECT COALESCE(SUM(total),0) FROM credit_notes WHERE company_id='$c' AND status='posted') AS sales,
 (SELECT COALESCE(SUM(amount),0) FROM receipts WHERE company_id='$c' AND status='posted') AS receipts,
 (SELECT COALESCE(SUM(balance),0) FROM v_customer_balance WHERE company_id='$c') AS ar,
 (SELECT COALESCE(SUM(stock_value),0) FROM v_batch_stock WHERE company_id='$c') AS stock_value
"@
$fails = 0
function Cmp($name, $app, $excel) {
  $ok = [Math]::Abs($app - $excel) -lt 0.01
  if (-not $ok) { $script:fails++ }
  "{0}  {1,-22} app {2,14:N2}   excel {3,14:N2}" -f $(if ($ok) { "MATCH" } else { "DIFF " }), $name, $app, $excel
}
Cmp "Net sales" ($t[0].sales / 100) $x.salesNet
Cmp "Collections" ($t[0].receipts / 100) $x.totalCollected
Cmp "Outstanding AR" ($t[0].ar / 100) $x.outstandingAR
Cmp "Stock value at cost" ($t[0].stock_value / 100) $x.stockValueAtCost

$rows = Q "SELECT p.name || ' ' || s.batch_no AS k, s.on_hand FROM v_batch_stock s JOIN products p ON p.id = s.product_id WHERE s.company_id='$c'"
foreach ($r in $rows) { Cmp ("Stock " + $r.k) $r.on_hand $x.stockByBatch.($r.k) }
if ($fails) { "`n$fails differences"; exit 1 } else { "`nEverything matches the workbook." }
