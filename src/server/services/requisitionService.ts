import { randomUUID } from 'node:crypto';
import { ApiError } from '../middleware/errorHandler.ts';
import { executeTenantScopedTransaction, IPostgresPool } from '../database/postgresClient.ts';
import { RequestIsolationContext } from '../../types/sandbox.ts';

export interface RequisitionLineInput {
  itemCode?: string;
  description: string;
  category?: string;
  quantity: number;
  uom: string;
  estimatedUnitPrice?: number;
  currency?: string;
  needByDate?: string;
}

export interface CreateRequisitionInput {
  title: string;
  description?: string;
  businessUnit: string;
  costCentre: string;
  currency?: string;
  requestedBy: string;
  needByDate: string;
  justification: string;
  lines: RequisitionLineInput[];
}

export interface RequisitionRecord {
  id: string;
  code: string;
  title: string;
  description: string;
  businessUnit: string;
  costCentre: string;
  currency: string;
  requestedBy: string;
  needByDate: string;
  justification: string;
  status: string;
  estimatedTotal: number;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  rfxConversionStatus: 'not_started' | 'converting' | 'completed' | 'failed';
  rfxEventId: string | null;
  rfxConvertedAt: string | null;
  lines: Array<RequisitionLineInput & { id: string; lineNumber: number }>;
  approvals: Array<{ id: string; stageOrder: number; requiredRole: string; status: string; approverIdentity: string | null; decidedAt: string | null; comment: string | null }>;
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateCreateRequisitionInput(input: unknown): CreateRequisitionInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, 'REQUISITION_INVALID', 'A requisition object is required.');
  }
  const body = input as Record<string, unknown>;
  const requiredText = ['title', 'businessUnit', 'costCentre', 'requestedBy', 'needByDate', 'justification'];
  for (const key of requiredText) {
    if (typeof body[key] !== 'string' || !(body[key] as string).trim()) {
      throw new ApiError(400, 'REQUISITION_INVALID', `A non-empty ${key} is required.`);
    }
  }
  const currency = typeof body.currency === 'string' ? body.currency.toUpperCase() : 'INR';
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApiError(400, 'REQUISITION_INVALID', 'Currency must be a three-letter ISO code.');
  if (!validDate(body.needByDate as string)) throw new ApiError(400, 'REQUISITION_INVALID', 'needByDate must be a valid YYYY-MM-DD date.');
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 200) {
    throw new ApiError(400, 'REQUISITION_INVALID', 'A requisition must contain between 1 and 200 lines.');
  }
  const lines = body.lines.map((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new ApiError(400, 'REQUISITION_INVALID', `Line ${index + 1} must be an object.`);
    }
    const line = value as Record<string, unknown>;
    const quantity = line.quantity;
    const estimatedUnitPrice = line.estimatedUnitPrice === undefined ? 0 : line.estimatedUnitPrice;
    if (typeof line.description !== 'string' || !line.description.trim() ||
        typeof line.uom !== 'string' || !line.uom.trim() ||
        typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0 ||
        typeof estimatedUnitPrice !== 'number' || !Number.isFinite(estimatedUnitPrice) || estimatedUnitPrice < 0) {
      throw new ApiError(400, 'REQUISITION_INVALID', `Line ${index + 1} has invalid description, UOM, quantity or estimated price.`);
    }
    const lineCurrency = typeof line.currency === 'string' ? line.currency.toUpperCase() : currency;
    if (!/^[A-Z]{3}$/.test(lineCurrency)) throw new ApiError(400, 'REQUISITION_INVALID', `Line ${index + 1} currency is invalid.`);
    if (lineCurrency !== currency) throw new ApiError(400, 'REQUISITION_CURRENCY_MISMATCH', 'All requisition lines must use the header currency until an approved FX normalisation policy is configured.');
    if (line.needByDate !== undefined && (typeof line.needByDate !== 'string' || !validDate(line.needByDate))) {
      throw new ApiError(400, 'REQUISITION_INVALID', `Line ${index + 1} needByDate is invalid.`);
    }
    return {
      itemCode: typeof line.itemCode === 'string' ? line.itemCode.trim() : '',
      description: line.description.trim(),
      category: typeof line.category === 'string' ? line.category.trim() : '',
      quantity,
      uom: line.uom.trim(),
      estimatedUnitPrice,
      currency: lineCurrency,
      ...(typeof line.needByDate === 'string' ? { needByDate: line.needByDate } : {}),
    };
  });
  return {
    title: (body.title as string).trim(),
    description: typeof body.description === 'string' ? body.description.trim() : '',
    businessUnit: (body.businessUnit as string).trim(),
    costCentre: (body.costCentre as string).trim(),
    currency,
    requestedBy: (body.requestedBy as string).trim(),
    needByDate: body.needByDate as string,
    justification: (body.justification as string).trim(),
    lines,
  };
}

export function buildRequisitionRfxConversionInput(
  requisition: RequisitionRecord,
  rfxCode: string
): {
  code: string;
  title: string;
  commercialTerms: { rfqTitle: string; scopeSummary: string };
  lineItems: Array<{
    id: string; code: string; description: string; category: string; technicalSpec: string;
    quantity: number; standardUom: string; baselineUnitPriceInr: number;
  }>;
} {
  if (requisition.currency !== 'INR') {
    throw new ApiError(422, 'REQUISITION_RFX_CURRENCY_UNSUPPORTED', 'RFx conversion currently requires INR because the existing RFx engine stores INR baselines. No currency conversion has been applied.');
  }
  const provenance = `[MySource requisition:${requisition.id}]`;
  return {
    code: rfxCode,
    title: requisition.title,
    commercialTerms: {
      rfqTitle: requisition.title,
      scopeSummary: `${provenance} Source requisition ${requisition.code}. Justification: ${requisition.justification}`,
    },
    lineItems: requisition.lines.map((line, index) => ({
      id: `MS-${requisition.id.replace(/[^A-Za-z0-9]/g, '').slice(-18)}-${String(index + 1).padStart(3, '0')}`,
      code: line.itemCode || `${requisition.code}-L${String(index + 1).padStart(3, '0')}`,
      description: line.description,
      category: line.category || 'General Procurement',
      technicalSpec: line.description,
      quantity: line.quantity,
      standardUom: line.uom,
      baselineUnitPriceInr: line.estimatedUnitPrice ?? 0,
    })),
  };
}

export interface RequisitionApprovalStageState { stageOrder: number; requiredRole: string; status: string; }

export function nextRequisitionApprovalStage(stages: RequisitionApprovalStageState[]): RequisitionApprovalStageState | undefined {
  return [...stages].filter((stage) => stage.status === 'pending').sort((a, b) => a.stageOrder - b.stageOrder)[0];
}

export function assertRequisitionApprovalActor(
  stage: RequisitionApprovalStageState,
  actorRole: string,
  actorIdentity: string,
  requesterIdentity: string | null
): void {
  if (!requesterIdentity) throw new ApiError(409, 'REQUISITION_REQUESTER_IDENTITY_MISSING', 'This requisition has no verified requester identity and cannot enter approval.');
  if (requesterIdentity === actorIdentity) throw new ApiError(403, 'REQUISITION_SELF_APPROVAL_BLOCKED', 'The requisition requester cannot approve their own requisition.');
  if (stage.requiredRole !== actorRole) throw new ApiError(403, 'REQUISITION_APPROVER_ROLE_MISMATCH', `The next approval stage requires the ${stage.requiredRole} role.`);
}

export class RequisitionService {
  constructor(private readonly pool: IPostgresPool, private readonly appRole = 'procureiq_app') {}

  async create(ctx: RequestIsolationContext, input: CreateRequisitionInput): Promise<RequisitionRecord> {
    if (ctx.actorRole !== 'category_buyer' && ctx.actorRole !== 'procurement_head') {
      throw new ApiError(403, 'REQUISITION_CREATE_FORBIDDEN', 'Only a category buyer or procurement head can create requisitions.');
    }
    const id = `REQ-${randomUUID()}`;
    const now = new Date().toISOString();
    const code = `REQ-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
    return executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, async (client) => {
      await client.query(
        `INSERT INTO public.requisitions
          (id, org_id, environment_scope, requisition_code, title, description, business_unit, cost_centre, currency, requested_by, requester_identity, need_by_date, justification, estimated_total, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)`,
        [id, ctx.orgId, ctx.environmentScope, code, input.title, input.description, input.businessUnit,
          input.costCentre, input.currency, input.requestedBy, ctx.actorIdentity, input.needByDate, input.justification, 0, now]
      );
      for (let index = 0; index < input.lines.length; index += 1) {
        const line = input.lines[index]!;
        await client.query(
          `INSERT INTO public.requisition_lines
            (id, org_id, requisition_id, line_number, item_code, description, category, quantity, uom, estimated_unit_price, currency, need_by_date)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [`RQL-${randomUUID()}`, ctx.orgId, id, index + 1, line.itemCode ?? '', line.description,
            line.category ?? '', line.quantity, line.uom, line.estimatedUnitPrice ?? 0,
            line.currency ?? input.currency, line.needByDate ?? input.needByDate]
        );
      }
      await client.query(
        `UPDATE public.requisitions SET estimated_total = (
           SELECT COALESCE(SUM(quantity * estimated_unit_price), 0)
           FROM public.requisition_lines WHERE requisition_id = $1 AND org_id = $2
         ) WHERE id = $1 AND org_id = $2`,
        [id, ctx.orgId]
      );
      await client.query(
        `INSERT INTO public.audit_events
          (id, org_id, environment_scope, actor_identity, role_context, category, action_title, target_entity, previous_value, new_value, reason_or_comment, is_compensating_event, created_at)
         VALUES ($1,$2,$3,$4,$5,'INTEGRATION_EVENT','Requisition created','requisition:' || $6,'','draft',$7,FALSE,$8)`,
        [`AUD-${randomUUID()}`, ctx.orgId, ctx.environmentScope, ctx.actorIdentity, ctx.actorRole, id, input.justification, now]
      );
      return this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id);
    });
  }

  async list(ctx: RequestIsolationContext, limit = 50, offset = 0): Promise<{ requisitions: RequisitionRecord[]; total: number }> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const safeOffset = Math.max(Math.trunc(offset), 0);
    return executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, async (client) => {
      const count = await client.query<{ total: number }>(
        'SELECT COUNT(*)::int AS total FROM public.requisitions WHERE org_id=$1 AND environment_scope=$2',
        [ctx.orgId, ctx.environmentScope]
      );
      const rows = await client.query<{ id: string }>(
        'SELECT id FROM public.requisitions WHERE org_id=$1 AND environment_scope=$2 ORDER BY created_at DESC LIMIT $3 OFFSET $4',
        [ctx.orgId, ctx.environmentScope, safeLimit, safeOffset]
      );
      const requisitions: RequisitionRecord[] = [];
      for (const row of rows.rows) requisitions.push(await this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, row.id));
      return { requisitions, total: Number(count.rows[0]?.total ?? 0) };
    });
  }

  async get(ctx: RequestIsolationContext, id: string): Promise<RequisitionRecord> {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new ApiError(400, 'REQUISITION_ID_INVALID', 'Requisition ID is invalid.');
    return executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, (client) => this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id));
  }

  async submit(ctx: RequestIsolationContext, id: string): Promise<RequisitionRecord> {
    if (ctx.actorRole !== 'category_buyer' && ctx.actorRole !== 'procurement_head') {
      throw new ApiError(403, 'REQUISITION_SUBMIT_FORBIDDEN', 'Only a category buyer or procurement head can submit requisitions.');
    }
    return executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, async (client) => {
      const current = await client.query<{ status: string; title: string }>(
        'SELECT status, title FROM public.requisitions WHERE id=$1 AND org_id=$2 AND environment_scope=$3 FOR UPDATE',
        [id, ctx.orgId, ctx.environmentScope]
      );
      const row = current.rows[0];
      if (!row) throw new ApiError(404, 'REQUISITION_NOT_FOUND', 'Requisition was not found in this organisation and environment.');
      if (row.status !== 'draft') throw new ApiError(409, 'REQUISITION_STATE_CONFLICT', 'Only a draft requisition can be submitted.');
      await client.query(
        "UPDATE public.requisitions SET status='in_review', submitted_at=NOW(), updated_at=NOW() WHERE id=$1 AND org_id=$2 AND environment_scope=$3",
        [id, ctx.orgId, ctx.environmentScope]
      );
      const policy = [
        { stageOrder: 1, requiredRole: 'procurement_head' },
        { stageOrder: 2, requiredRole: 'finance_controller' },
      ];
      for (const stage of policy) {
        await client.query(
          `INSERT INTO public.requisition_approval_stages
            (id, org_id, environment_scope, requisition_id, stage_order, required_role, status)
           VALUES ($1,$2,$3,$4,$5,$6,'pending')`,
          [`RQA-${randomUUID()}`, ctx.orgId, ctx.environmentScope, id, stage.stageOrder, stage.requiredRole]
        );
      }
      await client.query(
        `INSERT INTO public.audit_events
          (id, org_id, environment_scope, actor_identity, role_context, category, action_title, target_entity, previous_value, new_value, reason_or_comment, is_compensating_event, created_at)
         VALUES ($1,$2,$3,$4,$5,'INTEGRATION_EVENT','Requisition submitted for approval','requisition:' || $6,'draft','in_review','Sequential approval workflow initiated.',FALSE,NOW())`,
        [`AUD-${randomUUID()}`, ctx.orgId, ctx.environmentScope, ctx.actorIdentity, ctx.actorRole, id]
      );
      return this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id);
    });
  }


  async reserveRfxConversion(ctx: RequestIsolationContext, id: string): Promise<{ requisition: RequisitionRecord; rfxCode: string; alreadyCompleted: boolean }> {
    if (ctx.actorRole !== 'category_buyer' && ctx.actorRole !== 'procurement_head') {
      throw new ApiError(403, 'REQUISITION_RFX_CONVERSION_FORBIDDEN', 'Only a category buyer or procurement head can convert an approved requisition to RFx.');
    }
    return executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, async (client) => {
      const locked = await client.query<{ status: string; rfx_conversion_status: string; rfx_event_id: string | null }>(
        'SELECT status,rfx_conversion_status,rfx_event_id FROM public.requisitions WHERE id=$1 AND org_id=$2 AND environment_scope=$3 FOR UPDATE',
        [id, ctx.orgId, ctx.environmentScope]
      );
      const row = locked.rows[0];
      if (!row) throw new ApiError(404, 'REQUISITION_NOT_FOUND', 'Requisition was not found in this organisation and environment.');
      if (row.status !== 'approved' && row.status !== 'converted_to_rfx') {
        throw new ApiError(409, 'REQUISITION_NOT_APPROVED', 'Only a fully approved requisition can be converted to an RFx event.');
      }
      const rfxCode = row.rfx_event_id ? row.rfx_event_id.replace(/^RFX-/, '') : `MS-REQ-${id.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`;
      if (row.rfx_conversion_status === 'completed' || row.status === 'converted_to_rfx') {
        return { requisition: await this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id), rfxCode, alreadyCompleted: true };
      }
      if (row.rfx_conversion_status === 'converting') {
        return { requisition: await this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id), rfxCode, alreadyCompleted: false };
      }
      const rfxEventId = `RFX-${rfxCode}`;
      await client.query(
        "UPDATE public.requisitions SET rfx_conversion_status='converting',rfx_event_id=$1,updated_at=NOW() WHERE id=$2 AND org_id=$3 AND environment_scope=$4",
        [rfxEventId, id, ctx.orgId, ctx.environmentScope]
      );
      await client.query(
        `INSERT INTO public.audit_events
          (id,org_id,environment_scope,actor_identity,role_context,category,action_title,target_entity,previous_value,new_value,reason_or_comment,is_compensating_event,created_at)
         VALUES ($1,$2,$3,$4,$5,'INTEGRATION_EVENT','Requisition RFx conversion reserved','requisition:' || $6,'approved','converting','Deterministic RFx identity reserved; retry-safe conversion started.',FALSE,NOW())`,
        [`AUD-${randomUUID()}`, ctx.orgId, ctx.environmentScope, ctx.actorIdentity, ctx.actorRole, id]
      );
      return { requisition: await this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id), rfxCode, alreadyCompleted: false };
    });
  }

  async completeRfxConversion(ctx: RequestIsolationContext, id: string, rfxEventId: string): Promise<RequisitionRecord> {
    return executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, async (client) => {
      const current = await client.query<{ status: string; rfx_event_id: string | null; rfx_conversion_status: string }>(
        'SELECT status,rfx_event_id,rfx_conversion_status FROM public.requisitions WHERE id=$1 AND org_id=$2 AND environment_scope=$3 FOR UPDATE',
        [id, ctx.orgId, ctx.environmentScope]
      );
      const row = current.rows[0];
      if (!row) throw new ApiError(404, 'REQUISITION_NOT_FOUND', 'Requisition was not found in this organisation and environment.');
      if (row.rfx_event_id !== rfxEventId || !['converting','completed'].includes(row.rfx_conversion_status)) {
        throw new ApiError(409, 'REQUISITION_RFX_CONVERSION_STATE_CONFLICT', 'The RFx identity does not match the reserved conversion.');
      }
      if (row.rfx_conversion_status === 'completed') {
        return this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id);
      }
      await client.query(
        "UPDATE public.requisitions SET status='converted_to_rfx',rfx_conversion_status='completed',rfx_converted_at=COALESCE(rfx_converted_at,NOW()),updated_at=NOW() WHERE id=$1 AND org_id=$2 AND environment_scope=$3",
        [id, ctx.orgId, ctx.environmentScope]
      );
      await client.query(
        `INSERT INTO public.audit_events
          (id,org_id,environment_scope,actor_identity,role_context,category,action_title,target_entity,previous_value,new_value,reason_or_comment,is_compensating_event,created_at)
         VALUES ($1,$2,$3,$4,$5,'INTEGRATION_EVENT','Requisition converted to RFx','requisition:' || $6,'approved','converted_to_rfx',$7,FALSE,NOW())`,
        [`AUD-${randomUUID()}`, ctx.orgId, ctx.environmentScope, ctx.actorIdentity, ctx.actorRole, id, `Linked to ${rfxEventId}.`]
      );
      return this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id);
    });
  }

  async failRfxConversion(ctx: RequestIsolationContext, id: string): Promise<void> {
    await executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, async (client) => {
      await client.query(
        "UPDATE public.requisitions SET rfx_conversion_status='failed',updated_at=NOW() WHERE id=$1 AND org_id=$2 AND environment_scope=$3 AND rfx_conversion_status='converting'",
        [id, ctx.orgId, ctx.environmentScope]
      );
    });
  }

  async decideApproval(ctx: RequestIsolationContext, id: string, decision: 'approve' | 'reject', comment = ''): Promise<RequisitionRecord> {
    if (ctx.actorRole !== 'procurement_head' && ctx.actorRole !== 'finance_controller') {
      throw new ApiError(403, 'REQUISITION_APPROVAL_ROLE_FORBIDDEN', 'Only the assigned procurement or finance approver can decide this stage.');
    }
    if (comment.length > 2000) throw new ApiError(400, 'REQUISITION_APPROVAL_COMMENT_INVALID', 'Approval comments must be 2,000 characters or fewer.');
    return executeTenantScopedTransaction(this.pool, ctx, { appRole: this.appRole }, async (client) => {
      const current = await client.query<{ status: string; requester_identity: string | null }>(
        'SELECT status,requester_identity FROM public.requisitions WHERE id=$1 AND org_id=$2 AND environment_scope=$3 FOR UPDATE',
        [id, ctx.orgId, ctx.environmentScope]
      );
      const requisition = current.rows[0];
      if (!requisition) throw new ApiError(404, 'REQUISITION_NOT_FOUND', 'Requisition was not found in this organisation and environment.');
      if (requisition.status !== 'in_review') throw new ApiError(409, 'REQUISITION_NOT_IN_REVIEW', 'Only requisitions in review can receive approval decisions.');
      if (!requisition.requester_identity) throw new ApiError(409, 'REQUISITION_REQUESTER_IDENTITY_MISSING', 'This legacy requisition has no verified requester identity and cannot enter approval.');
      if (requisition.requester_identity === ctx.actorIdentity) throw new ApiError(403, 'REQUISITION_SELF_APPROVAL_BLOCKED', 'The requisition requester cannot approve their own requisition.');
      const pending = await client.query<{ id: string; stage_order: number; required_role: string; status: string }>(
        "SELECT id,stage_order,required_role,status FROM public.requisition_approval_stages WHERE requisition_id=$1 AND org_id=$2 AND environment_scope=$3 AND status='pending' ORDER BY stage_order LIMIT 1 FOR UPDATE",
        [id, ctx.orgId, ctx.environmentScope]
      );
      const stage = pending.rows[0];
      if (!stage) throw new ApiError(409, 'REQUISITION_APPROVAL_COMPLETE', 'No pending approval stage remains.');
      assertRequisitionApprovalActor(
        { stageOrder: Number(stage.stage_order), requiredRole: stage.required_role, status: stage.status },
        ctx.actorRole, ctx.actorIdentity, requisition.requester_identity
      );
      const stageStatus = decision === 'approve' ? 'approved' : 'rejected';
      await client.query(
        'UPDATE public.requisition_approval_stages SET status=$1,approver_identity=$2,decided_at=NOW(),comment=$3 WHERE id=$4 AND org_id=$5 AND environment_scope=$6',
        [stageStatus, ctx.actorIdentity, comment.trim(), stage.id, ctx.orgId, ctx.environmentScope]
      );
      let nextStatus = decision === 'reject' ? 'rejected' : 'in_review';
      if (decision === 'approve') {
        const remaining = await client.query<{ count: number }>(
          "SELECT COUNT(*)::int AS count FROM public.requisition_approval_stages WHERE requisition_id=$1 AND org_id=$2 AND environment_scope=$3 AND status='pending'",
          [id, ctx.orgId, ctx.environmentScope]
        );
        if (Number(remaining.rows[0]?.count ?? 0) === 0) nextStatus = 'approved';
      }
      await client.query('UPDATE public.requisitions SET status=$1,updated_at=NOW() WHERE id=$2 AND org_id=$3 AND environment_scope=$4', [nextStatus, id, ctx.orgId, ctx.environmentScope]);
      await client.query(
        `INSERT INTO public.audit_events
          (id,org_id,environment_scope,actor_identity,role_context,category,action_title,target_entity,previous_value,new_value,reason_or_comment,is_compensating_event,created_at)
         VALUES ($1,$2,$3,$4,$5,'INTEGRATION_EVENT',$6,'requisition:' || $7,$8,$9,$10,FALSE,NOW())`,
        [`AUD-${randomUUID()}`, ctx.orgId, ctx.environmentScope, ctx.actorIdentity, ctx.actorRole,
          decision === 'approve' ? 'Requisition approval recorded' : 'Requisition rejected', id, 'in_review', nextStatus, comment.trim()]
      );
      return this.getWithinTransaction(client, ctx.orgId, ctx.environmentScope, id);
    });
  }

  private async getWithinTransaction(client: { query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }, orgId: string, environmentScope: RequestIsolationContext['environmentScope'], id: string): Promise<RequisitionRecord> {
    const result = await client.query<{
      id: string; requisition_code: string; title: string; description: string; business_unit: string; cost_centre: string;
      currency: string; requested_by: string; need_by_date: string; justification: string; status: string; estimated_total: string | number;
      submitted_at: string | null; created_at: string; updated_at: string;
      rfx_conversion_status: 'not_started' | 'converting' | 'completed' | 'failed'; rfx_event_id: string | null; rfx_converted_at: string | null;
    }>(
      'SELECT id,requisition_code,title,description,business_unit,cost_centre,currency,requested_by,need_by_date::text AS need_by_date,justification,status,estimated_total,submitted_at,created_at,updated_at,rfx_conversion_status,rfx_event_id,rfx_converted_at FROM public.requisitions WHERE id=$1 AND org_id=$2 AND environment_scope=$3 LIMIT 1',
      [id, orgId, environmentScope]
    );
    const row = result.rows[0];
    if (!row) throw new ApiError(404, 'REQUISITION_NOT_FOUND', 'Requisition was not found in this organisation.');
    const lineResult = await client.query<{
      id: string; item_code: string; description: string; category: string; quantity: string | number;
      uom: string; estimated_unit_price: string | number; currency: string; need_by_date: string | null; line_number: number;
    }>(
      'SELECT id,item_code,description,category,quantity,uom,estimated_unit_price,currency,need_by_date::text AS need_by_date,line_number FROM public.requisition_lines WHERE requisition_id=$1 AND org_id=$2 ORDER BY line_number',
      [id, orgId]
    );
    return {
      id: row.id, code: row.requisition_code, title: row.title, description: row.description,
      businessUnit: row.business_unit, costCentre: row.cost_centre, currency: row.currency.trim(),
      requestedBy: row.requested_by, needByDate: String(row.need_by_date).slice(0, 10),
      justification: row.justification, status: row.status, estimatedTotal: Number(row.estimated_total),
      submittedAt: row.submitted_at ? String(row.submitted_at) : null,
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
      rfxConversionStatus: row.rfx_conversion_status ?? 'not_started', rfxEventId: row.rfx_event_id ?? null,
      rfxConvertedAt: row.rfx_converted_at ? String(row.rfx_converted_at) : null,
      approvals: (await client.query<{ id: string; stage_order: number; required_role: string; status: string; approver_identity: string | null; decided_at: string | null; comment: string | null }>(
        'SELECT id,stage_order,required_role,status,approver_identity,decided_at,comment FROM public.requisition_approval_stages WHERE requisition_id=$1 AND org_id=$2 AND environment_scope=$3 ORDER BY stage_order',
        [id, orgId, environmentScope]
      )).rows.map((stage) => ({ id: stage.id, stageOrder: Number(stage.stage_order), requiredRole: stage.required_role, status: stage.status, approverIdentity: stage.approver_identity, decidedAt: stage.decided_at, comment: stage.comment })),
      lines: lineResult.rows.map((line) => ({
        id: line.id, lineNumber: Number(line.line_number), itemCode: line.item_code,
        description: line.description, category: line.category, quantity: Number(line.quantity),
        uom: line.uom, estimatedUnitPrice: Number(line.estimated_unit_price),
        currency: line.currency.trim(), ...(line.need_by_date ? { needByDate: String(line.need_by_date).slice(0,10) } : {}),
      })),
    };
  }
}
