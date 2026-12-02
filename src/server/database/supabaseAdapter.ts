import { ServerEnvConfig } from '../config/env.ts';

export type DatabaseConnectionMode = 'unconfigured' | 'supabase_rest' | 'postgres_direct';

export type PersistenceStatusCode = 'NOT_CONFIGURED' | 'CONNECTED' | 'UNREACHABLE' | 'ERROR';

export interface DatabaseHealthReport {
  configured: boolean;
  persistentStorageActive: boolean;
  mode: DatabaseConnectionMode;
  status: PersistenceStatusCode;
  message: string;
  projectHost: string | null;
  checkedAt: string;
  latencyMs: number | null;
}

export interface IDatabaseAdapter {
  isConfigured(): boolean;
  getConnectionMode(): DatabaseConnectionMode;
  checkHealth(): Promise<DatabaseHealthReport>;
}

function extractSafeHost(urlStr: string | null): string | null {
  if (!urlStr) return null;
  try {
    const parsed = new URL(urlStr);
    return parsed.host;
  } catch {
    return null;
  }
}

/**
 * Supabase PostgreSQL Connection Abstraction.
 *
 * Explicitly reports when persistent storage is not configured rather than
 * silently pretending in-memory data is persisted. Never exposes service-role
 * keys or connection strings in health or API responses.
 */
export class SupabasePostgresAdapter implements IDatabaseAdapter {
  private readonly env: ServerEnvConfig;

  constructor(env: ServerEnvConfig) {
    this.env = env;
  }

  public isConfigured(): boolean {
    return this.env.supabase.configured;
  }

  public getConnectionMode(): DatabaseConnectionMode {
    if (!this.env.supabase.configured) {
      return 'unconfigured';
    }
    if (this.env.supabase.url && (this.env.supabase.anonKey || this.env.supabase.serviceRoleKeyConfigured)) {
      return 'supabase_rest';
    }
    return 'postgres_direct';
  }

  public async checkHealth(): Promise<DatabaseHealthReport> {
    const checkedAt = new Date().toISOString();
    const mode = this.getConnectionMode();
    const safeHost = extractSafeHost(this.env.supabase.url);

    if (!this.isConfigured()) {
      return {
        configured: false,
        persistentStorageActive: false,
        mode: 'unconfigured',
        status: 'NOT_CONFIGURED',
        message:
          'Persistent storage is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY (or DATABASE_URL) to enable Supabase PostgreSQL persistence.',
        projectHost: null,
        checkedAt,
        latencyMs: null,
      };
    }

    // When SUPABASE_URL and an API key are present, perform a lightweight reachability probe
    // against the Supabase REST OpenAPI root without exposing credentials.
    if (mode === 'supabase_rest' && this.env.supabase.url && this.env.supabase.anonKey) {
      const start = Date.now();
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        const response = await fetch(`${this.env.supabase.url.replace(/\/$/, '')}/rest/v1/`, {
          method: 'HEAD',
          headers: {
            apikey: this.env.supabase.anonKey,
          },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const latencyMs = Date.now() - start;

        if (response.ok || response.status === 200 || response.status === 401 || response.status === 404) {
          return {
            configured: true,
            persistentStorageActive: response.ok,
            mode,
            status: response.ok ? 'CONNECTED' : 'ERROR',
            message: response.ok
              ? 'Supabase PostgreSQL REST endpoint is reachable and authenticated.'
              : `Supabase endpoint responded with HTTP ${response.status}. Verify SUPABASE_ANON_KEY and schema deployment.`,
            projectHost: safeHost,
            checkedAt,
            latencyMs,
          };
        }

        return {
          configured: true,
          persistentStorageActive: false,
          mode,
          status: 'ERROR',
          message: `Supabase endpoint returned unexpected status HTTP ${response.status}.`,
          projectHost: safeHost,
          checkedAt,
          latencyMs,
        };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const reason = err instanceof Error ? err.message : 'Unknown network error';
        return {
          configured: true,
          persistentStorageActive: false,
          mode,
          status: 'UNREACHABLE',
          message: `Supabase endpoint could not be reached (${reason}). Persistent storage is currently unavailable.`,
          projectHost: safeHost,
          checkedAt,
          latencyMs,
        };
      }
    }

    // Direct PostgreSQL connection string configured
    return {
      configured: true,
      persistentStorageActive: false,
      mode: 'postgres_direct',
      status: 'NOT_CONFIGURED',
      message:
        'DATABASE_URL is set, but SUPABASE_URL / SUPABASE_ANON_KEY REST credentials are not yet active for Phase F.1 connection probing.',
      projectHost: safeHost,
      checkedAt,
      latencyMs: 0,
    };
  }
}
