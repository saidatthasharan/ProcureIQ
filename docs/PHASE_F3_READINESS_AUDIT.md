# ProcureIQ — Phase F.3 Readiness Audit, Remediation & Acceptance Gate

**Audit & Remediation Timestamp:** 2026-12-03  
**AI Studio Applet ID:** `47c15965-905e-44be-8276-cbed4ada1f46`  
**Dev URL:** `https://ais-dev-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Shared URL:** `https://ais-pre-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Target GitHub Repository:** `saidatthasharan/ProcureIQ` (`main`)  
**Reconciled GitHub Main Commit:** `3c069a5520a5fd51fb42ea915e901ff8770b4104` (`3c069a5`)  
**Phase F.3 Final Readiness Decision:** **`READY WITH BLOCKERS`** *(All code-level security, JWT multi-algorithm/rotation, SQL migration, storage vault, and persistence-honesty blockers closed; remaining blockers are strictly external Supabase project credentials and live database wiring)*

---

## 1. Reconciled Test Evidence (`40 / 40` Deterministic Automated Tests)

### 1.1 Historical Test Count Reconciliation
- **30 / 30 Baseline (Post-Release 3 / Phase F.1)**: Comprised 7 Phase F.1 foundation tests + 11 Release 1 domain engine tests + 6 Release 2 sandbox & storage boundary tests + 5 Release 3 product transformation tests + 1 initial F.2 smoke check = 30 tests.
- **34 / 34 Baseline (Phase F.2 Completion)**: Expanded the Phase F.2 suite to 4 comprehensive tests covering secret-leak detection, 26-table SQL migration validation, full 10-step RFx operational lifecycle, and cross-tenant/RBAC/audit-immutability enforcement (`7 + 11 + 6 + 5 + 4 + 1 = 34` tests across 8 suites).
- **38 / 38 Baseline (Initial Phase F.3 Readiness Audit)**: Added Suite 9 (`Phase F.3 Readiness Audit`) with 4 tests covering runtime restart persistence loss, `NODE_ENV=production` unauthenticated & simulated header rejection, HS256 JWT verification, and SHA-256 duplicate upload idempotency (`34 + 4 = 38` tests).
- **40 / 40 Authoritative Reconciled Baseline (Phase F.3 Remediation & Acceptance Gate)**: Added 2 additional multi-assertion tests in Suite 9 covering asymmetric `RS256` & `ES256` JWT verification, `kid`-based key rotation, `iss`/`aud`/`nbf` validation, `service_role` rejection, `user_metadata`/header role-escalation blocks, storage filename traversal & MIME/size/version-immutability guards, and the 4-state persistence truth table (`38 + 2 = 40` tests across 9 suites).

### 1.2 Exact Test Command, Files & Execution Breakdown
- **Exact Test Command**: `npm test` (executes `tsx --test src/server/__tests__/backend.test.ts`)
- **Test File**: `src/server/__tests__/backend.test.ts`
- **Total Suites**: `9`
- **Total Tests Executed**: `40` (`40 passed`, `0 failed`, `0 skipped`, `0 conditional`, `0 todo`)
- **Execution Environment Classification**:
  - **In-Memory / Mock Adapter & Static SQL Validator Tests**: `40 / 40 PASS`
  - **Live Supabase PostgreSQL & Live Supabase Auth Integration Tests**: `0 Executed` (Blocked on `BLK-F3-01` — no dedicated ProcureIQ Supabase project credentials configured)

| Suite # | Suite Title in `src/server/__tests__/backend.test.ts` | Tests | Status |
| :--- | :--- | :--- | :--- |
| **Suite 1** | `Phase F.1 — Environment Configuration & Validation` | 3 | **3 / 3 PASS** |
| **Suite 2** | `Phase F.1 — Supabase Database Adapter Abstraction` | 1 | **1 / 1 PASS** |
| **Suite 3** | `Phase F.1 — Express API Endpoints, Validation & Error Handling` | 3 | **3 / 3 PASS** |
| **Suite 4** | `Phase F.1 — Existing Deterministic Procurement Calculation Engine Preservation` | 1 | **1 / 1 PASS** |
| **Suite 5** | `Release 1 — Domain Integrity, State Management, Governance & Audit Tests` | 11 | **11 / 11 PASS** |
| **Suite 6** | `Release 2 — Integrated Procurement Sandbox, Ground-Truth Assertions & Six Logical Storage Boundaries` | 6 | **6 / 6 PASS** |
| **Suite 7** | `Full Product Transformation — Versioned SHA-256 Decision Fingerprinting, 6-Format Binary Documents, 10-Domain Factory & 5-Stage Hybrid RAG` | 5 | **5 / 5 PASS** |
| **Suite 8** | `Phase F.1 Reconciliation & Phase F.2 — Relational Schema Migrations, Real API Workflows, Tenant Isolation & Security Tests` | 4 | **4 / 4 PASS** |
| **Suite 9** | `Phase F.3 Readiness Audit — Ephemeral Restart Loss, Production JWT Enforcement, Storage Access Restrictions & Upload Idempotency (In-Memory / Mock Adapter Suite)` | 6 | **6 / 6 PASS** |
| **TOTAL** | **All Automated Verification Suites (`src/server/__tests__/backend.test.ts`)** | **40** | **40 / 40 PASS** |

---

## 2. Authentication Review & Code-Level Remediations (`src/server/middleware/isolationGuard.ts`)

| Finding ID | Security Review Area | Vulnerability / Gap Identified | Code-Level Remediation Implemented |
| :--- | :--- | :--- | :--- |
| **AUTH-01** | **Signing Algorithms & Key Rotation** | Previously assumed only `HS256` with a single static secret. Modern Supabase Auth projects support asymmetric `ES256` (ECDSA P-256) and `RS256` (RSA-2048+) with `kid`-based key rotation via JWKS. | Implemented `verifySupabaseJwtToken()` supporting `HS256`, `RS256`, and `ES256`, plus `keysByKid` (`SUPABASE_JWT_KEYS_JSON`) and `previousJwtSecrets` (`SUPABASE_PREVIOUS_JWT_SECRETS`). Tokens presenting an unknown/revoked `kid` are rejected with `401 UNKNOWN_JWT_KEY_ID`. |
| **AUTH-02** | **Issuer (`iss`), Audience (`aud`) & Temporal Claims (`exp`, `nbf`)** | Previously checked `exp` and `sub` only, without verifying `iss`, `aud`, or `nbf`. | Enforced `iss` validation against `SUPABASE_JWT_ISSUER` / `${SUPABASE_URL}/auth/v1` (`401 INVALID_JWT_ISSUER`), `aud` validation requiring `"authenticated"` (`401 INVALID_JWT_AUDIENCE`), `exp` (`401 EXPIRED_JWT_TOKEN`), and `nbf` (`401 TOKEN_NOT_YET_VALID`). |
| **AUTH-03** | **Production Ephemeral Fallback Hardening** | In non-configured environments, a static fallback string was present in the constructor. | Replaced static fallback with a per-process CSPRNG `crypto.randomBytes(32).toString('hex')` in non-production modes and `null` (fail-closed `401 JWT_VERIFIER_KEY_MISSING`) when `NODE_ENV=production` and no key is configured. |
| **AUTH-04** | **Service-Role Token Rejection on Client Routes** | A leaked or misused `service_role` JWT (`role: "service_role"`) could otherwise be passed as a Bearer token on user API routes. | Explicitly blocks any JWT with `claims.role === 'service_role'` on client API routes with `403 SERVICE_ROLE_TOKEN_FORBIDDEN`. |
| **AUTH-05** | **Untrusted `user_metadata` & Header Role Escalation** | In Supabase Auth, `user_metadata` is editable by the end user, whereas `app_metadata` is server-controlled. A user could attempt to inject `procureiq_role: "procurement_head"` into `user_metadata` or pass `x-procureiq-role: procurement_head` alongside a buyer/auditor JWT. | `SupabaseJwtSessionIdentityResolver` resolves `org_id` and `procureiq_role` strictly from server-controlled `app_metadata`, rejects conflicting `user_metadata` role/org claims (`403 ROLE_ESCALATION_FORBIDDEN` / `403 UNTRUSTED_USER_METADATA_CLAIM`), and rejects conflicting `x-procureiq-role` headers (`403 ROLE_ESCALATION_FORBIDDEN`). |

---

## 3. Database & Tenant-Isolation Review (`/supabase/migrations/0001_*.sql` & `0002_*.sql`)

1. **Composite Tenant-Scoped Foreign Keys (`0001_phase_f2_core_procurement_schema.sql`)**:
   - Every child table includes `org_id` and enforces composite foreign keys `(parent_id, org_id) REFERENCES public.<parent_table>(id, org_id)` across all 26 tables, including newly added composite foreign keys `fk_ext_job_supplier`, `fk_ext_job_document`, `fk_doc_chunks_rfx`, `fk_doc_chunks_supplier`, `fk_ucr_supplier`, `fk_ucr_item`, `fk_eq_extraction_job`, `fk_qli_supplier`, `fk_exc_supplier`, `fk_clarif_supplier`, `fk_scen_alloc_item`, `fk_award_rec_scenario`, and `fk_award_stages_rfx`.
   - Multi-revision quotation line items enforce `CONSTRAINT uq_quotation_cell UNIQUE (org_id, quotation_id, item_id)` so Revision 2+ uploads never collide with Revision 1 cells.
2. **Role-Gated `INSERT`, `UPDATE`, and `DELETE` RLS Policies (`0002_phase_f2_rls_and_storage_policies.sql`)**:
   - All 26 tables have `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`.
   - 50 policies in `0002` enforce tenant membership (`public.current_user_org_ids()`) on `SELECT` and role checks (`public.user_has_org_role(org_id, ...)`) on `INSERT`, `UPDATE`, and `DELETE`.
   - Read-only `auditor` users cannot insert, update, or delete rows in any procurement table.
   - `DELETE` on `rfx_events`, `scenario_simulations`, and `scenario_allocations` is restricted exclusively to `procurement_head`.
3. **Immutable Ledgers & Hardened `SECURITY DEFINER` Functions**:
   - `public.audit_events` and `public.supplier_document_versions` define `SELECT` and `INSERT` RLS policies only (zero `UPDATE` or `DELETE` policies) and enforce `BEFORE UPDATE OR DELETE` triggers (`trg_audit_events_immutable` and `trg_supplier_doc_versions_immutable`) with `SET search_path = public`.
   - `public.current_user_org_ids()` and `public.user_has_org_role()` declare `SECURITY DEFINER STABLE SET search_path = public` with `REVOKE ALL ON FUNCTION ... FROM PUBLIC` and `GRANT EXECUTE` restricted to `authenticated` and `service_role`.
4. **Static vs. Live Schema Verification (`GET /api/schema/migrations`)**:
   - `validatePhaseF2Migrations()` in `src/server/database/migrationRegistry.ts` explicitly returns `validationScope: "static_sql_files_only"` and `liveDatabaseSchemaVerified: false`.

---

## 4. Document Storage Security Review

1. **Private Bucket & Tenant-Folder Policies (`0002_phase_f2_rls_and_storage_policies.sql`)**:
   - Bucket `supplier-documents-vault` is configured with `public = FALSE`, `file_size_limit = 26214400` (25 MB), and an explicit 7-type `allowed_mime_types` array.
   - `storage.objects` policies `p_storage_supplier_docs_select` and `p_storage_supplier_docs_insert` verify `bucket_id = 'supplier-documents-vault'`, `array_length(storage.foldername(name), 1) >= 3`, and `(storage.foldername(name))[1] IN (SELECT public.current_user_org_ids())`. No `UPDATE` or `DELETE` policy exists on `storage.objects` for `supplier-documents-vault`.
2. **Server-Side Filename, Size, MIME, Idempotency & Version Immutability Enforcement (`f2ProcurementService.ts` & `f2ProcurementRepositories.ts`)**:
   - **Path Traversal Guard**: Filenames containing `..`, `/`, `\`, or leading `.` are rejected with `400 INVALID_DOCUMENT_FILENAME`.
   - **Extension & MIME Validation**: Only `.pdf`, `.xlsx`, `.docx`, `.csv`, `.eml`, `.png`, `.jpg`, `.jpeg` and their corresponding canonical MIME types are accepted; executable or script extensions (e.g. `.exe`, `.sh`, `.html`, `.js`) are rejected with `415 UNSUPPORTED_DOCUMENT_MEDIA_TYPE`.
   - **25 MB File Size Limit**: Payloads exceeding `26,214,400` bytes are rejected with `413 DOCUMENT_FILE_TOO_LARGE`.
   - **SHA-256 Duplicate-Upload Idempotency**: Re-uploading identical content bytes for the same `(orgId, rfxId, supplierId)` returns the existing immutable version, extraction job, and quotation with `idempotentDuplicate: true`.
   - **Version Immutability & Private Download Stream**: `DELETE /api/rfx/:rfxId/documents/:documentId/versions/:versionId` and any attempt to overwrite an existing version in `InMemoryDocumentVaultRepository` throw `403 DOCUMENT_VERSION_IMMUTABLE`. `GET /api/rfx/:rfxId/documents/:documentId/versions/:versionId/content` enforces tenant & environment isolation and returns `publicUrl: null` and `accessControl: "private_authenticated_stream"`.

---

## 5. Persistence Architecture & Explicit 4-State Storage Truth Table

`SupabasePostgresAdapter` (`src/server/database/supabaseAdapter.ts`) and `GET /api/health` enforce the following 4-state truth table, verified by automated test `Phase F.3 Readiness Audit #6`:

| State | Operational Condition | `configured` | `endpointReachable` | `schemaVerified` | `readWriteVerified` | `postgresRepositoryBound` | `persistentStorageActive` | `activeStorageEngine` | `status` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **State 1** | **In-memory development mode** (No Supabase / DB env vars set) | `false` | `false` | `false` | `false` | `false` | **`false`** | `in_memory_ephemeral` | `NOT_CONFIGURED` |
| **State 2** | **Database credentials present, schema not verified** (REST endpoint returns 404 on `organisations` or `DATABASE_URL` only) | `true` | `true` (REST) / `false` (URL-only) | `false` | `false` | `false` | **`false`** | `in_memory_ephemeral` | `REACHABLE_SCHEMA_UNVERIFIED` (or `NOT_CONFIGURED` for URL-only) |
| **State 3** | **Schema verified, read/write or PostgreSQL repositories not verified** (`GET /rest/v1/organisations` returns 200, but app repositories are still in-memory) | `true` | `true` | `true` | `false` | `false` | **`false`** | `in_memory_ephemeral` | `SCHEMA_VERIFIED_READ_WRITE_UNVERIFIED` |
| **State 4** | **Fully verified Supabase persistence** (Schema verified + read/write verified + PostgreSQL repositories bound) | `true` | `true` | `true` | `true` | `true` | **`true`** | `supabase_postgres_persistent` | `CONNECTED` |

---

## 6. Remaining Blockers & Exact Owner Actions Required

| Blocker ID | Blocker Description | Exact Owner Action & Credentials Required |
| :--- | :--- | :--- |
| **BLK-F3-01** | **Dedicated ProcureIQ Supabase Project Credentials Not Configured** | Provision a dedicated **ProcureIQ** development Supabase project (do not use MyMark or Urbana) and configure the following server-side environment variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` (or `SUPABASE_JWT_PUBLIC_KEY_PEM` / `SUPABASE_JWT_KEYS_JSON` + `SUPABASE_JWT_ISSUER`), and `DATABASE_URL`. |
| **BLK-F3-02** | **Forward-Only Migrations `0001` & `0002` Not Yet Applied to Live Database** | Once `BLK-F3-01` credentials are provided, apply `/supabase/migrations/0001_phase_f2_core_procurement_schema.sql` and `/supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql` to the dedicated ProcureIQ PostgreSQL instance. |
| **BLK-F3-03** | **Live PostgreSQL Repository Binding (`PostgresPhaseF2RepositoryRegistry`) & Live Verification Pending Credentials** | Once `BLK-F3-01` and `BLK-F3-02` are complete, bind the operational repository interfaces (`IPhaseF2RepositoryRegistry`) to the live PostgreSQL connection (`postgresRepositoryBound: true`, `readWriteVerified: true`) and execute the live restart-persistence and RLS verification suite against the real database. |
