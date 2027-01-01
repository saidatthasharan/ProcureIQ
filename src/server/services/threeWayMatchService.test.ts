import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../middleware/errorHandler.ts';
import { runThreeWayMatch, MatchPurchaseOrder, MatchPurchaseReceipt, MatchPurchaseInvoice } from './threeWayMatchService.ts';

const purchaseOrder: MatchPurchaseOrder = {
  id: 'PUR-0001', supplierId: 'SUP-0001', currency: 'INR', docStatus: 'submitted',
  lines: [{ lineId: 'PO-ROW-1', itemCode: 'ITEM-001', qty: 10, rate: 100, amount: 1000 }],
};
const receipt: MatchPurchaseReceipt = {
  id: 'PR-0001', supplierId: 'SUP-0001', purchaseOrderId: 'PUR-0001', currency: 'INR', docStatus: 'submitted',
  lines: [{ itemCode: 'ITEM-001', quantity: 10, rejectedQuantity: 0, purchaseOrderId: 'PUR-0001', purchaseOrderLineId: 'PO-ROW-1' }],
};
const invoice: MatchPurchaseInvoice = {
  id: 'PINV-0001', supplierId: 'SUP-0001', currency: 'INR', docStatus: 'submitted',
  lines: [{ itemCode: 'ITEM-001', quantity: 10, rate: 100, amount: 1000, purchaseOrderId: 'PUR-0001', purchaseReceiptId: 'PR-0001', purchaseOrderLineId: 'PO-ROW-1' }],
};

describe('MySource deterministic three-way matching', () => {
  it('matches a submitted PO, accepted goods receipt and supplier invoice by line lineage', () => {
    const result = runThreeWayMatch({ purchaseOrder, receipts: [receipt], invoice });
    assert.equal(result.status, 'matched');
    assert.equal(result.matchedLines, 1);
    assert.equal(result.lines[0]?.acceptedReceivedQuantity, 10);
    assert.equal(result.invoiceTotal, 1000);
    assert.equal(result.amountVariance, 0);
    assert.equal(result.policy.algorithm, 'MYSOURCE-3WM-V1');
  });

  it('flags invoiced quantity above accepted receipt quantity as a variance', () => {
    const result = runThreeWayMatch({
      purchaseOrder, receipts: [receipt],
      invoice: { ...invoice, lines: [{ ...invoice.lines[0]!, quantity: 11, amount: 1100 }] },
    });
    assert.equal(result.status, 'variance');
    assert.ok(result.lines[0]?.issues.some(issue => issue.includes('accepted received quantity')));
  });

  it('blocks an invoice line when no goods receipt evidence is available', () => {
    const result = runThreeWayMatch({ purchaseOrder, receipts: [], invoice });
    assert.equal(result.status, 'blocked');
    assert.equal(result.blockedLines, 1);
  });

  it('rejects supplier, currency and unsubmitted document mismatches', () => {
    assert.throws(() => runThreeWayMatch({ purchaseOrder, receipts: [receipt], invoice: { ...invoice, supplierId: 'SUP-OTHER' } }),
      (error: unknown) => error instanceof ApiError && error.code === 'THREE_WAY_MATCH_SUPPLIER_MISMATCH');
    assert.throws(() => runThreeWayMatch({ purchaseOrder, receipts: [receipt], invoice: { ...invoice, currency: 'USD' } }),
      (error: unknown) => error instanceof ApiError && error.code === 'THREE_WAY_MATCH_CURRENCY_MISMATCH');
    assert.throws(() => runThreeWayMatch({ purchaseOrder, receipts: [receipt], invoice: { ...invoice, docStatus: 'draft' } }),
      (error: unknown) => error instanceof ApiError && error.code === 'THREE_WAY_MATCH_DOCUMENT_NOT_POSTED');
  });
});
