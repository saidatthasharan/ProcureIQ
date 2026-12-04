import { DatabaseProvider, ServerEnvConfig } from '../config/env.ts';
import { REQUIRED_PHASE_F2_TABLES } from './migrationRegistry.ts';
import { IPostgresPool, validateNonSuperuserAppRole } from './postgresClient.ts';

export type DatabaseConnectionMode =
  | 'unconfigured'
  | 'supabase_rest'
  | 'postgres_direct'
  | 'nhost_postgres_direct';

export type PersistenceStatusCode =
  | 'NOT_CONFIGURED'
  | 'REACHABLE_SCHEMA_UNVERIFIED'
  | 'SCHEMA_VERIFIED_READ_WRITE_UNVERIFIED'
  | 'CONNECTED'
  | 'UNREACHABLE'
  | 'ERROR';

export type ActiveRepositoryImplementation =
  | 'PostgresPhaseF2RepositoryRegistry'
  | 'InMemoryPhaseF2RepositoryRegistry';

export type ActiveObjectStoreImplementation =
  | 'NhostPrivateBinaryObjectStore'
  | 'SupabasePrivateBinaryObjectStore'
  | 'InMemoryPrivateBinaryObjectStore';

export interface DatabaseHealthReport {
  configured: boolean;
  provider?: DatabaseProvider;
  endpointReachable: boolean;
  schemaVerified: boolean;
  verifiedTablesCount?: number;
  readWriteVerified: boolean;
  postgresRepositoryBound: boolean;
  activeRepositoryImplementation?: ActiveRepositoryImplementation;
  activeObjectStoreImplementation?: ActiveObjectStoreImplementation;
  persistentStorageActive: boolean;
  activeStorageEngine:
    | 'in_memory_ephemeral'
    | 'supabase_postgres_persistent'
    | 'nhost_postgres_persistent'
    | 'postgres_persistent';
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

export interface SupabaseAdapterOptions {
  /**
   * Optional PostgreSQL connection pool for PostgreSQL-native health checks
   * (`postgres` / `nhost` / direct `supabase` PostgreSQL connections).
   */
  pgPool?: IPostgresPool | null;
  /**
   * True ONLY when operational repositories are bound to `PostgresPhaseF2RepositoryRegistry`
   * and transactional read/write persistence has been verified.
   * Defaults to false while repositories run on `InMemoryPhaseF2RepositoryRegistry`.
   */
  postgresRepositoryBound?: boolean;
  readWriteVerified?: boolean;
  /**
   * When true alongside a bound `pgPool` and `postgresRepositoryBound=true`,
   * executes a live transactional read/write probe inside `checkHealth()`.
   */
  executeLiveReadWriteProbe?: boolean;
  activeObjectStoreImplementation?: ActiveObjectStoreImplementation;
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
 * Provider-Neutral & Supabase-Compatible PostgreSQL Connection Abstraction.
 *
 * CRITICAL (Phase F.3 Persistence Honesty & 4-State Truth Table):
 * Explicitly distinguishes between four operational states:
 *  State 1 — In-memory development mode (`NOT_CONFIGURED`):
 *    `configured=false`, `endpointReachable=false`, `schemaVerified=false`,
 *    `readWriteVerified=false`, `persistentStorageActive=false`,
 *    `activeStorageEngine='in_memory_ephemeral'`.
 *  State 2 — Database credentials present & endpoint reachable, but 26-table schema not verified (`REACHABLE_SCHEMA_UNVERIFIED`):
 *    `configured=true`, `endpointReachable=true`, `schemaVerified=false`, `readWriteVerified=false`,
 *    `persistentStorageActive=false`, `activeStorageEngine='in_memory_ephemeral'`.
 *  State 3 — Schema verified, but read/write or PostgreSQL repository binding not verified (`SCHEMA_VERIFIED_READ_WRITE_UNVERIFIED`):
 *    `configured=true`, `endpointReachable=true`, `schemaVerified=true`,
 *    `readWriteVerified=false`, `persistentStorageActive=false`,
 *    `activeStorageEngine='in_memory_ephemeral'`.
 *  State 4 — Fully verified PostgreSQL persistence (`CONNECTED`):
 *    `configured=true`, `endpointReachable=true`, `schemaVerified=true`,
 *    `readWriteVerified=true`, `postgresRepositoryBound=true`,
 *    `persistentStorageActive=true`, `activeStorageEngine='supabase_postgres_persistent'`.
 */
export class SupabasePostgresAdapter implements IDatabaseAdapter {
  private readonly env: ServerEnvConfig;
  private readonly pgPool: IPostgresPool | null;
  private readonly postgresRepositoryBound: boolean;
  private readonly readWriteVerifiedOverride: boolean;
  private readonly executeLiveReadWriteProbe: boolean;
  private readonly activeObjectStoreImplementation: ActiveObjectStoreImplementation;

  constructor(env: ServerEnvConfig, options: SupabaseAdapterOptions = {}) {
    this.env = env;
    this.pgPool = options.pgPool ?? null;
    this.postgresRepositoryBound = Boolean(options.postgresRepositoryBound);
    this.readWriteVerifiedOverride = Boolean(options.readWriteVerified);
    this.executeLiveReadWriteProbe = Boolean(options.executeLiveReadWriteProbe);
    this.activeObjectStoreImplementation =
      options.activeObjectStoreImplementation ??
      (this.env.databaseProvider === 'nhost' &&
      this.env.nhost.storageUrl &&
      this.env.nhost.adminSecretConfigured
        ? 'NhostPrivateBinaryObjectStore'
        : this.env.supabase.url && this.env.supabase.serviceRoleKeyConfigured
          ? 'SupabasePrivateBinaryObjectStore'
          : this.env.nhost.storageUrl && this.env.nhost.adminSecretConfigured
            ? 'NhostPrivateBinaryObjectStore'
            : 'InMemoryPrivateBinaryObjectStore');
  }

  public isConfigured(): boolean {
    return (
      Boolean(this.pgPool) ||
      this.env.supabase.configured ||
      this.env.postgres.configured ||
      (this.env.databaseProvider === 'nhost' && this.env.nhost.configured)
    );
  }

  public getConnectionMode(): DatabaseConnectionMode {
    if (!this.isConfigured()) {
      return 'unconfigured';
    }
    if (this.pgPool) {
      return this.env.databaseProvider === 'nhost'
        ? 'nhost_postgres_direct'
        : 'postgres_direct';
    }
    if (
      this.env.supabase.url &&
      (this.env.supabase.anonKey || this.env.supabase.serviceRoleKeyConfigured)
    ) {
      return 'supabase_rest';
    }
    if (this.env.databaseProvider === 'nhost') {
      return 'nhost_postgres_direct';
    }
    return 'postgres_direct';
  }

  public async checkHealth(): Promise<DatabaseHealthReport> {
    const checkedAt = new Date().toISOString();
    const mode = this.getConnectionMode();
    const provider = this.env.databaseProvider;
    const activeRepositoryImplementation: ActiveRepositoryImplementation =
      this.postgresRepositoryBound
        ? 'PostgresPhaseF2RepositoryRegistry'
        : 'InMemoryPhaseF2RepositoryRegistry';
    const activeObjectStoreImplementation: ActiveObjectStoreImplementation =
      this.activeObjectStoreImplementation;
    const safeHost =
      extractSafeHost(this.env.postgres.connectionString) ||
      extractSafeHost(this.env.supabase.url) ||
      extractSafeHost(this.env.nhost.graphqlUrl) ||
      (this.env.nhost.subdomain && this.env.nhost.region
        ? `${this.env.nhost.subdomain}.db.${this.env.nhost.region}.nhost.run`
        : null);

    // State 1: In-memory development mode (no database credentials configured)
    if (!this.isConfigured()) {
      return {
        configured: false,
        provider,
        endpointReachable: false,
        schemaVerified: false,
        verifiedTablesCount: 0,
        readWriteVerified: false,
        postgresRepositoryBound: false,
        activeRepositoryImplementation: 'InMemoryPhaseF2RepositoryRegistry',
        persistentStorageActive: false,
        activeStorageEngine: 'in_memory_ephemeral',
        mode: 'unconfigured',
        status: 'NOT_CONFIGURED',
        message:
          'Persistent storage is not configured. Running in ephemeral in-memory mode. Set DATABASE_URL (or SUPABASE_URL + key) to enable Supabase PostgreSQL persistence.',
        projectHost: null,
        checkedAt,
        latencyMs: null,
      };
    }

    // Path A: Native PostgreSQL Driver Health Check (when a live or test pgPool is attached)
    if (this.pgPool) {
      const start = Date.now();
      try {
        // 1. Connectivity probe
        await this.pgPool.query('SELECT 1 AS ok');

        // 2. Catalog introspection for all 26 required Phase F.2 tables
        const schemaRes = await this.pgPool.query<{ table_name: string }>(
          `SELECT table_name
           FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = ANY($1::text[])`,
          [[...REQUIRED_PHASE_F2_TABLES]]
        );
        const verifiedTablesCount = schemaRes.rows.length;
        const schemaVerified =
          verifiedTablesCount >= REQUIRED_PHASE_F2_TABLES.length;
        const latencyMs = Date.now() - start;

        // State 2: PostgreSQL reachable, but Phase F.2 26-table schema is missing or incomplete
        if (!schemaVerified) {
          return {
            configured: true,
            provider,
            endpointReachable: true,
            schemaVerified: false,
            verifiedTablesCount,
            readWriteVerified: false,
            postgresRepositoryBound: false,
            activeRepositoryImplementation,
            persistentStorageActive: false,
            activeStorageEngine: 'in_memory_ephemeral',
            mode,
            status: 'REACHABLE_SCHEMA_UNVERIFIED',
            message: `PostgreSQL database (${provider}) is reachable, but only ${verifiedTablesCount}/${REQUIRED_PHASE_F2_TABLES.length} Phase F.2 tables are deployed. Falling back to ephemeral in-memory mode.`,
            projectHost: safeHost,
            checkedAt,
            latencyMs,
          };
        }

        // 3. Optional live transactional read/write + non-superuser role probe
        let liveProbePassed = this.readWriteVerifiedOverride;
        if (!liveProbePassed && this.executeLiveReadWriteProbe) {
          const client = await this.pgPool.connect();
          try {
            const appRole = validateNonSuperuserAppRole(this.env.postgres.appRole);
            await client.query('BEGIN');
            await client.query(`SET LOCAL ROLE ${appRole}`);
            await client.query(
              `SELECT set_config('procureiq.health_probe', $1, true)`,
              ['verified']
            );
            await client.query('ROLLBACK');
            liveProbePassed = true;
          } catch {
            try {
              await client.query('ROLLBACK');
            } catch {
              // ignore
            }
            liveProbePassed = false;
          } finally {
            try {
              await client.query('RESET ALL');
            } catch {
              // ignore
            }
            client.release();
          }
        }

        const isFullyBoundAndVerified =
          this.postgresRepositoryBound && liveProbePassed;

        // State 4: Fully verified PostgreSQL persistence
        if (isFullyBoundAndVerified) {
          const resolvedEngine =
            provider === 'nhost'
              ? 'nhost_postgres_persistent'
              : 'supabase_postgres_persistent';
          return {
            configured: true,
            provider,
            endpointReachable: true,
            schemaVerified: true,
            verifiedTablesCount,
            readWriteVerified: true,
            postgresRepositoryBound: true,
            activeRepositoryImplementation: 'PostgresPhaseF2RepositoryRegistry',
            activeObjectStoreImplementation,
            persistentStorageActive: true,
            activeStorageEngine: resolvedEngine,
            mode,
            status: 'CONNECTED',
            message: `PostgreSQL database (${provider}) is reachable, all ${verifiedTablesCount} Phase F.2 tables are verified, and persistent read/write repositories are active.`,
            projectHost: safeHost,
            checkedAt,
            latencyMs,
          };
        }

        // State 3: Schema verified via PostgreSQL catalog, but read/write or PostgresPhaseF2RepositoryRegistry binding not active
        return {
          configured: true,
          provider,
          endpointReachable: true,
          schemaVerified: true,
          verifiedTablesCount,
          readWriteVerified: false,
          postgresRepositoryBound: this.postgresRepositoryBound,
          activeRepositoryImplementation,
          persistentStorageActive: false,
          activeStorageEngine: 'in_memory_ephemeral',
          mode,
          status: 'SCHEMA_VERIFIED_READ_WRITE_UNVERIFIED',
          message: `PostgreSQL database (${provider}) and all ${verifiedTablesCount} Phase F.2 tables are verified (schemaVerified=true), but transactional read/write persistence and PostgreSQL repository bindings are not active. Running in ephemeral in-memory mode.`,
          projectHost: safeHost,
          checkedAt,
          latencyMs,
        };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const rawReason =
          err instanceof Error ? err.message : 'Unknown PostgreSQL driver error';
        const reason = rawReason.replace(
          /postgres(?:ql)?:\/\/[^\s"']+/gi,
          'postgresql://[REDACTED]'
        );
        return {
          configured: true,
          provider,
          endpointReachable: false,
          schemaVerified: false,
          verifiedTablesCount: 0,
          readWriteVerified: false,
          postgresRepositoryBound: this.postgresRepositoryBound,
          activeRepositoryImplementation,
          persistentStorageActive: false,
          activeStorageEngine: 'in_memory_ephemeral',
          mode,
          status: 'UNREACHABLE',
          message: `PostgreSQL database (${provider}) could not be reached (${reason}). Persistent storage is unavailable.`,
          projectHost: safeHost,
          checkedAt,
          latencyMs,
        };
      }
    }

    // Path B: When SUPABASE_URL and an API key are present without a direct pgPool, probe the Phase F.2 `organisations` table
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
          const isFullyBoundAndVerified =
            this.postgresRepositoryBound && this.readWriteVerifiedOverride;

          // State 4: Fully verified Supabase persistence (schema + read/write + bound repositories)
          if (isFullyBoundAndVerified) {
            return {
              configured: true,
              provider,
              endpointReachable: true,
              schemaVerified: true,
              readWriteVerified: true,
              postgresRepositoryBound: true,
              activeRepositoryImplementation: 'PostgresPhaseF2RepositoryRegistry',
        activeObjectStoreImplementation,
              persistentStorageActive: true,
              activeStorageEngine: 'supabase_postgres_persistent',
              mode,
              status: 'CONNECTED',
              message:
                'Supabase PostgreSQL endpoint is reachable, Phase F.2 relational schema is verified, and persistent read/write repositories are active.',
              projectHost: safeHost,
              checkedAt,
              latencyMs,
            };
          }

          // State 3: Schema verified via REST probe, but read/write persistence or PostgreSQL repositories are not yet bound
          return {
            configured: true,
            provider,
            endpointReachable: true,
            schemaVerified: true,
            readWriteVerified: false,
            postgresRepositoryBound: this.postgresRepositoryBound,
            activeRepositoryImplementation,
            persistentStorageActive: false,
            activeStorageEngine: 'in_memory_ephemeral',
            mode,
            status: 'SCHEMA_VERIFIED_READ_WRITE_UNVERIFIED',
            message:
              'Supabase REST endpoint and organisations table are reachable (schemaVerified=true), but transactional read/write persistence and PostgreSQL repository bindings are not active. Running in ephemeral in-memory mode.',
            projectHost: safeHost,
            checkedAt,
            latencyMs,
          };
        }

        // State 2: Endpoint reachable, credentials present, but Phase F.2 schema tables not deployed (HTTP 404)
        if (response.status === 404) {
          return {
            configured: true,
            provider,
            endpointReachable: true,
            schemaVerified: false,
            readWriteVerified: false,
            postgresRepositoryBound: false,
            activeRepositoryImplementation,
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
          provider,
          endpointReachable: true,
          schemaVerified: false,
          readWriteVerified: false,
          postgresRepositoryBound: false,
          activeRepositoryImplementation,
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
          provider,
          endpointReachable: false,
          schemaVerified: false,
          readWriteVerified: false,
          postgresRepositoryBound: false,
          activeRepositoryImplementation,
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

    // Direct PostgreSQL connection string configured in env without an attached active driver pool:
    // Never claim CONNECTED merely because DATABASE_URL or NHOST_POSTGRES_URL exists in env.
    return {
      configured: true,
      provider,
      endpointReachable: false,
      schemaVerified: false,
      readWriteVerified: false,
      postgresRepositoryBound: false,
      activeRepositoryImplementation: 'InMemoryPhaseF2RepositoryRegistry',
      persistentStorageActive: false,
      activeStorageEngine: 'in_memory_ephemeral',
      mode,
      status: 'NOT_CONFIGURED',
      message:
        'DATABASE_URL is present in environment variables, but no live PostgreSQL driver pool or read/write verification has been executed. Running in ephemeral in-memory mode.',
      projectHost: safeHost,
      checkedAt,
      latencyMs: 0,
    };
  }
}

export { SupabasePostgresAdapter as ProviderNeutralDatabaseAdapter };
