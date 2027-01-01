-- ============================================================================
-- Migration: 0003_mysource_requisition_intake.sql
-- MySource standalone procurement — requisition intake and lifecycle foundation
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.requisitions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  environment_scope public.environment_scope NOT NULL DEFAULT 'operational',
  requisition_code TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  business_unit TEXT NOT NULL,
  cost_centre TEXT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  requested_by TEXT NOT NULL,
  need_by_date DATE NOT NULL,
  justification TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','in_review','approved','rejected','withdrawn','converted_to_rfx','converted_to_po')),
  estimated_total NUMERIC(18,4) NOT NULL DEFAULT 0 CHECK (estimated_total >= 0),
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_requisitions_org_code UNIQUE (org_id, environment_scope, requisition_code),
  CONSTRAINT uq_requisitions_id_org UNIQUE (id, org_id)
);

CREATE TABLE IF NOT EXISTS public.requisition_lines (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
  requisition_id TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  item_code TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  quantity NUMERIC(18,4) NOT NULL CHECK (quantity > 0),
  uom TEXT NOT NULL,
  estimated_unit_price NUMERIC(18,4) NOT NULL DEFAULT 0 CHECK (estimated_unit_price >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  need_by_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_requisition_lines_parent FOREIGN KEY (requisition_id, org_id)
    REFERENCES public.requisitions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT uq_requisition_line_number UNIQUE (org_id, requisition_id, line_number)
);

CREATE INDEX IF NOT EXISTS idx_requisitions_org_scope_status_created
  ON public.requisitions (org_id, environment_scope, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requisition_lines_parent
  ON public.requisition_lines (org_id, requisition_id, line_number);

ALTER TABLE public.requisitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.requisitions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.requisition_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.requisition_lines FORCE ROW LEVEL SECURITY;

CREATE POLICY p_requisitions_select ON public.requisitions
  FOR SELECT USING (
    org_id IN (SELECT public.current_user_org_ids())
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  );
CREATE POLICY p_requisitions_insert ON public.requisitions
  FOR INSERT WITH CHECK (
    public.user_has_org_role(org_id, ARRAY['category_buyer','procurement_head']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  );
CREATE POLICY p_requisitions_update ON public.requisitions
  FOR UPDATE USING (
    public.user_has_org_role(org_id, ARRAY['category_buyer','procurement_head']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  ) WITH CHECK (
    public.user_has_org_role(org_id, ARRAY['category_buyer','procurement_head']::public.procurement_role[])
    AND environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
  );
CREATE POLICY p_requisition_lines_select ON public.requisition_lines
  FOR SELECT USING (
    org_id IN (SELECT public.current_user_org_ids())
    AND EXISTS (
      SELECT 1 FROM public.requisitions r
      WHERE r.id = requisition_id AND r.org_id = requisition_lines.org_id
        AND r.environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
    )
  );
CREATE POLICY p_requisition_lines_mutate ON public.requisition_lines
  FOR ALL USING (
    public.user_has_org_role(org_id, ARRAY['category_buyer','procurement_head']::public.procurement_role[])
    AND EXISTS (
      SELECT 1 FROM public.requisitions r
      WHERE r.id = requisition_id AND r.org_id = requisition_lines.org_id
        AND r.environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
    )
  ) WITH CHECK (
    public.user_has_org_role(org_id, ARRAY['category_buyer','procurement_head']::public.procurement_role[])
    AND EXISTS (
      SELECT 1 FROM public.requisitions r
      WHERE r.id = requisition_id AND r.org_id = requisition_lines.org_id
        AND r.environment_scope::text = NULLIF(current_setting('procureiq.environment_scope', true), '')
    )
  );

GRANT SELECT, INSERT, UPDATE ON public.requisitions TO procureiq_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.requisition_lines TO procureiq_app;

COMMIT;
