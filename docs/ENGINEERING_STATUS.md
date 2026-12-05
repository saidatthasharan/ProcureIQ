# MyMark ProcureIQ — Engineering Status Report (Phase F.3 Nhost Backend Integration — Issue #3)

**Last Updated:** 2026-12-04  
**Product Identity:** **MyMark ProcureIQ** *(Independent enterprise procurement intelligence product within the MyMark parent brand ecosystem — completely isolated infrastructure from MyMark ERP Ops, MyMark Edu Learn, and MyMark RevOps AI)*  
**AI Studio Applet ID:** `47c15965-905e-44be-8276-cbed4ada1f46`  
**Dev URL:** `https://ais-dev-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Shared URL:** `https://ais-pre-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Target GitHub Repository:** `saidatthasharan/ProcureIQ` (branch: `main`, tracking issue: `https://github.com/saidatthasharan/ProcureIQ/issues/3`)  
**Live Nhost Project:** Subdomain `ywwvkivogfhgkwnzprie` | Region: Mumbai (`ap-south-1`) | Provider: `DATABASE_PROVIDER="nhost"`  
**Nhost Backend Integration Verdict:** **`IMPLEMENTED, NOT LIVE-VERIFIED — the previous CI gate checked only PostgreSQL SELECT 1; Storage upload/download and actual AI Studio runtime configuration remain unverified.`**

---


## Current Release Reconciliation — 6 December 2026

The original verification numbers below describe the earlier `main` baseline, not a successful live Nhost acceptance run. Reinspection found these gaps:

1. The opt-in live test named PostgreSQL & Storage checked only `SELECT 1` on PostgreSQL. It did not call the Nhost Storage API.
2. The mocked Storage test checked the admin-secret header but did not assert the Hasura role and tenant/user session variables needed to scope the privileged Storage request.
3. The health endpoint inferred `PERSISTENT_PRIVATE_VAULT` from configured Storage URL and admin secret values. That is configuration evidence, not proof of an upload/download round trip.
4. The guide's JWT issuer example used `hasura-auth`; the target Nhost Auth session issuer must be verified against the actual token's `iss` claim.
5. The Nhost Storage project still needs explicit `storage.files` Upload/Download permission rules for the `user` role. The server now supplies a verified organisation path pattern (`X-Hasura-ProcureIQ-Storage-Path-Prefix`); the Nhost Dashboard must restrict `bucket_id` and `name LIKE` that session variable, with no Replace/Delete permission. The SQL bucket migration does not create these Hasura permission rules.

A feature branch `fix/nhost-storage-session-and-live-verification` now scopes Storage requests to the database-verified user/organisation/application role and organisation-prefixed object path, makes the health status explicitly `CONFIGURED_UNVERIFIED`, updates the issuer fixture, strengthens mocked Storage permission assertions, and adds an opt-in live Storage upload/download/cleanup test. Latest PR CI run `47561835454` passed: 57 tests passed, 0 failed, 2 live-only checks skipped; TypeScript typecheck and production build passed. The branch is not yet merged or deployed; the real Nhost run is still required.

**Current release decision:** Do not import the ProcureIQ demo pack into Nhost or record ProcureIQ as a working live demo until the Storage permissions have been configured and both live PostgreSQL and live Storage checks pass. No secrets, Nhost project settings, or production data have been changed as part of this code-only branch.

---
## 1. Historical Verification & Build Baseline (`58` Automated Tests: `57` Passing + `1` Opt-In Live Nhost Gate)

| Verification Gate | Exact Command | Result | Classification & Details |
| :--- | :--- | :--- | :--- |
| **Automated Test Suite (`58` total)** | `npm test` (`tsx --test src/server/__tests__/backend.test.ts`) | **57 PASS / 0 FAIL / 1 SKIP** | **12 suites, 58 tests total: 57 mocked/unit/integration tests passed, 0 failed, 1 opt-in live Nhost network test explicitly skipped (`LIVE_NHOST_POSTGRES_URL` not injected in container)** |
| **— Unit & Deterministic Domain Engine Tests** | `npm test` (Suites 1–7) | **30 / 30 PASS** | 8 Phase F.1 foundation + 11 Release 1 engine + 6 Release 2 sandbox/boundaries + 5 Release 3 fingerprinting/6-format doc/10-domain factory/5-stage RAG |
| **— In-Memory API, JWT Auth & Static SQL Tests** | `npm test` (Suites 8–9) | **10 / 10 PASS** | 4 Phase F.2 API workflow/static SQL migration tests + 6 Phase F.3 JWT multi-alg (`HS256`/`RS256`/`ES256`), `kid` rotation, upload idempotency & 4-state health truth table tests |
| **— Mock PostgreSQL & Supabase Compatibility Tests** | `npm test` (Suites 10–11) | **12 / 12 PASS** | Full 6-repository `PostgresPhaseF2RepositoryRegistry` lifecycle, `SupabasePrivateBinaryObjectStore`, database-backed membership verification (`public.users` + `public.organisation_memberships`), atomic rollback, and fail-closed production guards |
| **— Mock Nhost PostgreSQL, Auth, Storage & 6-Part Health Tests** | `npm test` (Suite 12, Tests 1–5) | **5 / 5 PASS** | Nhost provider config (`ywwvkivogfhgkwnzprie` / `ap-south-1`), Hasura JSON `NHOST_JWT_SECRET` parsing, Nhost migration compatibility, Hasura JWT claims (`https://hasura.io/jwt/claims`), `NhostPrivateBinaryObjectStore` (`POST /v1/files`, `GET /v1/files/{id}`), and 6-subsystem `/api/health` telemetry |
| **— Opt-In Live Nhost Integration Gate** | `npm test` (Suite 12, Test 6) | **1 SKIPPED (Truthful Gate)** | Skipped unless `LIVE_NHOST_POSTGRES_URL` is provided at runtime; never falsely counted as a live Nhost pass without live credentials |
| **TypeScript Static Analysis / Lint** | `npm run lint` (`tsc --noEmit`) | **PASS (0 errors)** | Zero TypeScript errors across frontend, backend, PostgreSQL repositories, Nhost storage adapter, auth middleware, and tests |
| **Production Build** | `npm run build` (`vite build`) | **PASS** | Vite production assets compiled cleanly to `dist/` |
| **SQL Migration Static Validation** | `GET /api/schema/migrations` | **PASS (`valid: true`)** | `validationScope: "static_sql_files_only"`, `nhostStorageBucketCompatible: true`, `providerNeutralAuthUserResolverPresent: true`, 26 tables, 26 RLS tables, 50 policies, 12 indexes |

---

## 2. Six-Subsystem Truthful Health Telemetry (`GET /api/health`)

`/api/health` exposes both the 4-state `persistence` summary and separate, truthful status across all six required backend subsystems in `healthChecks`:

1. **`postgresConnectivity`**: `VERIFIED` | `UNREACHABLE` | `NOT_CONFIGURED` (verifies actual `SELECT 1` over `pg.Pool`; never reports `VERIFIED` merely because `NHOST_POSTGRES_URL` or `DATABASE_URL` is set).
2. **`migrationSchemaVerification`**: `VERIFIED` | `INCOMPLETE` | `UNVERIFIED` (verifies all 26 required Phase F.2 tables in `information_schema.tables`).
3. **`transactionalReadWriteVerification`**: `VERIFIED` | `UNVERIFIED` (verifies `BEGIN`, `SET LOCAL ROLE procureiq_app` non-superuser check, `set_config(..., true)`, `ROLLBACK`, `RESET ALL`).
4. **`authenticationConfiguration`**: `CONFIGURED` | `SIMULATION_FALLBACK` (reports active auth provider `'nhost'` | `'supabase'` | `'local_simulation'`, `jwtVerificationConfigured`, and `databaseBackedMembershipRequired: true`).
5. **`privateDocumentStorage`**: the revised branch reports `CONFIGURED_UNVERIFIED` | `EPHEMERAL_IN_MEMORY`. A configured adapter is not the same as a verified live upload/download; a live test is required before calling the private vault operational.
6. **`activeRepositoryImplementation`**: `PERSISTENT_POSTGRES` | `EPHEMERAL_IN_MEMORY` (reports `'PostgresPhaseF2RepositoryRegistry'` vs `'InMemoryPhaseF2RepositoryRegistry'`).

---

## 3. Nhost Backend Integration Deliverables Completed (Issue #3)

1. **Nhost PostgreSQL & Migration Compatibility (`supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql` & `src/server/database/postgresClient.ts`)**:
   - Grants `procureiq_app` to `nhost_admin` and `nhost_hasura` when present in `pg_roles`.
   - Updates `public.current_auth_user_id()` to resolve authenticated user UUIDs from `procureiq.auth_user_id`, `request.jwt.claim.sub`, `request.jwt.claims` (`sub` and `{https://hasura.io/jwt/claims,x-hasura-user-id}`), and `hasura.user`.
   - Detects Nhost's `hasura-storage` schema (`storage.buckets.max_upload_file_size`) and provisions the private 25 MB bucket `supplier-documents-vault` cleanly on Nhost PostgreSQL while preserving Supabase `storage.buckets` + `storage.objects` compatibility.
2. **Nhost Private Document Storage (`NhostPrivateBinaryObjectStore` in `src/server/repositories/postgresPhaseF2Repositories.ts`)**:
   - Uses the Nhost Storage REST API (`POST /files`, `GET /files/{id}`) with a server-side Hasura admin session scoped by the active database-verified user, organisation and application role. Nhost Dashboard Storage permissions must separately grant user-role Upload/Download constrained to the same organisation.
   - Derives deterministic UUIDv5-style file IDs (`deriveDeterministicNhostFileId`) from canonical organisation-scoped object keys so immutable document versions can never be overwritten (`403 DOCUMENT_VERSION_IMMUTABLE`).
   - Enforces 25 MB upload limit (`413 DOCUMENT_FILE_TOO_LARGE`), SHA-256 verification before upload (`422 DOCUMENT_HASH_MISMATCH`) and after download (`500 DOCUMENT_INTEGRITY_VERIFICATION_FAILED`), cross-organisation denial (`403 CROSS_ORGANISATION_ACCESS_DENIED`), zero public URLs, and redaction of `#adminSecret`.
3. **Nhost Authentication & Database-Backed RBAC (`src/server/middleware/isolationGuard.ts` & `src/server/config/env.ts`)**:
   - Supports `NHOST_JWT_SECRET` in both raw secret string format and Hasura JSON format (`{"type":"HS256"|"RS256"|"ES256","key":"...","issuer":"..."}`), plus `NHOST_PREVIOUS_JWT_SECRETS`, `NHOST_JWT_PUBLIC_KEY_PEM`, `NHOST_JWT_KEYS_JSON`, `NHOST_JWT_ISSUER`, and `NHOST_JWT_AUDIENCE`.
   - Validates `https://hasura.io/jwt/claims` (`x-hasura-user-id`, `x-hasura-default-role`, `x-hasura-allowed-roles`, `x-hasura-org-id`, `x-hasura-procureiq-role`), blocks `admin` / `nhost_admin` / `service_role` tokens on client routes (`403 SERVICE_ROLE_TOKEN_FORBIDDEN`), and enforces authoritative membership & role checks against `public.users` and `public.organisation_memberships`.

