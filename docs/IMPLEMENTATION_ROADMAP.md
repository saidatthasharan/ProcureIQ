# MyMark ProcureIQ — Implementation Roadmap & Live Supabase Connection Plan

**Last Updated:** 2026-12-04  
**Product Identity:** **MyMark ProcureIQ** *(Independent enterprise procurement intelligence product within the MyMark ecosystem)*  
**Latest Verified GitHub Commit:** `25fab3f0408529b0d2a2f2ee89dbcfe6f47383b9` (`25fab3f`)  
**Current Milestone:** Final Pre-Supabase Readiness Remediation Complete (**`READY FOR SUPABASE CONNECTION`** — `52 / 52` automated tests passing across 11 suites)

---

## 1. Milestone Status & Reconciled Test Baseline (`52 / 52` Passing)

| Phase | Milestone Name | Status | Reconciled Test Suite Count (`src/server/__tests__/backend.test.ts`) |
| :--- | :--- | :--- | :--- |
| **Phase F.1** | Backend Foundation, Env Validation, Secret Guard & Honest `/api/health` | **COMPLETED** | 8 / 8 tests passing (Suites 1–4) |
| **Release 1** | Core Deterministic Procurement Engine & Sequential Approvals | **COMPLETED** | 11 / 11 tests passing (Suite 5) |
| **Release 2** | Integrated Procurement Sandbox, 6 Scenarios & 6 Logical Boundaries | **COMPLETED** | 6 / 6 tests passing (Suite 6) |
| **Release 3** | UI/UX Modernisation, 6-Format Document Pipeline, 10-Domain Factory & 5-Stage RAG | **COMPLETED** | 5 / 5 tests passing (Suite 7) |
| **Phase F.2** | 26-Table PostgreSQL/RLS Migrations & 10 Operational API Workflows | **COMPLETED** | 4 / 4 tests passing (Suite 8) |
| **Phase F.3 Security & Auth Remediation** | Multi-Alg JWT (`HS256`/`RS256`/`ES256`) + `kid` Rotation, Storage MIME/Size/Immutability Guards & 4-State Persistence Truth Table | **COMPLETED** | 6 / 6 tests passing (Suite 9) |
| **Phase F.3 PostgreSQL & Private Storage Runtime** | `PostgresPhaseF2RepositoryRegistry` (All 6 Repositories), `SupabasePrivateBinaryObjectStore` (`supplier-documents-vault`), DB-Backed Membership Verification & Fail-Closed Production Guards | **COMPLETED (`READY FOR SUPABASE CONNECTION`)** | 12 / 12 tests passing (Suites 10–11, including 1 conditional live PostgreSQL gate) — **52 / 52 Total** |
| **Phase F.3 Live Supabase Connection** | Connect Dedicated MyMark ProcureIQ Supabase Project & Run Live Integration Verification | **READY TO EXECUTE** | 0 live external DB / Storage tests executed prior to credential connection |

---

## 2. Live Supabase Project Connection Checklist

When the dedicated **MyMark ProcureIQ** Supabase project is created, execute the following steps:

### Step 1 — Apply Forward-Only SQL Migrations (`0001` & `0002`)
1. Run `/supabase/migrations/0001_phase_f2_core_procurement_schema.sql` and `/supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql` against the dedicated MyMark ProcureIQ Supabase PostgreSQL database.
2. Confirm all 26 tables, composite `(..., org_id)` foreign keys, non-superuser role `procureiq_app`, immutability triggers (`trg_audit_events_immutable`, `trg_supplier_doc_versions_immutable`), 50 RLS policies, and private bucket `supplier-documents-vault` (`public = FALSE`) are deployed.

### Step 2 — Configure Server Environment Variables
1. Set `DATABASE_PROVIDER=supabase`, `POSTGRES_APP_ROLE=procureiq_app`, `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_JWT_SECRET` (or `SUPABASE_JWT_KEYS_JSON` + `SUPABASE_JWT_ISSUER`).
2. Start the server in production mode (`NODE_ENV=production`). `createApiApp()` automatically binds `PostgresPhaseF2RepositoryRegistry` and `SupabasePrivateBinaryObjectStore`.

### Step 3 — Verify Live Health & Execute Live Integration Gate
1. Query `GET /api/health` and confirm State 4 (`status: "CONNECTED"`, `schemaVerified: true`, ` verifiedTablesCount: 26`, `readWriteVerified: true`, `postgresRepositoryBound: true`, `activeRepositoryImplementation: "PostgresPhaseF2RepositoryRegistry"`, `activeObjectStoreImplementation: "SupabasePrivateBinaryObjectStore"`, `persistentStorageActive: true`).
2. Run `LIVE_POSTGRES_TEST_URL="$DATABASE_URL" npm test` to execute the live Supabase PostgreSQL integration gate alongside the 52 automated tests.
