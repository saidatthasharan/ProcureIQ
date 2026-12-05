# MyMark ProcureIQ — Nhost Backend Integration Guide (Issue #3)

**Repository:** `saidatthasharan/ProcureIQ`  
**Tracking issue:** https://github.com/saidatthasharan/ProcureIQ/issues/3  
**Target Nhost project:** `ywwvkivogfhgkwnzprie`  
**Region:** Mumbai (`ap-south-1`)

> **Release status:** Nhost integration code is present, but a live Nhost acceptance run is still required. Passing mocked tests, TypeScript checks, or a PostgreSQL `SELECT 1` must not be described as a complete live integration.

## 1. Architecture and security boundaries

- **PostgreSQL:** `PostgresPhaseF2RepositoryRegistry` connects through `NHOST_POSTGRES_URL` (or the explicitly selected `DATABASE_URL`). Application transactions use the non-superuser `procureiq_app` role and transaction-local tenant/user claims.
- **Authentication:** Nhost session JWTs are cryptographically verified by the API. The API then resolves the user's active organisation membership and application role from `public.users` and `public.organisation_memberships`. Request-supplied organisation or role selectors are not authoritative.
- **Private document storage:** `NhostPrivateBinaryObjectStore` calls Nhost Storage's `/files` API using a server-side Hasura admin session. The request is scoped to the database-verified user and tenant using `x-hasura-role: user`, `x-hasura-user-id`, `x-hasura-org-id`, `x-hasura-procureiq-role`, and a server-generated `x-hasura-procureiq-storage-path-prefix` (`{org-id}/%`). The admin secret must never reach browser code.
- **Document safeguards:** supplier files use the private `supplier-documents-vault` bucket, organisation-scoped object keys, deterministic file IDs, immutable versions, a 25 MB limit, and SHA-256 verification before upload and after download.

## 2. Server-side environment configuration

Set these values in the AI Studio server-side environment/secrets. Never commit real credentials or expose secrets through `VITE_*` variables.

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
NHOST_ADMIN_SECRET="<SERVER_SIDE_NHOST_ADMIN_SECRET>"
NHOST_JWT_SECRET="<NHOST_AUTH_JWT_SIGNING_KEY>"
NHOST_JWT_ISSUER="https://ywwvkivogfhgkwnzprie.auth.ap-south-1.nhost.run/v1"
```

The issuer must match the `iss` claim issued by this project's Nhost Auth service. The example URL above matches the target project's Auth endpoint; verify it against a real session token before enabling production traffic.

## 3. Apply forward-only database migrations

Apply the existing migrations in order against the dedicated Nhost PostgreSQL project, using the approved migration-owner connection:

```bash
psql "$NHOST_POSTGRES_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0001_phase_f2_core_procurement_schema.sql
psql "$NHOST_POSTGRES_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql
```

Migration `0002_phase_f2_rls_and_storage_policies.sql` detects Nhost's `storage.buckets` schema, provisions the private `supplier-documents-vault` bucket with a 25 MB cap, grants the application role to the relevant Nhost database roles when present, and installs the provider-neutral auth-user resolver.

Do not run migrations against a different project or use a production/customer database as the test target.

## 4. Configure Nhost Storage permissions (required)

Creating a private bucket does not grant file access. Nhost Storage follows a deny-by-default permission model. Configure the `user` role in the Nhost Dashboard under **Storage → Permissions** for the private `supplier-documents-vault` bucket.

The application sends a Hasura admin session from the trusted backend only: `x-hasura-admin-secret`, `x-hasura-role: user`, the database-verified `x-hasura-user-id`, `x-hasura-org-id`, and the application role. It also sends `x-hasura-procureiq-storage-path-prefix`, constructed on the server as `{verified-org-id}/%`. The organisation ID comes from the active database membership, not a request header. LIKE metacharacters in that ID are escaped before the prefix is added.

Set the `user` role permissions on `storage.files` as follows (combine the conditions with AND):

- **Upload / insert check:** `bucket_id` equals `supplier-documents-vault`; `name` `_like` `X-Hasura-ProcureIQ-Storage-Path-Prefix`.
- **Download / select filter:** the same bucket check and the same `name` `_like` session-variable check.
- **Replace / update:** no permission.
- **Delete:** no permission.

The object key format is `{org_id}/{rfx_id}/{supplier_id}/v{n}_{filename}`; the Storage `name` therefore starts with the verified organisation ID followed by `/`. The session-variable pattern scopes both upload and download to that organisation without a second file-mapping table or relationship.

Nhost's Hasura admin-session mechanism allows the server to attach a role and session variables while still applying the selected role's permission rules. Keep `NHOST_ADMIN_SECRET` server-side only. Do not expose it, the Storage URL as an application upload path, or the custom session header to browser code. The API must continue to verify membership and enforce the organisation path before any Storage request.

Test three cases before acceptance:
1. A tenant A server request can upload and download a file under the tenant A prefix.
2. A tenant A request cannot download a tenant B key, and a user JWT without the server-generated path-prefix claim cannot access files in the private bucket.
3. Replace and Delete are denied for the application `user` role.

Until these dashboard permission rules and the live upload/download checks are applied and pass, the private vault is not live-ready.

## 5. Health and live integration verification

The API health endpoint is available at:

```bash
curl -s http://localhost:3000/api/health | jq .healthChecks
```

`privateDocumentStorage.status` now reports `CONFIGURED_UNVERIFIED` when the adapter is configured. Configuration alone does not prove Storage permissions or file I/O. The status is deliberately not called verified until an actual live upload/download check has passed.

Run the mocked test suite normally:

```bash
npm test
npm run lint
npm run build
```

The live PostgreSQL test is opt-in and currently verifies a real connection with `SELECT 1`. The live Storage test additionally checks that a configured test user has an active organisation membership, uploads and downloads a unique private file with the `user` role and organisation session variables, checks the exact bytes and SHA-256, then removes the test object.

Set these values only in a trusted test environment:

```bash
LIVE_NHOST_POSTGRES_URL="$NHOST_POSTGRES_URL" \
LIVE_NHOST_STORAGE_URL="$NHOST_STORAGE_URL" \
LIVE_NHOST_ADMIN_SECRET="$NHOST_ADMIN_SECRET" \
LIVE_NHOST_STORAGE_TEST_USER_ID="<active-Nhost-user-uuid>" \
LIVE_NHOST_STORAGE_TEST_ORG_ID="<active-organisation-id>" \
npm test
```

The live Storage test is skipped unless all five values are supplied. The test identity must already exist in Nhost Auth, have an active row in `public.users`, and an active membership in the selected organisation. The Nhost `user` Storage permissions described in section 4 must also be configured.

A full release sign-off still requires live Auth-token verification, schema/migration checks, app-role read/write verification, private Storage upload/download, cross-tenant denial, immutable overwrite denial, and an end-to-end procurement workflow. Do not infer these checks from the PostgreSQL connection test.

## 6. Release checklist

- [ ] Confirm `DATABASE_PROVIDER=nhost` in the actual AI Studio server-side runtime.
- [ ] Verify the target Nhost Auth issuer against a real session token.
- [ ] Apply both migrations to the intended Nhost project and verify required tables and RLS/role protections.
- [ ] Configure the private Storage `user` role permissions in the Nhost Dashboard.
- [ ] Run the real PostgreSQL and Storage opt-in tests with a dedicated test identity.
- [ ] Verify user authentication, active membership and role enforcement on the live API.
- [ ] Verify tenant A cannot access tenant B's database records or private files.
- [ ] Verify immutable versions cannot be replaced.
- [ ] Run an end-to-end RFQ, bid comparison, evaluation, approval and audit journey.
- [ ] Only after every gate passes, import the ProcureIQ demo dataset and prepare a restricted Loom environment.

