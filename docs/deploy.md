# Deploying to Cloud Run

## One-time: Workload Identity Federation (no keys in GitHub)

```bash
PROJECT=ai-ops-agent-ad1cba
REPO=elia1993/ai-ops-agent
gcloud iam service-accounts create github-deployer --project $PROJECT
for role in roles/run.admin roles/iam.serviceAccountUser roles/cloudbuild.builds.editor \
            roles/artifactregistry.admin roles/storage.admin; do
  gcloud projects add-iam-policy-binding $PROJECT \
    --member "serviceAccount:github-deployer@$PROJECT.iam.gserviceaccount.com" --role $role
done
gcloud iam workload-identity-pools create github --location global --project $PROJECT
gcloud iam workload-identity-pools providers create-oidc github --project $PROJECT \
  --location global --workload-identity-pool github \
  --issuer-uri https://token.actions.githubusercontent.com \
  --attribute-mapping "google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition "assertion.repository=='$REPO'"
POOL=$(gcloud iam workload-identity-pools describe github --location global --project $PROJECT --format 'value(name)')
gcloud iam service-accounts add-iam-policy-binding github-deployer@$PROJECT.iam.gserviceaccount.com \
  --project $PROJECT --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/$POOL/attribute.repository/$REPO"
```

Then in GitHub → Settings → Variables (Actions), set `GCP_PROJECT_ID`, `GCP_REGION`,
`GCP_WIF_PROVIDER` (`projects/<number>/locations/global/workloadIdentityPools/github/providers/github`)
and `GCP_DEPLOY_SA` (`github-deployer@<project>.iam.gserviceaccount.com`).

## Runtime configuration

Secrets are set on the Cloud Run service (or Secret Manager), never in the repo:

```bash
gcloud run services update ai-ops-agent --region us-central1 --project ai-ops-agent-ad1cba \
  --update-env-vars NEW_RELIC_ACCOUNT_ID=8797184,GEMINI_MODEL=gemini-flash-latest
# secrets: use --update-secrets with Secret Manager, or the console
```

## Cost guard

Billing must be enabled for Cloud Run. With `--max-instances 1` and scale-to-zero this stays inside
the free tier; add a budget alert (e.g. $1) under Billing → Budgets & alerts.
