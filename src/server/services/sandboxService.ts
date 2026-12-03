import { CURATED_SANDBOX_SCENARIOS } from '../../data/sandboxScenarios.ts';
import { createAuditLogEntry } from '../../services/procurementEngine.ts';
import {
  buildStructureAwareCorpusChunks,
  GOLDEN_RAG_EVALUATION_CASES,
} from '../../services/ragEngine.ts';
import {
  generateParametricSandboxScenario,
  verifySandboxGroundTruth,
} from '../../services/sandboxEngine.ts';
import {
  ParametricSandboxGeneratorConfig,
  RequestIsolationContext,
  SandboxGroundTruthVerificationReport,
  SandboxScenarioDataset,
  SandboxScenarioDefinition,
} from '../../types/sandbox.ts';
import { ApiError } from '../middleware/errorHandler.ts';
import {
  ActiveSandboxSessionRecord,
  LogicalStorageBoundarySummary,
  StorageBoundaryRegistry,
} from '../repositories/storageRepositories.ts';

export class SandboxService {
  private readonly storage: StorageBoundaryRegistry;

  constructor(storage: StorageBoundaryRegistry) {
    this.storage = storage;
    this.storage.b4Sandbox.registerScenarioCatalog(CURATED_SANDBOX_SCENARIOS);
    this.storage.b5RagEval.registerBenchmarkQuestions(GOLDEN_RAG_EVALUATION_CASES);
  }

  public listScenarios(): SandboxScenarioDefinition[] {
    return this.storage.b4Sandbox.listCatalog();
  }

  public describeStorageBoundaries(
    ctx: RequestIsolationContext
  ): LogicalStorageBoundarySummary[] {
    return this.storage.describeBoundaries(ctx);
  }

  public activateScenario(
    ctx: RequestIsolationContext,
    scenarioId: string,
    initialExtractionState: 'unextracted' | 'extracted_NeedsReview' = 'extracted_NeedsReview'
  ): {
    session: ActiveSandboxSessionRecord;
    verificationReport: SandboxGroundTruthVerificationReport;
  } {
    if (ctx.environmentScope !== 'sandbox') {
      throw new ApiError(
        403,
        'ENVIRONMENT_BOUNDARY_VIOLATION',
        `Sandbox scenarios can only be activated inside environmentScope="sandbox" (received "${ctx.environmentScope}").`
      );
    }

    const template = this.storage.b4Sandbox.getCatalogScenario(scenarioId);
    if (!template) {
      throw new ApiError(
        404,
        'SANDBOX_SCENARIO_NOT_FOUND',
        `Unknown sandbox scenario identifier: "${scenarioId}".`
      );
    }

    const adaptedScenario: SandboxScenarioDefinition = structuredClone(template);
    adaptedScenario.dataset.vendors = adaptedScenario.dataset.vendors.map((v) => ({
      ...v,
      processingStatus: initialExtractionState,
      validationStatus:
        initialExtractionState === 'unextracted'
          ? 'Pending Extraction'
          : v.id === 'V-SOUTHERN'
          ? 'Disqualified on Quality'
          : v.id === 'V-ECOWRAP' || v.id === 'V-PRIMEPACK' || v.id === 'V-GLOBAL'
          ? 'Exceptions Found'
          : 'Verified',
    }));

    // Populate B2 (Supplier Documents) and B3 (Structure-Aware Document Chunks) for this Sandbox session
    this.storage.b2Documents.clearSandboxDocumentsForOrg(ctx);
    for (const v of adaptedScenario.dataset.vendors) {
      this.storage.b2Documents.putDocument(ctx, {
        documentId: `DOC-${adaptedScenario.id}-${v.id}`,
        orgId: ctx.orgId,
        environmentScope: 'sandbox',
        vendorId: v.id,
        fileName: v.documentFileName,
        documentFormat: v.documentFormat,
        revisionNumber: 1,
        sha256Fingerprint: `SHA256-SYNTH-${adaptedScenario.id}-${v.id}`,
        sizeLabel: v.documentSize,
        summaryText: v.documentScenarioSummary,
        uploadedAt: new Date().toISOString(),
        isSynthetic: true,
      });
    }

    const chunks = buildStructureAwareCorpusChunks({
      orgId: ctx.orgId,
      environmentScope: 'sandbox',
      scenarioId: adaptedScenario.id,
      lineItems: adaptedScenario.dataset.lineItems,
      vendors: adaptedScenario.dataset.vendors,
      quoteCells: adaptedScenario.dataset.quoteCells,
      exceptions: adaptedScenario.dataset.exceptions,
      questions: adaptedScenario.dataset.questions,
      responses: adaptedScenario.dataset.responses,
      commercialTerms: adaptedScenario.dataset.commercialTerms,
      governanceSettings: adaptedScenario.dataset.governanceSettings,
      adversarialPayloads: adaptedScenario.dataset.adversarialPayloads,
    });
    this.storage.b3Chunks.clearChunksForScope(ctx);
    this.storage.b3Chunks.upsertChunks(ctx, chunks);

    const verificationReport = verifySandboxGroundTruth({
      scenario: adaptedScenario,
      identityResolutionMode: ctx.identityResolutionMode,
    });

    const existingSession = this.storage.b4Sandbox.getActiveSession(ctx);
    const session: ActiveSandboxSessionRecord = {
      orgId: ctx.orgId,
      environmentScope: 'sandbox',
      activeScenarioId: adaptedScenario.id,
      scenarioDefinition: adaptedScenario,
      lastVerificationReport: verificationReport,
      activatedAt: new Date().toISOString(),
      resetCount: existingSession ? existingSession.resetCount : 0,
    };

    this.storage.b4Sandbox.saveActiveSession(ctx, session);

    const auditEntry = createAuditLogEntry({
      actorIdentity: ctx.actorIdentity,
      roleContext: ctx.actorRole,
      category: 'DEMO_RESET',
      actionTitle: `Activated Sandbox Scenario ${adaptedScenario.id}`,
      targetEntity: `SandboxScenario:${adaptedScenario.id}`,
      previousValue: existingSession?.activeScenarioId ?? 'NONE',
      newValue: `${adaptedScenario.id} (${adaptedScenario.title})`,
      reasonOrComment: `Activated synthetic sandbox scenario in ${ctx.identityResolutionMode} mode.`,
      storageType: 'temporary_in_memory',
    });
    this.storage.b6AuditLedger.appendAuditEvent(ctx, {
      ...auditEntry,
      orgId: ctx.orgId,
      environmentScope: 'sandbox',
    });

    return { session, verificationReport };
  }

  public generateCustomScenario(
    ctx: RequestIsolationContext,
    config: ParametricSandboxGeneratorConfig
  ): {
    session: ActiveSandboxSessionRecord;
    verificationReport: SandboxGroundTruthVerificationReport;
  } {
    if (ctx.environmentScope !== 'sandbox') {
      throw new ApiError(
        403,
        'ENVIRONMENT_BOUNDARY_VIOLATION',
        `Custom synthetic scenarios can only be generated inside environmentScope="sandbox".`
      );
    }

    const generated = generateParametricSandboxScenario(config);
    this.storage.b4Sandbox.registerScenarioCatalog([generated]);

    return this.activateScenario(
      ctx,
      generated.id,
      config.initialExtractionState
    );
  }

  public verifyGroundTruth(
    ctx: RequestIsolationContext,
    scenarioId: string,
    liveDataset?: Partial<SandboxScenarioDataset>
  ): SandboxGroundTruthVerificationReport {
    if (ctx.environmentScope !== 'sandbox' && ctx.environmentScope !== 'ai_lab') {
      throw new ApiError(
        403,
        'ENVIRONMENT_BOUNDARY_VIOLATION',
        `Ground-truth verification can only run in "sandbox" or "ai_lab" environment scopes.`
      );
    }

    const scenario = this.storage.b4Sandbox.getCatalogScenario(scenarioId);
    if (!scenario) {
      throw new ApiError(
        404,
        'SANDBOX_SCENARIO_NOT_FOUND',
        `Unknown sandbox scenario identifier: "${scenarioId}".`
      );
    }

    return verifySandboxGroundTruth({
      scenario,
      liveDataset,
      identityResolutionMode: ctx.identityResolutionMode,
    });
  }

  public resetScenario(
    ctx: RequestIsolationContext,
    scenarioId: string,
    initialExtractionState: 'unextracted' | 'extracted_NeedsReview' = 'unextracted'
  ): {
    session: ActiveSandboxSessionRecord;
    verificationReport: SandboxGroundTruthVerificationReport;
  } {
    const result = this.activateScenario(ctx, scenarioId, initialExtractionState);
    const updatedSession: ActiveSandboxSessionRecord = {
      ...result.session,
      resetCount: result.session.resetCount + 1,
    };
    this.storage.b4Sandbox.saveActiveSession(ctx, updatedSession);
    return {
      session: updatedSession,
      verificationReport: result.verificationReport,
    };
  }
}
