import express, { Express } from 'express';
import { ServerEnvConfig, loadAndValidateEnv } from './config/env.ts';
import { IDatabaseAdapter, SupabasePostgresAdapter } from './database/supabaseAdapter.ts';
import { SystemRepository } from './repositories/systemRepository.ts';
import { HealthService } from './services/healthService.ts';
import { HealthController } from './controllers/healthController.ts';
import { createApiRouter } from './routes/apiRouter.ts';
import { globalErrorHandler } from './middleware/errorHandler.ts';

export interface CreateAppOptions {
  env?: ServerEnvConfig;
  dbAdapter?: IDatabaseAdapter;
}

export function createApiApp(options: CreateAppOptions = {}): {
  app: Express;
  env: ServerEnvConfig;
  dbAdapter: IDatabaseAdapter;
} {
  const env = options.env ?? loadAndValidateEnv();
  const dbAdapter = options.dbAdapter ?? new SupabasePostgresAdapter(env);

  const systemRepository = new SystemRepository(dbAdapter);
  const healthService = new HealthService(systemRepository, env);
  const healthController = new HealthController(healthService);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  app.use('/api', createApiRouter(healthController));
  app.use(globalErrorHandler);

  return { app, env, dbAdapter };
}
