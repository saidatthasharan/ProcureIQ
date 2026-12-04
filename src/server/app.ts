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
  createPostgresPhaseF2RepositoryRegistry,
  IPrivateBinaryObjectStore,
  PostgresPhaseF2RepositoryRegistry,
} from './repositories/postgresPhaseF2Repositories.ts';
import { HealthService } from './services/healthService.ts';
import { SandboxService } from './services/sandboxService.ts';
import { PhaseF2ProcurementService } from './services/f2ProcurementService.ts';
import { HealthController } from './controllers/healthController.ts';
import { createApiRouter } from './routes/apiRouter.ts';
import { globalErrorHandler } from './middleware/errorHandler.ts';
import { createIsolationMiddleware } from './middleware/isolationGuard.ts';

export interface CreateAppOptions {
  env?: ServerEnvConfig;
  pgPool?: IPostgresPool;
  objectStore?: IPrivateBinaryObjectStore;
  dbAdapter?: IDatabaseAdapter;
  storageRegistry?: StorageBoundaryRegistry;
  f2Repositories?: IPhaseF2RepositoryRegistry;
}

export function createApiApp(options: CreateAppOptions = {}): {
  app: Express;
  env: ServerEnvConfig;
  dbAdapter: IDatabaseAdapter;
  storageRegistry: StorageBoundaryRegistry;
  sandboxService: SandboxService;
  f2Repositories: IPhaseF2RepositoryRegistry;
  f2Service: PhaseF2ProcurementService;
} {
  const env = options.env ?? loadAndValidateEnv();
  const f2Repositories =
    options.f2Repositories ??
    (options.pgPool
      ? createPostgresPhaseF2RepositoryRegistry(options.pgPool, {
          appRole: env.postgres.appRole,
          objectStore: options.objectStore,
        })
      : createPhaseF2RepositoryRegistry());

  const isPostgresBound = f2Repositories instanceof PostgresPhaseF2RepositoryRegistry;
  const boundPool =
    options.pgPool ??
    (isPostgresBound ? f2Repositories.getPool() : undefined);

  const dbAdapter =
    options.dbAdapter ??
    new SupabasePostgresAdapter(env, {
      pgPool: boundPool,
      postgresRepositoryBound: isPostgresBound,
      executeLiveReadWriteProbe: isPostgresBound,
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
  app.use(createIsolationMiddleware(undefined, { nodeEnv: env.nodeEnv }));

  app.use(
    '/api',
    createApiRouter(
      healthController,
      sandboxService,
      storageRegistry,
      f2Service,
      f2Repositories
    )
  );
  app.use(globalErrorHandler);

  return {
    app,
    env,
    dbAdapter,
    storageRegistry,
    sandboxService,
    f2Repositories,
    f2Service,
  };
}
