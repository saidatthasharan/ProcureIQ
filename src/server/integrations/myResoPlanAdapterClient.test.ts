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
