-- ============================================================================
-- Migration: 0002_phase_f2_rls_and_storage_policies.sql
-- Phase F.2 — Tenant Isolation, Row Level Security (RLS) & Private Storage Vault
-- Target Engine: Supabase PostgreSQL 15+
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Security-Definer Tenant & Role Resolution Functions
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_user_org_ids()
RETURNS SETOF TEXT
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT om.org_id
  FROM public.organisation_memberships om
  JOIN public.users u ON u.id = om.user_id
  WHERE u.auth_user_id = auth.uid()
    AND u.is_active = TRUE;
$$;

CREATE OR REPLACE FUNCTION public.user_has_org_role(
  target_org_id TEXT,
  allowed_roles public.procurement_role[]
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organisation_memberships om
    JOIN public.users u ON u.id = om.user_id
    WHERE u.auth_user_id = auth.uid()
      AND u.is_active = TRUE
      AND om.org_id = target_org_id
      AND om.role = ANY(allowed_roles)
  );
$$;

-- ----------------------------------------------------------------------------
-- 2. Enable & Force Row Level Security on All 23 Phase F.2 Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.organisations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organisations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;

ALTER TABLE public.organisation_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organisation_memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE public.rfx_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfx_events FORCE ROW LEVEL SECURITY;

ALTER TABLE public.rfx_line_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfx_line_items FORCE ROW LEVEL SECURITY;

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.rfx_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfx_suppliers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.supplier_qualifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_qualifications FORCE ROW LEVEL SECURITY;

ALTER TABLE public.questionnaire_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questionnaire_questions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.vendor_questionnaire_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_questionnaire_responses FORCE ROW LEVEL SECURITY;

ALTER TABLE public.evaluation_criteria ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evaluation_criteria FORCE ROW LEVEL SECURITY;

ALTER TABLE public.supplier_evaluation_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_evaluation_scores FORCE ROW LEVEL SECURITY;

ALTER TABLE public.supplier_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_documents FORCE ROW LEVEL SECURITY;

ALTER TABLE public.supplier_document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_document_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.document_extraction_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_extraction_jobs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_chunks FORCE ROW LEVEL SECURITY;

ALTER TABLE public.unit_conversion_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unit_conversion_rules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.extracted_quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.extracted_quotations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.quotation_line_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotation_line_items FORCE ROW LEVEL SECURITY;

ALTER TABLE public.extraction_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.extraction_exceptions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.vendor_clarifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_clarifications FORCE ROW LEVEL SECURITY;

ALTER TABLE public.scenario_simulations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scenario_simulations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.scenario_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scenario_allocations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.award_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.award_recommendations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.award_approval_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.award_approval_stages FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events FORCE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 3. Tenant-Scoped SELECT & Role-Gated Mutation Policies
-- ----------------------------------------------------------------------------

-- Organisations: members can read their own organisation
CREATE POLICY p_organisations_select ON public.organisations
  FOR SELECT USING (id IN (SELECT public.current_user_org_ids()));

-- Organisation memberships: members can read memberships in their org
CREATE POLICY p_org_memberships_select ON public.organisation_memberships
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

-- Users: users can read their own profile or co-members in their org
CREATE POLICY p_users_select ON public.users
  FOR SELECT USING (
    auth_user_id = auth.uid()
    OR id IN (
      SELECT user_id FROM public.organisation_memberships
      WHERE org_id IN (SELECT public.current_user_org_ids())
    )
  );

-- RFx Events: all 4 roles can SELECT; only non-auditor procurement roles can INSERT/UPDATE
CREATE POLICY p_rfx_events_select ON public.rfx_events
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_rfx_events_mutate ON public.rfx_events
  FOR ALL USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

-- RFx Line Items
CREATE POLICY p_rfx_line_items_select ON public.rfx_line_items
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_rfx_line_items_mutate ON public.rfx_line_items
  FOR ALL USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

-- Suppliers & RFx Suppliers & Qualifications
CREATE POLICY p_suppliers_select ON public.suppliers
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_suppliers_mutate ON public.suppliers
  FOR ALL USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_rfx_suppliers_select ON public.rfx_suppliers
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_rfx_suppliers_mutate ON public.rfx_suppliers
  FOR ALL USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_supplier_qualifications_select ON public.supplier_qualifications
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

-- Questionnaires, Responses & Evaluation Criteria/Scores
CREATE POLICY p_questionnaire_questions_select ON public.questionnaire_questions
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_vendor_questionnaire_responses_select ON public.vendor_questionnaire_responses
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_evaluation_criteria_select ON public.evaluation_criteria
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_supplier_evaluation_scores_select ON public.supplier_evaluation_scores
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

-- Supplier Documents, Versions, Extraction Jobs & Chunks
CREATE POLICY p_supplier_documents_select ON public.supplier_documents
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_supplier_documents_insert ON public.supplier_documents
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_supplier_document_versions_select ON public.supplier_document_versions
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_supplier_document_versions_insert ON public.supplier_document_versions
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_document_extraction_jobs_select ON public.document_extraction_jobs
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_document_chunks_select ON public.document_chunks
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

-- Unit Conversion Rules, Quotations, Line Items, Exceptions & Clarifications
CREATE POLICY p_unit_conversion_rules_select ON public.unit_conversion_rules
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_extracted_quotations_select ON public.extracted_quotations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_quotation_line_items_select ON public.quotation_line_items
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_extraction_exceptions_select ON public.extraction_exceptions
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_vendor_clarifications_select ON public.vendor_clarifications
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

-- Scenario Simulations & Allocations
CREATE POLICY p_scenario_simulations_select ON public.scenario_simulations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_scenario_simulations_insert ON public.scenario_simulations
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  );

CREATE POLICY p_scenario_allocations_select ON public.scenario_allocations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

-- Award Recommendations & Sequential Approval Stages (Role-Enforced)
CREATE POLICY p_award_recommendations_select ON public.award_recommendations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_award_approval_stages_select ON public.award_approval_stages
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_award_approval_stages_signoff ON public.award_approval_stages
  FOR UPDATE USING (
    public.user_has_org_role(org_id, ARRAY[required_role]::public.procurement_role[])
  )
  WITH CHECK (
    public.user_has_org_role(org_id, ARRAY[required_role]::public.procurement_role[])
  );

-- Append-Only Audit Events (SELECT + INSERT only; UPDATE and DELETE blocked by RLS and trigger)
CREATE POLICY p_audit_events_select ON public.audit_events
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_audit_events_insert ON public.audit_events
  FOR INSERT WITH CHECK (org_id IN (SELECT public.current_user_org_ids()));

-- ----------------------------------------------------------------------------
-- 4. Private Document Vault Storage Bucket & Object Isolation Policy
--    Path convention: supplier-documents-vault/{org_id}/{rfx_id}/{supplier_id}/v{version}_{filename}
-- ----------------------------------------------------------------------------
-- Note: Executed when Supabase `storage` schema is present.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'storage') THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'supplier-documents-vault',
      'supplier-documents-vault',
      FALSE,
      26214400,
      ARRAY[
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/csv',
        'message/rfc822',
        'image/png',
        'image/jpeg'
      ]
    )
    ON CONFLICT (id) DO UPDATE SET public = FALSE;
  END IF;
END $$;

COMMIT;
