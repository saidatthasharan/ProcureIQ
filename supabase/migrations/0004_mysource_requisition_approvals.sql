-- ============================================================================
-- Migration: 0004_mysource_requisition_approvals.sql
-- Sequential, tenant-scoped requisition approval workflow
-- ============================================================================
BEGIN;

ALTER TABLE public.requisitions
  ADD COLUMN IF NOT EXISTS requester_identity TEXT;

CREATE TABLE IF NOT EXISTS public.requisition_approval_stages (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  environment_scope public.environment_scope NOT NULL DEFAULT 'operational',
  requisition_id TEXT NOT NULL,
  stage_order INTEGER NOT NULL CHECK (stage_order > 0),
  required_role public.procurement_role NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected')),
  approver_identity TEXT,
  decided_at TIMESTAMPTZ,
  comment TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_requisition_approval_parent
    FOREIGN KEY (requisition_id, org_id)
    REFERENCES public.requisitions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_requisition_approval_stage
    UNIQUE (org_id, environment_scope, requisition_id, stage_order),
  CONSTRAINT ck_requisition_approval_decision
    CHECK (
      (status = 'pending' AND approver_identity IS NULL AND decided_at IS NULL)
      OR (status IN ('approved','rejected') AND approver_identity IS NOT NULL AND decided_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_requisition_approval_pending
  ON public.requisition_approval_stages (org_id, environment_scope, requisition_id, stage_order)
  WHERE status = 'pending';

ALTER TABLE public.requisition_approval_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.requisition_approval_stages FORCE ROW LEVEL SECURITY;

CREATE POLICY p_requisition_approval_select ON public.requisition_approval_stages
  FOR SELECT USING (
    org_id IN (SELECT public.current_user_org_ids())
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  );

CREATE POLICY p_requisition_approval_insert ON public.requisition_approval_stages
  FOR INSERT WITH CHECK (
    public.user_has_org_role(org_id, ARRAY['category_buyer','procurement_head']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  );

CREATE POLICY p_requisition_approval_update ON public.requisition_approval_stages
  FOR UPDATE USING (
    public.user_has_org_role(org_id, ARRAY['procurement_head','finance_controller']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  ) WITH CHECK (
    public.user_has_org_role(org_id, ARRAY['procurement_head','finance_controller']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  );

CREATE POLICY p_requisitions_finance_approval_update ON public.requisitions
  FOR UPDATE USING (
    public.user_has_org_role(org_id, ARRAY['finance_controller']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  ) WITH CHECK (
    public.user_has_org_role(org_id, ARRAY['finance_controller']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  );

GRANT SELECT, INSERT, UPDATE ON public.requisition_approval_stages TO procureiq_app;
GRANT UPDATE (requester_identity) ON public.requisitions TO procureiq_app;

COMMIT;
