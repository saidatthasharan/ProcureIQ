import crypto from 'node:crypto';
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

export type SupportedJwtAlgorithm = 'HS256' | 'RS256' | 'ES256';

export interface JwtHeader {
  alg?: string;
  typ?: string;
  kid?: string;
}

export interface VerifiedJwtClaims {
  sub: string;
  iss?: string;
  aud?: string | string[];
  email?: string;
  exp?: number;
  nbf?: number;
  iat?: number;
  org_id?: string;
  role?: string;
  procureiq_role?: ProcurementRole;
  procurement_role?: ProcurementRole;
  full_name?: string;
  app_metadata?: {
    org_id?: string;
    procureiq_role?: ProcurementRole;
    procurement_role?: ProcurementRole;
  };
  user_metadata?: {
    full_name?: string;
    org_id?: string;
    role?: string;
    procureiq_role?: string;
    procurement_role?: string;
  };
}

export interface JwtVerificationKeyEntry {
  kid?: string;
  alg: SupportedJwtAlgorithm;
  /**
   * Shared secret string for HS256, or PEM-encoded public key (`-----BEGIN PUBLIC KEY-----`) for RS256 / ES256.
   */
  key: string;
}

export interface JwtVerificationOptions {
  /**
   * Primary HS256 secret (if symmetric signing is used).
   */
  jwtSecret?: string | null;
  /**
   * Previous HS256 secrets accepted during key rotation windows.
   */
  previousJwtSecrets?: string[];
  /**
   * Public key PEM for RS256 or ES256 asymmetric verification.
   */
  jwtPublicKeyPem?: string | null;
  /**
   * Key ring indexed by `kid` supporting multi-algorithm (`HS256`, `RS256`, `ES256`) key rotation.
   */
  keysByKid?: Record<string, JwtVerificationKeyEntry>;
  /**
   * Expected JWT `iss` (issuer) claim, e.g. `https://<project-ref>.supabase.co/auth/v1`.
   */
  expectedIssuer?: string | null;
  /**
   * Expected JWT `aud` (audience) claim. Defaults to `'authenticated'` for Supabase user tokens.
   */
  expectedAudience?: string | null;
}

function parseKeyRingFromEnv(): Record<string, JwtVerificationKeyEntry> | undefined {
  const rawJson = process.env.SUPABASE_JWT_KEYS_JSON;
  if (!rawJson || !rawJson.trim()) return undefined;
  try {
    const parsed = JSON.parse(rawJson) as Record<string, JwtVerificationKeyEntry>;
    if (parsed && typeof parsed === 'object') {
      return parsed;
    }
  } catch {
    // Ignore malformed JSON env; validator will fail closed
  }
  return undefined;
}

function verifyHmacSha256Signature(
  signingInput: string,
  actualSig: Buffer,
  secret: string
): boolean {
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest();
  if (actualSig.length !== expectedSig.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualSig, expectedSig);
}

function verifyAsymmetricSignature(
  alg: 'RS256' | 'ES256',
  signingInput: string,
  actualSig: Buffer,
  publicKeyPem: string
): boolean {
  try {
    return crypto.verify(
      'SHA256',
      Buffer.from(signingInput, 'utf8'),
      {
        key: publicKeyPem,
        dsaEncoding: alg === 'ES256' ? 'ieee-p1363' : 'der',
      },
      actualSig
    );
  } catch {
    return false;
  }
}

/**
 * Cryptographically verifies a Supabase Auth JWT supporting:
 * - Symmetric (`HS256`) and Asymmetric (`RS256`, `ES256`) signing algorithms
 * - `kid`-based key rotation across active and rotated keys
 * - Standard RFC-7519 claims: `exp`, `nbf`, `iss`, `aud`, and `sub`
 */
export function verifySupabaseJwtToken(
  token: string,
  options: JwtVerificationOptions = {}
): VerifiedJwtClaims {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new ApiError(
      401,
      'INVALID_JWT_TOKEN',
      'Malformed JWT Bearer token: expected 3 base64url segments.'
    );
  }
  const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

  let header: JwtHeader;
  let payload: VerifiedJwtClaims;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new ApiError(
      401,
      'INVALID_JWT_TOKEN',
      'Malformed JWT header or payload JSON encoding.'
    );
  }

  const alg = header.alg as SupportedJwtAlgorithm | undefined;
  if (alg !== 'HS256' && alg !== 'RS256' && alg !== 'ES256') {
    throw new ApiError(
      401,
      'INVALID_JWT_ALGORITHM',
      `Unsupported JWT algorithm "${String(header.alg)}". Supported algorithms: HS256, RS256, ES256.`
    );
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(signatureB64, 'base64url');
  } catch {
    throw new ApiError(401, 'INVALID_JWT_SIGNATURE', 'Invalid JWT signature encoding.');
  }

  // 1. Key resolution (kid key ring -> algorithm-specific keys)
  let signatureVerified = false;
  const keysByKid = options.keysByKid;

  if (header.kid && keysByKid && Object.keys(keysByKid).length > 0) {
    const keyEntry = keysByKid[header.kid];
    if (!keyEntry) {
      throw new ApiError(
        401,
        'UNKNOWN_JWT_KEY_ID',
        `JWT key identifier (kid="${header.kid}") was not found in the active verification key ring.`
      );
    }
    if (keyEntry.alg !== alg) {
      throw new ApiError(
        401,
        'INVALID_JWT_ALGORITHM',
        `JWT header algorithm "${alg}" does not match registered key "${header.kid}" algorithm "${keyEntry.alg}".`
      );
    }
    if (alg === 'HS256') {
      signatureVerified = verifyHmacSha256Signature(signingInput, actualSig, keyEntry.key);
    } else {
      signatureVerified = verifyAsymmetricSignature(alg, signingInput, actualSig, keyEntry.key);
    }
  } else if (alg === 'HS256') {
    const candidateSecrets = [
      ...(options.jwtSecret ? [options.jwtSecret] : []),
      ...(options.previousJwtSecrets ?? []),
    ];
    if (candidateSecrets.length === 0) {
      throw new ApiError(
        401,
        'JWT_VERIFIER_KEY_MISSING',
        'No HS256 verification key is configured for JWT validation.'
      );
    }
    for (const secret of candidateSecrets) {
      if (verifyHmacSha256Signature(signingInput, actualSig, secret)) {
        signatureVerified = true;
        break;
      }
    }
  } else {
    // RS256 or ES256 without kid map: use options.jwtPublicKeyPem
    const publicKeyPem = options.jwtPublicKeyPem;
    if (!publicKeyPem) {
      throw new ApiError(
        401,
        'JWT_VERIFIER_KEY_MISSING',
        `No asymmetric public key is configured for ${alg} JWT validation.`
      );
    }
    signatureVerified = verifyAsymmetricSignature(alg, signingInput, actualSig, publicKeyPem);
  }

  if (!signatureVerified) {
    throw new ApiError(
      401,
      'INVALID_JWT_SIGNATURE',
      'JWT cryptographic signature verification failed.'
    );
  }

  // 2. Temporal claim checks (exp & nbf)
  const nowEpochSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowEpochSeconds) {
    throw new ApiError(
      401,
      'EXPIRED_JWT_TOKEN',
      'JWT session token has expired or is missing a valid exp claim.'
    );
  }

  if (typeof payload.nbf === 'number' && payload.nbf > nowEpochSeconds) {
    throw new ApiError(
      401,
      'TOKEN_NOT_YET_VALID',
      'JWT session token not-before (nbf) timestamp is in the future.'
    );
  }

  // 3. Subject (sub) check
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new ApiError(
      401,
      'INVALID_JWT_CLAIMS',
      'JWT payload is missing required subject (sub) claim.'
    );
  }

  // 4. Issuer (iss) check
  if (options.expectedIssuer) {
    if (!payload.iss || payload.iss !== options.expectedIssuer) {
      throw new ApiError(
        401,
        'INVALID_JWT_ISSUER',
        `JWT issuer "${String(payload.iss || '')}" does not match expected issuer "${options.expectedIssuer}".`
      );
    }
  }

  // 5. Audience (aud) check
  const expectedAudience = options.expectedAudience;
  if (expectedAudience) {
    const audList = Array.isArray(payload.aud)
      ? payload.aud
      : payload.aud
      ? [payload.aud]
      : [];
    if (audList.length === 0 || !audList.includes(expectedAudience)) {
      throw new ApiError(
        401,
        'INVALID_JWT_AUDIENCE',
        `JWT audience "${audList.join(',')}" does not include required audience "${expectedAudience}".`
      );
    }
  } else if (payload.aud !== undefined) {
    // When aud is present on a token even without explicit options.expectedAudience,
    // reject non-authenticated audiences such as 'anon' or untrusted external audiences.
    const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audList.includes('authenticated')) {
      throw new ApiError(
        401,
        'INVALID_JWT_AUDIENCE',
        `JWT audience "${audList.join(',')}" is not valid for authenticated procurement API access (expected "authenticated").`
      );
    }
  }

  return payload;
}

/**
 * Backward-compatible HS256 verification helper wrapping `verifySupabaseJwtToken`.
 */
export function verifyHs256JwtToken(
  token: string,
  jwtSecret: string,
  options: Omit<JwtVerificationOptions, 'jwtSecret'> = {}
): VerifiedJwtClaims {
  return verifySupabaseJwtToken(token, {
    ...options,
    jwtSecret,
  });
}

/**
 * Helper to mint a signed HS256 JWT for automated security tests.
 */
export function signHs256JwtToken(
  claims: VerifiedJwtClaims,
  jwtSecret: string,
  headerOverrides: { kid?: string } = {}
): string {
  const headerB64 = Buffer.from(
    JSON.stringify({
      alg: 'HS256',
      typ: 'JWT',
      ...(headerOverrides.kid ? { kid: headerOverrides.kid } : {}),
    }),
    'utf8'
  ).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url'
  );
  const sigB64 = crypto
    .createHmac('sha256', jwtSecret)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');
  return `${headerB64}.${payloadB64}.${sigB64}`;
}

/**
 * Helper to mint an asymmetric RS256 or ES256 signed JWT for automated key-rotation & multi-alg tests.
 */
export function signAsymmetricJwtToken(
  claims: VerifiedJwtClaims,
  privateKeyPem: string,
  options: { alg: 'RS256' | 'ES256'; kid?: string }
): string {
  const headerB64 = Buffer.from(
    JSON.stringify({
      alg: options.alg,
      typ: 'JWT',
      ...(options.kid ? { kid: options.kid } : {}),
    }),
    'utf8'
  ).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url'
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.sign(
    'SHA256',
    Buffer.from(signingInput, 'utf8'),
    {
      key: privateKeyPem,
      dsaEncoding: options.alg === 'ES256' ? 'ieee-p1363' : 'der',
    }
  );
  return `${signingInput}.${signature.toString('base64url')}`;
}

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

export class SupabaseJwtSessionIdentityResolver implements IdentityAndOrgResolver {
  public readonly mode: IdentityResolutionMode = 'trusted_server_session';
  private readonly explicitJwtSecret: string | null;
  private readonly explicitPreviousSecrets: string[];
  private readonly explicitPublicKeyPem: string | null;
  private readonly explicitKeysByKid?: Record<string, JwtVerificationKeyEntry>;
  private readonly explicitExpectedIssuer: string | null;
  private readonly explicitExpectedAudience: string | null;
  private readonly nodeEnv: 'development' | 'production' | 'test';
  private readonly fallbackDevResolver = new LocalDevelopmentSimulationIdentityResolver();
  private readonly ephemeralFallbackSecret = crypto.randomBytes(32).toString('hex');

  constructor(
    options: {
      jwtSecret?: string | null;
      previousJwtSecrets?: string[];
      jwtPublicKeyPem?: string | null;
      keysByKid?: Record<string, JwtVerificationKeyEntry>;
      expectedIssuer?: string | null;
      expectedAudience?: string | null;
      nodeEnv?: 'development' | 'production' | 'test';
    } = {}
  ) {
    this.explicitJwtSecret = options.jwtSecret ?? null;
    this.explicitPreviousSecrets = options.previousJwtSecrets ?? [];
    this.explicitPublicKeyPem = options.jwtPublicKeyPem ?? null;
    this.explicitKeysByKid = options.keysByKid;
    this.explicitExpectedIssuer = options.expectedIssuer ?? null;
    this.explicitExpectedAudience = options.expectedAudience ?? null;
    this.nodeEnv = options.nodeEnv || 'development';
  }

  private buildVerifierOptions(): JwtVerificationOptions {
    const envSecret = process.env.SUPABASE_JWT_SECRET?.trim() || null;
    const envPrevSecrets = process.env.SUPABASE_PREVIOUS_JWT_SECRETS
      ? process.env.SUPABASE_PREVIOUS_JWT_SECRETS.split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const envPubKey = process.env.SUPABASE_JWT_PUBLIC_KEY_PEM?.trim() || null;
    const envKeysByKid = parseKeyRingFromEnv();
    const envIssuer =
      process.env.SUPABASE_JWT_ISSUER?.trim() ||
      (process.env.SUPABASE_URL &&
      !process.env.SUPABASE_URL.includes('YOUR_SUPABASE_URL')
        ? `${process.env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1`
        : null);
    const envAud = process.env.SUPABASE_JWT_AUDIENCE?.trim() || null;

    const jwtSecret =
      this.explicitJwtSecret ||
      envSecret ||
      (this.nodeEnv === 'production' ? null : this.ephemeralFallbackSecret);

    return {
      jwtSecret,
      previousJwtSecrets:
        this.explicitPreviousSecrets.length > 0
          ? this.explicitPreviousSecrets
          : envPrevSecrets,
      jwtPublicKeyPem: this.explicitPublicKeyPem || envPubKey,
      keysByKid: this.explicitKeysByKid || envKeysByKid,
      expectedIssuer: this.explicitExpectedIssuer || envIssuer,
      expectedAudience: this.explicitExpectedAudience || envAud,
    };
  }

  public resolveContext(req: Request): RequestIsolationContext {
    // Allow public unauthenticated access to /health and /schema/migrations
    if (
      req.path === '/health' ||
      req.path === '/api/health' ||
      req.path === '/schema/migrations' ||
      req.path === '/api/schema/migrations'
    ) {
      return this.fallbackDevResolver.resolveContext(req);
    }

    const authHeader = req.headers.authorization;
    const hasBearer =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ');

    if (this.nodeEnv === 'production') {
      if (!hasBearer) {
        if (
          req.headers['x-procureiq-role'] ||
          req.headers['x-procureiq-actor'] ||
          req.headers['x-procureiq-org-id']
        ) {
          throw new ApiError(
            401,
            'SIMULATION_HEADERS_FORBIDDEN_IN_PRODUCTION',
            'Simulated identity headers (x-procureiq-org-id, x-procureiq-role, x-procureiq-actor) are rejected in production. Supply a valid Authorization: Bearer <jwt> token.'
          );
        }
        throw new ApiError(
          401,
          'AUTHENTICATION_REQUIRED',
          'Missing Authorization: Bearer <jwt> token for production API request.'
        );
      }
    }

    if (hasBearer) {
      const token = authHeader!.slice('Bearer '.length).trim();
      const verifierOptions = this.buildVerifierOptions();
      const claims = verifySupabaseJwtToken(token, verifierOptions);

      // 1. Block service_role tokens from being used on client-facing user API routes
      if (claims.role === 'service_role') {
        throw new ApiError(
          403,
          'SERVICE_ROLE_TOKEN_FORBIDDEN',
          'Supabase service_role credentials must never be used as client Bearer session tokens.'
        );
      }

      // 2. Reject untrusted user_metadata role or org_id escalation attempts
      // In Supabase Auth, user_metadata is editable by the end user, whereas app_metadata is server-controlled.
      if (
        claims.user_metadata &&
        (claims.user_metadata.procureiq_role ||
          claims.user_metadata.procurement_role ||
          claims.user_metadata.role ||
          claims.user_metadata.org_id)
      ) {
        const trustedRole =
          claims.app_metadata?.procureiq_role ||
          claims.app_metadata?.procurement_role ||
          claims.procureiq_role ||
          claims.procurement_role;
        const userMetaRole =
          claims.user_metadata.procureiq_role ||
          claims.user_metadata.procurement_role ||
          claims.user_metadata.role;
        if (userMetaRole && userMetaRole !== trustedRole) {
          throw new ApiError(
            403,
            'ROLE_ESCALATION_FORBIDDEN',
            `Untrusted user_metadata role claim "${String(userMetaRole)}" cannot override server-controlled app_metadata role.`
          );
        }
        const trustedOrg = claims.app_metadata?.org_id || claims.org_id;
        if (claims.user_metadata.org_id && claims.user_metadata.org_id !== trustedOrg) {
          throw new ApiError(
            403,
            'UNTRUSTED_USER_METADATA_CLAIM',
            `Untrusted user_metadata.org_id="${claims.user_metadata.org_id}" cannot override server-controlled organisation membership.`
          );
        }
      }

      // 3. Resolve organisation from trusted app_metadata or top-level server claim
      const resolvedOrgId =
        claims.app_metadata?.org_id || claims.org_id || '';
      if (!resolvedOrgId || !/^[A-Za-z0-9_-]{3,64}$/.test(resolvedOrgId)) {
        throw new ApiError(
          403,
          'ORG_MEMBERSHIP_NOT_FOUND',
          'Verified JWT identity does not have a valid server-assigned organisation membership claim (app_metadata.org_id).'
        );
      }

      // 4. Block x-procureiq-org-id header spoofing against verified JWT org_id
      const headerOrg = req.headers['x-procureiq-org-id'];
      if (
        typeof headerOrg === 'string' &&
        headerOrg.trim().length > 0 &&
        headerOrg.trim() !== resolvedOrgId
      ) {
        throw new ApiError(
          403,
          'CROSS_ORGANISATION_ACCESS_DENIED',
          `Verified JWT belongs to organisation "${resolvedOrgId}" and cannot spoof header x-procureiq-org-id="${headerOrg.trim()}".`
        );
      }

      // 5. Resolve procurement role from trusted app_metadata / server claim (ignoring Postgres 'authenticated' role string)
      const trustedAppRole =
        claims.app_metadata?.procureiq_role ||
        claims.app_metadata?.procurement_role ||
        claims.procureiq_role ||
        claims.procurement_role ||
        (claims.role && claims.role !== 'authenticated' && claims.role !== 'anon'
          ? (claims.role as ProcurementRole)
          : undefined) ||
        'category_buyer';

      if (!VALID_ROLES.includes(trustedAppRole)) {
        throw new ApiError(
          403,
          'INVALID_MEMBERSHIP_ROLE',
          `Verified JWT has unrecognized procurement role "${String(trustedAppRole)}".`
        );
      }

      // 6. Block x-procureiq-role header escalation against verified JWT role
      const headerRole = req.headers['x-procureiq-role'];
      if (
        typeof headerRole === 'string' &&
        headerRole.trim().length > 0 &&
        headerRole.trim() !== trustedAppRole
      ) {
        throw new ApiError(
          403,
          'ROLE_ESCALATION_FORBIDDEN',
          `Verified JWT role is "${trustedAppRole}" and cannot be escalated or overridden via header x-procureiq-role="${headerRole.trim()}".`
        );
      }

      const rawEnvHeader = req.headers['x-procureiq-env'];
      const envCandidate: EnvironmentScope =
        typeof rawEnvHeader === 'string' &&
        VALID_ENV_SCOPES.includes(rawEnvHeader.trim() as EnvironmentScope)
          ? (rawEnvHeader.trim() as EnvironmentScope)
          : 'operational';

      const actorName =
        claims.user_metadata?.full_name ||
        claims.full_name ||
        claims.email ||
        `Verified User (${claims.sub})`;

      return {
        orgId: resolvedOrgId,
        environmentScope: envCandidate,
        actorIdentity: actorName,
        actorRole: trustedAppRole,
        identityResolutionMode: 'trusted_server_session',
        simulationNotice:
          'VERIFIED SERVER SESSION: Identity, organisation membership, and role resolved from cryptographically verified Bearer JWT.',
      };
    }

    return this.fallbackDevResolver.resolveContext(req);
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
  resolver?: IdentityAndOrgResolver,
  options?: {
    nodeEnv?: 'development' | 'production' | 'test';
    jwtSecret?: string | null;
    previousJwtSecrets?: string[];
    jwtPublicKeyPem?: string | null;
    keysByKid?: Record<string, JwtVerificationKeyEntry>;
    expectedIssuer?: string | null;
    expectedAudience?: string | null;
  }
) {
  const activeResolver =
    resolver ??
    new SupabaseJwtSessionIdentityResolver({
      nodeEnv: options?.nodeEnv ?? 'development',
      jwtSecret: options?.jwtSecret ?? null,
      previousJwtSecrets: options?.previousJwtSecrets,
      jwtPublicKeyPem: options?.jwtPublicKeyPem ?? null,
      keysByKid: options?.keysByKid,
      expectedIssuer: options?.expectedIssuer ?? null,
      expectedAudience: options?.expectedAudience ?? null,
    });

  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const ctx = activeResolver.resolveContext(req);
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
