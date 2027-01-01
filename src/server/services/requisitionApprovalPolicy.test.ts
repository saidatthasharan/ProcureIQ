import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../middleware/errorHandler.ts';
import { assertRequisitionApprovalActor, nextRequisitionApprovalStage } from './requisitionService.ts';

const stages = [
  { stageOrder: 2, requiredRole: 'finance_controller', status: 'pending' },
  { stageOrder: 1, requiredRole: 'procurement_head', status: 'pending' },
];

test('requisition approvals enforce procurement-head stage before finance-controller stage', () => {
  const next = nextRequisitionApprovalStage(stages);
  assert.equal(next?.requiredRole, 'procurement_head');
  assert.equal(nextRequisitionApprovalStage([{ ...stages[1]!, status: 'approved' }, stages[0]!])?.requiredRole, 'finance_controller');
});

test('requisition approval rejects role mismatch', () => {
  const next = nextRequisitionApprovalStage(stages)!;
  assert.throws(() => assertRequisitionApprovalActor(next, 'finance_controller', 'fin-1', 'requester-1'), (error: unknown) => error instanceof ApiError && error.code === 'REQUISITION_APPROVER_ROLE_MISMATCH');
});

test('requisition approval blocks requester self-approval', () => {
  const next = nextRequisitionApprovalStage(stages)!;
  assert.throws(() => assertRequisitionApprovalActor(next, 'procurement_head', 'requester-1', 'requester-1'), (error: unknown) => error instanceof ApiError && error.code === 'REQUISITION_SELF_APPROVAL_BLOCKED');
});

test('requisition approval blocks legacy requests without requester identity', () => {
  const next = nextRequisitionApprovalStage(stages)!;
  assert.throws(() => assertRequisitionApprovalActor(next, 'procurement_head', 'approver-1', null), (error: unknown) => error instanceof ApiError && error.code === 'REQUISITION_REQUESTER_IDENTITY_MISSING');
});
