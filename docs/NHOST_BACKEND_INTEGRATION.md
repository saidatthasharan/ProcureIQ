# MyMark ProcureIQ — Nhost Backend Integration Guide (Issue #3)

**GitHub Repository:** `saidatthasharan/ProcureIQ` (`main` branch)  
**GitHub Tracking Issue:** `https://github.com/saidatthasharan/ProcureIQ/issues/3`  
**Live Nhost Project Subdomain:** `ywwvkivogfhgkwnzprie`  
**Live Nhost Project Region:** Mumbai (`ap-south-1`)  

---

## 1. Architecture Overview

MyMark ProcureIQ uses a provider-neutral PostgreSQL persistence and security architecture configured for Nhost (`DATABASE_PROVIDER="nhost"`):

- **Relational Persistence (`PostgresPhaseF2RepositoryRegistry`)**: Direct PostgreSQL connection via `pg.Pool` (`NHOST_POSTGRES_URL` or `DATABASE_URL`) executing parameterised SQL inside `executeTenantScopedTransaction()`. Every transaction runs `BEGIN`, verifies and switches to the non-superuser role `SET LOCAL ROLE procureiq_app`, sets transaction-local RLS session claims (`request.jwt.claim.sub`, `request.jwt.claims` including `https://hasura.io/jwt/claims`, `procureiq.auth_user_id`, `procureiq.org_id`, `procureiq.user_role`, `procureiq.environment_scope`), and guarantees `RESET ALL` on connection release.
- **Private Document Vault (`NhostPrivateBinaryObjectStore`)**: Connects to Nhost Storage (`https://ywwvkivogfhgkwnzprie.storage.ap-south-1.nhost.run/v1/files`) using server-only `x-hasura-admin-secret`. Stores supplier quotation binaries in private bucket `supplier-documents-vault` under organisation-scoped keys (`{org_id}/{rfx_id}/{supplier_id}/v{n}_{filename}`) with deterministic UUIDv5 file IDs, 25 MB upload limit, SHA-256 verification before upload and after download, and strict version immutability.
- **Nhost Auth JWT & Database-Backed RBAC (`NhostJwtSessionIdentityResolver`)**: Cryptographically verifies Nhost Auth JWTs (`HS256`, `RS256`, `ES256`, raw secret or Hasura JSON `NHOST_JWT_SECRET`, and `kid` key rotation), validates `https://hasura.io/jwt/claims` (`x-hasura-user-id`, `x-hasura-default-role`, `x-hasura-allowed-roles`, `x-hasura-org-id`, `x-hasura-procureiq-role`), blocks `admin` / `nhost_admin` / `service_role` tokens on client routes, and resolves authoritative organisation membership and role from `public.users` and `public.organisation_memberships`.

---

## 2. Environment Configuration (`.env`)

Set the following server-side environment variables in your deployment environment (never commit real secrets to Git and never prefix secrets with `VITE_`):

```dotenv
NODE_ENV="production"
DATABASE_PROVIDER="nhost"
POSTGRES_APP_ROLE="procureiq_app"

NHOST_SUBDOMAIN="ywwvkivogfhgkwnzprie"
NHOST_REGION="ap-south-1"
NHOST_POSTGRES_URL="postgresql://postgres:<PASSWORD>@ywwvkivogfhgkwnzprie.db.ap-south-1.nhost.run:5432/ywwvkivogfhgkwnzprie"
NHOST_AUTH_URL="https://ywwvkivogfhgkwnzprie.auth.ap-south-1.nhost.run/v1"
NHOST_STORAGE_URL="https://ywwvkivogfhgkwnzprie.storage.ap-south-1.nhost.run/v1"
NHOST_GRAPHQL_URL="https://ywwvkivogfhgkwnzprie.hasura.ap-south-1.nhost.run/v1/graphql"
NHOST_ADMIN_SECRET="<YOUR_NHOST_ADMIN_SECRET>"
NHOST_JWT_SECRET='{"type":"HS256","key":"<YOUR_NHOST_JWT_KEY>","issuer":"hasura-auth"}'
```

---

## 3. Deploying Forward-Only SQL Migrations to Nhost PostgreSQL

Apply the forward-only SQL migrations in order against `ywwvkivogfhgkwnzprie.db.ap-south-1.nhost.run`:

```bash
psql "$NHOST_POSTGRES_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0001_phase_f2_core_procurement_schema.sql
psql "$NHOST_POSTGRES_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql
```

Migration `0002_phase_f2_rls_and_storage_policies.sql` automatically detects Nhost's `storage.buckets` schema (`max_upload_file_size`), configures the private `supplier-documents-vault` bucket (max 25 MB), grants `procureiq_app` to `nhost_admin` and `nhost_hasura`, and installs the provider-neutral `public.current_auth_user_id()` function.

---

## 4. Verifying Live Nhost Health & Running Opt-In Live Tests

1. **Check 6-Subsystem Health Telemetry**:
   ```bash
   curl -s http://localhost:3000/api/health | jq .healthChecks
   ```
2. **Run Mocked + Opt-In Live Integration Test Suite**:
   ```bash
   LIVE_NHOST_POSTGRES_URL="$NHOST_POSTGRES_URL" npm test
   ```
