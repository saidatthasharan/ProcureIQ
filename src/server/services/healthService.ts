import { DatabaseProvider, ServerEnvConfig, EnvValidationIssue } from '../config/env.ts';
import {
  ActiveObjectStoreImplementation,
  ActiveRepositoryImplementation,
  DatabaseHealthReport,
} from '../database/supabaseAdapter.ts';
import { ISystemRepository } from '../repositories/systemRepository.ts';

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
      | 'postgres_persistent';
    mode: string;
    status: string;
    message: string;
    projectHost: string | null;
    latencyMs: number | null;
  };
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

    return {
      status: hasFatalConfigError || hasBrokenConfiguredDb ? 'degraded' : 'ok',
      service: metadata.serviceName,
      phase: metadata.architecturePhase,
      environment: this.env.nodeEnv,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      persistence: {
        configured: dbHealth.configured,
        provider: dbHealth.provider ?? this.env.databaseProvider,
        endpointReachable: dbHealth.endpointReachable ?? false,
        schemaVerified: dbHealth.schemaVerified ?? false,
        verifiedTablesCount: dbHealth.verifiedTablesCount,
        readWriteVerified: dbHealth.readWriteVerified ?? false,
        postgresRepositoryBound: dbHealth.postgresRepositoryBound ?? false,
        activeRepositoryImplementation:
          dbHealth.activeRepositoryImplementation ??
          (dbHealth.postgresRepositoryBound
            ? 'PostgresPhaseF2RepositoryRegistry'
            : 'InMemoryPhaseF2RepositoryRegistry'),
        activeObjectStoreImplementation:
          dbHealth.activeObjectStoreImplementation ??
          (this.env.supabase.url && this.env.supabase.serviceRoleKeyConfigured
            ? 'SupabasePrivateBinaryObjectStore'
            : 'InMemoryPrivateBinaryObjectStore'),
        persistentStorageActive: dbHealth.persistentStorageActive,
        activeStorageEngine: dbHealth.activeStorageEngine ?? 'in_memory_ephemeral',
        mode: dbHealth.mode,
        status: dbHealth.status,
        message: dbHealth.message,
        projectHost: dbHealth.projectHost,
        latencyMs: dbHealth.latencyMs,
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
