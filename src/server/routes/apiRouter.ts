import { Router } from 'express';
import { HealthController } from '../controllers/healthController.ts';
import { validateRequest } from '../middleware/requestValidator.ts';
import { apiNotFoundHandler } from '../middleware/errorHandler.ts';

export function createApiRouter(healthController: HealthController): Router {
  const router = Router();

  router.get(
    '/health',
    validateRequest({
      source: 'query',
      allowedKeys: ['verbose'],
    }),
    healthController.getHealth
  );

  // Catch-all 404 for unknown /api/* routes
  router.use(apiNotFoundHandler);

  return router;
}
