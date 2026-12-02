import { Request, Response, NextFunction } from 'express';
import { HealthService } from '../services/healthService.ts';

export class HealthController {
  private readonly healthService: HealthService;

  constructor(healthService: HealthService) {
    this.healthService = healthService;
  }

  public getHealth = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const report = await this.healthService.getSystemHealth();
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(report);
    } catch (error) {
      next(error);
    }
  };
}
