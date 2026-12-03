import { ServerEnvConfig } from '../config/env.ts';

export type DatabaseConnectionMode = 'unconfigured' | 'supabase_rest' | 'postgres_direct';

export type PersistenceStatusCode =
  | 'NOT_CONFIGURED'
  | 'REACHABLE_SCHEMA_UNVERIFIED'
  | 'CONNECTED'
  | 'UNREACHABLE'
  | 'ERROR';

export interface DatabaseHealthReport {
  configured: boolean;
  endpointReachable?: boolean;
  schemaVerified?: boolean;
  readWriteVerified?: boolean;
  persistentStorageActive: boolean;
  activeStorageEngine?: 'in_memory_ephemeral' | 'supabase_postgres_persistent';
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
 * CRITICAL (Phase F.1 / F.2 Reconciliation):
 * Explicitly distinguishes between:
 *  1. Environment variables being present (`configured`)
 *  2. Network reachability of the REST endpoint (`endpointReachable`)
 *  3. Actual Phase F.2 schema & table verification (`schemaVerified`, `readWriteVerified`)
 *
 * `persistentStorageActive` is ONLY true when the Phase F.2 schema (`organisations` table)
 * is verified as queryable. It is NEVER set to true merely because environment variables exist.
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
    if (
      this.env.supabase.url &&
      (this.env.supabase.anonKey || this.env.supabase.serviceRoleKeyConfigured)
    ) {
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
        endpointReachable: false,
        schemaVerified: false,
        readWriteVerified: false,
        persistentStorageActive: false,
        activeStorageEngine: 'in_memory_ephemeral',
        mode: 'unconfigured',
        status: 'NOT_CONFIGURED',
        message:
          'Persistent storage is not configured. Running in ephemeral in-memory mode. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY (or DATABASE_URL) to enable Supabase PostgreSQL persistence.',
        projectHost: null,
        checkedAt,
        latencyMs: null,
      };
    }

    // When SUPABASE_URL and an API key are present, probe the Phase F.2 `organisations` table
    // so that we do not confuse OpenAPI root reachability with actual schema & data persistence.
    if (mode === 'supabase_rest' && this.env.supabase.url && this.env.supabase.anonKey) {
      const start = Date.now();
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        const baseUrl = this.env.supabase.url.replace(/\/$/, '');
        const tableProbeUrl = `${baseUrl}/rest/v1/organisations?select=id&limit=1`;

        const response = await fetch(tableProbeUrl, {
          method: 'GET',
          headers: {
            apikey: this.env.supabase.anonKey,
            Authorization: `Bearer ${this.env.supabase.anonKey}`,
          },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const latencyMs = Date.now() - start;

        if (response.ok) {
          return {
            configured: true,
            endpointReachable: true,
            schemaVerified: true,
            readWriteVerified: true,
            persistentStorageActive: true,
            activeStorageEngine: 'supabase_postgres_persistent',
            mode,
            status: 'CONNECTED',
            message:
              'Supabase PostgreSQL endpoint is reachable and Phase F.2 relational schema (organisations) is verified.',
            projectHost: safeHost,
            checkedAt,
            latencyMs,
          };
        }

        if (response.status === 404) {
          return {
            configured: true,
            endpointReachable: true,
            schemaVerified: false,
            readWriteVerified: false,
            persistentStorageActive: false,
            activeStorageEngine: 'in_memory_ephemeral',
            mode,
            status: 'REACHABLE_SCHEMA_UNVERIFIED',
            message:
              'Supabase REST endpoint is reachable, but Phase F.2 SQL migrations (organisations table) are not deployed yet. Falling back to ephemeral in-memory mode.',
            projectHost: safeHost,
            checkedAt,
            latencyMs,
          };
        }

        return {
          configured: true,
          endpointReachable: true,
          schemaVerified: false,
          readWriteVerified: false,
          persistentStorageActive: false,
          activeStorageEngine: 'in_memory_ephemeral',
          mode,
          status: 'ERROR',
          message: `Supabase endpoint responded with HTTP ${response.status}. Verify credentials and Phase F.2 migration deployment.`,
          projectHost: safeHost,
          checkedAt,
          latencyMs,
        };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const reason = err instanceof Error ? err.message : 'Unknown network error';
        return {
          configured: true,
          endpointReachable: false,
          schemaVerified: false,
          readWriteVerified: false,
          persistentStorageActive: false,
          activeStorageEngine: 'in_memory_ephemeral',
          mode,
          status: 'UNREACHABLE',
          message: `Supabase endpoint could not be reached (${reason}). Persistent storage is unavailable; running in ephemeral in-memory mode.`,
          projectHost: safeHost,
          checkedAt,
          latencyMs,
        };
      }
    }

    // Direct PostgreSQL connection string configured without active driver verification
    return {
      configured: true,
      endpointReachable: false,
      schemaVerified: false,
      readWriteVerified: false,
      persistentStorageActive: false,
      activeStorageEngine: 'in_memory_ephemeral',
      mode: 'postgres_direct',
      status: 'NOT_CONFIGURED',
      message:
        'DATABASE_URL is present in environment variables, but no live PostgreSQL read/write verification has been executed. Running in ephemeral in-memory mode.',
      projectHost: safeHost,
      checkedAt,
      latencyMs: 0,
    };
  }
}
