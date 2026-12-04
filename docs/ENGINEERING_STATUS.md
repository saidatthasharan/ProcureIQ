# ProcureIQ — Engineering Status Report (Phase F.3 Acceptance Gate)

**Last Updated:** 2026-12-03  
**AI Studio Applet ID:** `47c15965-905e-44be-8276-cbed4ada1f46`  
**Dev URL:** `https://ais-dev-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Shared URL:** `https://ais-pre-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Target GitHub Repository:** `saidatthasharan/ProcureIQ` (branch: `main`)  
**Reconciled GitHub Main Commit:** `3c069a5520a5fd51fb42ea915e901ff8770b4104` (`3c069a5`)  
**Phase F.3 Readiness Status:** **`READY WITH BLOCKERS`** *(All code-level blockers closed; blocked only on external dedicated ProcureIQ Supabase project credentials)*

---

## 1. Reconciled Verification & Build Baseline (`40 / 40` Tests Passing)

| Verification Gate | Exact Command | Result | Details |
| :--- | :--- | :--- | :--- |
| **Automated Test Suite (In-Memory / Mock Adapters & Static SQL Validator)** | `npm test` (`tsx --test src/server/__tests__/backend.test.ts`) | **40 / 40 PASS** | 9 suites, 40 tests executed, 0 failed, 0 skipped, 0 conditional, 0 todo (8 Phase F.1 + 11 Release 1 + 6 Release 2 + 5 Release 3 + 4 Phase F.2 + 6 Phase F.3 Readiness & Security tests) |
| **Live PostgreSQL Integration Tests** | — | **0 Executed (Blocked)** | Blocked on dedicated ProcureIQ Supabase project credentials (`BLK-F3-01`) |
| **TypeScript Static Analysis / Lint** | `npm run lint` (`tsc --noEmit`) | **PASS (0 errors)** | Zero TypeScript errors across frontend, backend, repositories, and tests |
| **Production Build** | `npm run build` (`vite build`) | **PASS** | Vite production assets compiled cleanly to `dist/` |
| **SQL Migration Static Validation** | `GET /api/schema/migrations` | **PASS (`valid: true`)** | `validationScope: "static_sql_files_only"`, `liveDatabaseSchemaVerified: false`, 26 tables, 26 RLS tables, 50 policies, 12 indexes |

---

## 2. Explicit 4-State Persistence Architecture Truth Table

ProcureIQ never claims persistent database storage when running in memory or when only a read-only schema probe has succeeded. `SupabasePostgresAdapter.checkHealth()` and `GET /api/health` enforce:

| State | Condition | `configured` | `endpointReachable` | `schemaVerified` | `readWriteVerified` | `postgresRepositoryBound` | `persistentStorageActive` | `activeStorageEngine` | `status` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1. In-Memory Dev Mode** | No Supabase / DB credentials configured | `false` | `false` | `false` | `false` | `false` | **`false`** | `in_memory_ephemeral` | `NOT_CONFIGURED` |
| **2. Credentials Present, Schema Unverified** | Credentials set, REST probe returns 404 or `DATABASE_URL` unprobed | `true` | `true` / `false` | `false` | `false` | `false` | **`false`** | `in_memory_ephemeral` | `REACHABLE_SCHEMA_UNVERIFIED` / `NOT_CONFIGURED` |
| **3. Schema Verified, Read/Write Unverified** | `GET /rest/v1/organisations` returns 200, but repositories remain in-memory | `true` | `true` | `true` | `false` | `false` | **`false`** | `in_memory_ephemeral` | `SCHEMA_VERIFIED_READ_WRITE_UNVERIFIED` |
| **4. Fully Verified Supabase Persistence** | Schema verified + read/write verified + PostgreSQL repositories bound | `true` | `true` | `true` | `true` | `true` | **`true`** | `supabase_postgres_persistent` | `CONNECTED` |

---

## 3. Summary of Phase F.3 Code-Level Remediations Completed

1. **Multi-Algorithm Supabase JWT Verification & Key Rotation (`src/server/middleware/isolationGuard.ts`)**:
   - Supports `HS256`, `RS256` (RSA-SHA256), and `ES256` (ECDSA P-256 SHA-256) with `kid`-based key rotation (`SUPABASE_JWT_KEYS_JSON`) and secret rotation (`SUPABASE_PREVIOUS_JWT_SECRETS`).
   - Validates `iss`, `aud` (`"authenticated"`), `exp`, `nbf`, and `sub`.
   - Rejects `service_role` tokens on client routes (`403 SERVICE_ROLE_TOKEN_FORBIDDEN`), blocks untrusted `user_metadata` role/org claims (`403 ROLE_ESCALATION_FORBIDDEN`), and blocks `x-procureiq-role` / `x-procureiq-org-id` header spoofing against verified JWT claims.
2. **Database Schema & RLS Hardening (`/supabase/migrations/0001_*.sql` & `0002_*.sql`)**:
   - Complete composite `(..., org_id)` foreign keys across all parent-child relationships in `0001`.
   - Explicit `SET search_path = public` on immutability triggers (`prevent_audit_event_mutation`, `prevent_document_version_mutation`) and `SECURITY DEFINER` helpers (`current_user_org_ids`, `user_has_org_role`).
   - 50 role-gated RLS policies across all 26 tables + `storage.objects`, including explicit `DELETE` restrictions (`procurement_head` only) on mutable tables and zero `UPDATE`/`DELETE` policies on immutable audit and document version tables.
3. **Private Document Vault Hardening (`src/server/services/f2ProcurementService.ts` & `f2ProcurementRepositories.ts`)**:
   - Enforces path-traversal rejection (`400 INVALID_DOCUMENT_FILENAME`), 25 MB size limit (`413 DOCUMENT_FILE_TOO_LARGE`), strict 8-extension / 7-MIME allowlist (`415 UNSUPPORTED_DOCUMENT_MEDIA_TYPE`), SHA-256 duplicate-upload idempotency (`idempotentDuplicate: true`), version immutability (`403 DOCUMENT_VERSION_IMMUTABLE`), and private authenticated downloads (`publicUrl: null`).
