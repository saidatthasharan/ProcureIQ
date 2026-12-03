# ProcureIQ — Engineering Status & Phase F.1 / F.2 Reconciliation Report

**Applet ID:** `47c15965-905e-44be-8276-cbed4ada1f46`  
**Dev URL:** `https://ais-dev-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**Shared Preview URL:** `https://ais-pre-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`  
**GitHub Reference Target:** `saidatthasharan/ProcureIQ` (`main` branch, commit `fcd0c367170ca6c1b1ac10ed486c91eea4f026c6`)

---

## 1. Executive Summary

ProcureIQ has completed **Phase F.1 Reconciliation** and **Phase F.2 Database & Persistence Architecture + Operational API Workflows** while preserving 100% of existing Release 1, Release 2, and Release 3 product capabilities.

- **Test Suite Status:** `34 / 34` automated tests passing (`8` Phase F.1 Foundation + `11` Release 1 Deterministic Engine + `6` Release 2 Sandbox & Logical Boundaries + `5` Release 3 Transformation/RAG/Binary Docs + `4` Phase F.1 Reconciliation & Phase F.2 Relational Schema/API Workflow tests).
- **Build & Type Safety:** Production Vite bundle (`npm run build`) and strict TypeScript check (`npm run lint`) pass with `0` errors.
- **Persistence Honesty:** In accordance with the mandatory engineering directive, `/api/health` and all `/api/context` and `/api/rfx/*` endpoints **never** report Supabase/PostgreSQL as connected or persistent unless an actual verified query against the Phase F.2 `organisations` table succeeds. In local/AI Studio preview mode without live database credentials, the runtime explicitly reports `activeStorageEngine: "in_memory_ephemeral"` and `storageMode: "ephemeral_in_memory_simulation"`.

---

## 2. Baseline Workspace Inspection vs. GitHub `main` (`fcd0c367170ca6c1b1ac10ed486c91eea4f026c6`)

### 2.1 Container Git Metadata Note
The Google AI Studio container mounts the project workspace at `/app/applet` without a `.git` directory (`git status` returns `fatal: not a git repository`). Reconciliation was performed by inspecting every file in the workspace tree (`package.json`, `server.ts`, `src/server/**`, `src/services/**`, `src/components/**`, `docs/**`) against the verified Release 1–3 and Phase F.1 baseline.

### 2.2 Capabilities Already Present Before This Turn (Preserved Intact)
1. **Deterministic Procurement Engine (`src/services/procurementEngine.ts`):**
   - UoM conversion (`Bag`/`Roll`/`Box`/`Pack` to `Piece`/`Kg`) and FX conversion (`USD` to `INR`).
   - Hidden freight surcharge incorporation and multi-page price conflict gating.
   - Mandatory quality/compliance gate enforcement (`passedMandatoryQualityGates === false` excluded from cheapest split award).
   - Versioned RFC-6234 SHA-256 award decision fingerprinting (`FP-V2-SHA256-<64-hex>`) with automatic stale approval invalidation when prices, quantities, terms, or scenario parameters change.
   - Sequential 3-stage approval enforcement (`STAGE_1_BUYER` -> `STAGE_2_HEAD` -> `STAGE_3_FINANCE`).
2. **Integrated Procurement Sandbox & 10-Domain Synthetic Data Factory (`src/services/sandboxEngine.ts`, `src/services/binaryDocumentService.ts`):**
   - 6 curated scenarios (`SBX-HYD-001` through `SBX-ADV-006`) + parametric seeded PRNG generator across 10 procurement domains and 5 operational modes.
   - Genuine binary `.xlsx`, `.docx`, `.pdf`, `.png`, `.csv`, and `.eml` file generator and round-trip parser.
   - 10,000+ chunk scalability benchmark runner.
3. **5-Stage Hybrid RAG & AI Intelligence Lab (`src/services/ragEngine.ts`, `src/components/AiIntelligenceLab.tsx`):**
   - Structure-aware chunking, hybrid BM25 + vector + Reciprocal Rank Fusion (RRF) retrieval, cross-encoder reranking, citation verification, strict out-of-corpus abstention, and adversarial prompt-injection quarantine.
   - Optional server-side Gemini (`gemini-2.5-flash`) grounded synthesis when `GEMINI_API_KEY` is configured on the server.
4. **Unified React Frontend (`src/App.tsx`, `src/components/ThemeSystem.tsx`):**
   - Light/Dark mode workspace, Executive Overview, Vendor Submissions, Normalisation Grid, Questionnaire & Compliance, Scenario Lab, Award & Governance, Audit Trail, Sandbox Manager, and AI Intelligence Lab.

---

## 3. What Changed in Phase F.1 Reconciliation & Phase F.2 Implementation

### 3.1 Phase F.1 Backend Foundation Hardening
- **`src/server/config/env.ts`:**
  - Expanded client-exposed `VITE_*` secret leak detection to reject any `VITE_` environment variable matching `/(GEMINI|SERVICE_ROLE|DATABASE_URL|SECRET|PRIVATE|PASSWORD)/i` in addition to explicit blocklisted keys (`VITE_GEMINI_API_KEY`, `VITE_SUPABASE_SERVICE_ROLE_KEY`, `VITE_DATABASE_URL`, `VITE_PRIVATE_KEY`, `VITE_JWT_SECRET`, `VITE_SESSION_SECRET`).
- **`src/server/database/supabaseAdapter.ts`, `src/server/services/healthService.ts`, `src/server/repositories/systemRepository.ts`:**
  - Replaced the superficial `HEAD /rest/v1/` probe with a schema-aware probe against `/rest/v1/organisations?select=id&limit=1`.
  - Added explicit diagnostic fields to `/api/health`:
    - `endpointReachable: boolean`
    - `schemaVerified: boolean`
    - `readWriteVerified: boolean`
    - `activeStorageEngine: 'supabase_postgres' | 'in_memory_ephemeral'`
  - Guaranteed that `persistentStorageActive` is `true` **only** when `SUPABASE_URL` + server credentials are configured, the REST endpoint is reachable, and the Phase F.2 `organisations` table exists and responds with HTTP 200. If `0001_phase_f2_core_procurement_schema.sql` has not yet been applied to a reachable Supabase project, `/api/health` honestly reports `persistentStorageActive: false`, `schemaVerified: false`, and `activeStorageEngine: "in_memory_ephemeral"`.

### 3.2 Phase F.2 Forward-Only SQL Schema Migrations (`/supabase/migrations/`)
- **`/supabase/migrations/0001_phase_f2_core_procurement_schema.sql`:**
  - Forward-only, transaction-wrapped (`BEGIN; ... COMMIT;`) PostgreSQL migration defining **23 relational tables** across all 13 required procurement entity groups:
    1. `organisations`, `users`, `organisation_memberships`
    2. `suppliers`, `supplier_qualifications`
    3. `rfx_events`, `rfx_line_items`, `rfx_suppliers`
    4. `questionnaire_questions`, `vendor_questionnaire_responses`
    5. `evaluation_criteria`, `supplier_evaluation_scores`
    6. `supplier_documents`, `supplier_document_versions`
    7. `document_extraction_jobs`, `document_chunks`
    8. `unit_conversion_rules`, `extracted_quotations`, `quotation_line_items`
    9. `extraction_exceptions`, `vendor_clarifications`
    10. `scenario_simulations`, `scenario_allocations`
    11. `award_recommendations`, `award_approval_stages`
    12. `audit_events`
  - Uses composite tenant foreign keys (`FOREIGN KEY (rfx_id, org_id) REFERENCES public.rfx_events(id, org_id)`), `NUMERIC(18,4)` financial precision, 12 composite performance indexes, and the `trg_audit_events_immutable` PostgreSQL trigger (`public.prevent_audit_event_mutation()`) blocking `UPDATE` and `DELETE` on `audit_events`.
- **`/supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql`:**
  - Enables and forces Row Level Security (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`) across all 23 tables.
  - Defines helper functions `public.current_user_org_ids()` and `public.user_has_org_role(target_org_id, allowed_roles)`.
  - Defines tenant-scoped `SELECT` policies and role-gated mutation policies (`auditor` role restricted to read-only access at the database policy layer).
  - Provisions the private `supplier-documents-vault` bucket (`public = FALSE`, 25 MB limit, MIME allowlist) with tenant-prefixed path policies (`{org_id}/{rfx_id}/{supplier_id}/{version}/{filename}`).
- **`src/server/database/migrationRegistry.ts`:**
  - Programmatic migration verifier exposed via `GET /api/schema/migrations` validating SHA-256 checksums, all 23 tables, all 23 RLS guards, policies, indexes, the append-only audit trigger, and private storage bucket configuration.

### 3.3 Phase F.2 Repository & Service Layer + Operational API Workflows
- **`src/server/repositories/f2ProcurementRepositories.ts`:**
  - Defines clean repository interfaces (`IOrganisationRepository`, `IRfxEventRepository`, `IDocumentVaultRepository`, `IExtractionAndQuotationRepository`, `IScenarioAndAwardRepository`, `IAppendOnlyAuditRepository`, `IPhaseF2RepositoryRegistry`) with strict tenant (`orgId`) and environment (`environmentScope`) boundary assertions.
  - Operational repositories start **empty** (never returning hardcoded seed records as fake live customer data).
- **`src/server/services/f2ProcurementService.ts` & `src/server/routes/apiRouter.ts`:**
  - Implements all 10 required enterprise API workflows:
    1. `GET /api/context` (organisation, user, role membership, permissions, and explicit persistence honesty envelope)
    2. `GET /api/rfx`, `POST /api/rfx`, `GET /api/rfx/:rfxId`, `POST /api/rfx/:rfxId/line-items`
    3. `GET /api/rfx/:rfxId/suppliers`, `POST /api/rfx/:rfxId/suppliers`
    4. `GET /api/rfx/:rfxId/documents`, `POST /api/rfx/:rfxId/documents` (validates file bytes, computes SHA-256 hash, increments immutable `supplier_document_versions`, and runs real extraction via `parseAndIngestSupplierDocument()`)
    5. `GET /api/rfx/:rfxId/extractions`, `GET /api/rfx/:rfxId/extractions/:jobId`
    6. `GET /api/rfx/:rfxId/quotations` (tracks active vs. superseded quotation revisions)
    7. `GET /api/rfx/:rfxId/bid-comparison` (runs deterministic `evaluateScenario()` + `computeAwardDecisionFingerprint()`)
    8. `POST /api/rfx/:rfxId/scenarios/evaluate`
    9. `GET /api/rfx/:rfxId/award-recommendation`, `POST /api/rfx/:rfxId/award-recommendation` (scenario promotion, sequential 3-stage sign-off, and automatic stale approval invalidation when new quotation versions arrive)
    10. `GET /api/rfx/:rfxId/audit-history`, `DELETE /api/rfx/:rfxId/audit-history/:eventId` (returns `403 AUDIT_LEDGER_IMMUTABLE`)

---

## 4. Remaining Blockers & Owner Decisions / Credentials Required for Phase F.3

Per infrastructure constraints, no paid cloud resources or external Supabase databases were provisioned from inside this environment. To cut over from the ephemeral in-memory repository adapter to live persistent Supabase PostgreSQL in **Phase F.3**, the project owner must supply:

1. **Supabase Project Credentials (Server-Side Environment Variables):**
   - `SUPABASE_URL`: Project REST URL (`https://<project-ref>.supabase.co`)
   - `SUPABASE_ANON_KEY`: Project anon/public JWT key
   - `SUPABASE_SERVICE_ROLE_KEY`: Server-only service role key (must never be prefixed with `VITE_`)
   - `DATABASE_URL`: Transaction pooler / direct Postgres URI for running `/supabase/migrations/0001_phase_f2_core_procurement_schema.sql` and `0002_phase_f2_rls_and_storage_policies.sql`.
2. **Gemini API Key (Optional for Live LLM Synthesis):**
   - `GEMINI_API_KEY`: Server-side key enabling `gemini-2.5-flash` grounded synthesis in the 5-stage RAG pipeline (falls back deterministically when unset).
3. **Authentication Cutover Decision:**
   - Confirm whether Phase F.3 should enforce strict Supabase Auth JWT bearer token validation in production (`NODE_ENV=production`) while retaining `local_development_simulation` headers only in local development and automated test suites.
