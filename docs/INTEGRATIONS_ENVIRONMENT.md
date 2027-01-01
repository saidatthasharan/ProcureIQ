# MySource Integration Environment

All values below are server-side environment variables and are not committed.

## Required for production
- NODE_ENV=production
- DATABASE_PROVIDER=nhost (or supabase for a dedicated MySource project)
- DATABASE_URL=<dedicated MySource Postgres connection string>
- POSTGRES_APP_ROLE=procureiq_app
- NHOST_JWT_SECRET / NHOST_JWT_PUBLIC_KEY_PEM or SUPABASE_JWT_* (provider-specific verified keys)
- APP_URL=https://<MySource domain>

## Optional AI
- GEMINI_API_KEY
- GEMINI_MODEL
- GEMINI_EMBEDDING_MODEL

## Optional document storage
- NHOST_STORAGE_URL + NHOST_ADMIN_SECRET, or supported Supabase private bucket configuration
- AWS_REGION + AWS_S3_BUCKET + server-side AWS credentials supplied by secure runtime environment

## Optional connector credentials (server-side only)
Provider adapters must be configured only by the secure environment. The exact variable naming must be agreed with the API adapter implementation and each provider's official OAuth/API requirements. Never add secrets to client `VITE_` environment variables or repository files.

## Environments
- Local / unit tests: explicit local simulation.
- Netlify deploy preview: sandbox only, isolated database/bucket, no production provider access.
- Netlify production: verified JWT + database membership + persistent Postgres; fail closed if missing.
- Live third-party connector accounts: separate vendor sandboxes and least-privilege scopes.
