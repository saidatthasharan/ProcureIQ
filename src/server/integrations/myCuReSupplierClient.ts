import { createHmac, randomUUID } from 'node:crypto';
import { ApiError } from '../middleware/errorHandler.ts';
import type { ConnectorRequestContext, FetchLike } from './connectorTransport.ts';

export interface MyCuReSupplierContact {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  department: string | null;
  isPrimary: boolean;
}
export interface MyCuReSupplier {
  id: string;
  name: string;
  industry: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  country: string | null;
  status: string;
  updatedAt: string;
  contacts?: MyCuReSupplierContact[];
}
export interface MyCuReSupplierPage {
  suppliers: MyCuReSupplier[];
  limit: number;
  offset: number;
}
export interface MyCuReAdapterConfig {
  baseUrl: string;
  clientId: string;
  signingKey: string;
  tenantMapJson: string;
}

function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}
function parseTenantMap(raw: string): Record<string, number> {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new ApiError(500, 'MYCURE_TENANT_MAP_INVALID', 'MyCuRe tenant map must be valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(500, 'MYCURE_TENANT_MAP_INVALID', 'MyCuRe tenant map must be a JSON object.');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length || entries.some(([orgId, tenantId]) =>
    !/^[a-zA-Z0-9-]{1,80}$/.test(orgId) || typeof tenantId !== 'number' || !Number.isSafeInteger(tenantId) || tenantId <= 0
  )) {
    throw new ApiError(500, 'MYCURE_TENANT_MAP_INVALID', 'MyCuRe tenant map must map MySource organisation IDs to positive MyCuRe tenant IDs.');
  }
  const tenantIds = entries.map(([, tenantId]) => Number(tenantId));
  if (new Set(tenantIds).size !== tenantIds.length) {
    throw new ApiError(500, 'MYCURE_TENANT_MAP_COLLISION', 'One MyCuRe tenant cannot be assigned to multiple MySource organisations.');
  }
  return Object.fromEntries(entries.map(([key, tenantId]) => [key, Number(tenantId)]));
}

export class MyCuReSupplierClient {
  readonly #baseUrl: URL;
  readonly #clientId: string;
  readonly #signingKey: string;
  readonly #tenantMap: Record<string, number>;
  readonly #fetch: FetchLike;

  constructor(config: MyCuReAdapterConfig, fetchImpl: FetchLike = fetch) {
    let base: URL;
    try { base = new URL(config.baseUrl); }
    catch { throw new ApiError(500, 'MYCURE_BASE_URL_INVALID', 'MyCuRe service URL must be a valid HTTPS URL.'); }
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
      throw new ApiError(500, 'MYCURE_BASE_URL_INVALID', 'MyCuRe service URL must use HTTPS and contain no credentials, query or fragment.');
    }
    if (!config.clientId.trim() || config.signingKey.trim().length < 32) {
      throw new ApiError(500, 'MYCURE_CREDENTIALS_INVALID', 'MyCuRe service client ID and a signing key of at least 32 characters are required.');
    }
    this.#baseUrl = base;
    this.#clientId = config.clientId;
    this.#signingKey = config.signingKey;
    this.#tenantMap = parseTenantMap(config.tenantMapJson);
    this.#fetch = fetchImpl;
  }

  static fromEnvironment(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): MyCuReSupplierClient {
    const baseUrl = env.MYSOURCE_MYCURE_BASE_URL?.trim();
    const clientId = env.MYSOURCE_MYCURE_CLIENT_ID?.trim();
    const signingKey = env.MYSOURCE_MYCURE_CLIENT_SECRET?.trim();
    const tenantMapJson = env.MYSOURCE_MYCURE_TENANT_MAP_JSON?.trim();
    if (!baseUrl || !clientId || !signingKey || !tenantMapJson) {
      throw new ApiError(503, 'MYCURE_NOT_CONFIGURED', 'MyCuRe supplier service credentials and operator tenant mapping are not configured.');
    }
    return new MyCuReSupplierClient({ baseUrl, clientId, signingKey, tenantMapJson }, fetchImpl);
  }

  private serviceToken(context: ConnectorRequestContext): string {
    const crmTenantId = this.#tenantMap[context.orgId];
    if (!crmTenantId) throw new ApiError(403, 'MYCURE_TENANT_NOT_MAPPED', 'No operator-approved MyCuRe tenant is mapped to this MySource organisation.');
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: this.#clientId }));
    const payload = b64url(JSON.stringify({
      iss: this.#clientId,
      aud: 'mymark-mycure-api',
      sub: context.actorIdentity.slice(0, 200),
      source_org_id: context.orgId,
      crm_tenant_id: crmTenantId,
      scope: 'suppliers:read',
      iat: now,
      exp: now + 120,
      jti: randomUUID(),
    }));
    const signature = createHmac('sha256', this.#signingKey).update(`${header}.${payload}`).digest();
    return `${header}.${payload}.${b64url(signature)}`;
  }

  async listSuppliers(
    context: ConnectorRequestContext,
    query: { search?: string; limit?: number; offset?: number } = {},
  ): Promise<MyCuReSupplierPage> {
    this.assertOperational(context);
    const limitValue = Number(query.limit ?? 25);
    const offsetValue = Number(query.offset ?? 0);
    const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(100, Math.trunc(limitValue))) : 25;
    const offset = Number.isFinite(offsetValue) ? Math.max(0, Math.min(100_000, Math.trunc(offsetValue))) : 0;
    const url = new URL('/api/integrations/mysource/v1/suppliers', this.#baseUrl);
    if (query.search?.trim()) url.searchParams.set('search', query.search.trim().slice(0, 80));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('offset', String(offset));
    const response = await this.request(url, context);
    if (!response.ok) throw this.mapError(response.status);
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ApiError(502, 'MYCURE_RESPONSE_INVALID', 'MyCuRe returned invalid supplier JSON.'); }
    const page = payload as Partial<MyCuReSupplierPage>;
    if (!Array.isArray(page.suppliers) || typeof page.limit !== 'number' || typeof page.offset !== 'number') {
      throw new ApiError(502, 'MYCURE_RESPONSE_INVALID', 'MyCuRe supplier response did not match the service contract.');
    }
    return page as MyCuReSupplierPage;
  }

  async getSupplier(context: ConnectorRequestContext, supplierId: string): Promise<MyCuReSupplier> {
    this.assertOperational(context);
    if (!/^[1-9]\d{0,14}$/.test(supplierId)) {
      throw new ApiError(400, 'MYCURE_SUPPLIER_ID_INVALID', 'MyCuRe supplier ID is invalid.');
    }
    const url = new URL(`/api/integrations/mysource/v1/suppliers/${encodeURIComponent(supplierId)}`, this.#baseUrl);
    const response = await this.request(url, context);
    if (!response.ok) throw this.mapError(response.status);
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new ApiError(502, 'MYCURE_RESPONSE_INVALID', 'MyCuRe returned invalid supplier JSON.'); }
    const supplier = (payload as { supplier?: MyCuReSupplier })?.supplier;
    if (!supplier || supplier.id !== supplierId || !Array.isArray(supplier.contacts)) {
      throw new ApiError(502, 'MYCURE_RESPONSE_INVALID', 'MyCuRe supplier detail did not match the service contract.');
    }
    return supplier;
  }

  private assertOperational(context: ConnectorRequestContext) {
    if (context.environmentScope !== 'operational') {
      throw new ApiError(403, 'MYCURE_LIVE_READ_BLOCKED', 'Live MyCuRe reads are disabled outside the operational environment.');
    }
    if (!this.#tenantMap[context.orgId]) {
      throw new ApiError(403, 'MYCURE_TENANT_NOT_MAPPED', 'No operator-approved MyCuRe tenant is mapped to this MySource organisation.');
    }
  }

  private async request(url: URL, context: ConnectorRequestContext): Promise<Response> {
    try {
      return await this.#fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: `Bearer ${this.serviceToken(context)}` },
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      });
    } catch {
      throw new ApiError(502, 'MYCURE_ADAPTER_UNAVAILABLE', 'MyCuRe supplier service could not be reached. Sensitive connection details were suppressed.');
    }
  }

  private mapError(status: number): ApiError {
    if (status === 404) return new ApiError(404, 'MYCURE_SUPPLIER_NOT_FOUND', 'Supplier was not found in the mapped MyCuRe workspace.');
    if (status === 401 || status === 403) return new ApiError(502, 'MYCURE_CREDENTIALS_REJECTED', 'MyCuRe rejected the configured service identity or tenant mapping.');
    if (status >= 500) return new ApiError(503, 'MYCURE_SERVICE_UNAVAILABLE', 'MyCuRe supplier service is temporarily unavailable.');
    return new ApiError(502, 'MYCURE_REQUEST_FAILED', 'MyCuRe rejected the supplier request.');
  }
}
