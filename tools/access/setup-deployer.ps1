<#
  Creates the account GitHub deploys with, and the short-lived sign-in it uses. Production only.
  Safe to run again: every step checks or repeats without harm. It never removes a right.

  Usage: powershell -ExecutionPolicy Bypass -File tools\access\setup-deployer.ps1

  Google accepts a sign-in only from the "Deploy Firebase Functions & Rules" workflow of this repository, running
  from main. Each sign-in lasts an hour, so there is no stored password to leak. It replaces FIREBASE_TOKEN, a
  long-lived key with the owner's full rights.
#>
$ErrorActionPreference = 'Continue'
$project = 'accaza-sartoga'; $number = '315522485228'
$repositoryId = '1257682608'; $workflow = 'dmmagbual/accaza-sartoga/.github/workflows/deploy-functions.yml@refs/heads/main'
$email = "accaza-deployer@$project.iam.gserviceaccount.com"

function Step([string]$Name, [scriptblock]$Block) {
  $global:LASTEXITCODE = 0
  $out = & $Block 2>&1
  if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit $LASTEXITCODE): $(($out | Out-String).Trim())" }
  Write-Host "ok  $Name"
}

Step 'sign-in services on' { gcloud services enable sts.googleapis.com iamcredentials.googleapis.com --project $project --quiet }

gcloud iam service-accounts describe $email --project $project *> $null
if ($LASTEXITCODE -ne 0) {
  Step 'create account' { gcloud iam service-accounts create accaza-deployer --project $project --display-name 'Accaza deployment from GitHub' }
  Start-Sleep -Seconds 15
}

$roles = @(
  'roles/cloudfunctions.admin',            # create, update and delete functions
  'roles/run.admin',                       # the services behind them, and who may call them
  'roles/cloudscheduler.admin',            # scheduled functions
  'roles/firebaserules.admin',             # Firestore and Storage rules
  'roles/firebasedatabase.admin',          # live database rules
  'roles/datastore.indexAdmin',            # Firestore indexes
  'roles/secretmanager.viewer',            # sees that a secret exists, not its value
  'roles/serviceusage.serviceUsageConsumer',
  'roles/artifactregistry.reader',
  'roles/cloudbuild.builds.viewer',
  'roles/firebase.viewer'
)
foreach ($role in $roles) {
  Step $role { gcloud projects add-iam-policy-binding $project --member "serviceAccount:$email" --role $role --condition None --quiet }
}

# Functions run as accaza-functions; Google builds them as the default compute account. Deploying needs leave to use both.
# The compute account still holds Editor, so this sign-in stays powerful until builds get a narrower account.
foreach ($used in "accaza-functions@$project.iam.gserviceaccount.com", "$number-compute@developer.gserviceaccount.com") {
  Step "may deploy as $used" { gcloud iam service-accounts add-iam-policy-binding $used --project $project --member "serviceAccount:$email" --role roles/iam.serviceAccountUser --quiet }
}

gcloud iam workload-identity-pools describe github --location global --project $project *> $null
if ($LASTEXITCODE -ne 0) {
  Step 'create sign-in pool' { gcloud iam workload-identity-pools create github --location global --project $project --display-name 'GitHub Actions' }
}
gcloud iam workload-identity-pools providers describe accaza-deploy --workload-identity-pool github --location global --project $project *> $null
$verb = if ($LASTEXITCODE -ne 0) { 'create-oidc' } else { 'update-oidc' }
Step 'set sign-in rule' {
  gcloud iam workload-identity-pools providers $verb accaza-deploy --workload-identity-pool github --location global --project $project `
    --display-name 'Accaza deploy workflow' --issuer-uri 'https://token.actions.githubusercontent.com' `
    --attribute-mapping 'google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' `
    --attribute-condition "assertion.repository_id == '$repositoryId' && assertion.ref == 'refs/heads/main' && assertion.workflow_ref == '$workflow'"
}
Step 'let that workflow use the account' {
  gcloud iam service-accounts add-iam-policy-binding $email --project $project --role roles/iam.workloadIdentityUser --quiet `
    --member "principalSet://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/github/attribute.repository_id/$repositoryId"
}
Write-Host "Ready: $email"
