import { Request, Response, NextFunction } from 'express';
import { ApiError, ValidationFieldError } from './errorHandler.ts';

export interface RequestValidationRule {
  source: 'query' | 'params' | 'body';
  allowedKeys?: string[];
  requiredKeys?: string[];
}

/**
 * Lightweight request validator middleware for Express routes.
 * Rejects unexpected query/body parameters and enforces required keys
 * with structured 400 BAD_REQUEST responses.
 */
export function validateRequest(rule: RequestValidationRule) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const target = (req[rule.source] ?? {}) as Record<string, unknown>;
    const errors: ValidationFieldError[] = [];

    if (rule.requiredKeys) {
      for (const key of rule.requiredKeys) {
        const value = target[key];
        if (value === undefined || value === null || value === '') {
          errors.push({
            field: `${rule.source}.${key}`,
            message: `Required field "${key}" is missing or empty.`,
          });
        }
      }
    }

    if (rule.allowedKeys) {
      const allowedSet = new Set(rule.allowedKeys);
      for (const key of Object.keys(target)) {
        if (!allowedSet.has(key)) {
          errors.push({
            field: `${rule.source}.${key}`,
            message: `Unsupported parameter "${key}" in ${rule.source}.`,
          });
        }
      }
    }

    if (errors.length > 0) {
      next(ApiError.badRequest('Request validation failed.', errors));
      return;
    }

    next();
  };
}
