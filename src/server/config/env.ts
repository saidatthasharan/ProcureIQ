import dotenv from 'dotenv';

dotenv.config();

export type NodeEnv = 'development' | 'production' | 'test';

export interface EnvValidationIssue {
  variable: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface ServerEnvConfig {
  nodeEnv: NodeEnv;
  port: number;
  appUrl: string | null;
  gemini: {
    configured: boolean;
    apiKey: string | null;
    defaultModel: string;
    embeddingModel: string;
  };
  supabase: {
    configured: boolean;
    url: string | null;
    anonKey: string | null;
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
    'YOUR_POSTGRES_CONNECTION_STRING',
    'YOUR_AWS_S3_BUCKET',
  ];
  return placeholders.includes(trimmed);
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

  // Ensure no VITE_ leaked secrets exist
  const leakedViteVars = Object.keys(rawEnv).filter(
    (key) =>
      key.startsWith('VITE_') &&
      Boolean(rawEnv[key]) &&
      /(GEMINI|SERVICE_ROLE|DATABASE_URL|SECRET|PRIVATE|PASSWORD)/i.test(key)
  );
  if (leakedViteVars.length > 0) {
    issues.push({
      variable: 'VITE_*',
      severity: 'error',
      message: `Server-side secrets (${leakedViteVars.join(', ')}) must NEVER be prefixed with VITE_.`,
    });
  }

  // Supabase PostgreSQL configuration
  const rawSupabaseUrl = rawEnv.SUPABASE_URL;
  const rawSupabaseAnonKey = rawEnv.SUPABASE_ANON_KEY;
  const rawSupabaseServiceKey = rawEnv.SUPABASE_SERVICE_ROLE_KEY;
  const rawDatabaseUrl = rawEnv.DATABASE_URL;

  const hasValidSupabaseUrl = !isPlaceholderValue(rawSupabaseUrl) && isValidHttpsOrLocalUrl(rawSupabaseUrl!.trim());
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

  const supabaseConfigured = (hasValidSupabaseUrl && (hasSupabaseAnonKey || hasServiceRoleKey)) || hasDatabaseUrl;
  if (!supabaseConfigured) {
    issues.push({
      variable: 'SUPABASE_URL / SUPABASE_ANON_KEY / DATABASE_URL',
      severity: 'warning',
      message: 'Persistent Supabase PostgreSQL database is not configured. Application is running without persistent database storage.',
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
    gemini: {
      configured: geminiConfigured,
      apiKey: geminiConfigured ? rawGeminiKey!.trim() : null,
      defaultModel: rawEnv.GEMINI_MODEL?.trim() || 'gemini-3-flash-preview',
      embeddingModel: rawEnv.GEMINI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-001',
    },
    supabase: {
      configured: supabaseConfigured,
      url: hasValidSupabaseUrl ? rawSupabaseUrl!.trim() : null,
      anonKey: hasSupabaseAnonKey ? rawSupabaseAnonKey!.trim() : null,
      serviceRoleKeyConfigured: hasServiceRoleKey,
      databaseUrlConfigured: hasDatabaseUrl,
    },
    awsS3: {
      configured: s3Configured,
      region: !isPlaceholderValue(rawAwsRegion) ? rawAwsRegion!.trim() : null,
      bucketName: !isPlaceholderValue(rawS3Bucket) ? rawS3Bucket!.trim() : null,
    },
    validationIssues: issues,
  };
}
