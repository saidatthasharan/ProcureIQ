-- ============================================================================
-- Migration: 0002_phase_f2_rls_and_storage_policies.sql
-- Phase F.2 — Tenant Isolation, Row Level Security (RLS) & Private Storage Vault
-- Target Engine: Supabase PostgreSQL 15+
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Dedicated Non-Superuser Application Role & Security-Definer Helpers
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'procureiq_app') THEN
    CREATE ROLE procureiq_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT procureiq_app TO %I', current_user);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    GRANT procureiq_app TO postgres;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nhost_admin') THEN
    GRANT procureiq_app TO nhost_admin;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nhost_hasura') THEN
    GRANT procureiq_app TO nhost_hasura;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    GRANT procureiq_app TO authenticator;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.current_auth_user_id()
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  raw_procureiq_uid TEXT;
  raw_sub TEXT;
  raw_claims TEXT;
  raw_hasura_user TEXT;
BEGIN
  raw_procureiq_uid := NULLIF(current_setting('procureiq.auth_user_id', true), '');
  IF raw_procureiq_uid IS NOT NULL THEN
    RETURN raw_procureiq_uid::UUID;
  END IF;
  raw_sub := NULLIF(current_setting('request.jwt.claim.sub', true), '');
  IF raw_sub IS NOT NULL THEN
    RETURN raw_sub::UUID;
  END IF;
  raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
  IF raw_claims IS NOT NULL THEN
    RETURN COALESCE(
      NULLIF(raw_claims::jsonb ->> 'sub', ''),
      NULLIF(raw_claims::jsonb #>> '{https://hasura.io/jwt/claims,x-hasura-user-id}', '')
    )::UUID;
  END IF;
  raw_hasura_user := NULLIF(current_setting('hasura.user', true), '');
  IF raw_hasura_user IS NOT NULL THEN
    RETURN NULLIF(raw_hasura_user::jsonb ->> 'x-hasura-user-id', '')::UUID;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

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
  WHERE u.auth_user_id = public.current_auth_user_id()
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
      WHERE u.auth_user_id = public.current_auth_user_id()
      AND u.is_active = TRUE
      AND om.org_id = target_org_id
      AND om.role = ANY(allowed_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_org_unbootstrapped(
  target_org_id TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM public.organisation_memberships om
    WHERE om.org_id = target_org_id
  );
$$;

-- Harden SECURITY DEFINER functions & least-privilege grants for procureiq_app
REVOKE ALL ON FUNCTION public.current_auth_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_user_org_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_has_org_role(TEXT, public.procurement_role[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_org_unbootstrapped(TEXT) FROM PUBLIC;

GRANT USAGE ON SCHEMA public TO procureiq_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO procureiq_app;
REVOKE UPDATE, DELETE ON public.audit_events FROM procureiq_app;
REVOKE UPDATE, DELETE ON public.supplier_document_versions FROM procureiq_app;
GRANT EXECUTE ON FUNCTION public.current_auth_user_id() TO procureiq_app;
GRANT EXECUTE ON FUNCTION public.current_user_org_ids() TO procureiq_app;
GRANT EXECUTE ON FUNCTION public.user_has_org_role(TEXT, public.procurement_role[]) TO procureiq_app;
GRANT EXECUTE ON FUNCTION public.is_org_unbootstrapped(TEXT) TO procureiq_app;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.current_auth_user_id() TO authenticated;
    GRANT EXECUTE ON FUNCTION public.current_user_org_ids() TO authenticated;
    GRANT EXECUTE ON FUNCTION public.user_has_org_role(TEXT, public.procurement_role[]) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.is_org_unbootstrapped(TEXT) TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.current_auth_user_id() TO service_role;
    GRANT EXECUTE ON FUNCTION public.current_user_org_ids() TO service_role;
    GRANT EXECUTE ON FUNCTION public.user_has_org_role(TEXT, public.procurement_role[]) TO service_role;
    GRANT EXECUTE ON FUNCTION public.is_org_unbootstrapped(TEXT) TO service_role;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Enable & Force Row Level Security on All 26 Phase F.2 Tables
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

-- Organisations: members can read their own organisation; initial 0-member tenant bootstrap is permitted within verified transaction context; procurement_head can update org metadata
CREATE POLICY p_organisations_select ON public.organisations
  FOR SELECT USING (
    id IN (SELECT public.current_user_org_ids())
    OR (
      public.current_auth_user_id() IS NOT NULL
      AND id = NULLIF(current_setting('procureiq.org_id', true), '')
      AND public.is_org_unbootstrapped(id)
    )
  );

CREATE POLICY p_organisations_insert ON public.organisations
  FOR INSERT WITH CHECK (
    public.current_auth_user_id() IS NOT NULL
    AND id = NULLIF(current_setting('procureiq.org_id', true), '')
    AND public.is_org_unbootstrapped(id)
  );

CREATE POLICY p_organisations_update ON public.organisations
  FOR UPDATE USING (
    public.user_has_org_role(
      id,
      ARRAY['procurement_head']::public.procurement_role[]
    )
    OR (
      public.current_auth_user_id() IS NOT NULL
      AND id = NULLIF(current_setting('procureiq.org_id', true), '')
      AND public.is_org_unbootstrapped(id)
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      id,
      ARRAY['procurement_head']::public.procurement_role[]
    )
    OR (
      public.current_auth_user_id() IS NOT NULL
      AND id = NULLIF(current_setting('procureiq.org_id', true), '')
      AND public.is_org_unbootstrapped(id)
    )
  );

-- Organisation memberships: members can read memberships in their org; procurement_head can manage memberships, or verified user can bootstrap the initial membership of a 0-member organisation
CREATE POLICY p_org_memberships_select ON public.organisation_memberships
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_org_memberships_mutate ON public.organisation_memberships
  FOR ALL USING (
    public.user_has_org_role(
      org_id,
      ARRAY['procurement_head']::public.procurement_role[]
    )
    OR (
      user_id = public.current_auth_user_id()
      AND org_id = NULLIF(current_setting('procureiq.org_id', true), '')
      AND role::text = NULLIF(current_setting('procureiq.user_role', true), '')
      AND public.is_org_unbootstrapped(org_id)
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['procurement_head']::public.procurement_role[]
    )
    OR (
      user_id = public.current_auth_user_id()
      AND org_id = NULLIF(current_setting('procureiq.org_id', true), '')
      AND role::text = NULLIF(current_setting('procureiq.user_role', true), '')
      AND public.is_org_unbootstrapped(org_id)
    )
  );

-- Users: users can read their own profile or co-members in their org; users can insert/update their own profile
CREATE POLICY p_users_select ON public.users
  FOR SELECT USING (
    auth_user_id = public.current_auth_user_id()
    OR id IN (
      SELECT user_id FROM public.organisation_memberships
      WHERE org_id IN (SELECT public.current_user_org_ids())
    )
  );

CREATE POLICY p_users_self_insert ON public.users
  FOR INSERT WITH CHECK (auth_user_id = public.current_auth_user_id());

CREATE POLICY p_users_self_update ON public.users
  FOR UPDATE USING (auth_user_id = public.current_auth_user_id())
  WITH CHECK (auth_user_id = public.current_auth_user_id());

-- RFx Events: all 4 roles can SELECT; only non-auditor procurement roles can INSERT/UPDATE; only procurement_head can DELETE
CREATE POLICY p_rfx_events_select ON public.rfx_events
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_rfx_events_insert ON public.rfx_events
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_rfx_events_update ON public.rfx_events
  FOR UPDATE USING (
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

CREATE POLICY p_rfx_events_delete ON public.rfx_events
  FOR DELETE USING (
    public.user_has_org_role(
      org_id,
      ARRAY['procurement_head']::public.procurement_role[]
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

CREATE POLICY p_supplier_qualifications_mutate ON public.supplier_qualifications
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

-- Questionnaires, Responses & Evaluation Criteria/Scores
CREATE POLICY p_questionnaire_questions_select ON public.questionnaire_questions
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_questionnaire_questions_mutate ON public.questionnaire_questions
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

CREATE POLICY p_vendor_questionnaire_responses_select ON public.vendor_questionnaire_responses
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_vendor_questionnaire_responses_mutate ON public.vendor_questionnaire_responses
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

CREATE POLICY p_evaluation_criteria_select ON public.evaluation_criteria
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_evaluation_criteria_mutate ON public.evaluation_criteria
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

CREATE POLICY p_supplier_evaluation_scores_select ON public.supplier_evaluation_scores
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_supplier_evaluation_scores_mutate ON public.supplier_evaluation_scores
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

-- Supplier Documents, Immutable Versions, Extraction Jobs & Chunks
CREATE POLICY p_supplier_documents_select ON public.supplier_documents
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_supplier_documents_insert ON public.supplier_documents
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_supplier_documents_update ON public.supplier_documents
  FOR UPDATE USING (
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

-- supplier_document_versions: SELECT and INSERT only (immutable lineage; UPDATE and DELETE blocked by RLS + trigger)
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

CREATE POLICY p_document_extraction_jobs_mutate ON public.document_extraction_jobs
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

CREATE POLICY p_document_chunks_select ON public.document_chunks
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_document_chunks_mutate ON public.document_chunks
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

-- Unit Conversion Rules, Quotations, Line Items, Exceptions & Clarifications
CREATE POLICY p_unit_conversion_rules_select ON public.unit_conversion_rules
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_unit_conversion_rules_mutate ON public.unit_conversion_rules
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

CREATE POLICY p_extracted_quotations_select ON public.extracted_quotations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_extracted_quotations_mutate ON public.extracted_quotations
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

CREATE POLICY p_quotation_line_items_select ON public.quotation_line_items
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_quotation_line_items_mutate ON public.quotation_line_items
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

CREATE POLICY p_extraction_exceptions_select ON public.extraction_exceptions
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_extraction_exceptions_mutate ON public.extraction_exceptions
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

CREATE POLICY p_vendor_clarifications_select ON public.vendor_clarifications
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_vendor_clarifications_mutate ON public.vendor_clarifications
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

-- Scenario Simulations & Allocations (Role-Gated INSERT/UPDATE/DELETE)
CREATE POLICY p_scenario_simulations_select ON public.scenario_simulations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_scenario_simulations_insert ON public.scenario_simulations
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  );

CREATE POLICY p_scenario_simulations_update ON public.scenario_simulations
  FOR UPDATE USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  );

CREATE POLICY p_scenario_simulations_delete ON public.scenario_simulations
  FOR DELETE USING (
    public.user_has_org_role(
      org_id,
      ARRAY['procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_scenario_allocations_select ON public.scenario_allocations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_scenario_allocations_insert ON public.scenario_allocations
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  );

CREATE POLICY p_scenario_allocations_update ON public.scenario_allocations
  FOR UPDATE USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  );

CREATE POLICY p_scenario_allocations_delete ON public.scenario_allocations
  FOR DELETE USING (
    public.user_has_org_role(
      org_id,
      ARRAY['procurement_head']::public.procurement_role[]
    )
  );

-- Award Recommendations & Sequential Approval Stages (Role-Enforced)
CREATE POLICY p_award_recommendations_select ON public.award_recommendations
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_award_recommendations_mutate ON public.award_recommendations
  FOR ALL USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  );

CREATE POLICY p_award_approval_stages_select ON public.award_approval_stages
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_award_approval_stages_insert ON public.award_approval_stages
  FOR INSERT WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
    )
  );

CREATE POLICY p_award_approval_stages_signoff ON public.award_approval_stages
  FOR UPDATE USING (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  )
  WITH CHECK (
    public.user_has_org_role(
      org_id,
      ARRAY['category_buyer', 'procurement_head', 'finance_controller']::public.procurement_role[]
    )
  );

-- Append-Only Audit Events (SELECT + INSERT only; UPDATE and DELETE blocked by RLS and trigger)
CREATE POLICY p_audit_events_select ON public.audit_events
  FOR SELECT USING (org_id IN (SELECT public.current_user_org_ids()));

CREATE POLICY p_audit_events_insert ON public.audit_events
  FOR INSERT WITH CHECK (org_id IN (SELECT public.current_user_org_ids()));

-- ----------------------------------------------------------------------------
-- 4. Private Document Vault Storage Bucket & Object Isolation Policy
--    Path convention inside bucket 'supplier-documents-vault':
--    {org_id}/{rfx_id}/{supplier_id}/v{version}_{filename}
--    Supports both Nhost Storage (storage.buckets with max_upload_file_size)
--    and Supabase Storage (storage.buckets with public = FALSE & storage.objects RLS).
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  -- Path A: Nhost PostgreSQL Storage Schema (hasura-storage: storage.buckets has max_upload_file_size)
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'storage'
      AND table_name = 'buckets'
      AND column_name = 'max_upload_file_size'
  ) THEN
    INSERT INTO storage.buckets (id, min_upload_file_size, max_upload_file_size, download_expiration)
    VALUES ('supplier-documents-vault', 1, 26214400, 30)
    ON CONFLICT (id) DO UPDATE
      SET min_upload_file_size = 1,
          max_upload_file_size = 26214400;

  -- Path B: Supabase PostgreSQL Storage Schema (storage.buckets has file_size_limit & public = FALSE)
  ELSIF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'storage'
      AND table_name = 'buckets'
      AND column_name = 'file_size_limit'
  ) THEN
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
    ON CONFLICT (id) DO UPDATE
      SET public = FALSE,
          file_size_limit = 26214400,
          allowed_mime_types = EXCLUDED.allowed_mime_types;

    IF EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'storage'
        AND table_name = 'objects'
    ) THEN
      DROP POLICY IF EXISTS p_storage_supplier_docs_select ON storage.objects;
      CREATE POLICY p_storage_supplier_docs_select ON storage.objects
        FOR SELECT USING (
          bucket_id = 'supplier-documents-vault'
          AND array_length(storage.foldername(name), 1) >= 3
          AND (storage.foldername(name))[1] IN (SELECT public.current_user_org_ids())
        );

      DROP POLICY IF EXISTS p_storage_supplier_docs_insert ON storage.objects;
      CREATE POLICY p_storage_supplier_docs_insert ON storage.objects
        FOR INSERT WITH CHECK (
          bucket_id = 'supplier-documents-vault'
          AND array_length(storage.foldername(name), 1) >= 3
          AND public.user_has_org_role(
            (storage.foldername(name))[1],
            ARRAY['category_buyer', 'procurement_head']::public.procurement_role[]
          )
        );
    END IF;
  END IF;
END $$;

COMMIT;
