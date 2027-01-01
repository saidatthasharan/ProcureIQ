import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../middleware/errorHandler.ts';
import { buildRequisitionRfxConversionInput } from './requisitionService.ts';

const requisition = {
  id: 'REQ-1234-ABCD', code: 'REQ-20270101-ABC123', title: 'Plant packaging replenishment',
  description: '', businessUnit: 'Operations', costCentre: 'HYD-OPS-01', currency: 'INR',
  requestedBy: 'Buyer One', needByDate: '2027-02-15', justification: 'Approved production demand.',
  status: 'approved', estimatedTotal: 9250, submittedAt: '2027-01-01T09:00:00.000Z',
  createdAt: '2027-01-01T08:00:00.000Z', updatedAt: '2027-01-01T10:00:00.000Z',
  rfxConversionStatus: 'not_started' as const, rfxEventId: null, rfxConvertedAt: null,
  approvals: [], lines: [
    { id: 'RQL-1', lineNumber: 1, itemCode: 'PKG-001', description: '5-ply cartons', category: 'Packaging', quantity: 100, uom: 'Box', estimatedUnitPrice: 72.5, currency: 'INR' },
    { id: 'RQL-2', lineNumber: 2, itemCode: '', description: 'Protective inserts', category: '', quantity: 50, uom: 'Piece', estimatedUnitPrice: 40, currency: 'INR' },
  ],
};

test('requisition to RFx mapping preserves line quantities, units, rates and source provenance', () => {
  const mapped = buildRequisitionRfxConversionInput(requisition, 'MS-REQ-1234ABCD');
  assert.equal(mapped.code, 'MS-REQ-1234ABCD');
  assert.equal(mapped.lineItems.length, 2);
  assert.equal(mapped.lineItems[0]?.code, 'PKG-001');
  assert.equal(mapped.lineItems[0]?.quantity, 100);
  assert.equal(mapped.lineItems[0]?.standardUom, 'Box');
  assert.equal(mapped.lineItems[0]?.baselineUnitPriceInr, 72.5);
  assert.equal(mapped.lineItems[1]?.code, 'REQ-20270101-ABC123-L002');
  assert.equal(mapped.lineItems[1]?.category, 'General Procurement');
  assert.ok(mapped.commercialTerms.scopeSummary.includes('[MySource requisition:REQ-1234-ABCD]'));
  assert.ok(mapped.commercialTerms.scopeSummary.includes('Approved production demand.'));
});

test('requisition to RFx mapping blocks unsupported currency without applying an implicit FX rate', () => {
  assert.throws(
    () => buildRequisitionRfxConversionInput({ ...requisition, currency: 'USD' }, 'MS-REQ-1234ABCD'),
    (error: unknown) => error instanceof ApiError && error.code === 'REQUISITION_RFX_CURRENCY_UNSUPPORTED'
  );
});

test('requisition to RFx mapping produces stable line identities on retries', () => {
  const first = buildRequisitionRfxConversionInput(requisition, 'MS-REQ-1234ABCD');
  const retry = buildRequisitionRfxConversionInput(requisition, 'MS-REQ-1234ABCD');
  assert.deepEqual(first.lineItems.map(line => line.id), retry.lineItems.map(line => line.id));
});
