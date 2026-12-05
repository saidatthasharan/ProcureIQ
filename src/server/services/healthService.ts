import { DatabaseProvider, ServerEnvConfig, EnvValidationIssue } from '../config/env.ts';
import { REQUIRED_PHASE_F2_TABLES } from '../database/migrationRegistry.ts';
import {
  ActiveObjectStoreImplementation,
  ActiveRepositoryImplementation,
  DatabaseHealthReport,
} from '../database/supabaseAdapter.ts';
import { ISystemRepository } from '../repositories/systemRepository.ts';

export interface SixSubsystemHealthTelemetry {
  postgresConnectivity: {
    status: 'VERIFIED' | 'UNREACHABLE' | 'NOT_CONFIGURED';
    configured: boolean;
    endpointReachable: boolean;
    provider: DatabaseProvider;
    projectHost: string | null;
    latencyMs: number | null;
  };
  migrationSchemaVerification: {
    status: 'VERIFIED' | 'INCOMPLETE' | 'UNVERIFIED';
    schemaVerified: boolean;
    verifiedTablesCount: number;
    requiredTablesCount: number;
  };
  transactionalReadWriteVerification: {
    status: 'VERIFIED' | 'UNVERIFIED';
    readWriteVerified: boolean;
    nonSuperuserAppRole: string;
  };
  authenticationConfiguration: {
    status: 'CONFIGURED' | 'SIMULATION_FALLBACK';
    provider: 'nhost' | 'supabase' | 'local_simulation';
    jwtVerificationConfigured: boolean;
    databaseBackedMembershipRequired: boolean;
  };
  privateDocumentStorage: {
    status: 'CONFIGURED_UNVERIFIED' | 'EPHEMERAL_IN_MEMORY';
    implementation: ActiveObjectStoreImplementation;
    bucketName: 'supplier-documents-vault';
    persistentPrivateVaultConfigured: boolean;
    liveUploadDownloadVerified: boolean;
  };
  activeRepositoryImplementation: {
    status: 'PERSISTENT_POSTGRES' | 'EPHEMERAL_IN_MEMORY';
    implementation: ActiveRepositoryImplementation;
    postgresRepositoryBound: boolean;
    persistentStorageActive: boolean;
  };
}

export interface SafeHealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  phase: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
  persistence: {
    configured: boolean;
    provider?: DatabaseProvider;
    endpointReachable?: boolean;
    schemaVerified?: boolean;
    verifiedTablesCount?: number;
    readWriteVerified?: boolean;
    postgresRepositoryBound?: boolean;
    activeRepositoryImplementation?: ActiveRepositoryImplementation;
    activeObjectStoreImplementation?: ActiveObjectStoreImplementation;
    persistentStorageActive: boolean;
    activeStorageEngine?:
      | 'in_memory_ephemeral'
      | 'supabase_postgres_persistent'
      | 'nhost_postgres_persistent'
      | 'postgres_persistent';
    mode: string;
    status: string;
    message: string;
    projectHost: string | null;
    latencyMs: number | null;
  };
  healthChecks: SixSubsystemHealthTelemetry;
  integrations: {
    geminiApiConfigured: boolean;
    s3StorageConfigured: boolean;
    nhostConfigured?: boolean;
  };
  configValidation: {
    valid: boolean;
    errorCount: number;
    warningCount: number;
    issues: EnvValidationIssue[];
  };
}

export class HealthService {
  private readonly repository: ISystemRepository;
  private readonly env: ServerEnvConfig;

  constructor(repository: ISystemRepository, env: ServerEnvConfig) {
    this.repository = repository;
    this.env = env;
  }

  public async getSystemHealth(): Promise<SafeHealthResponse> {
    const metadata = this.repository.getSystemMetadata();
    const dbHealth: DatabaseHealthReport = await this.repository.getDatabaseHealth();

    const errors = this.env.validationIssues.filter((i) => i.severity === 'error');
    const warnings = this.env.validationIssues.filter((i) => i.severity === 'warning');

    const hasFatalConfigError = errors.length > 0;
    const hasBrokenConfiguredDb =
      dbHealth.configured && (dbHealth.status === 'UNREACHABLE' || dbHealth.status === 'ERROR');

    const provider = dbHealth.provider ?? this.env.databaseProvider;
    const endpointReachable = dbHealth.endpointReachable ?? false;
    const schemaVerified = dbHealth.schemaVerified ?? false;
    const verifiedTablesCount = dbHealth.verifiedTablesCount ?? (schemaVerified ? REQUIRED_PHASE_F2_TABLES.length : 0);
    const readWriteVerified = dbHealth.readWriteVerified ?? false;
    const postgresRepositoryBound = dbHealth.postgresRepositoryBound ?? false;

    const activeRepositoryImplementation: ActiveRepositoryImplementation =
      dbHealth.activeRepositoryImplementation ??
      (postgresRepositoryBound
        ? 'PostgresPhaseF2RepositoryRegistry'
        : 'InMemoryPhaseF2RepositoryRegistry');

    const activeObjectStoreImplementation: ActiveObjectStoreImplementation =
      dbHealth.activeObjectStoreImplementation ??
      (this.env.databaseProvider === 'nhost' &&
      this.env.nhost.storageUrl &&
      this.env.nhost.adminSecretConfigured
        ? 'NhostPrivateBinaryObjectStore'
        : this.env.supabase.url && this.env.supabase.serviceRoleKeyConfigured
          ? 'SupabasePrivateBinaryObjectStore'
          : this.env.nhost.storageUrl && this.env.nhost.adminSecretConfigured
            ? 'NhostPrivateBinaryObjectStore'
            : 'InMemoryPrivateBinaryObjectStore');

    const nhostJwtConfigured = Boolean(
      this.env.nhost.jwtSecretConfigured ||
        this.env.nhost.jwtPublicKeyPem ||
        process.env.NHOST_JWT_SECRET?.trim() ||
        process.env.NHOST_JWT_PUBLIC_KEY_PEM?.trim() ||
        process.env.NHOST_JWT_KEYS_JSON?.trim()
    );
    const supabaseJwtConfigured = Boolean(
      process.env.SUPABASE_JWT_SECRET?.trim() ||
        process.env.SUPABASE_JWT_PUBLIC_KEY_PEM?.trim() ||
        process.env.SUPABASE_JWT_KEYS_JSON?.trim()
    );
    const jwtVerificationConfigured = nhostJwtConfigured || supabaseJwtConfigured;
    const authProvider: 'nhost' | 'supabase' | 'local_simulation' =
      nhostJwtConfigured || (this.env.databaseProvider === 'nhost' && this.env.nhost.configured)
        ? 'nhost'
        : supabaseJwtConfigured || this.env.supabase.configured
          ? 'supabase'
          : 'local_simulation';

    const persistentPrivateVaultConfigured =
      activeObjectStoreImplementation === 'NhostPrivateBinaryObjectStore' ||
      activeObjectStoreImplementation === 'SupabasePrivateBinaryObjectStore';

    return {
      status: hasFatalConfigError || hasBrokenConfiguredDb ? 'degraded' : 'ok',
      service: metadata.serviceName,
      phase: metadata.architecturePhase,
      environment: this.env.nodeEnv,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      persistence: {
        configured: dbHealth.configured,
        provider,
        endpointReachable,
        schemaVerified,
        verifiedTablesCount: dbHealth.verifiedTablesCount,
        readWriteVerified,
        postgresRepositoryBound,
        activeRepositoryImplementation,
        activeObjectStoreImplementation,
        persistentStorageActive: dbHealth.persistentStorageActive,
        activeStorageEngine: dbHealth.activeStorageEngine ?? 'in_memory_ephemeral',
        mode: dbHealth.mode,
        status: dbHealth.status,
        message: dbHealth.message,
        projectHost: dbHealth.projectHost,
        latencyMs: dbHealth.latencyMs,
      },
      healthChecks: {
        postgresConnectivity: {
          status: !dbHealth.configured
            ? 'NOT_CONFIGURED'
            : endpointReachable
              ? 'VERIFIED'
              : 'UNREACHABLE',
          configured: dbHealth.configured,
          endpointReachable,
          provider,
          projectHost: dbHealth.projectHost,
          latencyMs: dbHealth.latencyMs,
        },
        migrationSchemaVerification: {
          status: schemaVerified
            ? 'VERIFIED'
            : endpointReachable && verifiedTablesCount > 0
              ? 'INCOMPLETE'
              : 'UNVERIFIED',
          schemaVerified,
          verifiedTablesCount,
          requiredTablesCount: REQUIRED_PHASE_F2_TABLES.length,
        },
        transactionalReadWriteVerification: {
          status: readWriteVerified ? 'VERIFIED' : 'UNVERIFIED',
          readWriteVerified,
          nonSuperuserAppRole: this.env.postgres.appRole,
        },
        authenticationConfiguration: {
          status: jwtVerificationConfigured ? 'CONFIGURED' : 'SIMULATION_FALLBACK',
          provider: authProvider,
          jwtVerificationConfigured,
          databaseBackedMembershipRequired: true,
        },
        privateDocumentStorage: {
          // Configuration alone cannot prove that live Storage permissions and file I/O work.
          status: persistentPrivateVaultConfigured
            ? 'CONFIGURED_UNVERIFIED'
            : 'EPHEMERAL_IN_MEMORY',
          implementation: activeObjectStoreImplementation,
          bucketName: 'supplier-documents-vault',
          persistentPrivateVaultConfigured,
          liveUploadDownloadVerified: false,
        },
        activeRepositoryImplementation: {
          status:
            activeRepositoryImplementation === 'PostgresPhaseF2RepositoryRegistry' &&
            dbHealth.persistentStorageActive
              ? 'PERSISTENT_POSTGRES'
              : 'EPHEMERAL_IN_MEMORY',
          implementation: activeRepositoryImplementation,
          postgresRepositoryBound,
          persistentStorageActive: dbHealth.persistentStorageActive,
        },
      },
      integrations: {
        geminiApiConfigured: this.env.gemini.configured,
        s3StorageConfigured: this.env.awsS3.configured,
        nhostConfigured: this.env.nhost.configured,
      },
      configValidation: {
        valid: errors.length === 0,
        errorCount: errors.length,
        warningCount: warnings.length,
        issues: this.env.validationIssues,
      },
    };
  }
}

