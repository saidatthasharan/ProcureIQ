import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../middleware/errorHandler.ts';
import { ConnectorHttpTransport, OAuth2ClientCredentialsProvider } from './connectorTransport.ts';

describe('MySource secure connector transport', () => {
  it('rejects non-HTTPS OAuth token endpoints', () => {
    assert.throws(
      () => new OAuth2ClientCredentialsProvider({
        tokenUrl: 'http://identity.example.test/token',
        clientId: 'client-id',
        clientSecret: 'secret-value',
      }),
      (error: unknown) => error instanceof ApiError && error.code === 'OAUTH_TOKEN_URL_INSECURE',
    );
  });

  it('caches OAuth client-credentials tokens without repeating the token request', async () => {
    let calls = 0;
    const fetchMock = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ access_token: 'access-token-123456', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const provider = new OAuth2ClientCredentialsProvider({
      tokenUrl: 'https://identity.example.test/oauth/token',
      clientId: 'client-id',
      clientSecret: 'secret-value',
      scopes: ['suppliers.read'],
    }, fetchMock);

    assert.equal(await provider.getAccessToken(), 'access-token-123456');
    assert.equal(await provider.getAccessToken(), 'access-token-123456');
    assert.equal(calls, 1);
    provider.clear();
    assert.equal(await provider.getAccessToken(), 'access-token-123456');
    assert.equal(calls, 2);
  });

  it('suppresses provider error bodies and credential material from surfaced errors', async () => {
    const fetchMock = (async () => new Response('secret-value invalid_client', { status: 401 })) as typeof fetch;
    const provider = new OAuth2ClientCredentialsProvider({
      tokenUrl: 'https://identity.example.test/oauth/token',
      clientId: 'client-id',
      clientSecret: 'secret-value',
    }, fetchMock);

    await assert.rejects(
      () => provider.getAccessToken(),
      (error: unknown) => error instanceof ApiError
        && error.code === 'OAUTH_TOKEN_REQUEST_FAILED'
        && !error.message.includes('secret-value')
        && !error.message.includes('invalid_client'),
    );
  });

  it('requires HTTPS for provider base URLs and confines request paths to that origin', async () => {
    assert.throws(
      () => new ConnectorHttpTransport('http://erp.example.test/api'),
      (error: unknown) => error instanceof ApiError && error.code === 'CONNECTOR_BASE_URL_INSECURE',
    );
    const transport = new ConnectorHttpTransport('https://erp.example.test/api/v1');
    await assert.rejects(
      () => transport.request('//attacker.example.test/steal', 'access-token'),
      (error: unknown) => error instanceof ApiError && error.code === 'CONNECTOR_PATH_INVALID',
    );
    await assert.rejects(
      () => transport.request('/api/v1/../../admin', 'access-token'),
      (error: unknown) => error instanceof ApiError && error.code === 'CONNECTOR_PATH_INVALID',
    );
  });

  it('attaches bearer credentials only to same-origin provider requests', async () => {
    let capturedUrl = '';
    let capturedAuthorization = '';
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedAuthorization = new Headers(init?.headers).get('authorization') ?? '';
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    const transport = new ConnectorHttpTransport('https://erp.example.test/api/v1', fetchMock);
    const response = await transport.request('/api/v1/suppliers', 'opaque-access-token');
    assert.equal(response.status, 200);
    assert.equal(capturedUrl, 'https://erp.example.test/api/v1/suppliers');
    assert.equal(capturedAuthorization, 'Bearer opaque-access-token');
  });
});
