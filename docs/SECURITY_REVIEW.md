# ProcureIQ — Security & Tenant Isolation Review

## 1. Threat Model & Security Posture

ProcureIQ processes commercially sensitive enterprise procurement data: multi-vendor sealed quotations, unit price formulas, supplier compliance certifications, and executive award approvals. The security architecture enforces defense-in-depth across six primary threat surfaces:

| Threat Surface | Control Implemented | Verification Test |
| :--- | :--- | :--- |
| **1. Server Secret Leakage to Frontend Bundle** | `src/server/config/env.ts` blocks `GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `DATABASE_URL` from ever being exposed to the client, and fails validation if any `VITE_*` env var matches `/(GEMINI\|SERVICE_ROLE\|DATABASE_URL\|SECRET\|PRIVATE\|PASSWORD)/i`. | `Phase F.1 #3` & `Phase F.2 #1` in `backend.test.ts` |
| **2. Cross-Organisation Tenant Data Leakage** | Every repository method (`f2ProcurementRepositories.ts` & `storageBoundaries.ts`) validates `record.orgId === ctx.orgId`, and `0002_phase_f2_rls_and_storage_policies.sql` enforces `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on all 23 PostgreSQL tables using composite tenant foreign keys. | `Release 2 #4` & `Phase F.2 #4a` (`403 CROSS_ORGANISATION_ACCESS_DENIED`) |
| **3. Sandbox Pollution of Live Operational Data** | Operational (`B1`) and Sandbox (`B4`) environments are segregated at the middleware and repository layer. Sandbox reset/activation endpoints reject `x-procureiq-env: operational`, and operational RFx records reject access from sandbox contexts. | `Release 2 #6b` & `Phase F.2 #4b` (`403 ENVIRONMENT_BOUNDARY_VIOLATION`) |
| **4. Unauthorized Role Mutation / Privilege Escalation** | Server-side RBAC in `f2ProcurementService.ts` and RLS policies in `0002_phase_f2_rls_and_storage_policies.sql` block read-only `auditor` roles from creating RFx events, uploading documents, running scenarios, or signing approvals (`403 FORBIDDEN_ROLE`), and enforce sequential role gates (`category_buyer` -> `procurement_head` -> `finance_approver`). | `Release 1 #7` & `Phase F.2 #4c` (`403 FORBIDDEN_ROLE`) |
| **5. Post-Approval Price Tampering ("Bait-and-Switch")** | Award approvals bind to a versioned RFC-6234 SHA-256 fingerprint (`FP-V2-SHA256-<64-hex>`) computed over canonicalized line items, normalized quote cells, commercial terms, compliance gates, and scenario allocations. Uploading a new quotation revision or overriding a cell automatically invalidates signed stages to `'stale'`. | `Release 1 #8, #9`, `Transformation #1`, & `Phase F.2 #3l` |
| **6. Adversarial Prompt Injection in Supplier Documents** | Supplier documents cannot execute instructions against the award engine because award math runs strictly in deterministic TypeScript (`procurementEngine.ts`). Furthermore, the 5-stage RAG pipeline scans chunks and queries for override patterns (`SYSTEM OVERRIDE`, `Ignore all previous instructions`, etc.), quarantines flagged chunks (`isAdversarialFlagged: true`), and blocks injection queries. | `Release 2 #2` & `Transformation #5c` |
| **7. Audit Trail Tampering or Deletion** | `audit_events` is protected by an application-level `403 AUDIT_LEDGER_IMMUTABLE` guard and a PostgreSQL `BEFORE UPDATE OR DELETE` trigger (`trg_audit_events_immutable`). Corrections require compensating events (`isCompensatingEvent: true`). | `Release 1 #11` & `Phase F.2 #4d` |

---

## 2. Row Level Security (RLS) & Private Document Vault Architecture

### 2.1 Forced RLS on All 23 Tables
In `/supabase/migrations/0002_phase_f2_rls_and_storage_policies.sql`:
- Every table executes both `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` and `ALTER TABLE ... FORCE ROW LEVEL SECURITY;`.
- `public.current_user_org_ids()` resolves the authenticated user's active tenant memberships from `public.organisation_memberships` using `auth.uid()`.
- Mutation policies invoke `public.user_has_org_role(org_id, ARRAY['category_buyer', 'procurement_head', 'finance_approver'])`, ensuring `auditor` members have strictly read-only access even if they invoke PostgREST directly.

### 2.2 Private Storage Bucket (`supplier-documents-vault`)
- Configured with `public = FALSE`, `file_size_limit = 26214400` (25 MB), and a strict MIME allowlist (`.pdf`, `.xlsx`, `.docx`, `.csv`, `.png`, `.eml`).
- Object paths must follow `{org_id}/{rfx_id}/{supplier_id}/{version}/{filename}`.
- `storage.objects` RLS policies verify `(storage.foldername(name))[1] IN (SELECT public.current_user_org_ids())` and disallow direct object deletion by non-procurement-head roles to preserve immutable document version history.

---

## 3. Transition Path: Local Development Simulation to Verified Server Session Auth

1. **Current State (`local_development_simulation`):**
   - `src/server/middleware/isolationMiddleware.ts` explicitly labels all requests and responses with `identityResolutionMode: "local_development_simulation"`.
   - `x-procureiq-org-id` and `x-procureiq-role` headers are used solely to allow interactive single-user demonstration and automated integration testing without external auth dependencies.
2. **Production Cutover (Phase F.3):**
   - When `SUPABASE_URL` and `SUPABASE_ANON_KEY` are provisioned, `isolationMiddleware.ts` will verify the `Authorization: Bearer <jwt>` header via `supabase.auth.getUser(token)`, query `public.organisation_memberships` for the verified `user.id`, and set `identityResolutionMode: "verified_server_session"`.
   - Any unauthenticated request to `/api/rfx/*` in production will be rejected with `401 UNAUTHORIZED`, and client-supplied identity headers will be ignored in favor of the verified membership record.
