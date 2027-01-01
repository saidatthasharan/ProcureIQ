import { ApiError } from '../middleware/errorHandler.ts';

export interface ConnectorRequestContext {
  orgId: string;
  environmentScope: 'operational' | 'sandbox' | 'ai_lab';
  actorIdentity: string;
}

export interface ConnectorHealthResult {
  connectorId: string;
  authenticated: boolean;
  remoteReachable: boolean;
  checkedAt: string;
  detail: string;
}

export interface ConnectorAdapter {
  readonly connectorId: string;
  checkHealth(context: ConnectorRequestContext): Promise<ConnectorHealthResult>;
}

export interface OAuthClientCredentials {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scopes?: string[];
}

export interface AccessToken {
  value: string;
  expiresAt: number;
}

export type FetchLike = typeof fetch;

/**
 * Minimal OAuth2 client-credentials token provider.
 * Tokens are cached in process memory only and are never returned by API handlers.
 * Provider-specific consent, refresh, PKCE and tenant authorization flows are not
 * implied by this client-credentials helper.
 */
export class OAuth2ClientCredentialsProvider {
  readonly #tokenUrl: URL;
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #scopes: string[];
  readonly #fetch: FetchLike;
  #cached: AccessToken | null = null;

  constructor(credentials: OAuthClientCredentials, fetchImpl: FetchLike = fetch) {
    let parsed: URL;
    try {
      parsed = new URL(credentials.tokenUrl);
    } catch {
      throw new ApiError(500, 'OAUTH_TOKEN_URL_INVALID', 'OAuth token endpoint must be a valid HTTPS URL.');
    }
    if (parsed.protocol !== 'https:') {
      throw new ApiError(500, 'OAUTH_TOKEN_URL_INSECURE', 'OAuth token endpoint must use HTTPS.');
    }
    if (!credentials.clientId.trim() || !credentials.clientSecret.trim()) {
      throw new ApiError(500, 'OAUTH_CREDENTIALS_MISSING', 'OAuth client credentials are incomplete.');
    }
    this.#tokenUrl = parsed;
    this.#clientId = credentials.clientId;
    this.#clientSecret = credentials.clientSecret;
    this.#scopes = credentials.scopes ?? [];
    this.#fetch = fetchImpl;
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.#cached && this.#cached.expiresAt > Date.now() + 60_000) {
      return this.#cached.value;
    }
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.#clientId,
      client_secret: this.#clientSecret,
    });
    if (this.#scopes.length) body.set('scope', this.#scopes.join(' '));

    let response: Response;
    try {
      response = await this.#fetch(this.#tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body,
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
    } catch {
      throw new ApiError(502, 'OAUTH_TOKEN_ENDPOINT_UNAVAILABLE', 'OAuth token endpoint could not be reached.');
    }
    if (!response.ok) {
      throw new ApiError(502, 'OAUTH_TOKEN_REQUEST_FAILED', 'OAuth token request was rejected by the provider.');
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ApiError(502, 'OAUTH_TOKEN_RESPONSE_INVALID', 'OAuth provider returned an invalid token response.');
    }
    const token = payload as { access_token?: unknown; expires_in?: unknown; token_type?: unknown };
    if (typeof token.access_token !== 'string' || token.access_token.length < 8) {
      throw new ApiError(502, 'OAUTH_TOKEN_RESPONSE_INVALID', 'OAuth provider response did not contain a valid access token.');
    }
    const expiresIn = typeof token.expires_in === 'number' && Number.isFinite(token.expires_in)
      ? Math.max(60, Math.min(token.expires_in, 86_400))
      : 3_600;
    this.#cached = { value: token.access_token, expiresAt: Date.now() + expiresIn * 1000 };
    return this.#cached.value;
  }

  clear(): void {
    this.#cached = null;
  }
}

/**
 * Shared HTTP boundary for provider adapters. The caller must pass an already
 * validated provider base URL and a server-only bearer token. Redirects are
 * rejected to prevent credentials being forwarded to a different host.
 */
export class ConnectorHttpTransport {
  readonly #baseUrl: URL;
  readonly #fetch: FetchLike;
  constructor(baseUrl: string, fetchImpl: FetchLike = fetch) {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new ApiError(500, 'CONNECTOR_BASE_URL_INVALID', 'Connector base URL is invalid.');
    }
    if (parsed.protocol !== 'https:') {
      throw new ApiError(500, 'CONNECTOR_BASE_URL_INSECURE', 'Live connector base URLs must use HTTPS.');
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash || ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(parsed.hostname.toLowerCase()) || parsed.hostname.toLowerCase().endsWith('.localhost') || parsed.hostname.toLowerCase().endsWith('.local')) {
      throw new ApiError(500, 'CONNECTOR_BASE_URL_INVALID', 'Connector base URL must not contain credentials, query parameters or fragments.');
    }
    this.#baseUrl = parsed;
    this.#fetch = fetchImpl;
  }

  async request(path: string, accessToken: string, init: RequestInit = {}): Promise<Response> {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('..') || path.includes('\\\\')) {
      throw new ApiError(400, 'CONNECTOR_PATH_INVALID', 'Connector API path must be an absolute path within the configured provider base URL.');
    }
    if (!accessToken.trim()) {
      throw new ApiError(401, 'CONNECTOR_TOKEN_MISSING', 'A server-side access token is required.');
    }
    const target = new URL(path, this.#baseUrl);
    const basePath = this.#baseUrl.pathname.replace(/\\/+$/, '');\n    if (target.origin !== this.#baseUrl.origin || !(target.pathname === basePath || target.pathname.startsWith(basePath + '/'))) {
      throw new ApiError(400, 'CONNECTOR_PATH_INVALID', 'Connector request attempted to leave the configured provider base path.');
    }
    try {
      return await this.#fetch(target, {
        ...init,
        headers: {
          accept: 'application/json',
          ...(init.headers ?? {}),
          authorization: `Bearer ${accessToken}`,
        },
        signal: init.signal ?? AbortSignal.timeout(15_000),
        redirect: 'error',
      });
    } catch {
      throw new ApiError(502, 'CONNECTOR_REQUEST_FAILED', 'Provider request failed or timed out. Sensitive request details were suppressed.');
    }
  }
}
