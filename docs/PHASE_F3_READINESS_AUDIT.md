# MyMark ProcureIQ — Phase F.3 Readiness Audit & Final Pre-Supabase Acceptance Report

**Audit & Remediation Timestamp:** 2026-12-04  
**Product Identity:** **MyMark ProcureIQ** *(Independent enterprise procurement intelligence product within the MyMark parent brand ecosystem)*  
**AI Studio Applet ID:** `47c15965-905e-44be-8276-cbed4ada1f46`  
**Dev URL:** `https://ais-dev-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Shared URL:** `https://ais-pre-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Target GitHub Repository:** `saidatthasharan/ProcureIQ` (`main`)  
**Latest Verified GitHub Commit:** `25fab3f0408529b0d2a2f2ee89dbcfe6f47383b9` (`25fab3f`)  
**Final Pre-Supabase Readiness Verdict:** **`READY FOR SUPABASE CONNECTION`**

---

## 1. Reconciled Automated Test Evidence (`52 / 52` Passing Across 11 Suites)

### 1.1 Historical Test Count Reconciliation
- **30 / 30 Baseline (Post-Release 3 / Phase F.1)**: 8 Phase F.1 foundation tests + 11 Release 1 domain engine tests + 6 Release 2 sandbox & storage boundary tests + 5 Release 3 product transformation tests = 30 tests.
- **34 / 34 Baseline (Phase F.2 Completion)**: Added Suite 8 (`Phase F.1 Reconciliation & Phase F.2`) with 4 end-to-end API workflow, static SQL migration, and tenant-isolation tests (`30 + 4 = 34`).
- **40 / 40 Baseline (Phase F.3 Initial Security Remediation)**: Added Suite 9 (`Phase F.3 Readiness Audit`) with 6 tests covering process-restart ephemeral loss, production JWT enforcement, `HS256`/`RS256`/`ES256` + `kid` rotation, SHA-256 upload idempotency, and the 4-state health truth table (`34 + 6 = 40`).
- **44 / 44 Baseline (Phase F.3 Provider-Neutral PostgreSQL Stage 1 & 2)**: Added Suite 10 (`Phase F.3 Stage 1 & Stage 2`) with 4 tests verifying provider-neutral PostgreSQL config, native `pgPool` 4-state health checks, full 6-repository `PostgresPhaseF2RepositoryRegistry` persistence across simulated restarts, and non-superuser `SET LOCAL ROLE procureiq_app` transaction rollback (`40 + 4 = 44`).
- **50 / 50 Baseline (Commit `25fab3f` — Runtime Integration & Supabase Readiness)**: Added Suite 11 (`Phase F.3 Runtime Integration & Supabase Readiness`) with 6 tests verifying `DATABASE_PROVIDER="supabase"` default, runtime wiring into `createApiApp`, `503 PRODUCTION_IN_MEMORY_FALLBACK_FORBIDDEN`, credential redaction on DB failure, cross-tenant isolation on `PostgresPhaseF2RepositoryRegistry`, and the conditional live PostgreSQL gate (`44 + 6 = 50`).
- **52 / 52 Authoritative Final Pre-Supabase Baseline (Current)**: Added Suite 11 Tests 7 & 8 verifying `SupabasePrivateBinaryObjectStore` (`supplier-documents-vault`, `503 PRODUCTION_IN_MEMORY_STORAGE_FORBIDDEN`, org-scoped object paths, SHA-256 upload/download integrity, `x-upsert: false` immutability, atomic PostgreSQL metadata rollback on storage upload failure) and database-backed organisation membership & role verification (`public.users` + `public.organisation_memberships`, `403 ORG_MEMBERSHIP_NOT_FOUND`, `403 USER_ACCOUNT_INACTIVE`, `403 ROLE_ESCALATION_FORBIDDEN`, and `sub`-only JWT membership resolution) (`50 + 2 = 52`).

### 1.2 Exact Test Breakdown by Category (Never Mixing Mock and Live Tests)

- **Exact Command**: `npm test` (`tsx --test src/server/__tests__/backend.test.ts`)
- **Total Suites**: `11`
- **Total Tests Executed**: `52` (`52 passed`, `0 failed`, `0 skipped`, `1 conditional offline gate`, `0 todo`)

| Test Category | Executed | Passed | Failed | Skipped | Conditional | Notes |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **1. Unit & Deterministic Procurement Engine Tests** (Suites 1–7) | 30 | 30 | 0 | 0 | 0 | Env validation, Release 1 domain engine, Release 2 sandbox & 6 boundaries, Release 3 SHA-256 fingerprint, 6-format parser, 10-domain factory, 5-stage RAG |
| **2. In-Memory API Workflow & JWT Auth Security Tests** (Suites 8–9) | 9 | 9 | 0 | 0 | 0 | 10-step RFx workflow, `HS256`/`RS256`/`ES256` JWT verification, `kid` key rotation, upload idempotency, 4-state health adapter |
| **3. Static SQL Migration Validation Tests** (Suite 8 Test 2) | 1 | 1 | 0 | 0 | 0 | Verifies `0001` & `0002` SQL migrations (`26` tables, `26` forced RLS tables, `50` policies, composite FKs, hardened `SECURITY DEFINER` functions) |
| **4. Mock PostgreSQL & Mock Supabase Storage HTTP Tests** (Suite 10 Tests 1–4; Suite 11 Tests 1–5, 7–8) | 11 | 11 | 0 | 0 | 0 | `PostgresPhaseF2RepositoryRegistry` (all 6 repositories), `SupabasePrivateBinaryObjectStore`, DB-backed membership verification (`public.users` + `public.organisation_memberships`), atomic rollback, fail-closed production |
| **5. Conditional Live PostgreSQL Gate** (Suite 11 Test 6) | 1 | 1 | 0 | 0 | 1 | Runs live `NodePgPool` probe when `LIVE_POSTGRES_TEST_URL` is set; emits explicit diagnostic notice in offline CI |
| **6. Live External Supabase PostgreSQL & Live Supabase Storage Tests** | **0** | **0** | **0** | **0** | **0** | Requires external dedicated MyMark ProcureIQ Supabase project credentials (`DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) |
| **TOTAL AUTOMATED SUITE** | **52** | **52** | **0** | **0** | **1** | **52 / 52 PASS** |

---

## 2. Persistent Private Document Storage Verification (`SupabasePrivateBinaryObjectStore`)

| Requirement | Implementation in `src/server/repositories/postgresPhaseF2Repositories.ts` | Verified By |
| :--- | :--- | :--- |
| **Dedicated Private Bucket (`supplier-documents-vault`)** | `PRIVATE_SUPPLIER_DOCUMENTS_BUCKET = 'supplier-documents-vault'`. Provisioned in `0002_phase_f2_rls_and_storage_policies.sql` with `public = FALSE`, `file_size_limit = 26214400` (25 MB), and explicit 7-MIME allowlist. | Suite 8 Test 2 & Suite 11 Test 7 |
| **Never Publicly Accessible** | `SupabasePrivateBinaryObjectStore` never calls `/storage/v1/object/public/...`. Uploads use `POST /storage/v1/object/supplier-documents-vault/{path}` and downloads use `GET /storage/v1/object/authenticated/supplier-documents-vault/{path}` behind tenant-authorised backend routes (`publicUrl: null`). | Suite 9 Test 4 & Suite 11 Tests 5, 7 |
| **Organisation-Scoped Object Paths** | `validateOrganisationScopedObjectPath(ctx.orgId, storageObjectKey)` enforces `{org_id}/{rfx_id}/{supplier_id}/v{n}_{filename}` (minimum 4 segments), blocks traversal (`..`, `\`, leading `/`) with `400 INVALID_STORAGE_OBJECT_KEY`, and blocks cross-tenant prefixes with `403 CROSS_ORGANISATION_ACCESS_DENIED`. | Suite 11 Test 7b, 7c |
| **SHA-256 Integrity Verification** | Computes SHA-256 over raw bytes prior to upload (`422 DOCUMENT_HASH_MISMATCH` on mismatch) and re-verifies SHA-256 over downloaded bytes before returning content (`500 DOCUMENT_INTEGRITY_VERIFICATION_FAILED` on corruption). | Suite 11 Test 7c |
| **Duplicate-Upload Idempotency & Immutable Versions** | Content-hash duplicate uploads return the existing version with `idempotentDuplicate: true`. Storage uploads set `x-upsert: false`; HTTP 409 conflicts and version delete attempts return `403 DOCUMENT_VERSION_IMMUTABLE`. | Suite 9 Test 4 & Suite 11 Test 7c |
| **Transactional Metadata & Binary Failure Handling** | `PostgresDocumentVaultRepository.saveDocumentAndVersion()` invokes `this.objectStore.putObject()` inside `executeTenantScopedTransaction()`. If storage upload fails, the PostgreSQL transaction rolls back atomically, leaving zero orphaned rows in `supplier_documents` or `supplier_document_versions`. | Suite 11 Test 7d |
| **Fail-Closed Production Guard & Credential Protection** | In `NODE_ENV=production`, `PostgresDocumentVaultRepository` rejects `InMemoryPrivateBinaryObjectStore` with `503 PRODUCTION_IN_MEMORY_STORAGE_FORBIDDEN`. `SUPABASE_SERVICE_ROLE_KEY` is stored in private `#serviceRoleKey` and redacted from all error messages and `/api/health`. | Suite 11 Tests 4, 7a, 7d |

---

## 3. PostgreSQL Repository Runtime Verification (`PostgresPhaseF2RepositoryRegistry`)

All 6 operational repositories in `src/server/repositories/postgresPhaseF2Repositories.ts` have been verified method-by-method:

1. **`PostgresOrganisationRepository` (`IOrganisationRepository`)**:
   - `ensureOrganisation(ctx)`, `getOrganisation(ctx)`, `listMemberships(ctx)`, `provisionUserMembership(input)`, `verifyDatabaseMembership(input)`.
   - Persists and queries `public.organisations`, `public.users`, and `public.organisation_memberships`.
2. **`PostgresRfxEventRepository` (`IRfxEventRepository`)**:
   - `createRfxEvent(ctx, rfx)`, `getRfxEvent(ctx, rfxId)`, `listRfxEvents(ctx)`, `updateRfxEvent(ctx, rfx)`, `inviteSupplierToRfx(ctx, rfxId, supplier)`, `upsertQuestionnaireResponses(ctx, rfxId, responses)`.
   - Persists and queries `public.rfx_events`, `public.rfx_line_items`, `public.suppliers`, `public.rfx_suppliers`, `public.supplier_qualifications`, `public.questionnaire_questions`, `public.vendor_questionnaire_responses`, `public.evaluation_criteria`, `public.supplier_evaluation_scores`, `public.unit_conversion_rules`, `public.extraction_exceptions`, and `public.vendor_clarifications`.
3. **`PostgresDocumentVaultRepository` (`IDocumentVaultRepository`)**:
   - `saveDocumentAndVersion(ctx, doc, version, rawBytes)`, `getDocument(ctx, documentId)`, `listDocumentsForRfx(ctx, rfxId)`, `getDocumentVersion(ctx, versionId)`, `listVersionsForDocument(ctx, documentId)`, `getRawDocumentBytes(ctx, versionId)`, `attemptIllegalVersionMutationOrDelete(versionId)`, `getActiveObjectStoreImplementation()`.
   - Persists metadata in `public.supplier_documents` and `public.supplier_document_versions` and binary payloads via `IPrivateBinaryObjectStore` (`SupabasePrivateBinaryObjectStore` in production).
4. **`PostgresExtractionAndQuotationRepository` (`IExtractionAndQuotationRepository`)**:
   - `saveExtractionJob(ctx, job)`, `getExtractionJob(ctx, jobId)`, `listExtractionJobsForRfx(ctx, rfxId)`, `saveDocumentChunks(ctx, rfxId, documentVersionId, chunks)`, `listDocumentChunksForRfx(ctx, rfxId)`, `saveExtractedQuotation(ctx, quotation)`, `listExtractedQuotationsForRfx(ctx, rfxId)`, `listActiveQuotationsForRfx(ctx, rfxId)`.
   - Persists and queries `public.document_extraction_jobs`, `public.document_chunks`, `public.extracted_quotations`, and `public.quotation_line_items` (superseding prior revisions transactionally).
5. **`PostgresScenarioAndAwardRepository` (`IScenarioAndAwardRepository`)**:
   - `saveScenarioSimulation(ctx, simulation)`, `listScenarioSimulationsForRfx(ctx, rfxId)`, `getAwardRecommendation(ctx, rfxId)`, `saveAwardRecommendation(ctx, recommendation)`.
   - Persists and queries `public.scenario_simulations`, `public.scenario_allocations`, `public.award_recommendations`, and `public.award_approval_stages`.
6. **`PostgresAppendOnlyAuditRepository` (`IAppendOnlyAuditRepository`)**:
   - `appendAuditEvent(ctx, rfxId, entry)`, `listAuditEventsForRfx(ctx, rfxId)`, `attemptIllegalMutationOrDelete(eventId)`.
   - Persists and queries `public.audit_events` (append-only, immutable).

---

## 4. Authentication, Database-Backed Membership & RLS Review

1. **Cryptographic JWT Verification (`src/server/middleware/isolationGuard.ts`)**:
   - Validates `HS256`, `RS256`, and `ES256` signatures, `kid`-based key rotation (`SUPABASE_JWT_KEYS_JSON`), secret rotation (`SUPABASE_PREVIOUS_JWT_SECRETS`), `iss`, `aud` (`"authenticated"`), `exp`, `nbf`, and `sub`.
   - Rejects `service_role` tokens on client routes (`403 SERVICE_ROLE_TOKEN_FORBIDDEN`) and untrusted `user_metadata` role/org claims (`403 ROLE_ESCALATION_FORBIDDEN` / `403 UNTRUSTED_USER_METADATA_CLAIM`).
2. **Database-Backed Membership & Role Verification (`resolveContextAsync` + `verifyDatabaseMembership`)**:
   - A cryptographically valid JWT is **not** treated as sufficient proof of organisation membership once an organisation exists in PostgreSQL.
   - `SupabaseJwtSessionIdentityResolver.resolveContextAsync()` queries `public.users` and `public.organisation_memberships` for `auth_user_id = deriveAuthUserUuidFromSubject(claims.sub)`:
     - Deactivated user (`is_active = false`) $\rightarrow$ `403 USER_ACCOUNT_INACTIVE`.
     - Unprovisioned or revoked user on an existing organisation $\rightarrow$ `403 ORG_MEMBERSHIP_NOT_FOUND`.
     - JWT role claim or request header conflicting with database membership role $\rightarrow$ `403 ROLE_ESCALATION_FORBIDDEN`.
     - Standard Supabase JWT containing only `sub` $\rightarrow$ resolves `orgId`, `actorRole`, and `actorIdentity` directly from `public.organisation_memberships` (`membershipVerifiedFromDatabase: true`).
3. **Hardened PostgreSQL RLS & Bootstrap Confinement (`0002_phase_f2_rls_and_storage_policies.sql`)**:
   - Added `public.is_org_unbootstrapped(target_org_id TEXT)` (`SECURITY DEFINER STABLE SET search_path = public` with `REVOKE ALL FROM PUBLIC`) so `p_organisations_select`, `p_organisations_insert`, `p_organisations_update`, and `p_org_memberships_mutate` only permit transaction-scoped bootstrap when an organisation has 0 provisioned members, and strictly enforce `public.current_user_org_ids()` and `public.user_has_org_role()` thereafter.

---

## 5. Remaining Live Supabase Connection Steps (External Configuration Only)

1. Create a dedicated **MyMark ProcureIQ** Supabase project (independent from MyMark ERP Ops, MyMark Edu Learn, and MyMark RevOps AI).
2. Configure server environment variables:
   - `DATABASE_PROVIDER=supabase`
   - `POSTGRES_APP_ROLE=procureiq_app`
   - `DATABASE_URL=postgresql://...`
   - `SUPABASE_URL=https://<project-ref>.supabase.co`
   - `SUPABASE_ANON_KEY=<anon-key>`
   - `SUPABASE_SERVICE_ROLE_KEY=<service-role-key>`
   - `SUPABASE_JWT_SECRET=<jwt-secret>` (or `SUPABASE_JWT_KEYS_JSON` / `SUPABASE_JWT_PUBLIC_KEY_PEM` + `SUPABASE_JWT_ISSUER`)
3. Apply forward-only migrations `/supabase/migrations/0001_phase_f2_core_procurement_schema.sql` and `/supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql`.
4. Start the server and verify `GET /api/health` reports `status: "CONNECTED"`, `activeRepositoryImplementation: "PostgresPhaseF2RepositoryRegistry"`, `activeObjectStoreImplementation: "SupabasePrivateBinaryObjectStore"`, and `persistentStorageActive: true`.
