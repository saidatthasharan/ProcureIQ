import dotenv from 'dotenv';

dotenv.config();

export type NodeEnv = 'development' | 'production' | 'test';

export type DatabaseProvider = 'postgres' | 'supabase' | 'nhost';

export interface EnvValidationIssue {
  variable: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface ServerEnvConfig {
  nodeEnv: NodeEnv;
  port: number;
  appUrl: string | null;
  databaseProvider: DatabaseProvider;
  gemini: {
    configured: boolean;
    apiKey: string | null;
    defaultModel: string;
    embeddingModel: string;
  };
  postgres: {
    configured: boolean;
    provider: DatabaseProvider;
    connectionStringConfigured: boolean;
    connectionString: string | null;
    appRole: string;
  };
  nhost: {
    configured: boolean;
    subdomain: string | null;
    region: string | null;
    postgresUrl: string | null;
    postgresUrlConfigured: boolean;
    authUrl: string | null;
    storageUrl: string | null;
    graphqlUrl: string | null;
    adminSecret: string | null;
    adminSecretConfigured: boolean;
    jwtSecret: string | null;
    jwtSecretConfigured: boolean;
    jwtPublicKeyPem: string | null;
    jwtIssuer: string | null;
    jwtAudience: string | null;
  };
  supabase: {
    configured: boolean;
    url: string | null;
    anonKey: string | null;
    serviceRoleKey: string | null;
    serviceRoleKeyConfigured: boolean;
    databaseUrlConfigured: boolean;
  };
  awsS3: {
    configured: boolean;
    region: string | null;
    bucketName: string | null;
  };
  validationIssues: EnvValidationIssue[];
}

const DISALLOWED_SUPERUSER_APP_ROLES = new Set([
  'postgres',
  'supabase_admin',
  'nhost_admin',
  'rds_superuser',
  'cloudsqlsuperuser',
]);

function isPlaceholderValue(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  if (trimmed.length === 0) return true;
  const placeholders = [
    'MY_GEMINI_API_KEY',
    'MY_APP_URL',
    'YOUR_SUPABASE_URL',
    'YOUR_SUPABASE_ANON_KEY',
    'YOUR_SUPABASE_SERVICE_ROLE_KEY',
    'YOUR_SUPABASE_JWT_SECRET',
    'YOUR_SUPABASE_JWT_ISSUER',
    'YOUR_POSTGRES_CONNECTION_STRING',
    'YOUR_AWS_S3_BUCKET',
    'YOUR_NHOST_SUBDOMAIN',
    'YOUR_NHOST_REGION',
    'YOUR_NHOST_POSTGRES_URL',
    'YOUR_NHOST_AUTH_URL',
    'YOUR_NHOST_STORAGE_URL',
    'YOUR_NHOST_GRAPHQL_URL',
    'YOUR_NHOST_ADMIN_SECRET',
    'YOUR_NHOST_JWT_SECRET',
  ];
  return placeholders.includes(trimmed);
}

export interface ParsedNhostJwtSecretDescriptor {
  jwtSecret: string | null;
  jwtPublicKeyPem: string | null;
  jwtIssuer: string | null;
}

/**
 * Parses `NHOST_JWT_SECRET` which in Nhost/Hasura can be either:
 * 1. A raw HS256 secret string (e.g. a 32+ character string), OR
 * 2. A Hasura JWT config JSON object: `{"type":"HS256"|"RS256"|"ES256","key":"...","issuer":"..."}`
 */
export function parseNhostJwtSecretEnv(
  rawJwtSecret: string | undefined,
  rawPublicKeyPem?: string | undefined,
  rawIssuer?: string | undefined
): ParsedNhostJwtSecretDescriptor {
  const explicitPubKey =
    !isPlaceholderValue(rawPublicKeyPem) && rawPublicKeyPem
      ? rawPublicKeyPem.trim()
      : null;
  const explicitIssuer =
    !isPlaceholderValue(rawIssuer) && rawIssuer ? rawIssuer.trim() : null;

  if (isPlaceholderValue(rawJwtSecret) || !rawJwtSecret) {
    return {
      jwtSecret: null,
      jwtPublicKeyPem: explicitPubKey,
      jwtIssuer: explicitIssuer,
    };
  }

  const trimmed = rawJwtSecret.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        type?: string;
        key?: string;
        issuer?: string;
      };
      const algType = (parsed.type || 'HS256').toUpperCase();
      const keyVal = typeof parsed.key === 'string' && parsed.key.trim() ? parsed.key.trim() : null;
      const issVal =
        explicitIssuer ||
        (typeof parsed.issuer === 'string' && parsed.issuer.trim()
          ? parsed.issuer.trim()
          : null);
      if (algType === 'RS256' || algType === 'ES256') {
        return {
          jwtSecret: null,
          jwtPublicKeyPem: explicitPubKey || keyVal,
          jwtIssuer: issVal,
        };
      }
      return {
        jwtSecret: keyVal,
        jwtPublicKeyPem: explicitPubKey,
        jwtIssuer: issVal,
      };
    } catch {
      // Fall through and treat as raw secret string
    }
  }

  return {
    jwtSecret: trimmed,
    jwtPublicKeyPem: explicitPubKey,
    jwtIssuer: explicitIssuer,
  };
}

function parsePort(rawPort: string | undefined, issues: EnvValidationIssue[]): number {
  if (!rawPort || rawPort.trim() === '') {
    return 3000;
  }
  const parsed = Number.parseInt(rawPort, 10);
  if (Number.isNaN(parsed) || parsed < 1 || parsed > 65535) {
    issues.push({
      variable: 'PORT',
      severity: 'error',
      message: `Invalid PORT value "${rawPort}". Must be an integer between 1 and 65535. Falling back to 3000.`,
    });
    return 3000;
  }
  return parsed;
}

function parseNodeEnv(rawEnv: string | undefined, issues: EnvValidationIssue[]): NodeEnv {
  if (!rawEnv || rawEnv.trim() === '') {
    return 'development';
  }
  if (rawEnv === 'development' || rawEnv === 'production' || rawEnv === 'test') {
    return rawEnv;
  }
  issues.push({
    variable: 'NODE_ENV',
    severity: 'warning',
    message: `Unrecognized NODE_ENV "${rawEnv}". Defaulting to "development".`,
  });
  return 'development';
}

function isValidHttpsOrLocalUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isValidPostgresConnectionString(connStr: string): boolean {
  try {
    const parsed = new URL(connStr);
    return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

function parseDatabaseProvider(
  rawProvider: string | undefined,
  defaultProvider: DatabaseProvider,
  issues: EnvValidationIssue[]
): DatabaseProvider {
  if (!rawProvider || rawProvider.trim() === '') {
    return defaultProvider;
  }
  const normalized = rawProvider.trim().toLowerCase();
  if (normalized === 'postgres' || normalized === 'supabase' || normalized === 'nhost') {
    return normalized;
  }
  issues.push({
    variable: 'DATABASE_PROVIDER',
    severity: 'error',
    message: `Invalid DATABASE_PROVIDER "${rawProvider}". Must be one of: supabase, postgres, nhost. Falling back to "${defaultProvider}".`,
  });
  return defaultProvider;
}

function parsePostgresAppRole(
  rawRole: string | undefined,
  issues: EnvValidationIssue[]
): string {
  if (!rawRole || rawRole.trim() === '') {
    return 'procureiq_app';
  }
  const trimmed = rawRole.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{1,62}$/.test(trimmed)) {
    issues.push({
      variable: 'POSTGRES_APP_ROLE',
      severity: 'error',
      message: `Invalid POSTGRES_APP_ROLE identifier "${trimmed}". Falling back to "procureiq_app".`,
    });
    return 'procureiq_app';
  }
  if (DISALLOWED_SUPERUSER_APP_ROLES.has(trimmed.toLowerCase())) {
    issues.push({
      variable: 'POSTGRES_APP_ROLE',
      severity: 'error',
      message: `POSTGRES_APP_ROLE="${trimmed}" is a privileged superuser/admin role that bypasses RLS. Must be a dedicated non-superuser role without BYPASSRLS (e.g. "procureiq_app").`,
    });
    return 'procureiq_app';
  }
  return trimmed;
}

export function loadAndValidateEnv(rawEnv: NodeJS.ProcessEnv = process.env): ServerEnvConfig {
  const issues: EnvValidationIssue[] = [];

  const nodeEnv = parseNodeEnv(rawEnv.NODE_ENV, issues);
  const port = parsePort(rawEnv.PORT, issues);

  // App URL
  const appUrl = !isPlaceholderValue(rawEnv.APP_URL) ? (rawEnv.APP_URL?.trim() ?? null) : null;
  if (appUrl && !isValidHttpsOrLocalUrl(appUrl)) {
    issues.push({
      variable: 'APP_URL',
      severity: 'warning',
      message: 'APP_URL is present but is not a valid HTTP/HTTPS URL.',
    });
  }

  // Gemini configuration (server-side only)
  const rawGeminiKey = rawEnv.GEMINI_API_KEY;
  const geminiConfigured = !isPlaceholderValue(rawGeminiKey);
  if (!geminiConfigured) {
    issues.push({
      variable: 'GEMINI_API_KEY',
      severity: 'warning',
      message: 'GEMINI_API_KEY is not configured. Live AI extraction and RAG calls are disabled; deterministic engine remains active.',
    });
  }

  // Ensure no VITE_ leaked secrets exist (including Nhost admin secrets, JWT secrets, database URLs, and service keys)
  const leakedViteVars = Object.keys(rawEnv).filter(
    (key) =>
      key.startsWith('VITE_') &&
      Boolean(rawEnv[key]) &&
      /(GEMINI|SERVICE_ROLE|DATABASE_URL|POSTGRES_URL|ADMIN_SECRET|JWT_SECRET|NHOST_ADMIN|HASURA_GRAPHQL_ADMIN|SECRET|PRIVATE|PASSWORD)/i.test(
        key
      )
  );
  if (leakedViteVars.length > 0) {
    issues.push({
      variable: 'VITE_*',
      severity: 'error',
      message: `Server-side secrets (${leakedViteVars.join(', ')}) must NEVER be prefixed with VITE_.`,
    });
  }

  // Nhost configuration (active when DATABASE_PROVIDER="nhost" is explicitly selected)
  const rawNhostSubdomain = rawEnv.NHOST_SUBDOMAIN;
  const rawNhostRegion = rawEnv.NHOST_REGION;
  const rawNhostPostgresUrl = rawEnv.NHOST_POSTGRES_URL;
  const rawNhostAuthUrl = rawEnv.NHOST_AUTH_URL;
  const rawNhostStorageUrl = rawEnv.NHOST_STORAGE_URL;
  const rawNhostGraphqlUrl = rawEnv.NHOST_GRAPHQL_URL;
  const rawNhostAdminSecret = rawEnv.NHOST_ADMIN_SECRET;
  const rawNhostJwtSecret = rawEnv.NHOST_JWT_SECRET;
  const rawNhostJwtPublicKey = rawEnv.NHOST_JWT_PUBLIC_KEY_PEM;
  const rawNhostJwtIssuer = rawEnv.NHOST_JWT_ISSUER;
  const rawNhostJwtAudience = rawEnv.NHOST_JWT_AUDIENCE;

  const nhostSubdomain = !isPlaceholderValue(rawNhostSubdomain)
    ? rawNhostSubdomain!.trim()
    : null;
  const nhostRegion = !isPlaceholderValue(rawNhostRegion)
    ? rawNhostRegion!.trim()
    : null;

  const hasNhostPostgresUrl = !isPlaceholderValue(rawNhostPostgresUrl);
  if (hasNhostPostgresUrl && !isValidPostgresConnectionString(rawNhostPostgresUrl!.trim())) {
    issues.push({
      variable: 'NHOST_POSTGRES_URL',
      severity: 'error',
      message: 'NHOST_POSTGRES_URL is set but is not a valid postgres:// or postgresql:// connection string.',
    });
  }
  const validNhostPostgresUrl =
    hasNhostPostgresUrl && isValidPostgresConnectionString(rawNhostPostgresUrl!.trim())
      ? rawNhostPostgresUrl!.trim()
      : null;

  const checkOptionalNhostUrl = (rawVal: string | undefined, varName: string): string | null => {
    if (isPlaceholderValue(rawVal)) return null;
    const trimmed = rawVal!.trim();
    if (!isValidHttpsOrLocalUrl(trimmed)) {
      issues.push({
        variable: varName,
        severity: 'error',
        message: `${varName} is set but is not a valid HTTP/HTTPS URL.`,
      });
      return null;
    }
    return trimmed;
  };

  const nhostAuthUrl =
    checkOptionalNhostUrl(rawNhostAuthUrl, 'NHOST_AUTH_URL') ||
    (nhostSubdomain && nhostRegion
      ? `https://${nhostSubdomain}.auth.${nhostRegion}.nhost.run/v1`
      : null);
  const nhostStorageUrl =
    checkOptionalNhostUrl(rawNhostStorageUrl, 'NHOST_STORAGE_URL') ||
    (nhostSubdomain && nhostRegion
      ? `https://${nhostSubdomain}.storage.${nhostRegion}.nhost.run/v1`
      : null);
  const nhostGraphqlUrl =
    checkOptionalNhostUrl(rawNhostGraphqlUrl, 'NHOST_GRAPHQL_URL') ||
    (nhostSubdomain && nhostRegion
      ? `https://${nhostSubdomain}.hasura.${nhostRegion}.nhost.run/v1/graphql`
      : null);

  const hasNhostAdminSecret = !isPlaceholderValue(rawNhostAdminSecret);
  const parsedNhostJwt = parseNhostJwtSecretEnv(
    rawNhostJwtSecret,
    rawNhostJwtPublicKey,
    rawNhostJwtIssuer
  );
  const hasNhostJwtSecret = Boolean(
    parsedNhostJwt.jwtSecret || parsedNhostJwt.jwtPublicKeyPem
  );
  const nhostJwtAudience =
    !isPlaceholderValue(rawNhostJwtAudience) && rawNhostJwtAudience
      ? rawNhostJwtAudience.trim()
      : null;

  const nhostConfigured = Boolean(
    validNhostPostgresUrl ||
      (nhostSubdomain && nhostRegion) ||
      nhostAuthUrl ||
      nhostStorageUrl
  );

  // Supabase PostgreSQL configuration
  const rawSupabaseUrl = rawEnv.SUPABASE_URL;
  const rawSupabaseAnonKey = rawEnv.SUPABASE_ANON_KEY;
  const rawSupabaseServiceKey = rawEnv.SUPABASE_SERVICE_ROLE_KEY;
  const rawDatabaseUrl = rawEnv.DATABASE_URL;

  const hasValidSupabaseUrl =
    !isPlaceholderValue(rawSupabaseUrl) && isValidHttpsOrLocalUrl(rawSupabaseUrl!.trim());
  if (!isPlaceholderValue(rawSupabaseUrl) && !hasValidSupabaseUrl) {
    issues.push({
      variable: 'SUPABASE_URL',
      severity: 'error',
      message: 'SUPABASE_URL is set but is not a valid HTTP/HTTPS URL.',
    });
  }

  const hasSupabaseAnonKey = !isPlaceholderValue(rawSupabaseAnonKey);
  const hasServiceRoleKey = !isPlaceholderValue(rawSupabaseServiceKey);
  const hasDatabaseUrl = !isPlaceholderValue(rawDatabaseUrl);
  if (hasDatabaseUrl && !isValidPostgresConnectionString(rawDatabaseUrl!.trim())) {
    issues.push({
      variable: 'DATABASE_URL',
      severity: 'error',
      message: 'DATABASE_URL is set but is not a valid postgres:// or postgresql:// connection string.',
    });
  }
  const validDatabaseUrl =
    hasDatabaseUrl && isValidPostgresConnectionString(rawDatabaseUrl!.trim())
      ? rawDatabaseUrl!.trim()
      : null;

  // Provider selection: defaults to 'supabase' when DATABASE_PROVIDER is unset,
  // and selects 'nhost' when DATABASE_PROVIDER="nhost" is explicitly configured.
  const databaseProvider = parseDatabaseProvider(
    rawEnv.DATABASE_PROVIDER,
    'supabase',
    issues
  );
  const appRole = parsePostgresAppRole(rawEnv.POSTGRES_APP_ROLE, issues);

  // Resolve active PostgreSQL connection string strictly according to the selected provider
  const resolvedConnectionString =
    databaseProvider === 'nhost'
      ? validNhostPostgresUrl || validDatabaseUrl
      : validDatabaseUrl;
  const hasAnyPostgresConnectionString = Boolean(resolvedConnectionString);

  const supabaseConfigured =
    (hasValidSupabaseUrl && (hasSupabaseAnonKey || hasServiceRoleKey)) ||
    Boolean(validDatabaseUrl);

  if (databaseProvider === 'nhost' && !hasAnyPostgresConnectionString) {
    issues.push({
      variable: 'NHOST_POSTGRES_URL / DATABASE_URL',
      severity: 'warning',
      message:
        'DATABASE_PROVIDER is set to "nhost", but NHOST_POSTGRES_URL / DATABASE_URL is not configured. Application cannot connect to live Nhost PostgreSQL until connection credentials are provided.',
    });
  } else if (!supabaseConfigured && !(databaseProvider === 'nhost' && nhostConfigured)) {
    issues.push({
      variable: 'SUPABASE_URL / SUPABASE_ANON_KEY / DATABASE_URL',
      severity: 'warning',
      message:
        'Persistent PostgreSQL database (DATABASE_URL / NHOST_POSTGRES_URL / SUPABASE_URL) is not configured. Application is running without persistent database storage.',
    });
  }

  // AWS S3 configuration
  const rawAwsRegion = rawEnv.AWS_REGION;
  const rawS3Bucket = rawEnv.AWS_S3_BUCKET;
  const s3Configured = !isPlaceholderValue(rawAwsRegion) && !isPlaceholderValue(rawS3Bucket);

  return {
    nodeEnv,
    port,
    appUrl,
    databaseProvider,
    gemini: {
      configured: geminiConfigured,
      apiKey: geminiConfigured ? rawGeminiKey!.trim() : null,
      defaultModel: rawEnv.GEMINI_MODEL?.trim() || 'gemini-3-flash-preview',
      embeddingModel: rawEnv.GEMINI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-001',
    },
    postgres: {
      configured:
        hasAnyPostgresConnectionString ||
        (databaseProvider === 'supabase' && supabaseConfigured) ||
        (databaseProvider === 'nhost' && nhostConfigured),
      provider: databaseProvider,
      connectionStringConfigured: hasAnyPostgresConnectionString,
      connectionString: resolvedConnectionString,
      appRole,
    },
    nhost: {
      configured: nhostConfigured,
      subdomain: nhostSubdomain,
      region: nhostRegion,
      postgresUrl: validNhostPostgresUrl || (databaseProvider === 'nhost' ? validDatabaseUrl : null),
      postgresUrlConfigured: Boolean(
        validNhostPostgresUrl || (databaseProvider === 'nhost' && validDatabaseUrl)
      ),
      authUrl: nhostAuthUrl,
      storageUrl: nhostStorageUrl,
      graphqlUrl: nhostGraphqlUrl,
      adminSecret: hasNhostAdminSecret ? rawNhostAdminSecret!.trim() : null,
      adminSecretConfigured: hasNhostAdminSecret,
      jwtSecret: parsedNhostJwt.jwtSecret,
      jwtSecretConfigured: hasNhostJwtSecret,
      jwtPublicKeyPem: parsedNhostJwt.jwtPublicKeyPem,
      jwtIssuer: parsedNhostJwt.jwtIssuer,
      jwtAudience: nhostJwtAudience,
    },
    supabase: {
      configured: supabaseConfigured,
      url: hasValidSupabaseUrl ? rawSupabaseUrl!.trim() : null,
      anonKey: hasSupabaseAnonKey ? rawSupabaseAnonKey!.trim() : null,
      serviceRoleKey: hasServiceRoleKey ? rawSupabaseServiceKey!.trim() : null,
      serviceRoleKeyConfigured: hasServiceRoleKey,
      databaseUrlConfigured: Boolean(validDatabaseUrl),
    },
    awsS3: {
      configured: s3Configured,
      region: !isPlaceholderValue(rawAwsRegion) ? rawAwsRegion!.trim() : null,
      bucketName: !isPlaceholderValue(rawS3Bucket) ? rawS3Bucket!.trim() : null,
    },
    validationIssues: issues,
  };
}
