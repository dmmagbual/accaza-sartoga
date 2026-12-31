<#
  Takes Editor away from Google's default compute account and leaves it only what it still does here: build the
  functions, and start the scheduled ones. Safe to run again.

  Usage: powershell -ExecutionPolicy Bypass -File tools\access\limit-build-account.ps1
  Undo:  powershell -ExecutionPolicy Bypass -File tools\access\limit-build-account.ps1 -Undo

  Run it only while no function runs as this account. The script checks that first. The Firebase CLI cannot name
  another account for builds, so the default one stays in use and is narrowed instead (31 Dec 2026).
#>
[CmdletBinding()]
param([switch]$Undo)
$ErrorActionPreference = 'Continue'
$project = 'accaza-sartoga'; $member = 'serviceAccount:315522485228-compute@developer.gserviceaccount.com'

function Step([string]$Name, [scriptblock]$Block) {
  $global:LASTEXITCODE = 0
  $out = & $Block 2>&1
  if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE): $(($out | Out-String).Trim())" }
  Write-Host "ok  $Name"
}
function Roles { gcloud projects get-iam-policy $project --flatten='bindings[].members' --filter="bindings.members=$member" --format='value(bindings.role)' 2>$null }

if ($Undo) {
  Step 'give Editor back' { gcloud projects add-iam-policy-binding $project --member $member --role roles/editor --condition None --quiet }
  return
}

$accounts = gcloud run services list --project $project --region asia-southeast1 --format='value(spec.template.spec.serviceAccountName)' 2>$null
if (-not $accounts) { throw 'Could not list the running functions; nothing was changed.' }
$still = @($accounts | Where-Object { $member.EndsWith($_) }).Count
if ($still) { throw "$still function(s) still run as this account; nothing was changed." }

# The new rights go in before Editor comes off, so a build is never left without access.
foreach ($role in 'roles/cloudbuild.builds.builder', 'roles/run.invoker', 'roles/eventarc.eventReceiver') {
  Step $role { gcloud projects add-iam-policy-binding $project --member $member --role $role --condition None --quiet }
}
if ((Roles) -contains 'roles/editor') {
  Step 'remove Editor' { gcloud projects remove-iam-policy-binding $project --member $member --role roles/editor --condition None --quiet }
}
Write-Host "Rights now: $((Roles) -join ', ')"
