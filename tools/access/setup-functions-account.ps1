<#
  Creates the limited account the Cloud Functions run as, with only the rights the code uses.
  Safe to run again: every step checks or repeats without harm. It never removes a right.

  Usage:
    powershell -ExecutionPolicy Bypass -File tools\access\setup-functions-account.ps1 -Project accazacoffeepos-uat
    powershell -ExecutionPolicy Bypass -File tools\access\setup-functions-account.ps1 -Project accaza-sartoga

  Why: until 31 Dec 2026 every function ran as the default compute account, which holds Editor on the
  whole project. A fault in one function could then have changed or deleted anything in it.
#>
[CmdletBinding()]
param([Parameter(Mandatory = $true)][ValidateSet('accazacoffeepos-uat', 'accaza-sartoga')][string]$Project)
$ErrorActionPreference = 'Continue'
$email = "accaza-functions@$Project.iam.gserviceaccount.com"

function Step([string]$Name, [scriptblock]$Block) {
  $global:LASTEXITCODE = 0
  & $Block *> $null
  if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE)" }
  Write-Host "ok  $Name"
}

gcloud iam service-accounts describe $email --project $Project *> $null
if ($LASTEXITCODE -ne 0) {
  Step 'create account' { gcloud iam service-accounts create accaza-functions --project $Project --display-name 'Accaza Cloud Functions (limited)' }
  Start-Sleep -Seconds 15
}

# Project-wide rights, one per service the code calls.
$roles = @(
  'roles/firebasedatabase.admin',          # live database reads and writes
  'roles/datastore.user',                  # Firestore: order history and AI records
  'roles/firebaseauth.admin',              # staff logins: create, disable, sign out
  'roles/firebasecloudmessaging.admin',    # phone and till notifications
  'roles/eventarc.eventReceiver',          # database triggers
  'roles/run.invoker',                     # triggers and schedules start their function
  'roles/logging.logWriter'
)
foreach ($role in $roles) {
  Step $role { gcloud projects add-iam-policy-binding $Project --member "serviceAccount:$email" --role $role --condition None --quiet }
}

# Files: payment proofs and nightly backups, and read-only on Firebase's own backups.
$buckets = @{}
if ($Project -eq 'accaza-sartoga') {
  $buckets['accaza-sartoga.firebasestorage.app'] = 'roles/storage.objectAdmin'
  $buckets['accaza-sartoga-default-rtdb-backups'] = 'roles/storage.objectViewer'
}
foreach ($bucket in $buckets.Keys) {
  Step "$($buckets[$bucket]) on $bucket" { gcloud storage buckets add-iam-policy-binding "gs://$bucket" --member "serviceAccount:$email" --role $buckets[$bucket] }
}

# Only the secrets the code declares with defineSecret.
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$declared = Select-String -Path (Join-Path $root 'src\functions\*.js') -Pattern 'defineSecret\("([A-Z0-9_]+)"\)' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Sort-Object -Unique
foreach ($secret in $declared) {
  gcloud secrets describe $secret --project $Project *> $null
  if ($LASTEXITCODE -ne 0) { Write-Host "--  $secret does not exist here"; continue }
  Step "read secret $secret" { gcloud secrets add-iam-policy-binding $secret --project $Project --member "serviceAccount:$email" --role roles/secretmanager.secretAccessor --quiet }
}
Write-Host "Ready: $email"
