import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../middleware/errorHandler.ts';
import { MyCuReSupplierClient } from './myCuReSupplierClient.ts';

const config = {
  baseUrl: 'https://mycure.example.test',
  clientId: 'mysource-staging',
  signingKey: 'a-long-mysource-test-signing-key-at-least-32-characters',
  tenantMapJson: '{"org-demo-001":42}',
};
const context = { orgId: 'org-demo-001', environmentScope: 'operational' as const, actorIdentity: 'buyer-user-1' };

function decodeToken(token: string) {
  const [header, payload, signature] = token.split('.');
  return {
    header: JSON.parse(Buffer.from(header!, 'base64url').toString('utf8')) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')) as Record<string, unknown>,
    signature,
    signingInput: `${header}.${payload}`,
  };
}

describe('MySource MyCuRe supplier client', () => {
  it('uses a short-lived tenant-scoped HS256 suppliers:read token', async () => {
    let url = '';
    let authorization = '';
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      url = String(input);
      authorization = new Headers(init?.headers).get('authorization') ?? '';
      return new Response(JSON.stringify({
        suppliers: [{
          id: '1001', name: 'Acme Components', industry: 'Manufacturing', website: null,
          email: 'supply@example.test', phone: null, city: 'Hyderabad', country: 'India',
          status: 'active', updatedAt: '2027-01-01T00:00:00.000Z',
        }],
        limit: 25, offset: 0,
      }), { status: 200 });
    }) as typeof fetch;
    const client = new MyCuReSupplierClient(config, fetchMock);
    const page = await client.listSuppliers(context, { search: 'Acme', limit: 25 });
    assert.equal(page.suppliers[0]?.name, 'Acme Components');
    assert.equal(url, 'https://mycure.example.test/api/integrations/mysource/v1/suppliers?search=Acme&limit=25&offset=0');
    const token = decodeToken(authorization.replace(/^Bearer /, ''));
    assert.equal(token.header.alg, 'HS256');
    assert.equal(token.header.kid, 'mysource-staging');
    assert.equal(token.payload.iss, 'mysource-staging');
    assert.equal(token.payload.aud, 'mymark-mycure-api');
    assert.equal(token.payload.source_org_id, 'org-demo-001');
    assert.equal(token.payload.crm_tenant_id, 42);
    assert.equal(token.payload.scope, 'suppliers:read');
    assert.equal(token.payload.sub, 'buyer-user-1');
    assert.ok(Number(token.payload.exp) - Number(token.payload.iat) <= 120);
  });

  it('reads one supplier and validates its ID and contacts', async () => {
    let requestedUrl = '';
    const fetchMock = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(JSON.stringify({
        supplier: {
          id: '1001', name: 'Acme Components', industry: 'Manufacturing', website: null,
          email: null, phone: null, city: 'Hyderabad', country: 'India', status: 'active',
          updatedAt: '2027-01-01T00:00:00.000Z', contacts: [],
        },
      }), { status: 200 });
    }) as typeof fetch;
    const client = new MyCuReSupplierClient(config, fetchMock);
    const supplier = await client.getSupplier(context, '1001');
    assert.equal(supplier.id, '1001');
    assert.equal(requestedUrl, 'https://mycure.example.test/api/integrations/mysource/v1/suppliers/1001');
    await assert.rejects(
      () => client.getSupplier(context, '../other-tenant'),
      (error: unknown) => error instanceof ApiError && error.code === 'MYCURE_SUPPLIER_ID_INVALID',
    );
  });

  it('blocks sandbox reads and unmapped tenants before outbound requests', async () => {
    let calls = 0;
    const fetchMock = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
    const client = new MyCuReSupplierClient(config, fetchMock);
    await assert.rejects(
      () => client.listSuppliers({ ...context, environmentScope: 'sandbox' }),
      (error: unknown) => error instanceof ApiError && error.code === 'MYCURE_LIVE_READ_BLOCKED',
    );
    await assert.rejects(
      () => client.listSuppliers({ ...context, orgId: 'org-unmapped' }),
      (error: unknown) => error instanceof ApiError && error.code === 'MYCURE_TENANT_NOT_MAPPED',
    );
    assert.equal(calls, 0);
  });

  it('rejects duplicate MyCuRe tenant mappings', () => {
    assert.throws(
      () => new MyCuReSupplierClient({
        ...config,
        tenantMapJson: '{"org-a":42,"org-b":42}',
      }),
      (error: unknown) => error instanceof ApiError && error.code === 'MYCURE_TENANT_MAP_COLLISION',
    );
  });
});
