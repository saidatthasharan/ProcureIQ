import { Request, Response, NextFunction } from 'express';

export interface ValidationFieldError {
  field: string;
  message: string;
}

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: ValidationFieldError[];

  constructor(statusCode: number, code: string, message: string, details?: ValidationFieldError[]) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  public static badRequest(message: string, details?: ValidationFieldError[]): ApiError {
    return new ApiError(400, 'BAD_REQUEST', message, details);
  }

  public static notFound(message: string): ApiError {
    return new ApiError(404, 'NOT_FOUND', message);
  }
}

export function apiNotFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(ApiError.notFound(`API route not found: ${req.method} ${req.originalUrl}`));
}

export function globalErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  // Handle malformed JSON payloads from express.json()
  if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
    res.status(400).json({
      error: {
        code: 'INVALID_JSON_PAYLOAD',
        message: 'Malformed JSON body in request.',
        path: req.originalUrl,
        timestamp: new Date().toISOString(),
      },
    });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details ?? undefined,
        path: req.originalUrl,
        timestamp: new Date().toISOString(),
      },
    });
    return;
  }

  const safeMessage = err instanceof Error ? err.message : 'An unexpected server error occurred.';
  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: safeMessage,
      path: req.originalUrl,
      timestamp: new Date().toISOString(),
    },
  });
}
