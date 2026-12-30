# Creates or updates the owner alert policies in ops/monitoring/alert-policies.json
# on Google Cloud Monitoring (project accaza-sartoga). Safe to re-run: a policy is
# matched by display name and updated in place, never duplicated.
# Every notification channel whose display name starts with "Danilo" is attached,
# so phone numbers stay in Google Cloud and out of this public repository.
# Requires: gcloud signed in as a project owner. Reads Cloud Logging only at alert time:
# no Firebase reads, downloads or function calls.
param([string]$Project = "accaza-sartoga", [switch]$DryRun)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$spec = Get-Content -Raw -Path (Join-Path $root "ops/monitoring/alert-policies.json") | ConvertFrom-Json
$token = (gcloud auth print-access-token).Trim()
if (-not $token) { throw "gcloud is not signed in" }
$h = @{Authorization = "Bearer $token"}
$api = "https://monitoring.googleapis.com/v3/projects/$Project"
$channels = @((Invoke-RestMethod -Headers $h -Uri "$api/notificationChannels").notificationChannels |
  Where-Object { $_.displayName -like "Danilo*" -and $_.enabled -ne $false })
if (-not $channels.Count) { throw "No 'Danilo*' notification channel exists" }
$channels | ForEach-Object { Write-Output ("channel {0} {1} {2}" -f $_.type, $_.displayName, $_.verificationStatus) }
$existing = @{}
$page = $null
do {
  $uri = "$api/alertPolicies?pageSize=100" + $(if ($page) { "&pageToken=$page" } else { "" })
  $r = Invoke-RestMethod -Headers $h -Uri $uri
  foreach ($p in @($r.alertPolicies)) { if ($p) { $existing[$p.displayName] = $p } }
  $page = $r.nextPageToken
} while ($page)
foreach ($def in $spec.policies) {
  $extract = @{}; if ($def.labelExtractors) { $def.labelExtractors.PSObject.Properties | ForEach-Object { $extract[$_.Name] = $_.Value } }
  if ($def.kind -eq "metricThreshold") {
    # Metric alert: catches what never reaches our code (no log text to match). Counts are summed;
    # a policy may name another aligner/reducer, such as the peak of a usage percentage.
    $aligner = if ($def.aligner) { $def.aligner } else { "ALIGN_SUM" }
    $reducer = if ($def.reducer) { $def.reducer } else { "REDUCE_SUM" }
    $condition = @{displayName = $(if ($def.conditionName) { $def.conditionName } else { "Error rate above threshold" }); conditionThreshold = @{
      filter = $def.filter; comparison = "COMPARISON_GT"; thresholdValue = $def.threshold; duration = $def.duration
      aggregations = @(@{alignmentPeriod = $def.alignmentPeriod; perSeriesAligner = $aligner; crossSeriesReducer = $reducer})
      trigger = @{count = 1}}}
    $strategy = @{autoClose = "1800s"; notificationPrompts = @("OPENED", "CLOSED")}
  } else {
    $condition = @{displayName = "Matching log entry"; conditionMatchedLog = @{filter = $def.filter; labelExtractors = $extract}}
    $strategy = @{notificationRateLimit = @{period = $def.rateLimit}; autoClose = "1800s"}
  }
  $body = [ordered]@{
    displayName = $def.displayName; severity = $def.severity; combiner = "OR"; enabled = $true
    documentation = @{content = $def.doc; mimeType = "text/markdown"; subject = $def.subject}
    conditions = @($condition)
    alertStrategy = $strategy
    notificationChannels = @($channels | ForEach-Object { $_.name })
  }
  $json = $body | ConvertTo-Json -Depth 8
  if ($DryRun) { Write-Output "DRY RUN $($def.displayName)"; continue }
  $current = $existing[$def.displayName]
  if (-not $current -and $def.previousDisplayName) { $current = $existing[$def.previousDisplayName] }
  if ($current) {
    $mask = "displayName,severity,combiner,enabled,documentation,conditions,alertStrategy,notificationChannels"
    $res = Invoke-RestMethod -Method Patch -Headers $h -ContentType "application/json; charset=utf-8" -Uri "https://monitoring.googleapis.com/v3/$($current.name)?updateMask=$mask" -Body ([Text.Encoding]::UTF8.GetBytes($json))
    Write-Output "updated $($res.displayName)"
  } else {
    $res = Invoke-RestMethod -Method Post -Headers $h -ContentType "application/json; charset=utf-8" -Uri "$api/alertPolicies" -Body ([Text.Encoding]::UTF8.GetBytes($json))
    Write-Output "created $($res.displayName)"
  }
}
