# One-time setup for using Firebase's own daily backup (BACKUP_RESTORE_RUNBOOK.md, section 1).
# Shows what it would do. Add -Apply to do it. Safe to re-run.
#   1. Lets the Cloud Functions account READ the Firebase backup bucket, for the daily check.
#   2. Lets the off-site vault's copy service READ the same bucket.
#   3. Creates a daily copy job into the vault, folder firebase-backups/, 12:30 Manila (kept 365 days).
# It gives no write or delete access and changes nothing in the live database.
# Requires: gcloud signed in as the project owner.
param([switch]$Apply)
$ErrorActionPreference = "Stop"
$source = "gs://accaza-sartoga-default-rtdb-backups"
$vaultProject = "accaza-backup-vault"
$target = "gs://accaza-backup-vault-db/firebase-backups/"
$label = "Accaza daily off-project copy of Firebase's own backups (12:30 Manila)"
$functions = "serviceAccount:315522485228-compute@developer.gserviceaccount.com"
$vault = "serviceAccount:project-467521083783@storage-transfer-service.iam.gserviceaccount.com"

foreach ($grant in @(@($functions, "roles/storage.objectViewer"), @($vault, "roles/storage.objectViewer"), @($vault, "roles/storage.legacyBucketReader"))) {
  Write-Output "grant $($grant[1]) on $source to $($grant[0])"
  if ($Apply) {
    gcloud storage buckets add-iam-policy-binding $source --member=$($grant[0]) --role=$($grant[1]) --format=none
    if ($LASTEXITCODE -ne 0) { throw "grant failed" }
  }
}

$jobs = gcloud transfer jobs list --project $vaultProject --format=json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw "could not list the vault's copy jobs" }
if (@($jobs | Where-Object { $_.description -eq $label -and $_.status -ne "DELETED" }).Count) { Write-Output "copy job already exists"; exit 0 }
$tomorrow = (Get-Date).ToUniversalTime().Date.AddDays(1).ToString("yyyy-MM-dd") + "T04:30:00Z"
Write-Output "create daily copy job $source -> $target, first run $tomorrow"
if ($Apply) {
  gcloud transfer jobs create $source $target --project $vaultProject --description=$label --schedule-starts=$tomorrow --schedule-repeats-every=1d --overwrite-when=different --log-actions=copy,find --log-action-states=failed --format="value(name)"
  if ($LASTEXITCODE -ne 0) { throw "copy job was not created" }
} else { Write-Output "Nothing was changed. Run again with -Apply." }
