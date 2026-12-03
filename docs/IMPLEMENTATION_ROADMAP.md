# ProcureIQ — Engineering Implementation Roadmap

## 1. Completed Milestones

| Milestone | Status | Verification Summary |
| :--- | :--- | :--- |
| **Release 1 — Deterministic Procurement Core & Governance** | **COMPLETED** | 11/11 deterministic engine tests passing (UoM conversion, FX conversion, mandatory quality gates, multi-page conflict blocking, sequential 3-stage sign-off, stale approval invalidation, compensating audit trail). |
| **Release 2 — Integrated Procurement Sandbox & 6 Logical Storage Boundaries** | **COMPLETED** | 6/6 sandbox & isolation tests passing (6 curated scenarios `SBX-HYD-001`..`SBX-ADV-006`, seeded PRNG parametric generator, ground-truth assertion engine, B1–B6 tenant/environment isolation). |
| **Release 3 — Full Product Transformation (UI/UX, Binary Docs, 10-Domain Factory, 5-Stage Hybrid RAG)** | **COMPLETED** | 5/5 transformation tests passing (Light/Dark Linear/Stripe/Vercel UI, RFC-6234 SHA-256 v2 award fingerprinting, genuine `.xlsx`/`.docx`/`.pdf`/`.png`/`.csv`/`.eml` generation & round-trip ingestion, 10 procurement domains, 10,000+ chunk scalability benchmark, 5-stage Hybrid BM25+Vector+RRF RAG with citation verification & adversarial quarantine). |
| **Phase F.1 — Backend Foundation & Persistence Honesty Reconciliation** | **COMPLETED** | 8/8 F.1 tests + reconciliation tests passing (Express + Vite middleware server, strict `VITE_*` secret leak blocking, schema-verified `/api/health` probe that never reports Supabase as connected unless `organisations` is verified). |
| **Phase F.2 — Relational Database Schema Migrations, Repositories & Operational API Workflows** | **COMPLETED** | Forward-only SQL migrations (`0001` & `0002`) covering 23 tables with composite tenant FKs, forced RLS, append-only audit trigger, and private storage bucket; repository-backed `/api/context` and `/api/rfx/*` workflows verified end-to-end (`34/34` total tests passing). |

---

## 2. Next Engineering Milestone: Phase F.3 — Live Supabase Auth & Persistent PostgreSQL Cutover

Once the repository owner provides a development Supabase project (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`), execute Phase F.3 in four steps:

### Step F.3.1 — Apply Forward-Only SQL Migrations
1. Run `/supabase/migrations/0001_phase_f2_core_procurement_schema.sql` and `/supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql` against the target Supabase PostgreSQL instance.
2. Verify that `GET /api/health` transitions to:
   - `database.status: "CONNECTED"`
   - `database.schemaVerified: true`
   - `database.persistentStorageActive: true`
   - `database.activeStorageEngine: "supabase_postgres"`

### Step F.3.2 — Activate PostgreSQL Repository Adapter (`SupabasePhaseF2RepositoryRegistry`)
1. Implement the `IPhaseF2RepositoryRegistry` interface (`src/server/repositories/f2ProcurementRepositories.ts`) using parameterized PostgreSQL queries / Supabase client calls scoped to the caller's verified JWT context so PostgreSQL RLS policies execute natively on every query.
2. Retain `InMemoryPhaseF2RepositoryRegistry` solely for unit/CI tests when `NODE_ENV=test`.

### Step F.3.3 — Cut Over Identity Resolution Middleware to Verified Supabase JWTs
1. Update `src/server/middleware/isolationMiddleware.ts` to validate `Authorization: Bearer <access_token>` against Supabase Auth and resolve `(userId, orgId, actorRole)` from `public.organisation_memberships`.
2. Switch `identityResolutionMode` to `"verified_server_session"` when authenticated via JWT, and disable `local_development_simulation` header fallback when `NODE_ENV === "production"`.

### Step F.3.4 — Connect Private Storage Bucket (`supplier-documents-vault`)
1. Wire `POST /api/rfx/:rfxId/documents` to upload the raw binary buffer to Supabase Storage bucket `supplier-documents-vault` at `storageObjectPath` (`{org_id}/{rfx_id}/{supplier_id}/v{version}/{filename}`) before recording the `supplier_document_versions` row.
2. Expose short-lived signed download URLs (`createSignedUrl(path, 60)`) for authorized tenant members.
