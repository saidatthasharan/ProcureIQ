# ProcureIQ — Phase F.2 Relational Database Schema & Migration Reference

## 1. Migration Strategy

All database schema changes are managed as version-controlled, forward-only SQL migrations located in `/supabase/migrations/`:

| Migration File | Version | Description |
| :--- | :--- | :--- |
| `0001_phase_f2_core_procurement_schema.sql` | `0001` | Core 23-table multi-tenant procurement schema, custom enums, composite tenant foreign keys, `NUMERIC(18,4)` commercial columns, 12 performance indexes, and append-only audit ledger trigger. |
| `0002_phase_f2_rls_and_storage_policies.sql` | `0002` | Enables and forces Row Level Security (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`) across all 23 tables, creates tenant/role helper functions, defines tenant-scoped `SELECT` and role-gated mutation policies, and configures the private `supplier-documents-vault` storage bucket. |

Programmatic verification of these migrations is available at runtime via `GET /api/schema/migrations` (`src/server/database/migrationRegistry.ts`).

---

## 2. Multi-Tenant & Financial Integrity Conventions

1. **Composite Tenant Foreign Keys:**
   Every child table includes `org_id TEXT NOT NULL` and references its parent via a composite foreign key (for example, `FOREIGN KEY (rfx_id, org_id) REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE`). This makes cross-tenant foreign key linkage structurally impossible at the PostgreSQL constraint layer, even before RLS policies evaluate.
2. **Exact Decimal Financial Arithmetic:**
   All unit prices, landed totals, conversion factors, FX rates, and percentages use `NUMERIC(18,4)` or `NUMERIC(12,6)`—never IEEE-754 floating-point (`REAL`/`DOUBLE PRECISION`).
3. **Environment Scope Separation:**
   Operational tables include `environment_scope public.procureiq_environment_scope NOT NULL DEFAULT 'operational'` (`'operational' | 'sandbox' | 'ai_lab'`) so sandbox simulations can never mix with live customer sourcing records.

---

## 3. Complete Entity Reference (23 Tables Across 13 Domain Groups)

### Group 1: Organisations, Users & Memberships
- **`public.organisations`**
  - **Primary Key:** `id TEXT`
  - **Key Columns:** `slug TEXT UNIQUE`, `legal_name TEXT`, `default_currency TEXT DEFAULT 'INR'`, `environment_scope`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`
  - **Unique Constraint:** `UNIQUE (id, environment_scope)`
- **`public.users`**
  - **Primary Key:** `id TEXT` (maps to `auth.users.id` when Supabase Auth is active)
  - **Key Columns:** `email TEXT UNIQUE`, `display_name TEXT`, `is_active BOOLEAN`
- **`public.organisation_memberships`**
  - **Primary Key:** `id TEXT`
  - **Foreign Keys:** `org_id -> organisations(id)`, `user_id -> users(id)`
  - **Key Columns:** `role public.procureiq_actor_role` (`'category_buyer' | 'procurement_head' | 'finance_approver' | 'auditor'`), `is_default_org BOOLEAN`
  - **Unique Constraint:** `UNIQUE (org_id, user_id)`

### Group 2: Suppliers & Qualifications
- **`public.suppliers`**
  - **Primary Key:** `id TEXT` (`UNIQUE (id, org_id)`)
  - **Key Columns:** `org_id`, `supplier_code`, `legal_name`, `gstin_or_tax_id`, `plant_location`, `contact_email`, `iso_certified`, `credit_rating`, `environment_scope`
  - **Unique Constraint:** `UNIQUE (org_id, supplier_code, environment_scope)`
- **`public.supplier_qualifications`**
  - **Primary Key:** `id TEXT`
  - **Composite FK:** `(supplier_id, org_id) -> suppliers(id, org_id)`
  - **Key Columns:** `passed_mandatory_quality_gates BOOLEAN`, `iso_9001_verified BOOLEAN`, `brcgs_or_domain_cert_verified BOOLEAN`, `financial_solvency_passed BOOLEAN`, `esg_compliance_passed BOOLEAN`, `otif_percentage NUMERIC(6,2)`, `default_lead_time_days INTEGER`, `disqualification_reason TEXT`

### Group 3: RFx Events, Line Items & Invited Suppliers
- **`public.rfx_events`**
  - **Primary Key:** `id TEXT` (`UNIQUE (id, org_id)`)
  - **Key Columns:** `org_id`, `rfx_code`, `title`, `domain_id`, `status public.procureiq_rfx_status`, `base_currency`, `usd_to_inr_rate NUMERIC(12,4)`, `enforce_mandatory_quality_gate BOOLEAN`, `default_max_lead_time_days INTEGER`, `default_min_otif_percent NUMERIC(6,2)`, `active_decision_fingerprint TEXT`, `created_by_user_id`
- **`public.rfx_line_items`**
  - **Primary Key:** `id TEXT` (`UNIQUE (id, rfx_id, org_id)`)
  - **Composite FK:** `(rfx_id, org_id) -> rfx_events(id, org_id)`
  - **Key Columns:** `line_number INTEGER`, `item_code TEXT`, `description TEXT`, `annual_volume NUMERIC(18,4)`, `rfq_unit TEXT`, `canonical_unit TEXT`, `historical_unit_price_inr NUMERIC(18,4)`, `technical_spec_summary TEXT`
- **`public.rfx_suppliers`**
  - **Primary Key:** `id TEXT` (`UNIQUE (rfx_id, supplier_id)`)
  - **Composite FKs:** `(rfx_id, org_id) -> rfx_events(id, org_id)`, `(supplier_id, org_id) -> suppliers(id, org_id)`
  - **Key Columns:** `participation_status TEXT`, `quoted_payment_terms TEXT`, `quoted_incoterms TEXT`, `hidden_freight_surcharge_inr NUMERIC(18,4)`, `quoted_lead_time_days INTEGER`, `quoted_otif_percentage NUMERIC(6,2)`, `passed_mandatory_quality_gates BOOLEAN`, `disqualification_reason TEXT`

### Group 4: Questionnaires & Compliance Responses
- **`public.questionnaire_questions`**
  - **Primary Key:** `id TEXT` (`UNIQUE (id, rfx_id, org_id)`)
  - **Key Columns:** `question_code`, `category`, `prompt_text`, `is_mandatory_gate BOOLEAN`, `weight_percent NUMERIC(6,2)`, `expected_standard TEXT`
- **`public.vendor_questionnaire_responses`**
  - **Primary Key:** `id TEXT` (`UNIQUE (rfx_id, question_id, supplier_id)`)
  - **Key Columns:** `raw_answer_text`, `passed_gate BOOLEAN`, `score_awarded NUMERIC(6,2)`, `reviewer_notes`, `source_citation`

### Group 5: Evaluation Criteria & Scoring Models
- **`public.evaluation_criteria`**
  - **Primary Key:** `id TEXT` (`UNIQUE (rfx_id, criterion_code)`)
  - **Key Columns:** `criterion_code`, `title`, `category` (`'commercial' | 'quality' | 'delivery_sla' | 'compliance' | 'esg'`), `weight_percent NUMERIC(6,2)`, `is_mandatory_knockout BOOLEAN`, `minimum_passing_score NUMERIC(6,2)`
- **`public.supplier_evaluation_scores`**
  - **Primary Key:** `id TEXT` (`UNIQUE (rfx_id, criterion_id, supplier_id)`)
  - **Key Columns:** `raw_score NUMERIC(8,2)`, `weighted_score NUMERIC(8,4)`, `passed_knockout BOOLEAN`, `rationale TEXT`

### Group 6: Supplier Documents & Immutable Document Versions
- **`public.supplier_documents`**
  - **Primary Key:** `id TEXT` (`UNIQUE (id, rfx_id, org_id)`)
  - **Key Columns:** `supplier_id`, `canonical_file_name`, `document_format`, `mime_type`, `latest_version_number INTEGER`, `is_synthetic BOOLEAN`
- **`public.supplier_document_versions`**
  - **Primary Key:** `id TEXT` (`UNIQUE (document_id, version_number)`)
  - **Composite FK:** `(document_id, rfx_id, org_id) -> supplier_documents(id, rfx_id, org_id)`
  - **Key Columns:** `version_number INTEGER`, `storage_bucket TEXT DEFAULT 'supplier-documents-vault'`, `storage_object_path TEXT`, `sha256_content_hash TEXT`, `byte_size BIGINT`, `magic_bytes_hex TEXT`, `uploaded_by_user_id`

### Group 7: Extraction Jobs & Prepared Document Chunks
- **`public.document_extraction_jobs`**
  - **Primary Key:** `id TEXT` (`UNIQUE (id, rfx_id, org_id)`)
  - **Key Columns:** `document_id`, `document_version_id`, `supplier_id`, `status public.procureiq_extraction_job_status` (`'queued' | 'processing' | 'completed' | 'needs_review' | 'failed'`), `extractor_engine`, `parsed_items_count`, `exceptions_detected_count`, `adversarial_payloads_blocked INTEGER`, `average_ocr_confidence NUMERIC(5,4)`
- **`public.document_chunks`**
  - **Primary Key:** `id TEXT`
  - **Key Columns:** `document_id`, `document_version_id`, `supplier_id`, `chunk_index`, `section_type`, `heading_path`, `page_number`, `content_text`, `token_count`, `embedding_provider_type`, `is_test_approximation_embedding BOOLEAN`, `is_adversarial_flagged BOOLEAN`, `adversarial_reason TEXT`

### Group 8: Normalisation Rules, Quotations & Quotation Line Items
- **`public.unit_conversion_rules`**
  - **Primary Key:** `id TEXT` (`UNIQUE (rfx_id, item_id, from_unit, to_unit)`)
  - **Key Columns:** `multiply_factor NUMERIC(18,6)`, `formula_description TEXT`, `verified_by_buyer BOOLEAN`
- **`public.extracted_quotations`**
  - **Primary Key:** `id TEXT` (`UNIQUE (rfx_id, supplier_id, revision_number)`)
  - **Key Columns:** `document_version_id`, `extraction_job_id`, `revision_number INTEGER`, `is_active_revision BOOLEAN`, `quoted_currency TEXT`, `applied_fx_rate_to_inr NUMERIC(12,4)`, `total_normalised_landed_inr NUMERIC(18,4)`
- **`public.quotation_line_items`**
  - **Primary Key:** `id TEXT` (`UNIQUE (quotation_id, item_id)`)
  - **Key Columns:** `raw_quoted_price NUMERIC(18,4)`, `raw_quoted_currency`, `raw_quoted_unit`, `conversion_factor_applied NUMERIC(18,6)`, `fx_rate_applied NUMERIC(12,4)`, `freight_allocation_inr NUMERIC(18,4)`, `normalised_unit_price_inr NUMERIC(18,4)`, `original_formula_unit_price_inr NUMERIC(18,4)`, `manual_override_applied BOOLEAN`, `ocr_confidence NUMERIC(5,4)`, `has_conflictException BOOLEAN`, `has_uomException BOOLEAN`, `buyer_verified BOOLEAN`, `source_citation TEXT`

### Group 9: Exceptions, Clarifications & Discrepancy Flags
- **`public.extraction_exceptions`**
  - **Primary Key:** `id TEXT`
  - **Key Columns:** `quotation_id`, `supplier_id`, `item_id`, `exception_type`, `severity public.procureiq_exception_severity`, `description`, `conflicting_values_summary`, `resolved BOOLEAN`, `resolution_action`, `resolved_by_user_id`
- **`public.vendor_clarifications`**
  - **Primary Key:** `id TEXT`
  - **Key Columns:** `exception_id`, `supplier_id`, `subject`, `question_body`, `supplier_response_body`, `status` (`'draft' | 'sent' | 'responded' | 'closed'`)

### Group 10: Scenario Runs & Allocations
- **`public.scenario_simulations`**
  - **Primary Key:** `id TEXT` (`UNIQUE (id, rfx_id, org_id)`)
  - **Key Columns:** `name`, `strategy`, `single_target_supplier_id`, `enforce_mandatory_quality_gate`, `max_lead_time_days`, `minimum_otif_percent`, `included_supplier_ids JSONB`, `total_landed_cost_inr NUMERIC(18,4)`, `baseline_historical_cost_inr NUMERIC(18,4)`, `net_savings_inr NUMERIC(18,4)`, `awarded_line_items_count INTEGER`, `unallocated_line_items_count INTEGER`, `decision_fingerprint TEXT`, `is_promoted_to_award BOOLEAN`
- **`public.scenario_allocations`**
  - **Primary Key:** `id TEXT` (`UNIQUE (scenario_id, item_id)`)
  - **Key Columns:** `awarded_supplier_id`, `allocation_share_percent NUMERIC(6,2)`, `normalised_unit_price_inr NUMERIC(18,4)`, `extended_landed_cost_inr NUMERIC(18,4)`, `selection_rationale TEXT`

### Group 11: Award Recommendations & Approval Stages
- **`public.award_recommendations`**
  - **Primary Key:** `id TEXT` (`UNIQUE (rfx_id, org_id)`)
  - **Key Columns:** `promoted_scenario_id`, `decision_fingerprint TEXT`, `fingerprint_algorithm_version TEXT DEFAULT 'FP-V2-SHA256'`, `total_awarded_value_inr NUMERIC(18,4)`, `is_locked_final BOOLEAN`, `executive_rationale TEXT`
- **`public.award_approval_stages`**
  - **Primary Key:** `id TEXT` (`UNIQUE (award_recommendation_id, stage_code)`)
  - **Key Columns:** `stage_code` (`'STAGE_1_BUYER' | 'STAGE_2_HEAD' | 'STAGE_3_FINANCE'`), `stage_order INTEGER`, `required_role public.procureiq_actor_role`, `status public.procureiq_approval_status` (`'pending' | 'approved' | 'rejected' | 'stale'`), `approved_by_user_id`, `approved_by_display_name`, `approved_at`, `approved_fingerprint TEXT`, `stale_reason TEXT`, `approver_comment TEXT`

### Group 12 & 13: Append-Only Audit Events & Immutability Trigger
- **`public.audit_events`**
  - **Primary Key:** `id TEXT`
  - **Key Columns:** `org_id`, `rfx_id`, `environment_scope`, `actor_user_id`, `actor_identity`, `role_context`, `category`, `action_title`, `target_entity`, `previous_value`, `new_value`, `reason_or_comment`, `is_compensating_event BOOLEAN`, `decision_fingerprint_snapshot TEXT`, `created_at TIMESTAMPTZ`
  - **Database-Enforced Immutability Trigger:**
    ```sql
    CREATE TRIGGER trg_audit_events_immutable
    BEFORE UPDATE OR DELETE ON public.audit_events
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_audit_event_mutation();
    ```
    Any attempt to `UPDATE` or `DELETE` a row in `public.audit_events` raises SQLSTATE `55000` (`AUDIT_LEDGER_IMMUTABLE`). Corrections must be recorded as new rows with `is_compensating_event = TRUE`.


## MySource Standalone Requisition Intake — Migration 0003

Migration `0003_mysource_requisition_intake.sql` adds:
- `public.requisitions`: tenant- and environment-scoped requisition header, unique requisition code, requester, business unit, cost centre, need-by date, justification, currency, estimated total and controlled lifecycle status.
- `public.requisition_lines`: line-level item reference, description, category, quantity, UOM, estimated price, currency and requested date.
- Composite tenant foreign key from requisition lines to their parent requisition.
- Forced RLS and role-gated create/update policies; read access is tenant-scoped.
- Supporting indexes and least-privilege grants for `procureiq_app`.

The first API slice supports draft creation, paginated listing, detail reads and draft-to-submitted transition. Submission is not approval: requisition approval policy and workflow are a subsequent delivery slice. No ERP connector is required for standalone intake.
