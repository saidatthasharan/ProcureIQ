import { createHmac, randomUUID } from 'node:crypto';
import { ApiError } from '../middleware/errorHandler.ts';
import { ConnectorRequestContext, FetchLike } from './connectorTransport.ts';

export interface MyResoPlanItem {
  itemCode: string;
  name: string;
  group: string;
  uom: string;
  isStockItem: boolean;
  standardRate: number;
}
export interface MyResoPlanItemPage {
  data: MyResoPlanItem[];
  limit: number;
  offset: number;
}
export interface MyResoPlanSupplier { id: string; name: string; type: string; group: string; country: string; disabled: boolean; }
export interface MyResoPlanSupplierPage { data: MyResoPlanSupplier[]; limit: number; offset: number; }
export interface MyResoPlanDraftPurchaseOrder { id: string; supplierId: string; status: string; docStatus: 'draft' | 'submitted' | 'cancelled'; scheduleDate: string; currency: string; grandTotal: number; lines: Array<{lineId?:string;itemCode:string;qty:number;rate:number;amount:number;warehouse?:string}>; }
export interface MyResoPlanPurchaseReceipt {
  id: string;
  supplierId: string;
  purchaseOrderId: string | null;
  status: string;
  docStatus: 'draft' | 'submitted' | 'cancelled';
  postingDate: string;
  currency: string;
  grandTotal: number;
  lines: Array<{ itemCode: string; quantity: number; rejectedQuantity: number; warehouse?: string; purchaseOrderId?: string | null; purchaseOrderLineId?: string | null }>;
}
export interface MyResoPlanPurchaseInvoice {
  id: string;
  supplierId: string;
  supplierInvoiceNumber: string | null;
  supplierInvoiceDate: string | null;
  postingDate: string;
  dueDate: string;
  status: string;
  docStatus: 'draft' | 'submitted' | 'cancelled';
  currency: string;
  grandTotal: number;
  outstandingAmount: number;
  lines: Array<{ itemCode: string; quantity: number; rate: number; amount: number; purchaseOrderId?: string | null; purchaseReceiptId?: string | null; purchaseOrderLineId?: string | null }>;
}
export interface MyResoPlanDocumentPage<T> { data: T[]; limit: number; offset: number; }
export interface MyResoPlanAdapterConfig {
  baseUrl: string;
  clientId: string;
  signingKey: string;
  tenantMapJson: string;
  audience?: string;
}
function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}
function parseTenantMap(raw: string): Record<string, string> {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new ApiError(500, 'MYRESOPLAN_TENANT_MAP_INVALID', 'MyResoPlan tenant map must be valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(500, 'MYRESOPLAN_TENANT_MAP_INVALID', 'MyResoPlan tenant map must be a JSON object.');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length || entries.some(([orgId, tenantId]) =>
    !orgId.trim() || typeof tenantId !== 'string' || !/^[a-z0-9-]{1,63}$/.test(tenantId)
  )) {
    throw new ApiError(500, 'MYRESOPLAN_TENANT_MAP_INVALID', 'MyResoPlan tenant map entries must map MySource organisation IDs to valid adapter tenant IDs.');
  }
  const tenantIds = entries.map(([, tenantId]) => tenantId as string);
  if (new Set(tenantIds).size !== tenantIds.length) {
    throw new ApiError(500, 'MYRESOPLAN_TENANT_MAP_COLLISION', 'One MyResoPlan tenant cannot be assigned to multiple MySource organisations.');
  }
  return Object.fromEntries(entries as [string, string][]);
}

/**
 * Read-only MyResoPlan connector. It talks to the proprietary MyMark ERPNext
 * adapter, never to ERPNext directly. Tenant mapping is operator-owned and
 * keyed by the authenticated MySource organisation ID.
 */
export class MyResoPlanAdapterClient {
  readonly #baseUrl: URL;
  readonly #clientId: string;
  readonly #signingKey: string;
  readonly #tenantMap: Record<string, string>;
  readonly #audience: string;
  readonly #fetch: FetchLike;

  constructor(config: MyResoPlanAdapterConfig, fetchImpl: FetchLike = fetch) {
    let base: URL;
    try { base = new URL(config.baseUrl); }
    catch { throw new ApiError(500, 'MYRESOPLAN_BASE_URL_INVALID', 'MyResoPlan adapter URL must be a valid HTTPS URL.'); }
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
      throw new ApiError(500, 'MYRESOPLAN_BASE_URL_INVALID', 'MyResoPlan adapter URL must use HTTPS and contain no credentials, query or fragment.');
    }
    if (!config.clientId.trim() || config.signingKey.trim().length < 32) {
      throw new ApiError(500, 'MYRESOPLAN_CREDENTIALS_INVALID', 'MyResoPlan adapter client ID and a signing key of at least 32 characters are required.');
    }
    this.#baseUrl = base;
    this.#clientId = config.clientId;
    this.#signingKey = config.signingKey;
    this.#tenantMap = parseTenantMap(config.tenantMapJson);
    this.#audience = config.audience?.trim() || 'mymark-erp-adapter';
    this.#fetch = fetchImpl;
  }

  static fromEnvironment(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): MyResoPlanAdapterClient {
    const baseUrl = env.MYSOURCE_MYRESOPLAN_BASE_URL?.trim();
    const clientId = env.MYSOURCE_MYRESOPLAN_CLIENT_ID?.trim();
    const signingKey = env.MYSOURCE_MYRESOPLAN_CLIENT_SECRET?.trim();
    const tenantMapJson = env.MYSOURCE_MYRESOPLAN_TENANT_MAP_JSON?.trim();
    if (!baseUrl || !clientId || !signingKey || !tenantMapJson) {
      throw new ApiError(503, 'MYRESOPLAN_NOT_CONFIGURED', 'MyResoPlan adapter credentials and operator tenant mapping are not configured.');
    }
    return new MyResoPlanAdapterClient({
      baseUrl, clientId, signingKey, tenantMapJson,
      audience: env.MYSOURCE_MYRESOPLAN_ADAPTER_AUDIENCE,
    }, fetchImpl);
  }

  private serviceToken(tenantId: string, subject: string, scope = 'items:read'): string {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: this.#clientId }));
    const payload = b64url(JSON.stringify({
      iss: this.#clientId,
      aud: this.#audience,
      tenant_id: tenantId,
      scope,
      iat: now,
      exp: now + 120,
      jti: randomUUID(),
      sub: subject.slice(0, 200),
    }));
    const signature = createHmac('sha256', this.#signingKey).update(`${header}.${payload}`).digest();
    return `${header}.${payload}.${b64url(signature)}`;
  }

  async listSuppliers(
    context: ConnectorRequestContext,
    query: { search?: string; limit?: number; offset?: number } = {},
  ): Promise<MyResoPlanSupplierPage> {
    if (context.environmentScope !== 'operational') {
      throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
    }
    const tenantId = this.#tenantMap[context.orgId];
    if (!tenantId) throw new ApiError(403, 'MYRESOPLAN_TENANT_NOT_MAPPED', 'No operator-approved MyResoPlan tenant is mapped to this MySource organisation.');
    const requestedLimit = Number(query.limit ?? 20);
    const requestedOffset = Number(query.offset ?? 0);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(100, Math.trunc(requestedLimit))) : 20;
    const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.min(100_000, Math.trunc(requestedOffset))) : 0;
    const url = new URL('/erp/v1/suppliers', this.#baseUrl);
    if (query.search?.trim()) url.searchParams.set('search', query.search.trim().slice(0, 60));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('offset', String(offset));
    const response = await this.request(url, this.serviceToken(tenantId, context.actorIdentity, 'suppliers:read'));
    return this.parsePage<MyResoPlanSupplierPage>(response, 'supplier');
  }

  async getPurchaseOrder(context: ConnectorRequestContext, purchaseOrderId: string): Promise<MyResoPlanDraftPurchaseOrder> {
    if (context.environmentScope !== 'operational') {
      throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
    }
    const tenantId = this.#tenantMap[context.orgId];
    if (!tenantId) throw new ApiError(403, 'MYRESOPLAN_TENANT_NOT_MAPPED', 'No operator-approved MyResoPlan tenant is mapped to this MySource organisation.');
    if (!/^[^<>/]{1,140}$/.test(purchaseOrderId) || /[\x00-\x1f]/.test(purchaseOrderId)) {
      throw new ApiError(400, 'MYRESOPLAN_PURCHASE_ORDER_ID_INVALID', 'MyResoPlan purchase-order ID is invalid.');
    }
    const url = new URL(`/erp/v1/purchase-orders/${encodeURIComponent(purchaseOrderId)}`, this.#baseUrl);
    const response = await this.request(url, this.serviceToken(tenantId, context.actorIdentity, 'purchase-orders:read'));
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', 'MyResoPlan adapter returned invalid purchase-order JSON.'); }
    if (!response.ok) {
      const status = response.status === 404 ? 404 : response.status >= 500 ? 503 : 502;
      throw new ApiError(status, 'MYRESOPLAN_ADAPTER_REQUEST_FAILED', 'MyResoPlan adapter rejected or could not complete the purchase-order lookup.');
    }
    const order = payload as MyResoPlanDraftPurchaseOrder;
    if (!order || order.id !== purchaseOrderId || !Array.isArray(order.lines) ||
        !['draft', 'submitted', 'cancelled'].includes(order.docStatus)) {
      throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', 'MyResoPlan adapter response did not match the purchase-order contract.');
    }
    return order;
  }

  async listPurchaseReceipts(
    context: ConnectorRequestContext,
    query: { supplierId?: string; limit?: number; offset?: number } = {},
  ): Promise<MyResoPlanDocumentPage<Pick<MyResoPlanPurchaseReceipt, 'id' | 'supplierId' | 'status' | 'docStatus' | 'postingDate' | 'currency' | 'grandTotal'>>> {
    return this.listProcurementDocuments(context, '/erp/v1/purchase-receipts', 'purchase-receipts:read', query);
  }

  async getPurchaseReceipt(context: ConnectorRequestContext, id: string): Promise<MyResoPlanPurchaseReceipt> {
    return this.getProcurementDocument(context, '/erp/v1/purchase-receipts', 'purchase-receipts:read', id, 'purchase receipt');
  }

  async listPurchaseInvoices(
    context: ConnectorRequestContext,
    query: { supplierId?: string; limit?: number; offset?: number } = {},
  ): Promise<MyResoPlanDocumentPage<Pick<MyResoPlanPurchaseInvoice, 'id' | 'supplierId' | 'supplierInvoiceNumber' | 'supplierInvoiceDate' | 'postingDate' | 'dueDate' | 'status' | 'docStatus' | 'currency' | 'grandTotal' | 'outstandingAmount'>>> {
    return this.listProcurementDocuments(context, '/erp/v1/purchase-invoices', 'purchase-invoices:read', query);
  }

  async getPurchaseInvoice(context: ConnectorRequestContext, id: string): Promise<MyResoPlanPurchaseInvoice> {
    return this.getProcurementDocument(context, '/erp/v1/purchase-invoices', 'purchase-invoices:read', id, 'purchase invoice');
  }

  private async listProcurementDocuments<T>(
    context: ConnectorRequestContext,
    path: string,
    scope: string,
    query: { supplierId?: string; limit?: number; offset?: number },
  ): Promise<MyResoPlanDocumentPage<T>> {
    this.assertOperationalContext(context);
    const tenantId = this.resolveTenant(context.orgId);
    const limit = Math.max(1, Math.min(100, Math.trunc(Number(query.limit ?? 20) || 20)));
    const offset = Math.max(0, Math.min(100_000, Math.trunc(Number(query.offset ?? 0) || 0)));
    const url = new URL(path, this.#baseUrl);
    if (query.supplierId?.trim()) url.searchParams.set('supplierId', query.supplierId.trim().slice(0, 140));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('offset', String(offset));
    const response = await this.request(url, this.serviceToken(tenantId, context.actorIdentity, scope));
    return this.parsePage<MyResoPlanDocumentPage<T>>(response, 'procurement document');
  }

  private async getProcurementDocument<T>(
    context: ConnectorRequestContext,
    path: string,
    scope: string,
    id: string,
    label: string,
  ): Promise<T> {
    this.assertOperationalContext(context);
    const tenantId = this.resolveTenant(context.orgId);
    if (!/^[^<>/]{1,140}$/.test(id) || /[\x00-\x1f]/.test(id)) {
      throw new ApiError(400, 'MYRESOPLAN_DOCUMENT_ID_INVALID', `MyResoPlan ${label} ID is invalid.`);
    }
    const response = await this.request(new URL(`${path}/${encodeURIComponent(id)}`, this.#baseUrl), this.serviceToken(tenantId, context.actorIdentity, scope));
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', `MyResoPlan adapter returned invalid ${label} JSON.`); }
    if (!response.ok) {
      const status = response.status === 404 ? 404 : response.status >= 500 ? 503 : 502;
      throw new ApiError(status, 'MYRESOPLAN_ADAPTER_REQUEST_FAILED', `MyResoPlan adapter rejected or could not complete the ${label} lookup.`);
    }
    const record = payload as { id?: unknown; docStatus?: unknown; lines?: unknown };
    if (!record || record.id !== id || !Array.isArray(record.lines) ||
        !['draft', 'submitted', 'cancelled'].includes(String(record.docStatus))) {
      throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', `MyResoPlan adapter response did not match the ${label} contract.`);
    }
    return payload as T;
  }

  private assertOperationalContext(context: ConnectorRequestContext): void {
    if (context.environmentScope !== 'operational') {
      throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
    }
  }

  private resolveTenant(orgId: string): string {
    const tenantId = this.#tenantMap[orgId];
    if (!tenantId) throw new ApiError(403, 'MYRESOPLAN_TENANT_NOT_MAPPED', 'No operator-approved MyResoPlan tenant is mapped to this MySource organisation.');
    return tenantId;
  }

  async createDraftPurchaseOrder(
    context: ConnectorRequestContext,
    body: { supplierId: string; scheduleDate: string; lines: Array<{ itemCode: string; qty: number; rate?: number; warehouse?: string }> },
    idempotencyKey: string,
  ): Promise<{ replayed: boolean; purchaseOrder: MyResoPlanDraftPurchaseOrder }> {
    if (context.environmentScope !== 'operational') {
      throw new ApiError(403, 'MYRESOPLAN_LIVE_WRITE_BLOCKED', 'Live MyResoPlan writes are disabled outside the operational environment.');
    }
    const tenantId = this.#tenantMap[context.orgId];
    if (!tenantId) throw new ApiError(403, 'MYRESOPLAN_TENANT_NOT_MAPPED', 'No operator-approved MyResoPlan tenant is mapped to this MySource organisation.');
    if (!/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey)) {
      throw new ApiError(400, 'IDEMPOTENCY_KEY_INVALID', 'A valid Idempotency-Key is required for draft purchase-order creation.');
    }
    const url = new URL('/erp/v1/purchase-orders', this.#baseUrl);
    const response = await this.request(url, this.serviceToken(tenantId, context.actorIdentity, 'purchase-orders:write'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify(body),
    });
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', 'MyResoPlan adapter returned invalid JSON.'); }
    if (!response.ok) throw new ApiError(response.status >= 500 ? 503 : 502, 'MYRESOPLAN_ADAPTER_REQUEST_FAILED', 'MyResoPlan adapter rejected the draft purchase-order request.');
    const data = payload as MyResoPlanDraftPurchaseOrder;
    if (!data || typeof data.id !== 'string' || data.docStatus !== 'draft') {
      throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', 'MyResoPlan adapter did not return a draft purchase order.');
    }
    return { replayed: response.headers.get('idempotent-replayed') === 'true', purchaseOrder: data };
  }

  private async request(url: URL, token: string, init: RequestInit = {}): Promise<Response> {
    try {
      const headers = new Headers(init.headers);
      headers.set('accept', 'application/json');
      headers.set('authorization', `Bearer ${token}`);
      return await this.#fetch(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      });
    } catch {
      throw new ApiError(502, 'MYRESOPLAN_ADAPTER_UNAVAILABLE', 'MyResoPlan adapter could not be reached. Sensitive connection details were suppressed.');
    }
  }

  private async parsePage<T>(response: Response, label: string): Promise<T> {
    if (!response.ok) throw new ApiError(response.status >= 500 ? 503 : 502, 'MYRESOPLAN_ADAPTER_REQUEST_FAILED', `MyResoPlan adapter rejected the ${label} request.`);
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', 'MyResoPlan adapter returned invalid JSON.'); }
    const page = payload as { data?: unknown; limit?: unknown; offset?: unknown };
    if (!Array.isArray(page.data) || typeof page.limit !== 'number' || typeof page.offset !== 'number') {
      throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', `MyResoPlan adapter response did not match the ${label} catalogue contract.`);
    }
    return payload as T;
  }

  async listItems(
    context: ConnectorRequestContext,
    query: { search?: string; limit?: number; offset?: number } = {},
  ): Promise<MyResoPlanItemPage> {
    if (context.environmentScope !== 'operational') {
      throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment. Use the synthetic sandbox catalogue.');
    }
    const tenantId = this.#tenantMap[context.orgId];
    if (!tenantId) {
      throw new ApiError(403, 'MYRESOPLAN_TENANT_NOT_MAPPED', 'No operator-approved MyResoPlan tenant is mapped to this MySource organisation.');
    }
    const limit = Math.max(1, Math.min(100, Math.trunc(query.limit ?? 20)));
    const offset = Math.max(0, Math.min(100_000, Math.trunc(query.offset ?? 0)));
    const url = new URL('/erp/v1/items', this.#baseUrl);
    if (query.search?.trim()) url.searchParams.set('search', query.search.trim().slice(0, 60));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('offset', String(offset));
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: `Bearer ${this.serviceToken(tenantId, context.actorIdentity)}` },
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      });
    } catch {
      throw new ApiError(502, 'MYRESOPLAN_ADAPTER_UNAVAILABLE', 'MyResoPlan adapter could not be reached. Sensitive connection details were suppressed.');
    }
    if (!response.ok) {
      const status = response.status === 401 || response.status === 403 ? 502 : response.status === 404 ? 404 : response.status >= 500 ? 503 : 502;
      throw new ApiError(status, 'MYRESOPLAN_ADAPTER_REQUEST_FAILED', 'MyResoPlan adapter rejected or could not complete the catalogue request.');
    }
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', 'MyResoPlan adapter returned invalid JSON.'); }
    const page = payload as Partial<MyResoPlanItemPage>;
    if (!Array.isArray(page.data) || typeof page.limit !== 'number' || typeof page.offset !== 'number') {
      throw new ApiError(502, 'MYRESOPLAN_RESPONSE_INVALID', 'MyResoPlan adapter response did not match the item catalogue contract.');
    }
    return page as MyResoPlanItemPage;
  }
}
