import { ApiError } from '../middleware/errorHandler.ts';

export type MatchDocumentStatus = 'draft' | 'submitted' | 'cancelled';
export interface MatchPurchaseOrder {
  id: string; supplierId: string; currency: string; docStatus: MatchDocumentStatus;
  lines: Array<{ lineId?: string; itemCode: string; qty: number; rate: number; amount: number }>;
}
export interface MatchPurchaseReceipt {
  id: string; supplierId: string; purchaseOrderId: string | null; currency: string; docStatus: MatchDocumentStatus;
  lines: Array<{ itemCode: string; quantity: number; rejectedQuantity: number; purchaseOrderId?: string | null; purchaseOrderLineId?: string | null }>;
}
export interface MatchPurchaseInvoice {
  id: string; supplierId: string; currency: string; docStatus: MatchDocumentStatus;
  lines: Array<{ itemCode: string; quantity: number; rate: number; amount: number; purchaseOrderId?: string | null; purchaseReceiptId?: string | null; purchaseOrderLineId?: string | null }>;
}
export interface ThreeWayMatchLine {
  itemCode: string;
  purchaseOrderLineId?: string;
  orderedQuantity: number;
  acceptedReceivedQuantity: number;
  invoicedQuantity: number;
  purchaseOrderUnitRate: number;
  invoiceUnitRate: number;
  invoiceAmount: number;
  status: 'matched' | 'variance' | 'blocked';
  issues: string[];
}
export interface ThreeWayMatchResult {
  status: 'matched' | 'variance' | 'blocked';
  purchaseOrderId: string;
  invoiceId: string;
  supplierId: string;
  currency: string;
  matchedLines: number;
  varianceLines: number;
  blockedLines: number;
  invoiceTotal: number;
  expectedTotal: number;
  amountVariance: number;
  lines: ThreeWayMatchLine[];
  policy: { quantityTolerance: number; amountTolerance: number; algorithm: 'MYSOURCE-3WM-V1' };
}

const SCALE = 10_000n;
function scaled(value: number, field: string): bigint {
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000_000_000_000) throw new ApiError(422, 'THREE_WAY_MATCH_INPUT_INVALID', `${field} must be a finite, non-negative number within the supported precision range.`);
  const fixed = value.toFixed(4);
  const [whole = '0', fraction = '0000'] = fixed.split('.');
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(4, '0').slice(0, 4));
}
function display(value: bigint): number { return Number(value) / Number(SCALE); }
function abs(value: bigint): bigint { return value < 0n ? -value : value; }

export function runThreeWayMatch(input: {
  purchaseOrder: MatchPurchaseOrder;
  receipts: MatchPurchaseReceipt[];
  invoice: MatchPurchaseInvoice;
  quantityTolerance?: number;
  amountTolerance?: number;
}): ThreeWayMatchResult {
  const { purchaseOrder, invoice } = input;
  const quantityTolerance = input.quantityTolerance ?? 0.0001;
  const amountTolerance = input.amountTolerance ?? 0.01;
  if (!Number.isFinite(quantityTolerance) || quantityTolerance < 0 || !Number.isFinite(amountTolerance) || amountTolerance < 0) {
    throw new ApiError(422, 'THREE_WAY_MATCH_POLICY_INVALID', 'Match tolerances must be finite non-negative numbers.');
  }
  if (purchaseOrder.docStatus !== 'submitted' || invoice.docStatus !== 'submitted') {
    throw new ApiError(409, 'THREE_WAY_MATCH_DOCUMENT_NOT_POSTED', 'Purchase Order and supplier invoice must be submitted ERP documents before matching.');
  }
  if (purchaseOrder.supplierId !== invoice.supplierId) {
    throw new ApiError(409, 'THREE_WAY_MATCH_SUPPLIER_MISMATCH', 'Purchase Order and supplier invoice belong to different suppliers.');
  }
  if (purchaseOrder.currency !== invoice.currency) {
    throw new ApiError(409, 'THREE_WAY_MATCH_CURRENCY_MISMATCH', 'Purchase Order and supplier invoice currencies must match; FX conversion is not implicit.');
  }
  if (!purchaseOrder.lines.length || !invoice.lines.length) {
    throw new ApiError(422, 'THREE_WAY_MATCH_LINES_REQUIRED', 'Purchase Order and supplier invoice must contain line items.');
  }
  const receipts = input.receipts.filter((receipt) => receipt.purchaseOrderId === purchaseOrder.id);
  const receiptIssues: string[] = [];
  for (const receipt of receipts) {
    if (receipt.supplierId !== purchaseOrder.supplierId) receiptIssues.push(`Receipt ${receipt.id} supplier does not match the Purchase Order.`);
    if (receipt.currency !== purchaseOrder.currency) receiptIssues.push(`Receipt ${receipt.id} currency does not match the Purchase Order.`);
    if (receipt.docStatus !== 'submitted') receiptIssues.push(`Receipt ${receipt.id} is not submitted.`);
  }
  const lines: ThreeWayMatchLine[] = invoice.lines.map((invoiceLine) => {
    const issues: string[] = [...receiptIssues];
    if (invoiceLine.purchaseOrderId && invoiceLine.purchaseOrderId !== purchaseOrder.id) issues.push('Invoice line references a different Purchase Order.');
    if (invoiceLine.quantity <= 0) issues.push('Invoiced quantity must be greater than zero.');
    const poCandidates = purchaseOrder.lines.filter((line) =>
      invoiceLine.purchaseOrderLineId
        ? line.lineId === invoiceLine.purchaseOrderLineId
        : line.itemCode === invoiceLine.itemCode
    );
    if (poCandidates.length !== 1) {
      issues.push(poCandidates.length === 0 ? 'No matching Purchase Order line was found.' : 'Item code is ambiguous across multiple Purchase Order lines; an explicit line reference is required.');
      return {
        itemCode: invoiceLine.itemCode, orderedQuantity: 0, acceptedReceivedQuantity: 0,
        invoicedQuantity: invoiceLine.quantity, purchaseOrderUnitRate: 0,
        invoiceUnitRate: invoiceLine.rate, invoiceAmount: invoiceLine.amount,
        status: 'blocked', issues,
      };
    }
    const poLine = poCandidates[0]!;
    const poLineId = poLine.lineId;
    const referencedReceipts = invoiceLine.purchaseReceiptId
      ? receipts.filter((receipt) => receipt.id === invoiceLine.purchaseReceiptId)
      : receipts;
    if (invoiceLine.purchaseReceiptId && referencedReceipts.length === 0) issues.push('Invoice references a receipt that was not supplied to the match.');
    const receiptLines = referencedReceipts.flatMap((receipt) => receipt.lines.filter((line) =>
      (line.purchaseOrderId ?? receipt.purchaseOrderId) === purchaseOrder.id &&
      (line.purchaseOrderLineId ? line.purchaseOrderLineId === poLineId : line.itemCode === poLine.itemCode)
    ));
    if (!receiptLines.length) issues.push('No goods receipt evidence exists for this Purchase Order line.');
    const accepted = receiptLines.reduce((sum, line) => sum + scaled(Math.max(0, line.quantity - line.rejectedQuantity), 'accepted received quantity'), 0n);
    const ordered = scaled(poLine.qty, 'ordered quantity');
    const invoiced = scaled(invoiceLine.quantity, 'invoiced quantity');
    const poRate = scaled(poLine.rate, 'purchase-order rate');
    const invoiceRate = scaled(invoiceLine.rate, 'invoice rate');
    const invoiceAmount = scaled(invoiceLine.amount, 'invoice amount');
    const expectedAmount = poRate * invoiced / SCALE;
    if (invoiced - accepted > scaled(quantityTolerance, 'quantity tolerance')) issues.push('Invoiced quantity exceeds accepted received quantity.');
    if (invoiced - ordered > scaled(quantityTolerance, 'quantity tolerance')) issues.push('Invoiced quantity exceeds ordered quantity.');
    if (abs(invoiceRate - poRate) * invoiced / SCALE > scaled(amountTolerance, 'amount tolerance')) issues.push('Invoice unit rate differs from the Purchase Order rate.');
    if (abs(invoiceAmount - expectedAmount) > scaled(amountTolerance, 'amount tolerance')) issues.push('Invoice line amount differs from the Purchase Order rate × invoiced quantity.');
    const status = issues.some((issue) => issue.startsWith('No goods receipt') || issue.startsWith('Invoice references') || issue.startsWith('Invoice line references') || issue.startsWith('No matching Purchase Order') || issue.startsWith('Item code is ambiguous') || issue.startsWith('Receipt ')) ? 'blocked' : issues.length ? 'variance' : 'matched';
    return {
      itemCode: invoiceLine.itemCode, ...(poLineId ? { purchaseOrderLineId: poLineId } : {}),
      orderedQuantity: display(ordered), acceptedReceivedQuantity: display(accepted),
      invoicedQuantity: display(invoiced), purchaseOrderUnitRate: display(poRate),
      invoiceUnitRate: display(invoiceRate), invoiceAmount: display(invoiceAmount),
      status, issues,
    };
  });
  const invoiceTotal = lines.reduce((sum, line) => sum + scaled(line.invoiceAmount, 'invoice amount'), 0n);
  const expectedTotal = lines.reduce((sum, line) => sum + scaled(line.purchaseOrderUnitRate, 'purchase-order rate') * scaled(line.invoicedQuantity, 'invoiced quantity') / SCALE, 0n);
  const amountVariance = abs(invoiceTotal - expectedTotal);
  const blockedLines = lines.filter((line) => line.status === 'blocked').length;
  const varianceLines = lines.filter((line) => line.status === 'variance').length;
  const matchedLines = lines.filter((line) => line.status === 'matched').length;
  return {
    status: blockedLines ? 'blocked' : varianceLines || amountVariance > scaled(amountTolerance, 'amount tolerance') ? 'variance' : 'matched',
    purchaseOrderId: purchaseOrder.id, invoiceId: invoice.id, supplierId: invoice.supplierId,
    currency: invoice.currency, matchedLines, varianceLines, blockedLines,
    invoiceTotal: display(invoiceTotal), expectedTotal: display(expectedTotal),
    amountVariance: display(amountVariance), lines,
    policy: { quantityTolerance, amountTolerance, algorithm: 'MYSOURCE-3WM-V1' },
  };
}
