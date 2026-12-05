# MyMark ProcureIQ — Nhost Backend Integration Guide (Issue #3)

**GitHub Repository:** `saidatthasharan/ProcureIQ` (`main` branch)  
**GitHub Tracking Issue:** `https://github.com/saidatthasharan/ProcureIQ/issues/3`  
**Live Nhost Project Subdomain:** `ywwvkivogfhgkwnzprie`  
**Live Nhost Project Region:** Mumbai (`ap-south-1`)  

---

## 1. Architecture Overview

MyMark ProcureIQ uses a provider-neutral PostgreSQL persistence and security architecture configured for Nhost (`DATABASE_PROVIDER="nhost"`):

- **Relational Persistence (`PostgresPhaseF2RepositoryRegistry`)**: Direct PostgreSQL connection via `pg.Pool` (`NHOST_POSTGRES_URL` or `DATABASE_URL`) executing parameterised SQL inside `executeTenantScopedTransaction()`. Every transaction runs `BEGIN`, verifies and switches to the non-superuser role `SET LOCAL ROLE procureiq_app`, sets transaction-local RLS session claims (`request.jwt.claim.sub`, `request.jwt.claims` including `https://hasura.io/jwt/claims`, `procureiq.auth_user_id`, `procureiq.org_id`, `procureiq.user_role`, `procureiq.environment_scope`), and guarantees `RESET ALL` on connection release.
- **Private Document Vault (`NhostPrivateBinaryObjectStore`)**: Uses the Nhost Storage REST API from the trusted server. Each request carries a Hasura admin session scoped to `x-hasura-role: user`, the database-verified `x-hasura-user-id`, `x-hasura-org-id`, and `x-hasura-procureiq-role`. The admin secret remains server-side. Supplier quotation binaries are stored in private bucket `supplier-documents-vault` under organisation-scoped keys (`{org_id}/{rfx_id}/{supplier_id}/v{n}_{filename}`) with deterministic file IDs, a 25 MB upload limit, SHA-256 verification and immutable versions. Nhost Storage permissions for the `user` role must separately be configured to allow only Upload/Download in this bucket when the file metadata organisation matches `X-Hasura-Org-Id`.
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
NHOST_JWT_SECRET="<YOUR_NHOST_JWT_KEY>"
NHOST_JWT_ISSUER="https://ywwvkivogfhgkwnzprie.auth.ap-south-1.nhost.run/v1"
```

---


## 3. Nhost Storage Role Permissions (Required)

Creating the `supplier-documents-vault` bucket does not configure Hasura Storage permissions. Nhost documents Storage as deny-by-default: roles receive no file access until Upload/Download permissions are explicitly granted. In the Nhost Dashboard, open **Storage → Permissions** and configure the `user` role for `storage.files`:

- Grant **Upload** only for bucket `supplier-documents-vault` and only when file metadata `orgId` matches the `X-Hasura-Org-Id` session variable.
- Grant **Download** with the same bucket and organisation condition.
- Do not grant **Replace** or **Delete** to the application `user` role; immutable document versions are enforced by the application.
- Keep `NHOST_ADMIN_SECRET` server-side only. The adapter sets the Hasura admin-session role and variables only after `public.users` / `public.organisation_memberships` verification succeeds.

The Nhost Storage permission grid and `storage.files` rules are project metadata; the SQL bucket migration does not create them. Do not treat the private vault as live until this role configuration has been applied and the live upload/download test below passes.

## 4. Verifying Live Nhost Health & Running Opt-In Live Tests

1. **Check 6-Subsystem Health Telemetry**:
   ```bash
   curl -s http://localhost:3000/api/health | jq .healthChecks
   ```
   `privateDocumentStorage.status` reports `CONFIGURED_UNVERIFIED` until a live Storage test is run. Configured environment variables alone are not proof of file upload/download.
2. **Run Mocked + Opt-In Live Integration Test Suite**:
   ```bash
   LIVE_NHOST_POSTGRES_URL="$NHOST_POSTGRES_URL" \
   LIVE_NHOST_STORAGE_URL="$NHOST_STORAGE_URL" \
   LIVE_NHOST_ADMIN_SECRET="$NHOST_ADMIN_SECRET" \
   LIVE_NHOST_STORAGE_TEST_USER_ID="<active-Nhost-user-uuid>" \
   LIVE_NHOST_STORAGE_TEST_ORG_ID="<active-organisation-id>" npm test
   ```
   The live Storage test verifies that the configured user has an active database membership, uploads and downloads a unique private object using the `user` Hasura role and organisation session variable, checks the exact bytes / SHA-256, and deletes the temporary file. The test is skipped unless all five live values are provided.

   The Postgres live gate currently verifies a real connection with `SELECT 1`; schema, migration, Auth, and permission readiness still require the full deployment/UAT acceptance run.

---

## 5. Expected Production Checklist

1. Confirm `DATABASE_PROVIDER=nhost`, the Nhost connection and auth issuer configuration in AI Studio server-side secrets.
2. Apply the forward-only migrations against the dedicated Nhost project using the approved migration workflow.
3. Configure the private Storage role permissions in the Nhost Dashboard as above.
4. Verify a real Nhost Auth session, database-backed membership/role enforcement, private upload/download, cross-tenant denial and immutable overwrite denial.
5. Confirm `/api/health` reports PostgreSQL/schema/read-write/auth state accurately and the live Nhost Storage acceptance test passes.
6. Only then load the product demo records and proceed with a restricted release.

## 6. Deploying Forward-Only SQL Migrations to Nhost PostgreSQL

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
