import express, { Express } from 'express';
import { ServerEnvConfig, loadAndValidateEnv } from './config/env.ts';
import { IDatabaseAdapter, SupabasePostgresAdapter } from './database/supabaseAdapter.ts';
import { IPostgresPool } from './database/postgresClient.ts';
import { SystemRepository } from './repositories/systemRepository.ts';
import {
  createStorageBoundaryRegistry,
  StorageBoundaryRegistry,
} from './repositories/storageRepositories.ts';
import {
  createPhaseF2RepositoryRegistry,
  IPhaseF2RepositoryRegistry,
} from './repositories/f2ProcurementRepositories.ts';
import {
  IPrivateBinaryObjectStore,
  PostgresPhaseF2RepositoryRegistry,
} from './repositories/postgresPhaseF2Repositories.ts';
import { HealthService } from './services/healthService.ts';
import { SandboxService } from './services/sandboxService.ts';
import { PhaseF2ProcurementService } from './services/f2ProcurementService.ts';
import { HealthController } from './controllers/healthController.ts';
import { createApiRouter } from './routes/apiRouter.ts';
import { ApiError, globalErrorHandler } from './middleware/errorHandler.ts';
import { createIsolationMiddleware } from './middleware/isolationGuard.ts';

export interface CreateAppOptions {
  env?: ServerEnvConfig;
  pgPool?: IPostgresPool;
  objectStore?: IPrivateBinaryObjectStore;
  dbAdapter?: IDatabaseAdapter;
  storageRegistry?: StorageBoundaryRegistry;
  f2Repositories?: IPhaseF2RepositoryRegistry;
  /**
   * When true, automatically creates a live `pg.Pool` from `env.postgres.connectionString`
   * if `pgPool` is not provided. Defaults to `true` when `env.nodeEnv !== 'test'`.
   */
  autoCreatePoolFromEnv?: boolean;
  /**
   * Explicit flag strictly for isolated unit tests (e.g. JWT auth middleware tests)
   * that run under `NODE_ENV=production` without a database pool. Never set by server runtime.
   */
  allowInMemoryInProductionForTests?: boolean;
}

export function createApiApp(options: CreateAppOptions = {}): {
  app: Express;
  env: ServerEnvConfig;
  pgPool: IPostgresPool | undefined;
  dbAdapter: IDatabaseAdapter;
  storageRegistry: StorageBoundaryRegistry;
  sandboxService: SandboxService;
  f2Repositories: IPhaseF2RepositoryRegistry;
  f2Service: PhaseF2ProcurementService;
  close: () => Promise<void>;
} {
  const env = options.env ?? loadAndValidateEnv();

  if (
    options.f2Repositories &&
    !(options.f2Repositories instanceof PostgresPhaseF2RepositoryRegistry) &&
    env.nodeEnv === 'production' &&
    !options.allowInMemoryInProductionForTests
  ) {
    throw new ApiError(
      503,
      'PRODUCTION_IN_MEMORY_FALLBACK_FORBIDDEN',
      'Production runtime cannot use ephemeral in-memory repositories. Configure a valid Supabase PostgreSQL DATABASE_URL.'
    );
  }

  const f2Repositories =
    options.f2Repositories ??
    createPhaseF2RepositoryRegistry({
      env,
      pgPool: options.pgPool,
      objectStore: options.objectStore,
      autoCreatePoolFromEnv: options.autoCreatePoolFromEnv,
      allowInMemoryInProductionForTests: options.allowInMemoryInProductionForTests,
    });

  const isPostgresBound = f2Repositories instanceof PostgresPhaseF2RepositoryRegistry;
  const boundPool =
    options.pgPool ??
    (isPostgresBound ? f2Repositories.getPool() : undefined);
  const activeObjectStoreImplementation = isPostgresBound
    ? f2Repositories.documentVault.getActiveObjectStoreImplementation()
    : 'InMemoryPrivateBinaryObjectStore';

  const dbAdapter =
    options.dbAdapter ??
    new SupabasePostgresAdapter(env, {
      pgPool: boundPool,
      postgresRepositoryBound: isPostgresBound,
      executeLiveReadWriteProbe: isPostgresBound,
      activeObjectStoreImplementation,
    });
  const storageRegistry = options.storageRegistry ?? createStorageBoundaryRegistry();

  const systemRepository = new SystemRepository(dbAdapter);
  const healthService = new HealthService(systemRepository, env);
  const healthController = new HealthController(healthService);
  const sandboxService = new SandboxService(storageRegistry);
  const f2Service = new PhaseF2ProcurementService(f2Repositories, dbAdapter);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));
  app.use(
    createIsolationMiddleware(undefined, {
      nodeEnv: env.nodeEnv,
      jwtSecret: env.nhost.jwtSecret ?? undefined,
      jwtPublicKeyPem: env.nhost.jwtPublicKeyPem ?? undefined,
      expectedIssuer: env.nhost.jwtIssuer ?? undefined,
      expectedAudience: env.nhost.jwtAudience ?? undefined,
      organisationsRepository: f2Repositories.organisations,
    })
  );

  app.use(
    '/api',
    createApiRouter(
      healthController,
      sandboxService,
      storageRegistry,
      f2Service,
      f2Repositories,
      boundPool,
      env.postgres.appRole
    )
  );
  app.use(globalErrorHandler);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (boundPool && typeof boundPool.end === 'function') {
      await boundPool.end();
    }
  };

  return {
    app,
    env,
    pgPool: boundPool,
    dbAdapter,
    storageRegistry,
    sandboxService,
    f2Repositories,
    f2Service,
    close,
  };
}
