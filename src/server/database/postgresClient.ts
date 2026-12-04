import crypto from 'node:crypto';
import pg from 'pg';
import { RequestIsolationContext } from '../../types/sandbox.ts';
import { ApiError } from '../middleware/errorHandler.ts';

export interface IPostgresQueryResult<TRow = Record<string, unknown>> {
  rows: TRow[];
  rowCount: number | null;
}

export interface IPostgresPoolClient {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<IPostgresQueryResult<TRow>>;
  release(destroy?: boolean): void;
}

export interface IPostgresPool {
  connect(): Promise<IPostgresPoolClient>;
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<IPostgresQueryResult<TRow>>;
  end?(): Promise<void>;
}

const DISALLOWED_PRIVILEGED_ROLES = new Set([
  'postgres',
  'supabase_admin',
  'nhost_admin',
  'rds_superuser',
  'cloudsqlsuperuser',
]);

export function validateNonSuperuserAppRole(roleName: string | undefined): string {
  const candidate = (roleName || 'procureiq_app').trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{1,62}$/.test(candidate)) {
    throw new ApiError(
      500,
      'INVALID_DATABASE_APP_ROLE',
      `Database application role "${candidate}" is not a valid PostgreSQL identifier.`
    );
  }
  if (DISALLOWED_PRIVILEGED_ROLES.has(candidate.toLowerCase())) {
    throw new ApiError(
      403,
      'RLS_BYPASS_ROLE_FORBIDDEN',
      `Database role "${candidate}" is a superuser/admin role and cannot be used for tenant-scoped queries.`
    );
  }
  return candidate;
}

/**
 * Converts a JWT `sub` claim (either a native RFC-4122 UUID or a symbolic user identifier)
 * into a canonical lowercase UUID for `public.users.auth_user_id`.
 */
export function deriveAuthUserUuidFromSubject(subject: string): string {
  const trimmed = subject.trim();
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      trimmed
    )
  ) {
    return trimmed.toLowerCase();
  }
  const digest = crypto
    .createHash('sha256')
    .update(`procureiq:jwt_sub:${trimmed}`)
    .digest('hex');
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `4${digest.slice(13, 16)}`,
    `a${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

/**
 * Deterministically derives a RFC-4122 v5-like UUID from a verified `authUserId` or
 * an organisation + actor identity when an explicit `auth_user_id` UUID is not supplied.
 */
export function deriveDeterministicAuthUserId(
  ctx: RequestIsolationContext,
  explicitUuid?: string
): string {
  if (explicitUuid && explicitUuid.trim().length > 0) {
    return deriveAuthUserUuidFromSubject(explicitUuid);
  }
  if (ctx.authUserId && ctx.authUserId.trim().length > 0) {
    return deriveAuthUserUuidFromSubject(ctx.authUserId);
  }
  const digest = crypto
    .createHash('sha256')
    .update(`procureiq:auth_uid:${ctx.orgId}:${ctx.actorIdentity}`)
    .digest('hex');
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `4${digest.slice(13, 16)}`,
    `a${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

export function createNodePgPool(
  connectionString: string,
  options: { max?: number; connectionTimeoutMillis?: number } = {}
): IPostgresPool {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 3000,
    idleTimeoutMillis: 10000,
  });

  return {
    async connect(): Promise<IPostgresPoolClient> {
      const client = await pool.connect();
      return {
        async query<TRow = Record<string, unknown>>(
          sql: string,
          params?: unknown[]
        ): Promise<IPostgresQueryResult<TRow>> {
          const res = await client.query(sql, params);
          return {
            rows: (res.rows ?? []) as TRow[],
            rowCount: res.rowCount ?? null,
          };
        },
        release(destroy?: boolean): void {
          client.release(destroy);
        },
      };
    },
    async query<TRow = Record<string, unknown>>(
      sql: string,
      params?: unknown[]
    ): Promise<IPostgresQueryResult<TRow>> {
      const res = await pool.query(sql, params);
      return {
        rows: (res.rows ?? []) as TRow[],
        rowCount: res.rowCount ?? null,
      };
    },
    async end(): Promise<void> {
      await pool.end();
    },
  };
}

export interface TenantTransactionOptions {
  appRole?: string;
  authUserId?: string;
}

/**
 * Executes a callback inside an explicit PostgreSQL transaction (`BEGIN` ... `COMMIT` / `ROLLBACK`)
 * with:
 *  1. Dedicated non-superuser role activation (`SET LOCAL ROLE <appRole>`) and runtime verification
 *     that the active role has neither `rolsuper` nor `rolbypassrls`.
 *  2. Parameterised transaction-local (`is_local = true`) tenant context variables:
 *     - `request.jwt.claim.sub` (consumed by `auth.uid()` in RLS policies)
 *     - `procureiq.org_id`
 *     - `procureiq.user_role`
 *     - `procureiq.environment_scope`
 *     - `procureiq.actor_identity`
 *  3. Guaranteed `ROLLBACK` on error, followed by `RESET ALL` and `client.release()` in `finally`
 *     so pooled connections can NEVER leak tenant context between requests.
 */
export async function executeTenantScopedTransaction<T>(
  pool: IPostgresPool,
  ctx: RequestIsolationContext,
  options: TenantTransactionOptions,
  fn: (client: IPostgresPoolClient) => Promise<T>
): Promise<T> {
  const appRole = validateNonSuperuserAppRole(options.appRole);
  const authUserId = deriveDeterministicAuthUserId(ctx, options.authUserId);
  let client: IPostgresPoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unable to acquire database connection';
    const sanitizedMsg = rawMsg.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgresql://[REDACTED]');
    throw new ApiError(
      503,
      'DATABASE_CONNECTION_FAILED',
      `Database connection could not be established (${sanitizedMsg}).`
    );
  }
  let committed = false;

  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${appRole}`);

    const rolePrivilegeCheck = await client.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls
       FROM pg_roles
       WHERE rolname = current_user
       LIMIT 1`
    );

    const activeRole = rolePrivilegeCheck.rows[0];
    if (activeRole && (activeRole.rolsuper || activeRole.rolbypassrls)) {
      throw new ApiError(
        403,
        'RLS_BYPASS_ROLE_FORBIDDEN',
        `Active database role "${activeRole.rolname}" has superuser (${String(
          activeRole.rolsuper
        )}) or BYPASSRLS (${String(
          activeRole.rolbypassrls
        )}) privileges. Tenant queries must run under a dedicated non-superuser role without BYPASSRLS.`
      );
    }

    const jwtClaimsJson = JSON.stringify({
      sub: authUserId,
      role: 'authenticated',
      org_id: ctx.orgId,
      procureiq_role: ctx.actorRole,
      'https://hasura.io/jwt/claims': {
        'x-hasura-user-id': authUserId,
        'x-hasura-default-role': ctx.actorRole,
        'x-hasura-org-id': ctx.orgId,
      },
    });

    await client.query(
      `SELECT
         set_config('request.jwt.claim.sub', $1, true),
         set_config('request.jwt.claims', $2, true),
         set_config('procureiq.org_id', $3, true),
         set_config('procureiq.user_role', $4, true),
         set_config('procureiq.environment_scope', $5, true),
         set_config('procureiq.actor_identity', $6, true),
         set_config('procureiq.auth_user_id', $1, true)`,
      [
        authUserId,
        jwtClaimsJson,
        ctx.orgId,
        ctx.actorRole,
        ctx.environmentScope,
        ctx.actorIdentity,
      ]
    );

    const result = await fn(client);
    await client.query('COMMIT');
    committed = true;
    return result;
  } catch (err) {
    if (!committed) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore secondary rollback failure; rethrow primary error
      }
    }
    throw err;
  } finally {
    try {
      await client.query('RESET ALL');
    } catch {
      // Ignore reset errors on broken connections
    }
    client.release();
  }
}
