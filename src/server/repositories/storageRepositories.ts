import {
  ApprovalSignoffStage,
  AuditLogEntry,
  CommercialTerms,
  ConversionRule,
  ExtractionException,
  GovernanceSettings,
  LineItem,
  QuestionnaireQuestion,
  SavedScenarioSnapshot,
  ScenarioConfig,
  Vendor,
  VendorQuestionnaireResponse,
  VendorQuoteCell,
} from '../../types/procurement.ts';
import { DocumentChunkRecord, RagEvaluationQuestionCase, RagEvaluationRunRecord } from '../../types/ragLab.ts';
import {
  EnvironmentScope,
  RequestIsolationContext,
  SandboxGroundTruthVerificationReport,
  SandboxScenarioDefinition,
} from '../../types/sandbox.ts';
import { assertIsolationBoundaryMatch } from '../middleware/isolationGuard.ts';

/**
 * Release 2 — Six Logical Storage Boundaries (Implemented via Repository Interfaces
 * and Isolated In-Memory Stores).
 *
 * No external databases or cloud services are provisioned. Each boundary enforces
 * strict `orgId` and `environmentScope` separation so sandbox data never mixes
 * with operational customer records.
 */

export interface OperationalProcurementProjectRecord {
  projectId: string;
  orgId: string;
  environmentScope: 'operational';
  rfqTitle: string;
  lineItems: LineItem[];
  vendors: Vendor[];
  quoteCells: VendorQuoteCell[];
  exceptions: ExtractionException[];
  conversionRules: ConversionRule[];
  questions: QuestionnaireQuestion[];
  responses: VendorQuestionnaireResponse[];
  commercialTerms: CommercialTerms;
  governanceSettings: GovernanceSettings;
  activeScenarioConfig: ScenarioConfig;
  savedSnapshots: SavedScenarioSnapshot[];
  updatedAt: string;
}

export interface SupplierDocumentFileRecord {
  documentId: string;
  orgId: string;
  environmentScope: EnvironmentScope;
  vendorId: string;
  fileName: string;
  documentFormat: string;
  revisionNumber: number;
  sha256Fingerprint: string;
  sizeLabel: string;
  summaryText: string;
  uploadedAt: string;
  isSynthetic: boolean;
}

export interface ApprovalChainLedgerRecord {
  projectId: string;
  orgId: string;
  environmentScope: EnvironmentScope;
  decisionFingerprint: string;
  stages: ApprovalSignoffStage[];
  updatedAt: string;
}

export interface LogicalStorageBoundarySummary {
  boundaryId: 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B6';
  name: string;
  storageEngine: 'in_memory_isolated_repository';
  ownerModule: string;
  allowedEnvironmentScopes: EnvironmentScope[];
  recordCountForCallerOrg: number;
  isolationPolicy: string;
}

// 1. Boundary B1 — Operational Procurement Data Repository
export interface IOperationalProcurementRepository {
  saveProject(
    ctx: RequestIsolationContext,
    project: OperationalProcurementProjectRecord
  ): void;
  getProject(
    ctx: RequestIsolationContext,
    projectId: string
  ): OperationalProcurementProjectRecord | null;
  listProjects(ctx: RequestIsolationContext): OperationalProcurementProjectRecord[];
}

export class InMemoryOperationalProcurementRepository
  implements IOperationalProcurementRepository
{
  private readonly store = new Map<string, OperationalProcurementProjectRecord>();

  public saveProject(
    ctx: RequestIsolationContext,
    project: OperationalProcurementProjectRecord
  ): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: project.orgId,
      resourceEnvironmentScope: 'operational',
    });
    if (project.environmentScope !== 'operational') {
      throw new Error('Boundary B1 only accepts operational environmentScope records.');
    }
    this.store.set(`${project.orgId}::${project.projectId}`, structuredClone(project));
  }

  public getProject(
    ctx: RequestIsolationContext,
    projectId: string
  ): OperationalProcurementProjectRecord | null {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: ctx.orgId,
      resourceEnvironmentScope: 'operational',
    });
    const record = this.store.get(`${ctx.orgId}::${projectId}`);
    if (!record) return null;
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: record.orgId,
      resourceEnvironmentScope: record.environmentScope,
    });
    return structuredClone(record);
  }

  public listProjects(ctx: RequestIsolationContext): OperationalProcurementProjectRecord[] {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: ctx.orgId,
      resourceEnvironmentScope: 'operational',
    });
    return Array.from(this.store.values())
      .filter((r) => r.orgId === ctx.orgId && r.environmentScope === 'operational')
      .map((r) => structuredClone(r));
  }

  public countForOrg(orgId: string): number {
    return Array.from(this.store.values()).filter((r) => r.orgId === orgId).length;
  }
}

// 2. Boundary B2 — Supplier Document Files Vault Repository
export interface ISupplierDocumentRepository {
  putDocument(ctx: RequestIsolationContext, doc: SupplierDocumentFileRecord): void;
  listDocuments(ctx: RequestIsolationContext): SupplierDocumentFileRecord[];
  clearSandboxDocumentsForOrg(ctx: RequestIsolationContext): void;
}

export class InMemorySupplierDocumentRepository implements ISupplierDocumentRepository {
  private readonly store = new Map<string, SupplierDocumentFileRecord>();

  public putDocument(ctx: RequestIsolationContext, doc: SupplierDocumentFileRecord): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: doc.orgId,
      resourceEnvironmentScope: doc.environmentScope,
    });
    const key = `${doc.orgId}::${doc.environmentScope}::${doc.documentId}`;
    this.store.set(key, structuredClone(doc));
  }

  public listDocuments(ctx: RequestIsolationContext): SupplierDocumentFileRecord[] {
    return Array.from(this.store.values())
      .filter((doc) => {
        if (doc.orgId !== ctx.orgId) return false;
        if (ctx.environmentScope === 'ai_lab') {
          return doc.environmentScope === 'sandbox' || doc.environmentScope === 'ai_lab';
        }
        return doc.environmentScope === ctx.environmentScope;
      })
      .map((d) => structuredClone(d));
  }

  public clearSandboxDocumentsForOrg(ctx: RequestIsolationContext): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: ctx.orgId,
      resourceEnvironmentScope: 'sandbox',
    });
    for (const [key, val] of this.store.entries()) {
      if (val.orgId === ctx.orgId && val.environmentScope === 'sandbox') {
        this.store.delete(key);
      }
    }
  }

  public countForOrg(orgId: string, scope: EnvironmentScope): number {
    return Array.from(this.store.values()).filter(
      (d) => d.orgId === orgId && d.environmentScope === scope
    ).length;
  }
}

// 3. Boundary B3 — Document Chunks & Embeddings Repository (Prepared for Release 3)
export interface IDocumentChunkRepository {
  upsertChunks(ctx: RequestIsolationContext, chunks: DocumentChunkRecord[]): void;
  queryChunks(
    ctx: RequestIsolationContext,
    filter?: { vendorId?: string; itemId?: string }
  ): DocumentChunkRecord[];
  clearChunksForScope(ctx: RequestIsolationContext): void;
}

export class InMemoryDocumentChunkRepository implements IDocumentChunkRepository {
  private readonly store = new Map<string, DocumentChunkRecord>();

  public upsertChunks(ctx: RequestIsolationContext, chunks: DocumentChunkRecord[]): void {
    for (const chunk of chunks) {
      assertIsolationBoundaryMatch({
        callerContext: ctx,
        resourceOrgId: chunk.orgId,
        resourceEnvironmentScope: chunk.environmentScope,
        allowAiLabToReadSandboxCorpus: true,
      });
      const key = `${chunk.orgId}::${chunk.environmentScope}::${chunk.chunkId}`;
      this.store.set(key, structuredClone(chunk));
    }
  }

  public queryChunks(
    ctx: RequestIsolationContext,
    filter?: { vendorId?: string; itemId?: string }
  ): DocumentChunkRecord[] {
    return Array.from(this.store.values())
      .filter((chunk) => {
        if (chunk.orgId !== ctx.orgId) return false;
        const scopeMatches =
          chunk.environmentScope === ctx.environmentScope ||
          (ctx.environmentScope === 'ai_lab' && chunk.environmentScope === 'sandbox');
        if (!scopeMatches) return false;
        if (filter?.vendorId && chunk.vendorId !== filter.vendorId) return false;
        if (filter?.itemId && !chunk.mentionedItemIds.includes(filter.itemId)) return false;
        return true;
      })
      .map((c) => structuredClone(c));
  }

  public clearChunksForScope(ctx: RequestIsolationContext): void {
    for (const [key, val] of this.store.entries()) {
      if (val.orgId === ctx.orgId && val.environmentScope === ctx.environmentScope) {
        this.store.delete(key);
      }
    }
  }

  public countForOrg(orgId: string): number {
    return Array.from(this.store.values()).filter((c) => c.orgId === orgId).length;
  }
}

// 4. Boundary B4 — Sandbox Fixtures, Active Sandbox Sessions & Ground-Truth Results
export interface ActiveSandboxSessionRecord {
  orgId: string;
  environmentScope: 'sandbox';
  activeScenarioId: string;
  scenarioDefinition: SandboxScenarioDefinition;
  lastVerificationReport?: SandboxGroundTruthVerificationReport;
  activatedAt: string;
  resetCount: number;
}

export interface ISandboxFixtureRepository {
  registerScenarioCatalog(scenarios: SandboxScenarioDefinition[]): void;
  listCatalog(): SandboxScenarioDefinition[];
  getCatalogScenario(scenarioId: string): SandboxScenarioDefinition | null;
  getActiveSession(ctx: RequestIsolationContext): ActiveSandboxSessionRecord | null;
  saveActiveSession(
    ctx: RequestIsolationContext,
    session: ActiveSandboxSessionRecord
  ): void;
}

export class InMemorySandboxFixtureRepository implements ISandboxFixtureRepository {
  private readonly catalog = new Map<string, SandboxScenarioDefinition>();
  private readonly activeSessions = new Map<string, ActiveSandboxSessionRecord>();

  public registerScenarioCatalog(scenarios: SandboxScenarioDefinition[]): void {
    for (const sc of scenarios) {
      this.catalog.set(sc.id, structuredClone(sc));
    }
  }

  public listCatalog(): SandboxScenarioDefinition[] {
    return Array.from(this.catalog.values()).map((s) => structuredClone(s));
  }

  public getCatalogScenario(scenarioId: string): SandboxScenarioDefinition | null {
    const found = this.catalog.get(scenarioId);
    return found ? structuredClone(found) : null;
  }

  public getActiveSession(ctx: RequestIsolationContext): ActiveSandboxSessionRecord | null {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: ctx.orgId,
      resourceEnvironmentScope: 'sandbox',
      allowAiLabToReadSandboxCorpus: true,
    });
    const session = this.activeSessions.get(ctx.orgId);
    return session ? structuredClone(session) : null;
  }

  public saveActiveSession(
    ctx: RequestIsolationContext,
    session: ActiveSandboxSessionRecord
  ): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: session.orgId,
      resourceEnvironmentScope: 'sandbox',
    });
    this.activeSessions.set(session.orgId, structuredClone(session));
  }

  public countCatalog(): number {
    return this.catalog.size;
  }
}

// 5. Boundary B5 — RAG Evaluation Datasets & Experiment Results (Prepared for Release 3)
export interface IRagEvaluationRepository {
  registerBenchmarkQuestions(questions: RagEvaluationQuestionCase[]): void;
  listBenchmarkQuestions(scenarioId?: string): RagEvaluationQuestionCase[];
  recordEvaluationRun(ctx: RequestIsolationContext, run: RagEvaluationRunRecord): void;
  listEvaluationRuns(ctx: RequestIsolationContext): RagEvaluationRunRecord[];
}

export class InMemoryRagEvaluationRepository implements IRagEvaluationRepository {
  private benchmarkQuestions: RagEvaluationQuestionCase[] = [];
  private readonly runs = new Map<string, RagEvaluationRunRecord[]>();

  public registerBenchmarkQuestions(questions: RagEvaluationQuestionCase[]): void {
    this.benchmarkQuestions = structuredClone(questions);
  }

  public listBenchmarkQuestions(scenarioId?: string): RagEvaluationQuestionCase[] {
    const list = scenarioId
      ? this.benchmarkQuestions.filter((q) => q.scenarioId === scenarioId)
      : this.benchmarkQuestions;
    return structuredClone(list);
  }

  public recordEvaluationRun(
    ctx: RequestIsolationContext,
    run: RagEvaluationRunRecord
  ): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: run.orgId,
      resourceEnvironmentScope: run.environmentScope,
    });
    const existing = this.runs.get(ctx.orgId) ?? [];
    this.runs.set(ctx.orgId, [structuredClone(run), ...existing]);
  }

  public listEvaluationRuns(ctx: RequestIsolationContext): RagEvaluationRunRecord[] {
    return structuredClone(this.runs.get(ctx.orgId) ?? []);
  }

  public countQuestions(): number {
    return this.benchmarkQuestions.length;
  }
}

// 6. Boundary B6 — Audit & Approval History Ledger Repository (Append-Only Audit Log)
export interface IAuditAndApprovalRepository {
  appendAuditEvent(
    ctx: RequestIsolationContext,
    event: AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope }
  ): void;
  listAuditEvents(
    ctx: RequestIsolationContext
  ): Array<AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope }>;
  saveApprovalChain(
    ctx: RequestIsolationContext,
    record: ApprovalChainLedgerRecord
  ): void;
  getApprovalChain(
    ctx: RequestIsolationContext,
    projectId: string
  ): ApprovalChainLedgerRecord | null;
}

export class InMemoryAuditAndApprovalRepository implements IAuditAndApprovalRepository {
  private readonly auditEvents: Array<
    AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope }
  > = [];
  private readonly approvalChains = new Map<string, ApprovalChainLedgerRecord>();

  public appendAuditEvent(
    ctx: RequestIsolationContext,
    event: AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope }
  ): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: event.orgId,
      resourceEnvironmentScope: event.environmentScope,
    });
    // Append-only: never mutates or deletes prior audit events
    this.auditEvents.unshift(structuredClone(event));
  }

  public listAuditEvents(
    ctx: RequestIsolationContext
  ): Array<AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope }> {
    return this.auditEvents
      .filter(
        (e) => e.orgId === ctx.orgId && e.environmentScope === ctx.environmentScope
      )
      .map((e) => structuredClone(e));
  }

  public saveApprovalChain(
    ctx: RequestIsolationContext,
    record: ApprovalChainLedgerRecord
  ): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: record.orgId,
      resourceEnvironmentScope: record.environmentScope,
    });
    const key = `${record.orgId}::${record.environmentScope}::${record.projectId}`;
    this.approvalChains.set(key, structuredClone(record));
  }

  public getApprovalChain(
    ctx: RequestIsolationContext,
    projectId: string
  ): ApprovalChainLedgerRecord | null {
    const key = `${ctx.orgId}::${ctx.environmentScope}::${projectId}`;
    const found = this.approvalChains.get(key);
    return found ? structuredClone(found) : null;
  }

  public countForOrg(orgId: string, scope: EnvironmentScope): number {
    return this.auditEvents.filter(
      (e) => e.orgId === orgId && e.environmentScope === scope
    ).length;
  }
}

export interface StorageBoundaryRegistry {
  b1Operational: InMemoryOperationalProcurementRepository;
  b2Documents: InMemorySupplierDocumentRepository;
  b3Chunks: InMemoryDocumentChunkRepository;
  b4Sandbox: InMemorySandboxFixtureRepository;
  b5RagEval: InMemoryRagEvaluationRepository;
  b6AuditLedger: InMemoryAuditAndApprovalRepository;
  describeBoundaries(ctx: RequestIsolationContext): LogicalStorageBoundarySummary[];
}

export function createStorageBoundaryRegistry(): StorageBoundaryRegistry {
  const b1Operational = new InMemoryOperationalProcurementRepository();
  const b2Documents = new InMemorySupplierDocumentRepository();
  const b3Chunks = new InMemoryDocumentChunkRepository();
  const b4Sandbox = new InMemorySandboxFixtureRepository();
  const b5RagEval = new InMemoryRagEvaluationRepository();
  const b6AuditLedger = new InMemoryAuditAndApprovalRepository();

  return {
    b1Operational,
    b2Documents,
    b3Chunks,
    b4Sandbox,
    b5RagEval,
    b6AuditLedger,
    describeBoundaries(ctx: RequestIsolationContext): LogicalStorageBoundarySummary[] {
      return [
        {
          boundaryId: 'B1',
          name: 'Operational Procurement Store',
          storageEngine: 'in_memory_isolated_repository',
          ownerModule: 'ProcurementWorkspaceService',
          allowedEnvironmentScopes: ['operational'],
          recordCountForCallerOrg: b1Operational.countForOrg(ctx.orgId),
          isolationPolicy:
            'Strictly isolated to environmentScope="operational" and caller orgId. Never mixes with Sandbox fixtures.',
        },
        {
          boundaryId: 'B2',
          name: 'Supplier Document Vault',
          storageEngine: 'in_memory_isolated_repository',
          ownerModule: 'DocumentIngestionService',
          allowedEnvironmentScopes: ['operational', 'sandbox'],
          recordCountForCallerOrg: b2Documents.countForOrg(
            ctx.orgId,
            ctx.environmentScope
          ),
          isolationPolicy:
            'Partitioned by (orgId, environmentScope) with immutable SHA-256 content hashes and revision lineage.',
        },
        {
          boundaryId: 'B3',
          name: 'Document Chunks & Embeddings Store',
          storageEngine: 'in_memory_isolated_repository',
          ownerModule: 'RagIngestionPipeline (Release 3 Target)',
          allowedEnvironmentScopes: ['operational', 'sandbox', 'ai_lab'],
          recordCountForCallerOrg: b3Chunks.countForOrg(ctx.orgId),
          isolationPolicy:
            'Mandatory metadata pre-filter on (orgId, environmentScope) before any lexical or vector similarity calculation.',
        },
        {
          boundaryId: 'B4',
          name: 'Sandbox Fixtures & Ground-Truth Store',
          storageEngine: 'in_memory_isolated_repository',
          ownerModule: 'ProcurementSandboxService',
          allowedEnvironmentScopes: ['sandbox'],
          recordCountForCallerOrg: b4Sandbox.countCatalog(),
          isolationPolicy:
            '100% synthetic datasets tagged isSynthetic=true and environmentScope="sandbox". Supports 1-click ephemeral reset.',
        },
        {
          boundaryId: 'B5',
          name: 'RAG Evaluation Datasets & Telemetry Store',
          storageEngine: 'in_memory_isolated_repository',
          ownerModule: 'AiIntelligenceLabService (Release 3 Target)',
          allowedEnvironmentScopes: ['ai_lab', 'sandbox'],
          recordCountForCallerOrg: b5RagEval.countQuestions(),
          isolationPolicy:
            'Isolated benchmark questions and evaluation metrics; never mutates procurement quotes or award calculations.',
        },
        {
          boundaryId: 'B6',
          name: 'Append-Only Audit & Approval Ledger',
          storageEngine: 'in_memory_isolated_repository',
          ownerModule: 'GovernanceAuditService',
          allowedEnvironmentScopes: ['operational', 'sandbox'],
          recordCountForCallerOrg: b6AuditLedger.countForOrg(
            ctx.orgId,
            ctx.environmentScope
          ),
          isolationPolicy:
            'Append-only event log partitioned by (orgId, environmentScope); reversals record compensating events.',
        },
      ];
    },
  };
}
