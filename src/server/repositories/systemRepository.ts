import { DatabaseHealthReport, IDatabaseAdapter } from '../database/supabaseAdapter.ts';

export interface SystemMetadataRecord {
  serviceName: string;
  architecturePhase: string;
  guidingPrinciple: string;
}

export interface ISystemRepository {
  getSystemMetadata(): SystemMetadataRecord;
  getDatabaseHealth(): Promise<DatabaseHealthReport>;
}

export class SystemRepository implements ISystemRepository {
  private readonly dbAdapter: IDatabaseAdapter;

  constructor(dbAdapter: IDatabaseAdapter) {
    this.dbAdapter = dbAdapter;
  }

  public getSystemMetadata(): SystemMetadataRecord {
    return {
      serviceName: 'procureiq-api',
      architecturePhase: 'Phase F.1 & F.2 — Backend Foundation & Persistence Architecture',
      guidingPrinciple: 'AI understands. Application code calculates. The buyer decides.',
    };
  }

  public async getDatabaseHealth(): Promise<DatabaseHealthReport> {
    return this.dbAdapter.checkHealth();
  }
}
