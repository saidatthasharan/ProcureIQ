-- ============================================================================
-- Migration: 0001_phase_f2_core_procurement_schema.sql
-- Phase F.2 — Relational Database & Persistence Architecture (Forward-Only)
-- Target Engine: Supabase PostgreSQL 15+
-- Guiding Principle: AI understands. Application code calculates. The buyer decides.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Extensions & Custom Enumerated Types
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'procurement_role') THEN
    CREATE TYPE public.procurement_role AS ENUM (
      'category_buyer',
      'procurement_head',
      'finance_controller',
      'auditor'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'environment_scope') THEN
    CREATE TYPE public.environment_scope AS ENUM (
      'operational',
      'sandbox',
      'ai_lab'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'approval_stage_status') THEN
    CREATE TYPE public.approval_stage_status AS ENUM (
      'pending',
      'approved',
      'stale',
      'rejected'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'extraction_job_status') THEN
    CREATE TYPE public.extraction_job_status AS ENUM (
      'queued',
      'processing',
      'completed',
      'failed'
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Organisations & Tenant Membership
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organisations (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  base_currency CHAR(3) NOT NULL DEFAULT 'INR',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. Users & Roles
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  default_role public.procurement_role NOT NULL DEFAULT 'category_buyer',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.organisation_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role public.procurement_role NOT NULL DEFAULT 'category_buyer',
  is_primary_org BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_org_membership_org_user UNIQUE (org_id, user_id)
);

-- ----------------------------------------------------------------------------
-- 3. RFx Events & RFx Line Items
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rfx_events (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  environment_scope public.environment_scope NOT NULL DEFAULT 'operational',
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  base_currency CHAR(3) NOT NULL DEFAULT 'INR',
  delivery_days INTEGER NOT NULL DEFAULT 15 CHECK (delivery_days >= 1),
  payment_days INTEGER NOT NULL DEFAULT 45 CHECK (payment_days >= 0),
  incoterms TEXT NOT NULL,
  quote_validity_days INTEGER NOT NULL DEFAULT 90 CHECK (quote_validity_days >= 1),
  warranty_and_defect_liability TEXT NOT NULL,
  scope_summary TEXT NOT NULL,
  ocr_threshold_pct NUMERIC(5, 2) NOT NULL DEFAULT 85.00 CHECK (ocr_threshold_pct BETWEEN 0 AND 100),
  gst_baseline_pct NUMERIC(5, 2) NOT NULL DEFAULT 18.00 CHECK (gst_baseline_pct BETWEEN 0 AND 100),
  block_historical_rates BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id),
  CONSTRAINT uq_rfx_events_id_org UNIQUE (id, org_id),
  CONSTRAINT uq_rfx_events_org_code UNIQUE (org_id, environment_scope, code)
);

CREATE TABLE IF NOT EXISTS public.rfx_line_items (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  item_number INTEGER NOT NULL,
  sku_code TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  technical_spec TEXT NOT NULL,
  quantity NUMERIC(18, 4) NOT NULL CHECK (quantity > 0),
  standard_uom TEXT NOT NULL,
  baseline_unit_price_inr NUMERIC(18, 4) NOT NULL CHECK (baseline_unit_price_inr >= 0),
  approval_status TEXT NOT NULL DEFAULT 'buyer_approved',
  ai_confidence_pct NUMERIC(5, 2) NOT NULL DEFAULT 100.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id, rfx_id),
  CONSTRAINT fk_rfx_line_items_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_rfx_line_item_sku UNIQUE (org_id, rfx_id, sku_code)
);

-- ----------------------------------------------------------------------------
-- 4. Suppliers, RFx Suppliers & Supplier Qualification
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.suppliers (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  legal_name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  location TEXT NOT NULL,
  contact_person TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  default_currency CHAR(3) NOT NULL DEFAULT 'INR',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id),
  CONSTRAINT uq_suppliers_org_code UNIQUE (org_id, code)
);

CREATE TABLE IF NOT EXISTS public.rfx_suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  processing_status TEXT NOT NULL DEFAULT 'unextracted',
  validation_status TEXT NOT NULL DEFAULT 'Pending Extraction',
  questionnaire_status TEXT NOT NULL DEFAULT 'Completed',
  extraction_confidence_pct NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
  delivery_lead_time_days INTEGER NOT NULL DEFAULT 14,
  payment_terms_quoted TEXT NOT NULL DEFAULT 'Net 45 Days',
  freight_policy TEXT NOT NULL DEFAULT 'Included (DDP Hyderabad)',
  freight_extra_pct NUMERIC(6, 3) NOT NULL DEFAULT 0.000,
  footnote_discount_pct NUMERIC(6, 3) NOT NULL DEFAULT 0.000,
  gst_policy TEXT NOT NULL DEFAULT '18% GST Extra (Standard)',
  clarification_requested BOOLEAN NOT NULL DEFAULT FALSE,
  clarification_note TEXT,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_rfx_suppliers_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_rfx_suppliers_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_rfx_supplier_invitation UNIQUE (org_id, rfx_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS public.supplier_qualifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  passed_all_mandatory BOOLEAN NOT NULL DEFAULT FALSE,
  weighted_score NUMERIC(6, 2) NOT NULL DEFAULT 0.00 CHECK (weighted_score BETWEEN 0 AND 100),
  failed_mandatory_count INTEGER NOT NULL DEFAULT 0,
  disqualification_summary TEXT,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_supplier_qual_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_supplier_qual_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_supplier_qualification UNIQUE (org_id, rfx_id, supplier_id)
);

-- ----------------------------------------------------------------------------
-- 5. Questionnaires & Vendor Responses
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.questionnaire_questions (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  section TEXT NOT NULL,
  question_text TEXT NOT NULL,
  mandatory_criterion BOOLEAN NOT NULL DEFAULT FALSE,
  weight_pct NUMERIC(5, 2) NOT NULL DEFAULT 5.00 CHECK (weight_pct >= 0),
  verification_method TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id, rfx_id),
  CONSTRAINT fk_questionnaire_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.vendor_questionnaire_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  score NUMERIC(5, 2) NOT NULL CHECK (score BETWEEN 0 AND 100),
  passed_mandatory_check BOOLEAN NOT NULL DEFAULT TRUE,
  evidence_document TEXT NOT NULL,
  buyer_verified BOOLEAN NOT NULL DEFAULT FALSE,
  failure_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_vqr_question FOREIGN KEY (question_id, org_id, rfx_id)
    REFERENCES public.questionnaire_questions(id, org_id, rfx_id) ON DELETE CASCADE,
  CONSTRAINT fk_vqr_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_vendor_question_response UNIQUE (org_id, rfx_id, question_id, supplier_id)
);

-- ----------------------------------------------------------------------------
-- 6. Evaluation Criteria & Scores
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.evaluation_criteria (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  criterion_name TEXT NOT NULL,
  category TEXT NOT NULL,
  weight_pct NUMERIC(5, 2) NOT NULL CHECK (weight_pct BETWEEN 0 AND 100),
  is_hard_gate BOOLEAN NOT NULL DEFAULT FALSE,
  scoring_formula_code TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id, rfx_id),
  CONSTRAINT fk_eval_criteria_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.supplier_evaluation_scores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  criterion_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  raw_score NUMERIC(6, 2) NOT NULL CHECK (raw_score BETWEEN 0 AND 100),
  weighted_score NUMERIC(6, 2) NOT NULL CHECK (weighted_score BETWEEN 0 AND 100),
  passed_hard_gate BOOLEAN NOT NULL DEFAULT TRUE,
  evaluator_notes TEXT,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_ses_criterion FOREIGN KEY (criterion_id, org_id, rfx_id)
    REFERENCES public.evaluation_criteria(id, org_id, rfx_id) ON DELETE CASCADE,
  CONSTRAINT fk_ses_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_supplier_criterion_score UNIQUE (org_id, rfx_id, criterion_id, supplier_id)
);

-- ----------------------------------------------------------------------------
-- 7. Uploaded Documents, Document Versions, Extraction Jobs & Chunks
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.supplier_documents (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  environment_scope public.environment_scope NOT NULL DEFAULT 'operational',
  canonical_file_name TEXT NOT NULL,
  document_format TEXT NOT NULL,
  latest_version_number INTEGER NOT NULL DEFAULT 1 CHECK (latest_version_number >= 1),
  is_synthetic BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id),
  CONSTRAINT uq_supplier_documents_id_org UNIQUE (id, org_id),
  CONSTRAINT fk_supplier_docs_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_supplier_docs_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.supplier_document_versions (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  sha256_content_hash TEXT NOT NULL,
  storage_bucket TEXT NOT NULL DEFAULT 'supplier-documents-vault',
  storage_object_key TEXT NOT NULL,
  uploaded_by_actor TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id),
  CONSTRAINT uq_doc_version_id_org UNIQUE (id, org_id),
  CONSTRAINT fk_doc_versions_parent FOREIGN KEY (document_id, org_id)
    REFERENCES public.supplier_documents(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_document_version_number UNIQUE (org_id, document_id, version_number),
  CONSTRAINT uq_document_version_content_idempotency UNIQUE (org_id, rfx_id, supplier_id, sha256_content_hash)
);

-- Prevent UPDATE or DELETE on supplier_document_versions (Immutable Version Lineage)
CREATE OR REPLACE FUNCTION public.prevent_document_version_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'supplier_document_versions is an append-only immutable version ledger; UPDATE and DELETE are prohibited.';
END;
$$;

DROP TRIGGER IF EXISTS trg_supplier_doc_versions_immutable ON public.supplier_document_versions;
CREATE TRIGGER trg_supplier_doc_versions_immutable
BEFORE UPDATE OR DELETE ON public.supplier_document_versions
FOR EACH ROW EXECUTE FUNCTION public.prevent_document_version_mutation();

CREATE TABLE IF NOT EXISTS public.document_extraction_jobs (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  document_version_id TEXT NOT NULL,
  status public.extraction_job_status NOT NULL DEFAULT 'queued',
  parser_used TEXT NOT NULL,
  average_ocr_confidence_pct NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
  parsed_rows_count INTEGER NOT NULL DEFAULT 0,
  chunks_indexed_count INTEGER NOT NULL DEFAULT 0,
  exceptions_generated_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (id),
  CONSTRAINT uq_extraction_job_id_org UNIQUE (id, org_id),
  CONSTRAINT fk_ext_job_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_ext_job_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_ext_job_document FOREIGN KEY (document_id, org_id)
    REFERENCES public.supplier_documents(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_ext_job_doc_version FOREIGN KEY (document_version_id, org_id)
    REFERENCES public.supplier_document_versions(id, org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.document_chunks (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  environment_scope public.environment_scope NOT NULL DEFAULT 'operational',
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  document_version_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  section_type TEXT NOT NULL,
  source_reference TEXT NOT NULL,
  text_content TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  ocr_confidence_pct NUMERIC(5, 2) NOT NULL DEFAULT 99.00,
  is_adversarial_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  adversarial_pattern_matched TEXT,
  embedding_provider_type TEXT NOT NULL DEFAULT 'deterministic_local_test_approximation',
  embedding_model_id TEXT NOT NULL DEFAULT 'deterministic-ngram-64d-v1',
  is_test_approximation_embedding BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id),
  CONSTRAINT fk_doc_chunks_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_doc_chunks_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_doc_chunks_version FOREIGN KEY (document_version_id, org_id)
    REFERENCES public.supplier_document_versions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_document_chunk_version_idx UNIQUE (org_id, document_version_id, chunk_index)
);

-- ----------------------------------------------------------------------------
-- 8. Unit Conversion Rules
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.unit_conversion_rules (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  raw_uom TEXT NOT NULL,
  standard_uom TEXT NOT NULL,
  formula_description TEXT NOT NULL,
  multiplicative_factor NUMERIC(18, 8) NOT NULL CHECK (multiplicative_factor > 0),
  source_evidence TEXT NOT NULL,
  confidence_pct NUMERIC(5, 2) NOT NULL DEFAULT 95.00,
  buyer_verified BOOLEAN NOT NULL DEFAULT FALSE,
  verified_by_actor TEXT,
  verified_at TIMESTAMPTZ,
  PRIMARY KEY (id, org_id, rfx_id),
  CONSTRAINT fk_ucr_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_ucr_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_ucr_item FOREIGN KEY (item_id, org_id, rfx_id)
    REFERENCES public.rfx_line_items(id, org_id, rfx_id) ON DELETE CASCADE
);

-- ----------------------------------------------------------------------------
-- 9. Extracted Quotations & Line-Item Pricing
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.extracted_quotations (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  document_version_id TEXT NOT NULL,
  extraction_job_id TEXT NOT NULL,
  currency_quoted CHAR(3) NOT NULL DEFAULT 'INR',
  items_quoted_count INTEGER NOT NULL DEFAULT 0,
  average_confidence_pct NUMERIC(5, 2) NOT NULL DEFAULT 95.00,
  is_active_revision BOOLEAN NOT NULL DEFAULT TRUE,
  extracted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id),
  CONSTRAINT uq_extracted_quotations_id_org UNIQUE (id, org_id),
  CONSTRAINT fk_eq_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_eq_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_eq_doc_version FOREIGN KEY (document_version_id, org_id)
    REFERENCES public.supplier_document_versions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_eq_extraction_job FOREIGN KEY (extraction_job_id, org_id)
    REFERENCES public.document_extraction_jobs(id, org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.quotation_line_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  quotation_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  quoted BOOLEAN NOT NULL DEFAULT TRUE,
  raw_quoted_price NUMERIC(18, 4),
  raw_currency CHAR(3) NOT NULL DEFAULT 'INR',
  raw_uom TEXT NOT NULL,
  conversion_factor_to_standard NUMERIC(18, 8) NOT NULL DEFAULT 1.00000000,
  conversion_rule_id TEXT,
  discount_applied_pct NUMERIC(6, 3) NOT NULL DEFAULT 0.000,
  freight_adjustment_pct NUMERIC(6, 3) NOT NULL DEFAULT 0.000,
  gst_normalisation_adjustment_pct NUMERIC(6, 3) NOT NULL DEFAULT 0.000,
  normalised_unit_price_inr NUMERIC(18, 4),
  provisional_unit_price_inr NUMERIC(18, 4),
  original_normalised_unit_price_inr NUMERIC(18, 4),
  manual_override_applied BOOLEAN NOT NULL DEFAULT FALSE,
  confidence_pct NUMERIC(5, 2) NOT NULL DEFAULT 95.00,
  source_reference TEXT NOT NULL,
  source_snippet TEXT NOT NULL,
  validation_status TEXT NOT NULL DEFAULT 'verified',
  buyer_verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_comparable BOOLEAN NOT NULL DEFAULT TRUE,
  conflict_secondary_value_inr NUMERIC(18, 4),
  exception_note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_qli_quotation FOREIGN KEY (quotation_id, org_id)
    REFERENCES public.extracted_quotations(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_qli_item FOREIGN KEY (item_id, org_id, rfx_id)
    REFERENCES public.rfx_line_items(id, org_id, rfx_id) ON DELETE CASCADE,
  CONSTRAINT fk_qli_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_quotation_cell UNIQUE (org_id, quotation_id, item_id)
);

-- ----------------------------------------------------------------------------
-- 10. Exceptions & Clarifications
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.extraction_exceptions (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('Critical', 'Warning', 'Info')),
  exception_type TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  extracted_value_display TEXT NOT NULL,
  source_reference TEXT NOT NULL,
  source_snippet TEXT NOT NULL,
  confidence_pct NUMERIC(5, 2) NOT NULL,
  recommended_action TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Open',
  resolved_by_actor TEXT,
  resolved_at TIMESTAMPTZ,
  PRIMARY KEY (id, org_id, rfx_id),
  CONSTRAINT fk_exc_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_exc_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.vendor_clarifications (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  exception_id TEXT,
  subject TEXT NOT NULL,
  question_message TEXT NOT NULL,
  supplier_response_message TEXT,
  status TEXT NOT NULL DEFAULT 'Requested',
  requested_by_actor TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at TIMESTAMPTZ,
  PRIMARY KEY (id, org_id),
  CONSTRAINT fk_clarif_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_clarif_supplier FOREIGN KEY (supplier_id, org_id)
    REFERENCES public.suppliers(id, org_id) ON DELETE CASCADE
);

-- ----------------------------------------------------------------------------
-- 11. Scenario Simulations & Allocations
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.scenario_simulations (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  name TEXT NOT NULL,
  strategy TEXT NOT NULL,
  single_target_supplier_id TEXT,
  included_supplier_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  enforce_mandatory_quality_gate BOOLEAN NOT NULL DEFAULT TRUE,
  include_unverified_assumptions BOOLEAN NOT NULL DEFAULT FALSE,
  usd_to_inr_rate NUMERIC(10, 4) NOT NULL DEFAULT 83.5000,
  apply_global_footnote_discount BOOLEAN NOT NULL DEFAULT TRUE,
  standard_freight_override_pct NUMERIC(6, 3),
  max_lead_time_days_filter INTEGER NOT NULL DEFAULT 21,
  total_procurement_cost_inr NUMERIC(18, 4) NOT NULL,
  total_baseline_cost_inr NUMERIC(18, 4) NOT NULL,
  total_savings_inr NUMERIC(18, 4) NOT NULL,
  savings_pct NUMERIC(7, 3) NOT NULL,
  awarded_line_items_count INTEGER NOT NULL,
  unallocated_line_items_count INTEGER NOT NULL,
  eligible_vendors_count INTEGER NOT NULL,
  decision_fingerprint TEXT NOT NULL,
  created_by_role public.procurement_role NOT NULL DEFAULT 'category_buyer',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id),
  CONSTRAINT fk_scenario_sim_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.scenario_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  rfx_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  awarded_supplier_id TEXT,
  unit_price_inr NUMERIC(18, 4),
  extended_cost_inr NUMERIC(18, 4) NOT NULL,
  baseline_extended_cost_inr NUMERIC(18, 4) NOT NULL,
  savings_inr NUMERIC(18, 4) NOT NULL,
  allocation_reason TEXT NOT NULL,
  CONSTRAINT fk_scen_alloc_sim FOREIGN KEY (scenario_id, org_id)
    REFERENCES public.scenario_simulations(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_scen_alloc_item FOREIGN KEY (item_id, org_id, rfx_id)
    REFERENCES public.rfx_line_items(id, org_id, rfx_id) ON DELETE CASCADE,
  CONSTRAINT uq_scenario_item_allocation UNIQUE (org_id, scenario_id, item_id)
);

-- ----------------------------------------------------------------------------
-- 12. Award Recommendations & Sequential 3-Stage Approvals
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.award_recommendations (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  rfx_id TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  decision_fingerprint TEXT NOT NULL,
  fingerprint_algorithm_version TEXT NOT NULL DEFAULT 'v2-sha256',
  total_awarded_cost_inr NUMERIC(18, 4) NOT NULL,
  total_savings_inr NUMERIC(18, 4) NOT NULL,
  awarded_line_items_count INTEGER NOT NULL CHECK (awarded_line_items_count > 0),
  included_suppliers_count INTEGER NOT NULL CHECK (included_suppliers_count > 0),
  status TEXT NOT NULL DEFAULT 'in_review',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id),
  CONSTRAINT uq_award_rec_rfx UNIQUE (org_id, rfx_id),
  CONSTRAINT fk_award_rec_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_award_rec_scenario FOREIGN KEY (scenario_id, org_id)
    REFERENCES public.scenario_simulations(id, org_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.award_approval_stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  award_recommendation_id TEXT NOT NULL,
  rfx_id TEXT NOT NULL,
  stage_id TEXT NOT NULL CHECK (stage_id IN ('STAGE_1_BUYER', 'STAGE_2_HEAD', 'STAGE_3_FINANCE')),
  stage_order SMALLINT NOT NULL CHECK (stage_order IN (1, 2, 3)),
  required_role public.procurement_role NOT NULL,
  role_title TEXT NOT NULL,
  status public.approval_stage_status NOT NULL DEFAULT 'pending',
  approved_by_actor TEXT,
  approved_at TIMESTAMPTZ,
  approved_fingerprint TEXT,
  stale_reason TEXT,
  comment TEXT,
  CONSTRAINT fk_award_stages_rec FOREIGN KEY (award_recommendation_id, org_id)
    REFERENCES public.award_recommendations(id, org_id) ON DELETE CASCADE,
  CONSTRAINT fk_award_stages_rfx FOREIGN KEY (rfx_id, org_id)
    REFERENCES public.rfx_events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_award_stage_order UNIQUE (org_id, award_recommendation_id, stage_id)
);

-- ----------------------------------------------------------------------------
-- 13. Append-Only Audit Events
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_events (
  id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  environment_scope public.environment_scope NOT NULL DEFAULT 'operational',
  rfx_id TEXT,
  actor_identity TEXT NOT NULL,
  role_context public.procurement_role NOT NULL,
  category TEXT NOT NULL,
  action_title TEXT NOT NULL,
  target_entity TEXT NOT NULL,
  previous_value TEXT NOT NULL,
  new_value TEXT NOT NULL,
  reason_or_comment TEXT,
  is_compensating_event BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, org_id)
);

-- Prevent UPDATE or DELETE on audit_events (Immutable Append-Only Ledger)
CREATE OR REPLACE FUNCTION public.prevent_audit_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is an append-only immutable ledger; UPDATE and DELETE are prohibited.';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_events_immutable ON public.audit_events;
CREATE TRIGGER trg_audit_events_immutable
BEFORE UPDATE OR DELETE ON public.audit_events
FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_event_mutation();

-- ----------------------------------------------------------------------------
-- 14. Performance & Tenant-Isolation Indexes
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_org_memberships_user ON public.organisation_memberships(user_id, org_id);
CREATE INDEX IF NOT EXISTS idx_rfx_events_org_scope ON public.rfx_events(org_id, environment_scope, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rfx_line_items_org_rfx ON public.rfx_line_items(org_id, rfx_id, item_number);
CREATE INDEX IF NOT EXISTS idx_rfx_suppliers_org_rfx ON public.rfx_suppliers(org_id, rfx_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_docs_org_rfx ON public.supplier_documents(org_id, rfx_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_doc_versions_sha256 ON public.supplier_document_versions(org_id, sha256_content_hash);
CREATE INDEX IF NOT EXISTS idx_extraction_jobs_org_rfx ON public.document_extraction_jobs(org_id, rfx_id, status);
CREATE INDEX IF NOT EXISTS idx_doc_chunks_org_scope ON public.document_chunks(org_id, environment_scope, rfx_id);
CREATE INDEX IF NOT EXISTS idx_quotation_cells_org_rfx ON public.quotation_line_items(org_id, rfx_id, item_id, supplier_id);
CREATE INDEX IF NOT EXISTS idx_exceptions_org_rfx_status ON public.extraction_exceptions(org_id, rfx_id, status);
CREATE INDEX IF NOT EXISTS idx_scenario_sims_org_rfx ON public.scenario_simulations(org_id, rfx_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_org_rfx_time ON public.audit_events(org_id, rfx_id, created_at DESC);

COMMIT;
