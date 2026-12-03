import { Request, Response, NextFunction } from 'express';
import { ProcurementRole } from '../../types/procurement.ts';
import {
  EnvironmentScope,
  IdentityResolutionMode,
  RequestIsolationContext,
} from '../../types/sandbox.ts';
import { ApiError } from './errorHandler.ts';

const VALID_ENV_SCOPES: EnvironmentScope[] = ['operational', 'sandbox', 'ai_lab'];
const VALID_ROLES: ProcurementRole[] = [
  'category_buyer',
  'procurement_head',
  'finance_controller',
  'auditor',
];

/**
 * Pluggable Identity & Organisation Resolver Interface.
 *
 * CRITICAL SECURITY PRINCIPLE (Release 2 Clarification #3):
 * HTTP headers (`x-procureiq-org-id`, `x-procureiq-env`, `x-procureiq-role`, `x-procureiq-actor`)
 * are NEVER treated as trusted production authentication or authorisation.
 *
 * Until a real server-side authentication session provider is configured, this resolver
 * explicitly sets `identityResolutionMode = 'local_development_simulation'` and attaches
 * a transparent `simulationNotice` on every response. When production authentication is
 * enabled in a future release, a `TrustedSessionIdentityResolver` can be swapped in here
 * with zero architectural changes to downstream services or repositories.
 */
export interface IdentityAndOrgResolver {
  readonly mode: IdentityResolutionMode;
  resolveContext(req: Request): RequestIsolationContext;
}

export class LocalDevelopmentSimulationIdentityResolver implements IdentityAndOrgResolver {
  public readonly mode: IdentityResolutionMode = 'local_development_simulation';

  public resolveContext(req: Request): RequestIsolationContext {
    const rawOrgHeader = req.headers['x-procureiq-org-id'];
    const rawEnvHeader = req.headers['x-procureiq-env'];
    const rawRoleHeader = req.headers['x-procureiq-role'];
    const rawActorHeader = req.headers['x-procureiq-actor'];

    const orgId =
      typeof rawOrgHeader === 'string' && rawOrgHeader.trim().length > 0
        ? rawOrgHeader.trim()
        : 'ORG-PROCUREIQ-DEMO';

    if (!/^[A-Za-z0-9_-]{3,64}$/.test(orgId)) {
      throw new ApiError(
        400,
        'INVALID_ORG_IDENTIFIER',
        `Invalid organisation identifier format: "${orgId}".`
      );
    }

    const envCandidate =
      typeof rawEnvHeader === 'string' && rawEnvHeader.trim().length > 0
        ? (rawEnvHeader.trim() as EnvironmentScope)
        : 'sandbox';

    if (!VALID_ENV_SCOPES.includes(envCandidate)) {
      throw new ApiError(
        400,
        'INVALID_ENVIRONMENT_SCOPE',
        `Invalid environment scope "${envCandidate}". Allowed values: ${VALID_ENV_SCOPES.join(', ')}.`
      );
    }

    const roleCandidate =
      typeof rawRoleHeader === 'string' && rawRoleHeader.trim().length > 0
        ? (rawRoleHeader.trim() as ProcurementRole)
        : 'category_buyer';

    const actorRole: ProcurementRole = VALID_ROLES.includes(roleCandidate)
      ? roleCandidate
      : 'category_buyer';

    const actorIdentity =
      typeof rawActorHeader === 'string' && rawActorHeader.trim().length > 0
        ? rawActorHeader.trim()
        : 'Vikramaditya Rao (Simulated Dev Actor)';

    return {
      orgId,
      environmentScope: envCandidate,
      actorIdentity,
      actorRole,
      identityResolutionMode: 'local_development_simulation',
      simulationNotice:
        'LOCAL DEVELOPMENT SIMULATION: Identity, role, and organisation context are simulated for local testing and are NOT trusted production authentication.',
    };
  }
}

declare global {
  namespace Express {
    interface Request {
      isolationContext?: RequestIsolationContext;
    }
  }
}

export function createIsolationMiddleware(
  resolver: IdentityAndOrgResolver = new LocalDevelopmentSimulationIdentityResolver()
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const ctx = resolver.resolveContext(req);
      req.isolationContext = ctx;
      res.setHeader('x-procureiq-identity-mode', ctx.identityResolutionMode);
      res.setHeader('x-procureiq-env-scope', ctx.environmentScope);
      res.setHeader('x-procureiq-org-scope', ctx.orgId);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Enforces that a target record or request payload matches the caller's active
 * organisation and environment scope. Prevents cross-organisation access and
 * prevents synthetic sandbox data from leaking into operational procurement records.
 */
export function assertIsolationBoundaryMatch(params: {
  callerContext: RequestIsolationContext;
  resourceOrgId: string;
  resourceEnvironmentScope: EnvironmentScope;
  allowAiLabToReadSandboxCorpus?: boolean;
}): void {
  const {
    callerContext,
    resourceOrgId,
    resourceEnvironmentScope,
    allowAiLabToReadSandboxCorpus = false,
  } = params;

  if (callerContext.orgId !== resourceOrgId) {
    throw new ApiError(
      403,
      'CROSS_ORGANISATION_ACCESS_DENIED',
      `Cross-organisation data isolation violation: Caller in org "${callerContext.orgId}" cannot access resource owned by org "${resourceOrgId}".`
    );
  }

  if (callerContext.environmentScope !== resourceEnvironmentScope) {
    const isAiLabReadingSandbox =
      allowAiLabToReadSandboxCorpus &&
      callerContext.environmentScope === 'ai_lab' &&
      resourceEnvironmentScope === 'sandbox';

    if (!isAiLabReadingSandbox) {
      throw new ApiError(
        403,
        'ENVIRONMENT_BOUNDARY_VIOLATION',
        `Environment isolation violation: Caller in "${callerContext.environmentScope}" scope cannot access or mutate records in "${resourceEnvironmentScope}" scope.`
      );
    }
  }
}
