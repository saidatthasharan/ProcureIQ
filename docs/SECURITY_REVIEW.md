# ProcureIQ — Security Architecture & Phase F.3 Security Acceptance Review

**Last Updated:** 2026-12-03  
**Reconciled GitHub Main Commit:** `3c069a5520a5fd51fb42ea915e901ff8770b4104` (`3c069a5`)  
**Automated Verification Baseline:** `40 / 40 PASS` (`npm test` -> `tsx --test src/server/__tests__/backend.test.ts`)  
**Phase F.3 Security Posture:** **`READY WITH BLOCKERS`** *(All code-level authentication, RLS, storage, and persistence-honesty controls verified; awaiting dedicated ProcureIQ Supabase project credentials for live verification)*

---

## 1. Supabase JWT Authentication, Multi-Algorithm Support & Key Rotation

1. **Multi-Algorithm Cryptographic Verification (`HS256`, `RS256`, `ES256`)**:
   - `verifySupabaseJwtToken()` (`src/server/middleware/isolationGuard.ts`) verifies symmetric `HS256` (constant-time `crypto.timingSafeEqual`) as well as asymmetric `RS256` (RSA-SHA256) and `ES256` (ECDSA P-256 SHA-256 with `dsaEncoding: 'ieee-p1363'`).
   - Supports zero-downtime key rotation via `kid`-indexed key rings (`SUPABASE_JWT_KEYS_JSON`) and rotated symmetric secrets (`SUPABASE_PREVIOUS_JWT_SECRETS`). Tokens referencing an unknown or revoked `kid` are rejected with `401 UNKNOWN_JWT_KEY_ID`.
2. **Strict RFC-7519 Claim Validation (`iss`, `aud`, `exp`, `nbf`, `sub`)**:
   - Rejects malformed tokens (`401 INVALID_JWT_TOKEN`), unsupported algorithms (`401 INVALID_JWT_ALGORITHM`), invalid signatures (`401 INVALID_JWT_SIGNATURE`), expired tokens (`401 EXPIRED_JWT_TOKEN`), future `nbf` tokens (`401 TOKEN_NOT_YET_VALID`), mismatched issuers (`401 INVALID_JWT_ISSUER`), and non-authenticated audiences such as `aud: "anon"` (`401 INVALID_JWT_AUDIENCE`).
3. **Production Lockdown & Ephemeral Fallback Safety**:
   - In `NODE_ENV=production`, requests without `Authorization: Bearer <jwt>` are rejected with `401 AUTHENTICATION_REQUIRED`, and requests passing simulated identity headers (`x-procureiq-org-id`, `x-procureiq-role`, `x-procureiq-actor`) without a valid Bearer JWT are rejected with `401 SIMULATION_HEADERS_FORBIDDEN_IN_PRODUCTION`.
   - If `NODE_ENV=production` and no JWT verification key is configured, the verifier fails closed (`401 JWT_VERIFIER_KEY_MISSING`) rather than falling back to a static secret.
4. **Privilege-Escalation & Service-Role Misuse Prevention**:
   - **Service-Role Rejection**: Tokens carrying `role: "service_role"` are rejected on client-facing API routes with `403 SERVICE_ROLE_TOKEN_FORBIDDEN`.
   - **Untrusted `user_metadata` Isolation**: Because Supabase Auth allows end users to edit `user_metadata`, `SupabaseJwtSessionIdentityResolver` resolves `org_id` and `procureiq_role` strictly from server-controlled `app_metadata` and rejects any attempt to supply or escalate roles or organisation IDs in `user_metadata` (`403 ROLE_ESCALATION_FORBIDDEN` / `403 UNTRUSTED_USER_METADATA_CLAIM`).
   - **Header Escalation Blocking**: When authenticated via Bearer JWT, passing a conflicting `x-procureiq-org-id` header returns `403 CROSS_ORGANISATION_ACCESS_DENIED` and passing a conflicting `x-procureiq-role` header returns `403 ROLE_ESCALATION_FORBIDDEN`.

---

## 2. Database Schema, Tenant Isolation & Row Level Security (`/supabase/migrations`)

1. **Tenant-Scoped Composite Foreign Keys & Unique Constraints (`0001_phase_f2_core_procurement_schema.sql`)**:
   - All 26 tables enforce tenant isolation via `org_id` (and `id` on `organisations`) with composite foreign keys `(..., org_id)` across all parent-child relationships so a child row in Organisation A can never reference a parent row in Organisation B even under direct SQL insertion.
2. **Role-Gated `SELECT`, `INSERT`, `UPDATE`, and `DELETE` Policies (`0002_phase_f2_rls_and_storage_policies.sql`)**:
   - All 26 tables have `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`.
   - 50 RLS policies enforce `org_id IN (SELECT public.current_user_org_ids())` on reads and `public.user_has_org_role(org_id, ...)` on writes.
   - Read-only `auditor` users are denied `INSERT`, `UPDATE`, and `DELETE` across all domain tables.
   - `DELETE` on `rfx_events`, `scenario_simulations`, and `scenario_allocations` is restricted to `procurement_head`.
3. **Immutable Ledgers & Hardened `SECURITY DEFINER` Functions**:
   - `public.audit_events` and `public.supplier_document_versions` have no `UPDATE` or `DELETE` RLS policies and enforce `BEFORE UPDATE OR DELETE` triggers (`trg_audit_events_immutable` and `trg_supplier_doc_versions_immutable`) with `SET search_path = public`.
   - `public.current_user_org_ids()` and `public.user_has_org_role()` use `SECURITY DEFINER STABLE SET search_path = public` with `REVOKE ALL ON FUNCTION ... FROM PUBLIC` and explicit `GRANT EXECUTE` to `authenticated` and `service_role`.

---

## 3. Private Supplier Document Vault Security

1. **Private Bucket & Multi-Segment Folder RLS**:
   - Bucket `supplier-documents-vault` is configured with `public = FALSE`, `file_size_limit = 26214400` (25 MB), and an explicit 7-MIME allowlist.
   - `storage.objects` policies `p_storage_supplier_docs_select` and `p_storage_supplier_docs_insert` enforce `array_length(storage.foldername(name), 1) >= 3` and `(storage.foldername(name))[1] IN (SELECT public.current_user_org_ids())`, with no `UPDATE` or `DELETE` policy permitted.
2. **Application-Layer Upload & Download Guards**:
   - Blocks path traversal filenames (`..`, `/`, `\`, leading `.`) with `400 INVALID_DOCUMENT_FILENAME`.
   - Blocks unsupported extensions/MIME types with `415 UNSUPPORTED_DOCUMENT_MEDIA_TYPE` and payloads > 25 MB with `413 DOCUMENT_FILE_TOO_LARGE`.
   - Enforces SHA-256 duplicate-upload idempotency (`idempotentDuplicate: true`), version immutability (`403 DOCUMENT_VERSION_IMMUTABLE`), cross-tenant download rejection (`403 CROSS_ORGANISATION_ACCESS_DENIED`), and zero public storage URLs (`publicUrl: null`, `accessControl: "private_authenticated_stream"`).
