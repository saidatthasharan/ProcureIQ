# ProcureIQ — System & Persistence Architecture

## 1. Architectural Principles

ProcureIQ is architected as **one unified enterprise procurement intelligence platform** combining three operational surfaces over a single backend and deterministic calculation core:

1. **Procurement Workspace (`environmentScope: "operational"`):** Primary enterprise sourcing workspace for category buyers, procurement heads, finance approvers, and compliance auditors.
2. **Procurement Sandbox (`environmentScope: "sandbox"`):** Reproducible synthetic environment with 6 curated scenarios, a 10-domain parametric data factory, genuine 6-format binary document generation, and deterministic ground-truth assertions.
3. **AI Intelligence Lab (`environmentScope: "sandbox"` / `"ai_lab"`):** 5-stage hybrid RAG workbench (BM25 + vector + RRF + reranking + citation verification), golden Q&A evaluation suite, and adversarial prompt-injection quarantine.

### Core Separation of Concerns
- **Deterministic Procurement Engine (`src/services/procurementEngine.ts`):** Pure, side-effect-free TypeScript module. All financial arithmetic, UoM conversion, FX conversion, mandatory quality gate filtering, split/single award optimization, and RFC-6234 SHA-256 award decision fingerprinting execute deterministically. LLMs are **never** permitted to calculate or override commercial totals or award eligibility.
- **Document & RAG Intelligence (`src/services/binaryDocumentService.ts`, `src/services/ragEngine.ts`):** Handles binary parsing (`.xlsx`, `.docx`, `.pdf`, `.png`, `.csv`, `.eml`), structure-aware chunking, hybrid lexical/semantic retrieval, and grounded Q&A synthesis with mandatory inline citations.
- **Repository-Decoupled Persistence Layer (`src/server/repositories/f2ProcurementRepositories.ts`):** Decouples domain services and HTTP routes from the underlying storage engine (`in_memory_ephemeral` in local preview vs. `supabase_postgres` when migrations and credentials are provisioned).

---

## 2. Layered Backend Architecture

```text
+-----------------------------------------------------------------------------------+
|                        React 19 + Tailwind CSS v4 SPA                             |
|   Procurement Workspace   |   Procurement Sandbox   |   AI Intelligence Lab       |
+-----------------------------------------------------------------------------------+
                                         |
                                         | HTTP / JSON (/api/*)
                                         v
+-----------------------------------------------------------------------------------+
|                     Express API Layer (src/server/app.ts)                         |
|  - Security Headers (X-Content-Type-Options, X-Frame-Options, Referrer-Policy)    |
|  - Request Isolation & Identity Resolution Middleware (isolationMiddleware.ts)    |
|  - Structured JSON Error Boundary & Input Validation (apiRouter.ts)               |
+-----------------------------------------------------------------------------------+
                                         |
       +---------------------------------+---------------------------------+
       |                                 |                                 |
       v                                 v                                 v
+----------------------+   +---------------------------+   +------------------------+
|  Phase F.2 Service   |   |  Sandbox & Binary Doc     |   |  5-Stage Hybrid RAG    |
| (f2ProcurementService|   |  Services (sandboxEngine, |   |  Engine (ragEngine.ts) |
|        .ts)          |   |  binaryDocumentService)   |   |                        |
+----------------------+   +---------------------------+   +------------------------+
           \                             |                             /
            \                            v                            /
             +-------------------------------------------------------+
             |     Deterministic Procurement Engine                  |
             |     (src/services/procurementEngine.ts)               |
             |  - UoM & FX Normalisation                             |
             |  - Mandatory Quality & SLA Gates                      |
             |  - Split / Single Award Allocation                    |
             |  - Versioned SHA-256 Decision Fingerprinting (v2)     |
             |  - Sequential 3-Stage Approval Reconciliation         |
             +-------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
|                     Repository & Storage Boundary Layer                           |
|  - Phase F.2 Relational Repositories (f2ProcurementRepositories.ts)               |
|  - Six Logical Storage Boundaries B1..B6 (storageBoundaries.ts)                   |
|  - Supabase / PostgreSQL Health & Schema Verifier (supabaseAdapter.ts)            |
+-----------------------------------------------------------------------------------+
                                         |
                   +---------------------+---------------------+
                   |                                           |
                   v                                           v
   +-------------------------------+           +-------------------------------+
   | Ephemeral In-Memory Adapter   |           | Supabase PostgreSQL + Vault   |
   | (Active in Local/Preview Sim) |           | (/supabase/migrations/0001    |
   | Explicitly labelled in API    |           |  & 0002 with Forced RLS)      |
   +-------------------------------+           +-------------------------------+
```

---

## 3. Six Logical Storage Boundaries & Phase F.2 Relational Mapping

| Boundary ID | Boundary Name | Environment Scope | Phase F.2 PostgreSQL Tables / Vault | Isolation Guarantee |
| :--- | :--- | :--- | :--- | :--- |
| **B1** | Operational Procurement Store | `operational` | `organisations`, `users`, `organisation_memberships`, `suppliers`, `supplier_qualifications`, `rfx_events`, `rfx_line_items`, `rfx_suppliers`, `questionnaire_questions`, `vendor_questionnaire_responses`, `evaluation_criteria`, `supplier_evaluation_scores`, `unit_conversion_rules`, `extracted_quotations`, `quotation_line_items`, `extraction_exceptions`, `vendor_clarifications`, `scenario_simulations`, `scenario_allocations`, `award_recommendations`, `award_approval_stages`, `audit_events` | Forced RLS by `org_id` + `environment_scope = 'operational'`. Never polluted by sandbox resets. |
| **B2** | Raw Supplier Document Vault | `operational` & `sandbox` | `supplier_documents`, `supplier_document_versions`, `document_extraction_jobs` + Supabase Private Storage Bucket `supplier-documents-vault` | Tenant-prefixed object paths (`{org_id}/{rfx_id}/{supplier_id}/{version}/{filename}`). Immutable version history with SHA-256 content hashes. |
| **B3** | Prepared Document Chunks & Index | `operational` & `sandbox` | `document_chunks` | Structure-aware chunks with explicit `embedding_provider_type` and `is_adversarial_flagged` quarantine bit. |
| **B4** | Sandbox Scenario & Ground-Truth Store | `sandbox` | `CURATED_SANDBOX_SCENARIOS` + sandbox-scoped rows (`environment_scope = 'sandbox'`) | Strictly blocked from operating when `x-procureiq-env: operational` (`403 ENVIRONMENT_BOUNDARY_VIOLATION`). |
| **B5** | AI Lab Experiment & Evaluation Store | `sandbox` / `ai_lab` | `b5AiExperiments` repository | Isolates retrieval benchmark runs and golden Q&A evaluation metrics from live sourcing decisions. |
| **B6** | Ephemeral UI Session Cache | Client browser memory | React state + explicit `storageMode` badges | Non-authoritative display state; reconciled against server fingerprint on every mutation. |

---

## 4. Identity Resolution & Tenant Isolation Middleware

`src/server/middleware/isolationMiddleware.ts` resolves a `RequestIsolationContext` for every `/api/*` request:

1. **Current Mode (`local_development_simulation`):**
   - Until Supabase Auth JWT validation is enabled in Phase F.3, the server reads `x-procureiq-org-id`, `x-procureiq-env`, `x-procureiq-actor`, and `x-procureiq-role` only for local/demo simulation and stamps every HTTP response with:
     - `x-procureiq-identity-mode: local_development_simulation`
     - `x-procureiq-org-scope: <orgId>`
     - `x-procureiq-env-scope: <operational|sandbox>`
   - Client headers are **never** reported as verified cryptographic identity.
2. **Phase F.3 Cutover Ready (`verified_server_session`):**
   - Because all repository methods (`f2ProcurementRepositories.ts` and `storageBoundaries.ts`) accept `ctx: RequestIsolationContext` from `req.isolationContext`, swapping `isolationMiddleware.ts` to extract `user_id` and `org_id` from a verified Supabase JWT requires **zero changes** to route handlers, services, or repositories.
