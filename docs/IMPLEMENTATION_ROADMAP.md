# ProcureIQ — Implementation Roadmap & Phase F.3 Cutover Plan

**Last Updated:** 2026-12-03  
**Reconciled GitHub Main Commit:** `3c069a5520a5fd51fb42ea915e901ff8770b4104` (`3c069a5`)  
**Current Milestone:** Phase F.3 Remediation & Acceptance Gate Complete (`READY WITH BLOCKERS` — 40 / 40 automated tests passing; awaiting dedicated ProcureIQ Supabase credentials)

---

## Milestone Status & Reconciled Test Baseline

| Phase | Milestone Name | Status | Reconciled Test Suite Count (`src/server/__tests__/backend.test.ts`) |
| :--- | :--- | :--- | :--- |
| **Phase F.1** | Backend Foundation, Env Validation, Secret Guard & Honest `/api/health` | **COMPLETED** | 8 / 8 tests passing (Suites 1–4) |
| **Release 1** | Core Deterministic Procurement Engine & Sequential Approvals | **COMPLETED** | 11 / 11 tests passing (Suite 5) |
| **Release 2** | Integrated Procurement Sandbox, 6 Scenarios & 6 Logical Boundaries | **COMPLETED** | 6 / 6 tests passing (Suite 6) |
| **Release 3** | UI/UX Modernisation, 6-Format Document Pipeline, 10-Domain Factory & 5-Stage RAG | **COMPLETED** | 5 / 5 tests passing (Suite 7) |
| **Phase F.2** | 26-Table PostgreSQL/RLS Migrations & 10 Operational API Workflows | **COMPLETED (In-Memory Runtime + Static SQL Migrations)** | 4 / 4 tests passing (Suite 8) |
| **Phase F.3 Prep & Remediation** | Multi-Alg JWT (`HS256`/`RS256`/`ES256`) + `kid` Rotation, Storage MIME/Size/Immutability Guards & 4-State Persistence Truth Table | **COMPLETED (`READY WITH BLOCKERS`)** | 6 / 6 tests passing (Suite 9) — **40 / 40 Total** |
| **Phase F.3 Live Cutover** | Live Supabase Auth & Persistent PostgreSQL + Storage Cutover | **BLOCKED ON CREDENTIALS (`BLK-F3-01`)** | 0 live DB tests executed — pending dedicated ProcureIQ Supabase project |

---

## Phase F.3 Live Cutover Execution Plan (Upon Owner Credential Authorization)

Once the project owner provides dedicated ProcureIQ Supabase credentials (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` or `SUPABASE_JWT_KEYS_JSON` + `SUPABASE_JWT_ISSUER`, and `DATABASE_URL`), execute the following four steps:

### Step 1 — Apply Forward-Only SQL Migrations (`0001` & `0002`)
1. Execute `/supabase/migrations/0001_phase_f2_core_procurement_schema.sql` and `/supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql` against the dedicated ProcureIQ PostgreSQL database.
2. Verify all 26 tables, composite `(..., org_id)` foreign keys, immutability triggers (`trg_audit_events_immutable`, `trg_supplier_doc_versions_immutable`), 50 RLS policies, and private storage bucket `supplier-documents-vault` in `information_schema` and `pg_policies`.

### Step 2 — Bind `PostgresPhaseF2RepositoryRegistry`
1. Implement PostgreSQL-backed repositories conforming to `IPhaseF2RepositoryRegistry` (`src/server/repositories/f2ProcurementRepositories.ts`) and bind `SupabasePostgresAdapter` with `{ postgresRepositoryBound: true, readWriteVerified: true }` once startup read/write verification succeeds.
2. Verify `GET /api/health` transitions cleanly from State 1 (`NOT_CONFIGURED` / `in_memory_ephemeral`) to State 4 (`CONNECTED` / `supabase_postgres_persistent`).

### Step 3 — Connect Live Database Membership Verification to `SupabaseJwtSessionIdentityResolver`
1. After cryptographic JWT verification (`verifySupabaseJwtToken` with `HS256`/`RS256`/`ES256` and `kid` key rotation), query `public.organisation_memberships` for `user_id = sub` to confirm active organisation membership and role in PostgreSQL.

### Step 4 — Execute Live PostgreSQL & Supabase Storage Integration Suite
1. Run end-to-end live database tests verifying process-restart persistence, PostgreSQL RLS enforcement under tenant-scoped JWTs, transactional 3-stage award approvals (`SELECT ... FOR UPDATE`), and private document upload/download against `supplier-documents-vault`.
