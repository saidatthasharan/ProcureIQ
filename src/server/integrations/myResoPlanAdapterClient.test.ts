import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ApiError } from '../middleware/errorHandler.ts';
import { MyResoPlanAdapterClient } from './myResoPlanAdapterClient.ts';

const config = {
  baseUrl: 'https://erp-adapter.example.test',
  clientId: 'mysource-staging',
  signingKey: 'a-long-test-signing-key-that-is-at-least-32-characters',
  tenantMapJson: '{"org-a":"tenant-a"}',
  audience: 'mymark-erp-adapter',
};
const context = { orgId: 'org-a', environmentScope: 'operational' as const, actorIdentity: 'buyer@example.test' };

function decodeToken(token: string) {
  const [header, payload, signature] = token.split('.');
  return {
    header: JSON.parse(Buffer.from(header!, 'base64url').toString('utf8')) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')) as Record<string, unknown>,
    signature: signature!,
    signingInput: `${header}.${payload}`,
  };
}

describe('MySource MyResoPlan adapter client', () => {
  it('signs a short-lived tenant-scoped read token and calls only the adapter item endpoint', async () => {
    let requestedUrl = '';
    let authorization = '';
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input);
      authorization = new Headers(init?.headers).get('authorization') ?? '';
      return new Response(JSON.stringify({
        data: [{ itemCode: 'ITEM-001', name: 'Corrugated carton', group: 'Packaging', uom: 'Nos', isStockItem: true, standardRate: 12.5 }],
        limit: 10,
        offset: 0,
      }), { status: 200 });
    }) as typeof fetch;
    const client = new MyResoPlanAdapterClient(config, fetchMock);
    const result = await client.listItems(context, { search: 'carton', limit: 10 });
    assert.equal(result.data[0]?.itemCode, 'ITEM-001');
    assert.equal(requestedUrl, 'https://erp-adapter.example.test/erp/v1/items?search=carton&limit=10&offset=0');
    const token = decodeToken(authorization.replace(/^Bearer /, ''));
    assert.equal(token.header.alg, 'HS256');
    assert.equal(token.header.kid, 'mysource-staging');
    assert.equal(token.payload.iss, 'mysource-staging');
    assert.equal(token.payload.aud, 'mymark-erp-adapter');
    assert.equal(token.payload.tenant_id, 'tenant-a');
    assert.equal(token.payload.scope, 'items:read');
    assert.equal(token.payload.sub, 'buyer@example.test');
    assert.ok(Number(token.payload.exp) - Number(token.payload.iat) <= 120);
    const expected = createHmac('sha256', config.signingKey).update(token.signingInput).digest('base64url');
    assert.equal(token.signature, expected);
  });

  it('blocks sandbox access before making an outbound request', async () => {
    let calls = 0;
    const fetchMock = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
    const client = new MyResoPlanAdapterClient(config, fetchMock);
    await assert.rejects(
      () => client.listItems({ ...context, environmentScope: 'sandbox' }),
      (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_LIVE_READ_BLOCKED',
    );
    assert.equal(calls, 0);
  });

  it('refuses unmapped MySource organisations and never accepts a tenant from request input', async () => {
    let calls = 0;
    const fetchMock = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
    const client = new MyResoPlanAdapterClient(config, fetchMock);
    await assert.rejects(
      () => client.listItems({ ...context, orgId: 'org-b' }),
      (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_TENANT_NOT_MAPPED',
    );
    assert.equal(calls, 0);
  });

  it('rejects duplicate ERP tenant assignments across MySource organisations', () => {
    assert.throws(
      () => new MyResoPlanAdapterClient({
        ...config,
        tenantMapJson: '{"org-a":"tenant-a","org-b":"tenant-a"}',
      }),
      (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_TENANT_MAP_COLLISION',
    );
  });

  it('sanitizes upstream errors instead of passing provider response bodies through', async () => {
    const fetchMock = (async () => new Response('private ERP traceback with secret', { status: 500 })) as typeof fetch;
    const client = new MyResoPlanAdapterClient(config, fetchMock);
    await assert.rejects(
      () => client.listItems(context),
      (error: unknown) => error instanceof ApiError
        && error.code === 'MYRESOPLAN_ADAPTER_REQUEST_FAILED'
        && !error.message.includes('traceback')
        && !error.message.includes('secret'),
    );
  });
});

it("supplier catalogue read uses the suppliers:read scope and tenant-bound adapter", async () => {
  let token = '';
  const fetchMock = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    token = new Headers(init?.headers).get('authorization') ?? '';
    return new Response(JSON.stringify({
      data: [{ id: 'SUP-001', name: 'Acme Packaging', type: 'Company', group: 'Raw Material', country: 'India', disabled: false }],
      limit: 20, offset: 0,
    }), { status: 200 });
  }) as typeof fetch;
  const client = new MyResoPlanAdapterClient(config, fetchMock);
  const page = await client.listSuppliers(context);
  assert.equal(page.data[0]?.id, 'SUP-001');
  const claims = decodeToken(token.replace(/^Bearer /, '')).payload;
  assert.equal(claims.scope, 'suppliers:read');
  assert.equal(claims.tenant_id, 'tenant-a');
});

it("purchase-order lookup uses purchase-orders:read and validates the tenant-scoped adapter response", async () => {
  let requestedUrl = '';
  let token = '';
  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestedUrl = String(input);
    token = new Headers(init?.headers).get('authorization') ?? '';
    return new Response(JSON.stringify({
      id: 'PUR-ORD-0001', supplierId: 'SUP-001', status: 'Draft', docStatus: 'draft',
      scheduleDate: '2027-02-01', grandTotal: 1250,
      lines: [{ itemCode: 'ITEM-001', qty: 100, rate: 12.5, amount: 1250 }],
    }), { status: 200 });
  }) as typeof fetch;
  const client = new MyResoPlanAdapterClient(config, fetchMock);
  const order = await client.getPurchaseOrder(context, 'PUR-ORD-0001');
  assert.equal(order.id, 'PUR-ORD-0001');
  assert.equal(requestedUrl, 'https://erp-adapter.example.test/erp/v1/purchase-orders/PUR-ORD-0001');
  assert.equal(decodeToken(token.replace(/^Bearer /, '')).payload.scope, 'purchase-orders:read');
  assert.equal(decodeToken(token.replace(/^Bearer /, '')).payload.tenant_id, 'tenant-a');
});

it("purchase-order lookup rejects unsafe IDs and blocks sandbox before outbound requests", async () => {
  let calls = 0;
  const fetchMock = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
  const client = new MyResoPlanAdapterClient(config, fetchMock);
  await assert.rejects(
    () => client.getPurchaseOrder(context, '../other-tenant'),
    (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_PURCHASE_ORDER_ID_INVALID',
  );
  await assert.rejects(
    () => client.getPurchaseOrder({ ...context, environmentScope: 'sandbox' }, 'PUR-ORD-0001'),
    (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_LIVE_READ_BLOCKED',
  );
  assert.equal(calls, 0);
});

it("draft purchase-order handoff uses purchase-orders:write and a stable idempotency key", async () => {
  let token = '';
  let idempotency = '';
  let body = '';
  const fetchMock = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    token = headers.get('authorization') ?? '';
    idempotency = headers.get('idempotency-key') ?? '';
    body = String(init?.body ?? '');
    return new Response(JSON.stringify({
      id: 'PUR-ORD-0001', supplierId: 'SUP-001', status: 'Draft', docStatus: 'draft',
      scheduleDate: '2027-02-01', grandTotal: 1250, lines: [],
    }), { status: 201 });
  }) as typeof fetch;
  const client = new MyResoPlanAdapterClient(config, fetchMock);
  const result = await client.createDraftPurchaseOrder(context, {
    supplierId: 'SUP-001',
    scheduleDate: '2027-02-01',
    lines: [{ itemCode: 'ITEM-001', qty: 100, rate: 12.5 }],
  }, 'mysource-test-po-001');
  assert.equal(result.purchaseOrder.docStatus, 'draft');
  assert.equal(idempotency, 'mysource-test-po-001');
  assert.equal(JSON.parse(body).supplierId, 'SUP-001');
  assert.equal(decodeToken(token.replace(/^Bearer /, '')).payload.scope, 'purchase-orders:write');
});

it("draft purchase-order handoff is blocked in sandbox before any outbound request", async () => {
  let calls = 0;
  const fetchMock = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
  const client = new MyResoPlanAdapterClient(config, fetchMock);
  await assert.rejects(
    () => client.createDraftPurchaseOrder({ ...context, environmentScope: 'sandbox' }, {
      supplierId: 'SUP-001', scheduleDate: '2027-02-01', lines: [{ itemCode: 'ITEM-001', qty: 1 }],
    }, 'mysource-test-po-002'),
    (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_LIVE_WRITE_BLOCKED',
  );
  assert.equal(calls, 0);
});

it("purchase receipt and supplier invoice reads use dedicated scopes and preserve PO/receipt lineage", async () => {
  const calls: Array<{ url: string; scope: string }> = [];
  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const token = decodeToken((new Headers(init?.headers).get('authorization') ?? '').replace(/^Bearer /, ''));
    calls.push({ url: String(input), scope: String(token.payload.scope) });
    if (String(input).includes('/purchase-receipts/')) {
      return new Response(JSON.stringify({
        id: 'MAT-PRE-0001', supplierId: 'SUP-001', purchaseOrderId: 'PUR-ORD-0001',
        status: 'To Bill', docStatus: 'submitted', postingDate: '2027-01-01',
        currency: 'INR', grandTotal: 1250,
        lines: [{ itemCode: 'ITEM-001', quantity: 100, rejectedQuantity: 2, purchaseOrderId: 'PUR-ORD-0001' }],
      }), { status: 200 });
    }
    if (String(input).includes('/purchase-invoices/')) {
      return new Response(JSON.stringify({
        id: 'PINV-0001', supplierId: 'SUP-001', supplierInvoiceNumber: 'ACME-2027-01',
        supplierInvoiceDate: '2027-01-01', postingDate: '2027-01-02', dueDate: '2027-02-01',
        status: 'Unpaid', docStatus: 'submitted', currency: 'INR', grandTotal: 1250,
        outstandingAmount: 1250,
        lines: [{ itemCode: 'ITEM-001', quantity: 100, rate: 12.5, amount: 1250, purchaseOrderId: 'PUR-ORD-0001', purchaseReceiptId: 'MAT-PRE-0001' }],
      }), { status: 200 });
    }
    const requestedUrl = new URL(String(input));
    return new Response(JSON.stringify({ data: [], limit: Number(requestedUrl.searchParams.get('limit')), offset: Number(requestedUrl.searchParams.get('offset')) }), { status: 200 });
  }) as typeof fetch;
  const client = new MyResoPlanAdapterClient(config, fetchMock);
  const receipts = await client.listPurchaseReceipts(context, { supplierId: 'SUP-001', limit: 10 });
  assert.equal(receipts.data.length, 0);
  const receipt = await client.getPurchaseReceipt(context, 'MAT-PRE-0001');
  assert.equal(receipt.purchaseOrderId, 'PUR-ORD-0001');
  const invoices = await client.listPurchaseInvoices(context, { supplierId: 'SUP-001' });
  assert.equal(invoices.limit, 20);
  const invoice = await client.getPurchaseInvoice(context, 'PINV-0001');
  assert.equal(invoice.lines[0]?.purchaseReceiptId, 'MAT-PRE-0001');
  assert.deepEqual(calls.map((call) => call.scope), ['purchase-receipts:read', 'purchase-receipts:read', 'purchase-invoices:read', 'purchase-invoices:read']);
});

it("receipt and invoice reads block sandbox and reject unsafe identifiers before outbound calls", async () => {
  let calls = 0;
  const fetchMock = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
  const client = new MyResoPlanAdapterClient(config, fetchMock);
  await assert.rejects(() => client.getPurchaseReceipt({ ...context, environmentScope: 'sandbox' }, 'MAT-PRE-0001'),
    (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_LIVE_READ_BLOCKED');
  await assert.rejects(() => client.getPurchaseInvoice(context, '../tenant-b'),
    (error: unknown) => error instanceof ApiError && error.code === 'MYRESOPLAN_DOCUMENT_ID_INVALID');
  assert.equal(calls, 0);
});

