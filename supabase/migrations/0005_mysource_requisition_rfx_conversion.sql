-- ============================================================================
-- Migration: 0005_mysource_requisition_rfx_conversion.sql
-- Durable, retry-safe approved requisition to RFx conversion state
-- ============================================================================
BEGIN;

ALTER TABLE public.requisitions
  ADD COLUMN IF NOT EXISTS rfx_conversion_status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (rfx_conversion_status IN ('not_started','converting','completed','failed')),
  ADD COLUMN IF NOT EXISTS rfx_event_id TEXT,
  ADD COLUMN IF NOT EXISTS rfx_converted_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS uq_requisitions_rfx_event
  ON public.requisitions (org_id, environment_scope, rfx_event_id)
  WHERE rfx_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_requisitions_rfx_conversion
  ON public.requisitions (org_id, environment_scope, rfx_conversion_status, updated_at DESC);

COMMIT;
