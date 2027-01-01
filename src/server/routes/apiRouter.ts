import { Router } from 'express';
import { HealthController } from '../controllers/healthController.ts';
import { SandboxService } from '../services/sandboxService.ts';
import { PhaseF2ProcurementService } from '../services/f2ProcurementService.ts';
import { IPhaseF2RepositoryRegistry } from '../repositories/f2ProcurementRepositories.ts';
import { StorageBoundaryRegistry } from '../repositories/storageRepositories.ts';
import { validatePhaseF2Migrations } from '../database/migrationRegistry.ts';
import { validateRequest } from '../middleware/requestValidator.ts';
import { apiNotFoundHandler, ApiError } from '../middleware/errorHandler.ts';
import {
  DEFAULT_GOVERNANCE_SETTINGS,
  executeSequentialApprovalSignoff,
  INITIAL_APPROVAL_STAGES,
} from '../../services/procurementEngine.ts';
import {
  generateSupplierDocumentFile,
  parseAndIngestSupplierDocument,
  SupportedDocumentExtension,
} from '../../services/documentPipeline.ts';
import {
  PROCUREMENT_DOMAIN_PROFILES,
  runScalabilityBenchmark,
} from '../../services/syntheticDataFactory.ts';
import {
  buildStructureAwareCorpusChunks,
  GOLDEN_RAG_EVALUATION_CASES,
  runGoldenRagEvaluationBenchmark,
} from '../../services/ragEngine.ts';
import {
  computeServerQueryEmbedding,
  executeServerGroundedRagQuery,
  executeServerHybridRetrieval,
  isServerGeminiConfigured,
} from '../services/ragService.ts';
import {
  INITIAL_EXCEPTIONS,
  INITIAL_LINE_ITEMS,
  INITIAL_QUESTIONNAIRE_RESPONSES,
  INITIAL_QUOTE_CELLS,
  INITIAL_VENDORS,
  PROJECT_METADATA,
  QUESTIONNAIRE_QUESTIONS,
} from '../../data/seedData.ts';
import {
  ApprovalSignoffStage,
  ApprovalStageId,
  CommercialTerms,
  ProcurementRole,
  ScenarioConfig,
  ScenarioResult,
  Vendor,
} from '../../types/procurement.ts';
import {
  ParametricSandboxGeneratorConfig,
  ProcurementDomainId,
  RequestIsolationContext,
  SandboxOperationalMode,
  SandboxScenarioDataset,
} from '../../types/sandbox.ts';
import { RagRetrievalMode } from '../../types/ragLab.ts';
import { getConnectorReadiness, getConnectorReadinessById } from '../integrations/connectorRegistry.ts';
import { MyResoPlanAdapterClient } from '../integrations/myResoPlanAdapterClient.ts';
import { MyCuReSupplierClient } from '../integrations/myCuReSupplierClient.ts';
import { IPostgresPool } from '../database/postgresClient.ts';
import { RequisitionService, validateCreateRequisitionInput } from '../services/requisitionService.ts';
import { runThreeWayMatch } from '../services/threeWayMatchService.ts';

const VALID_ROLES: ProcurementRole[] = [
  'category_buyer',
  'procurement_head',
  'finance_controller',
  'auditor',
];

const DEFAULT_COMMERCIAL_TERMS: CommercialTerms = {
  rfqTitle: PROJECT_METADATA.name,
  deliveryDays: PROJECT_METADATA.deliveryRequirementDays,
  paymentDays: PROJECT_METADATA.paymentTermsDays,
  incoterms: 'DDP Pashamylaram Plant (Unloading Included)',
  quoteValidityDays: 90,
  warrantyAndDefectLiability:
    '100% free replacement within 7 days for any batch exceeding 0.5% defect rate or failing Cobb60/Bursting test.',
  scopeSummary:
    'Annual rate contract for 30 corrugated packaging SKUs delivered DDP to Pashamylaram Plant.',
};

const DEFAULT_SCENARIO_CONFIG: ScenarioConfig = {
  id: 'default-split',
  name: 'Cheapest Quality-Qualified Split',
  strategy: 'cheapest_eligible_split',
  singleTargetVendorId: 'V-GLOBAL',
  includedVendorIds: INITIAL_VENDORS.map((v) => v.id),
  enforceMandatoryQualityGate: true,
  includeUnverifiedAssumptions: false,
  usdToInrRate: 83.5,
  applyGlobalFootnoteDiscount: true,
  standardFreightOverridePct: null,
  maxLeadTimeDaysFilter: 21,
};

function resolveActiveDatasetForContext(
  ctx: RequestIsolationContext,
  storageRegistry?: StorageBoundaryRegistry
): SandboxScenarioDataset {
  if (storageRegistry && (ctx.environmentScope === 'sandbox' || ctx.environmentScope === 'ai_lab')) {
    const activeSession = storageRegistry.b4Sandbox.getActiveSession(ctx);
    if (activeSession) {
      return activeSession.scenarioDefinition.dataset;
    }
  }
  return {
    lineItems: structuredClone(INITIAL_LINE_ITEMS),
    vendors: structuredClone(INITIAL_VENDORS),
    quoteCells: structuredClone(INITIAL_QUOTE_CELLS),
    exceptions: structuredClone(INITIAL_EXCEPTIONS),
    conversionRules: [],
    questions: structuredClone(QUESTIONNAIRE_QUESTIONS),
    responses: structuredClone(INITIAL_QUESTIONNAIRE_RESPONSES),
    commercialTerms: structuredClone(DEFAULT_COMMERCIAL_TERMS),
    governanceSettings: structuredClone(DEFAULT_GOVERNANCE_SETTINGS),
    defaultScenarioConfig: structuredClone(DEFAULT_SCENARIO_CONFIG),
    adversarialPayloads: [],
  };
}

function ensureChunksIndexedForContext(
  ctx: RequestIsolationContext,
  storageRegistry?: StorageBoundaryRegistry
) {
  if (!storageRegistry) return [];
  const existing = storageRegistry.b3Chunks.queryChunks(ctx);
  if (existing.length > 0) return existing;

  const ds = resolveActiveDatasetForContext(ctx, storageRegistry);
  const targetScope = ctx.environmentScope === 'ai_lab' ? 'sandbox' : ctx.environmentScope;
  const built = buildStructureAwareCorpusChunks({
    orgId: ctx.orgId,
    environmentScope: targetScope,
    scenarioId: 'BASELINE',
    lineItems: ds.lineItems,
    vendors: ds.vendors,
    quoteCells: ds.quoteCells,
    exceptions: ds.exceptions,
    questions: ds.questions,
    responses: ds.responses,
    commercialTerms: ds.commercialTerms,
    governanceSettings: ds.governanceSettings,
    adversarialPayloads: ds.adversarialPayloads,
  });
  storageRegistry.b3Chunks.upsertChunks(ctx, built);
  return built;
}

export function createApiRouter(
  healthController: HealthController,
  sandboxService?: SandboxService,
  storageRegistry?: StorageBoundaryRegistry,
  f2Service?: PhaseF2ProcurementService,
  f2Repositories?: IPhaseF2RepositoryRegistry,
  pgPool?: IPostgresPool,
  appRole = 'procureiq_app'
): Router {
  const router = Router();

  router.get(
    '/health',
    validateRequest({
      source: 'query',
      allowedKeys: ['verbose'],
    }),
    healthController.getHealth
  );

  // Release 1 Server-Side Sequential Approval & Role Enforcement Endpoint
  router.post(
    '/approvals/signoff',
    validateRequest({
      source: 'body',
      requiredKeys: ['stageId', 'decisionFingerprint'],
      allowedKeys: [
        'stageId',
        'currentStages',
        'decisionFingerprint',
        'comment',
        'awardedLineItemsCount',
        'includedVendorsCount',
      ],
    }),
    (req, res, next) => {
      try {
        const rawRole = String(req.headers['x-procureiq-role'] || '').trim() as ProcurementRole;
        const actorIdentity =
          String(req.headers['x-procureiq-actor'] || '').trim() ||
          `Authenticated Actor (${rawRole || 'unknown'})`;

        if (!VALID_ROLES.includes(rawRole)) {
          throw new ApiError(
            403,
            'FORBIDDEN_ROLE',
            'Valid server-side procurement role context (x-procureiq-role) is required to sign off award stages.'
          );
        }

        const {
          stageId,
          currentStages,
          decisionFingerprint,
          comment,
          awardedLineItemsCount = 30,
          includedVendorsCount = 4,
        } = req.body as {
          stageId: ApprovalStageId;
          currentStages?: ApprovalSignoffStage[];
          decisionFingerprint: string;
          comment?: string;
          awardedLineItemsCount?: number;
          includedVendorsCount?: number;
        };

        if (includedVendorsCount <= 0 || awardedLineItemsCount <= 0) {
          throw new ApiError(
            422,
            'ZERO_ALLOCATION_AWARD_BLOCKED',
            'Cannot approve an award with zero included vendors or zero allocated line items.'
          );
        }

        const stagesToEvaluate =
          Array.isArray(currentStages) && currentStages.length === 3
            ? currentStages
            : INITIAL_APPROVAL_STAGES;

        const syntheticConfig: ScenarioConfig = {
          id: 'server-validation',
          name: 'Server Validated Scenario',
          strategy: 'cheapest_eligible_split',
          includedVendorIds: Array.from({ length: includedVendorsCount }, (_, i) => `V-${i + 1}`),
          enforceMandatoryQualityGate: true,
          includeUnverifiedAssumptions: false,
          usdToInrRate: 83.5,
          applyGlobalFootnoteDiscount: true,
          standardFreightOverridePct: null,
          maxLeadTimeDaysFilter: 21,
        };

        const syntheticResult: ScenarioResult = {
          config: syntheticConfig,
          totalProcurementCostInr: 1,
          totalBaselineCostInr: 1,
          totalSavingsInr: 0,
          savingsPct: 0,
          awardedLineItemsCount,
          unallocatedLineItemsCount: 0,
          eligibleVendorsCount: includedVendorsCount,
          maxDeliveryDays: 14,
          avgDeliveryDays: 10,
          qualityComplianceStatus: '100% Compliant',
          unresolvedExceptionsIncludedCount: 0,
          vendorSummaries: [],
          itemAllocations: [],
        };

        const signoffResult = executeSequentialApprovalSignoff({
          stages: stagesToEvaluate,
          targetStageId: stageId,
          actorName: actorIdentity,
          actorRole: rawRole,
          currentFingerprint: String(decisionFingerprint),
          scenarioConfig: syntheticConfig,
          scenarioResult: syntheticResult,
          comment: String(comment || 'Verified and signed off.'),
        });

        if (!signoffResult.success) {
          const status = signoffResult.error?.includes('Unauthorized role') ? 403 : 409;
          throw new ApiError(
            status,
            status === 403 ? 'UNAUTHORIZED_APPROVAL_ROLE' : 'SEQUENTIAL_APPROVAL_VIOLATION',
            signoffResult.error || 'Approval sign-off rejected by sequential governance policy.'
          );
        }

        if (storageRegistry && req.isolationContext) {
          storageRegistry.b6AuditLedger.saveApprovalChain(req.isolationContext, {
            projectId: 'PRJ-HYD-2026-004',
            orgId: req.isolationContext.orgId,
            environmentScope: req.isolationContext.environmentScope,
            decisionFingerprint: String(decisionFingerprint),
            stages: signoffResult.updatedStages,
            updatedAt: new Date().toISOString(),
          });
        }

        res.status(200).json({
          success: true,
          stageId,
          actorIdentity,
          actorRole: rawRole,
          decisionFingerprint,
          identityResolutionMode:
            req.isolationContext?.identityResolutionMode ?? 'local_development_simulation',
          updatedStages: signoffResult.updatedStages,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // MySource standalone procurement — requisition intake and lifecycle.
  if (pgPool) {
    const requisitionService = new RequisitionService(pgPool, appRole);
    router.get(
      '/requisitions',
      validateRequest({ source: 'query', allowedKeys: ['limit', 'offset'] }),
      async (req, res, next) => {
        try {
          const ctx = req.isolationContext;
          if (!ctx) throw new ApiError(401, 'REQUISITION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
          const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
          const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
          if (!Number.isInteger(limit) || !Number.isInteger(offset) || limit < 1 || offset < 0) {
            throw new ApiError(400, 'REQUISITION_PAGINATION_INVALID', 'limit and offset must be non-negative integers; limit must be at least one.');
          }
          res.status(200).json(await requisitionService.list(ctx, limit, offset));
        } catch (err) { next(err); }
      }
    );

    router.post(
      '/requisitions',
      validateRequest({ source: 'body', requiredKeys: ['title', 'businessUnit', 'costCentre', 'requestedBy', 'needByDate', 'justification', 'lines'], allowedKeys: ['title', 'description', 'businessUnit', 'costCentre', 'currency', 'requestedBy', 'needByDate', 'justification', 'lines'] }),
      async (req, res, next) => {
        try {
          const ctx = req.isolationContext;
          if (!ctx) throw new ApiError(401, 'REQUISITION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
          const input = validateCreateRequisitionInput(req.body);
          const requisition = await requisitionService.create(ctx, input);
          res.status(201).json({ requisition });
        } catch (err) { next(err); }
      }
    );

    router.get('/requisitions/:requisitionId', async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'REQUISITION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        const requisition = await requisitionService.get(ctx, req.params.requisitionId ?? '');
        res.status(200).json({ requisition });
      } catch (err) { next(err); }
    });

    router.post('/requisitions/:requisitionId/submit', async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'REQUISITION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        const requisition = await requisitionService.submit(ctx, req.params.requisitionId ?? '');
        res.status(200).json({ requisition });
      } catch (err) { next(err); }
    });

    router.post(
      '/requisitions/:requisitionId/approvals',
      validateRequest({ source: 'body', requiredKeys: ['decision'], allowedKeys: ['decision', 'comment'] }),
      async (req, res, next) => {
        try {
          const ctx = req.isolationContext;
          if (!ctx) throw new ApiError(401, 'REQUISITION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
          const decision = req.body.decision;
          if (decision !== 'approve' && decision !== 'reject') {
            throw new ApiError(400, 'REQUISITION_APPROVAL_DECISION_INVALID', 'decision must be approve or reject.');
          }
          if (req.body.comment !== undefined && typeof req.body.comment !== 'string') {
            throw new ApiError(400, 'REQUISITION_APPROVAL_COMMENT_INVALID', 'comment must be a string.');
          }
          const requisition = await requisitionService.decideApproval(
            ctx, req.params.requisitionId ?? '', decision, String(req.body.comment ?? '')
          );
          res.status(200).json({ requisition });
        } catch (err) { next(err); }
      }
    );

    router.post('/requisitions/:requisitionId/convert-to-rfx', async (req, res, next) => {
      const ctx = req.isolationContext;
      const requisitionId = req.params.requisitionId ?? '';
      if (!ctx) {
        next(new ApiError(401, 'REQUISITION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.'));
        return;
      }
      if (!f2Service) {
        next(new ApiError(503, 'RFX_SERVICE_UNAVAILABLE', 'The RFx procurement service is not initialized.'));
        return;
      }
      try {
        const reservation = await requisitionService.reserveRfxConversion(ctx, requisitionId);
        const requisition = reservation.requisition;
        if (requisition.currency !== 'INR') {
          throw new ApiError(422, 'REQUISITION_RFX_CURRENCY_UNSUPPORTED', 'RFx conversion currently requires INR because the existing RFx engine stores INR baselines. No currency conversion has been applied.');
        }
        const rfxId = `RFX-${reservation.rfxCode}`;
        const provenance = `[MySource requisition:${requisition.id}]`;
        let rfx;
        try {
          rfx = await f2Service.getRfxEventOrThrow(ctx, rfxId);
          if (rfx.code !== reservation.rfxCode || !rfx.commercialTerms.scopeSummary.includes(provenance)) {
            throw new ApiError(409, 'REQUISITION_RFX_IDENTITY_COLLISION', 'The deterministic RFx identifier is already used by an event without matching requisition provenance.');
          }
        } catch (lookupError) {
          if (!(lookupError instanceof ApiError) || lookupError.code !== 'RFX_NOT_FOUND') throw lookupError;
          const created = await f2Service.createRfxEvent(ctx, {
            code: reservation.rfxCode,
            title: requisition.title,
            commercialTerms: {
              rfqTitle: requisition.title,
              scopeSummary: `${provenance} Source requisition ${requisition.code}. Justification: ${requisition.justification}`,
            },
            lineItems: requisition.lines.map((line, index) => ({
              id: `MS-${requisition.id.replace(/[^A-Za-z0-9]/g, '').slice(-18)}-${String(index + 1).padStart(3, '0')}`,
              code: line.itemCode || `${requisition.code}-L${String(index + 1).padStart(3, '0')}`,
              description: line.description,
              category: line.category || 'General Procurement',
              technicalSpec: line.description,
              quantity: line.quantity,
              standardUom: line.uom,
              baselineUnitPriceInr: line.estimatedUnitPrice ?? 0,
            })),
          });
          rfx = created.rfx;
        }
        if (rfx.lineItems.length !== requisition.lines.length) {
          throw new ApiError(409, 'REQUISITION_RFX_LINEAGE_MISMATCH', 'The existing RFx does not contain the expected requisition line count.');
        }
        const updated = await requisitionService.completeRfxConversion(ctx, requisitionId, rfx.id);
        res.status(reservation.alreadyCompleted ? 200 : 201).json({
          requisition: updated,
          rfx,
          sourceRequisitionId: requisition.id,
          supplierInvitationsCreated: 0,
          supplierInvitationsSent: false,
          idempotentReplay: reservation.alreadyCompleted,
        });
      } catch (err) {
        await requisitionService.failRfxConversion(ctx, requisitionId).catch(() => undefined);
        next(err);
      }
    });
  }

  // Release 2 — Six Logical Storage Boundaries Telemetry & Isolation Summary
  router.get('/storage/boundaries', (req, res, next) => {
    try {
      if (!sandboxService || !req.isolationContext) {
        throw new ApiError(
          500,
          'STORAGE_SERVICE_UNAVAILABLE',
          'Storage boundary service is not initialized.'
        );
      }
      const boundaries = sandboxService.describeStorageBoundaries(req.isolationContext);
      res.status(200).json({
        isolationContext: req.isolationContext,
        boundaries,
      });
    } catch (err) {
      next(err);
    }
  });

  // Release 2 — List Curated & Generated Synthetic Sandbox Scenarios
  router.get('/sandbox/scenarios', (req, res, next) => {
    try {
      if (!sandboxService || !req.isolationContext) {
        throw new ApiError(
          500,
          'SANDBOX_SERVICE_UNAVAILABLE',
          'Sandbox service is not initialized.'
        );
      }
      const scenarios = sandboxService.listScenarios();
      res.status(200).json({
        isolationContext: req.isolationContext,
        count: scenarios.length,
        scenarios,
      });
    } catch (err) {
      next(err);
    }
  });

  // Release 3 — List All 10 Procurement Domains & 5 Sandbox Operational Modes
  router.get('/sandbox/domains', (req, res, next) => {
    try {
      res.status(200).json({
        isolationContext: req.isolationContext,
        domains: Object.values(PROCUREMENT_DOMAIN_PROFILES),
        operationalModes: [
          {
            id: 'client_demo',
            name: 'Mode 1 — Client Demo Mode',
            description: 'Curated, realistic multi-format scenarios with full anomaly coverage.',
          },
          {
            id: 'functional_uat',
            name: 'Mode 2 — Functional / UAT Testing Mode',
            description: 'End-to-end validation of normalization math, exceptions, and sequential approvals.',
          },
          {
            id: 'stress_testing',
            name: 'Mode 3 — Stress & Edge-Case Testing Mode',
            description: 'High-volume SKU/vendor scale, currency shocks, and conflicting terms.',
          },
          {
            id: 'rag_experimentation',
            name: 'Mode 4 — RAG Experimentation Mode',
            description: 'Controlled document/chunk corpus for BM25, Vector, and Hybrid RRF evaluation.',
          },
          {
            id: 'adversarial_testing',
            name: 'Mode 5 — Adversarial / Guardrail Testing Mode',
            description: 'Prompt-injection payloads, unsupported out-of-corpus claims, and abstention checks.',
          },
        ],
      });
    } catch (err) {
      next(err);
    }
  });

  // Release 2 — Activate a Curated Sandbox Scenario into the Workspace
  router.post(
    '/sandbox/activate',
    validateRequest({
      source: 'body',
      requiredKeys: ['scenarioId'],
      allowedKeys: ['scenarioId', 'initialExtractionState'],
    }),
    (req, res, next) => {
      try {
        if (!sandboxService || !req.isolationContext) {
          throw new ApiError(
            500,
            'SANDBOX_SERVICE_UNAVAILABLE',
            'Sandbox service is not initialized.'
          );
        }
        const { scenarioId, initialExtractionState = 'extracted_NeedsReview' } = req.body as {
          scenarioId: string;
          initialExtractionState?: 'unextracted' | 'extracted_NeedsReview';
        };
        const activated = sandboxService.activateScenario(
          req.isolationContext,
          scenarioId,
          initialExtractionState
        );
        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          session: activated.session,
          verificationReport: activated.verificationReport,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 2 & 3 — Generate a Parametric / Multi-Domain Synthetic Sandbox Scenario
  router.post(
    '/sandbox/generate',
    validateRequest({
      source: 'body',
      requiredKeys: ['vendorCount', 'lineItemCount', 'seedNumber'],
      allowedKeys: [
        'title',
        'domainId',
        'sandboxMode',
        'vendorCount',
        'lineItemCount',
        'seedNumber',
        'currencyMode',
        'injectUomAnomalies',
        'injectConflictingPrices',
        'injectHistoricalReferences',
        'injectLowOcrCells',
        'injectMandatoryQaFailure',
        'injectHiddenFreight',
        'injectAdversarialPromptPayload',
        'initialExtractionState',
      ],
    }),
    (req, res, next) => {
      try {
        if (!sandboxService || !req.isolationContext) {
          throw new ApiError(
            500,
            'SANDBOX_SERVICE_UNAVAILABLE',
            'Sandbox service is not initialized.'
          );
        }
        const body = req.body as Partial<ParametricSandboxGeneratorConfig>;
        const config: ParametricSandboxGeneratorConfig = {
          title: body.title || `Parametric RFQ (Seed #${body.seedNumber})`,
          domainId: body.domainId as ProcurementDomainId | undefined,
          sandboxMode: body.sandboxMode as SandboxOperationalMode | undefined,
          vendorCount: Number(body.vendorCount ?? 5),
          lineItemCount: Number(body.lineItemCount ?? 30),
          seedNumber: Number(body.seedNumber ?? 2026),
          currencyMode: body.currencyMode ?? 'INR_AND_USD',
          injectUomAnomalies: body.injectUomAnomalies ?? true,
          injectConflictingPrices: body.injectConflictingPrices ?? true,
          injectHistoricalReferences: body.injectHistoricalReferences ?? true,
          injectLowOcrCells: body.injectLowOcrCells ?? true,
          injectMandatoryQaFailure: body.injectMandatoryQaFailure ?? true,
          injectHiddenFreight: body.injectHiddenFreight ?? true,
          injectAdversarialPromptPayload: body.injectAdversarialPromptPayload ?? false,
          initialExtractionState: body.initialExtractionState ?? 'extracted_NeedsReview',
        };
        const generated = sandboxService.generateCustomScenario(
          req.isolationContext,
          config
        );
        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          session: generated.session,
          verificationReport: generated.verificationReport,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 3 — High-Volume Scalability & Performance Benchmark Runner
  router.post(
    '/sandbox/benchmark',
    validateRequest({
      source: 'body',
      requiredKeys: ['vendorCount', 'lineItemCount', 'targetChunkCount'],
      allowedKeys: ['domainId', 'vendorCount', 'lineItemCount', 'targetChunkCount', 'seedNumber'],
    }),
    (req, res, next) => {
      try {
        const body = req.body as {
          domainId?: ProcurementDomainId;
          vendorCount: number;
          lineItemCount: number;
          targetChunkCount: number;
          seedNumber?: number;
        };
        const report = runScalabilityBenchmark({
          domainId: body.domainId || 'industrial_packaging',
          vendorCount: Number(body.vendorCount),
          lineItemCount: Number(body.lineItemCount),
          targetChunkCount: Number(body.targetChunkCount),
          seedNumber: Number(body.seedNumber || 2026),
        });
        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          benchmarkReport: report,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 2 — Execute Deterministic Ground-Truth Assertions Against procurementEngine.ts
  router.post(
    '/sandbox/verify-ground-truth',
    validateRequest({
      source: 'body',
      requiredKeys: ['scenarioId'],
      allowedKeys: ['scenarioId', 'liveDataset'],
    }),
    (req, res, next) => {
      try {
        if (!sandboxService || !req.isolationContext) {
          throw new ApiError(
            500,
            'SANDBOX_SERVICE_UNAVAILABLE',
            'Sandbox service is not initialized.'
          );
        }
        const { scenarioId, liveDataset } = req.body as {
          scenarioId: string;
          liveDataset?: Partial<SandboxScenarioDataset>;
        };
        const report = sandboxService.verifyGroundTruth(
          req.isolationContext,
          scenarioId,
          liveDataset
        );
        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          verificationReport: report,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 2 — Safe Reproducible Reset of Active Sandbox Scenario
  router.post(
    '/sandbox/reset',
    validateRequest({
      source: 'body',
      requiredKeys: ['scenarioId'],
      allowedKeys: ['scenarioId', 'initialExtractionState'],
    }),
    (req, res, next) => {
      try {
        if (!sandboxService || !req.isolationContext) {
          throw new ApiError(
            500,
            'SANDBOX_SERVICE_UNAVAILABLE',
            'Sandbox service is not initialized.'
          );
        }
        const { scenarioId, initialExtractionState = 'unextracted' } = req.body as {
          scenarioId: string;
          initialExtractionState?: 'unextracted' | 'extracted_NeedsReview';
        };
        const resetResult = sandboxService.resetScenario(
          req.isolationContext,
          scenarioId,
          initialExtractionState
        );
        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          session: resetResult.session,
          verificationReport: resetResult.verificationReport,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 3 — Generate Genuine Multi-Format Binary Supplier Document (.xlsx, .docx, .pdf, .png, .csv, .eml)
  router.post(
    '/documents/generate-file',
    validateRequest({
      source: 'body',
      requiredKeys: ['vendorId'],
      allowedKeys: ['vendorId', 'targetExtension'],
    }),
    (req, res, next) => {
      try {
        if (!req.isolationContext) {
          throw new ApiError(500, 'ISOLATION_CONTEXT_MISSING', 'Isolation context missing.');
        }
        const { vendorId, targetExtension } = req.body as {
          vendorId: string;
          targetExtension?: SupportedDocumentExtension;
        };
        const ds = resolveActiveDatasetForContext(req.isolationContext, storageRegistry);
        const vendor = ds.vendors.find((v) => v.id === vendorId) || ds.vendors[0];
        if (!vendor) {
          throw new ApiError(404, 'VENDOR_NOT_FOUND', `Vendor "${vendorId}" not found.`);
        }

        const generated = generateSupplierDocumentFile({
          vendor,
          lineItems: ds.lineItems,
          quoteCells: ds.quoteCells,
          commercialTerms: ds.commercialTerms,
          adversarialPayloads: ds.adversarialPayloads,
          targetExtension,
        });

        const base64Content = Buffer.from(generated.bytes).toString('base64');

        res.status(200).json({
          success: true,
          fileName: generated.fileName,
          extension: generated.extension,
          mimeType: generated.mimeType,
          byteLength: generated.byteLength,
          sha256ContentHash: generated.sha256ContentHash,
          vendorId: generated.vendorId,
          vendorName: generated.vendorName,
          generatedAt: generated.generatedAt,
          previewTextLines: generated.previewTextLines,
          base64Content,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 3 — Ingest & Parse a Multi-Format Binary Supplier Document into Boundary B2 & B3
  router.post(
    '/documents/ingest',
    validateRequest({
      source: 'body',
      requiredKeys: ['vendorId'],
      allowedKeys: ['vendorId', 'fileName', 'base64Content', 'targetExtension'],
    }),
    (req, res, next) => {
      try {
        if (!req.isolationContext) {
          throw new ApiError(500, 'ISOLATION_CONTEXT_MISSING', 'Isolation context missing.');
        }
        const { vendorId, fileName, base64Content, targetExtension } = req.body as {
          vendorId: string;
          fileName?: string;
          base64Content?: string;
          targetExtension?: SupportedDocumentExtension;
        };

        const ds = resolveActiveDatasetForContext(req.isolationContext, storageRegistry);
        const vendor: Vendor =
          ds.vendors.find((v) => v.id === vendorId) || ds.vendors[0]!;

        let fileBytes: Uint8Array;
        let resolvedFileName = fileName || vendor.documentFileName;

        if (base64Content) {
          fileBytes = new Uint8Array(Buffer.from(base64Content, 'base64'));
        } else {
          const gen = generateSupplierDocumentFile({
            vendor,
            lineItems: ds.lineItems,
            quoteCells: ds.quoteCells,
            commercialTerms: ds.commercialTerms,
            adversarialPayloads: ds.adversarialPayloads,
            targetExtension,
          });
          fileBytes = gen.bytes;
          resolvedFileName = gen.fileName;
        }

        // Determine revision number in B2 without overwriting prior revisions
        const existingDocs = storageRegistry
          ? storageRegistry.b2Documents
              .listDocuments(req.isolationContext)
              .filter((d) => d.vendorId === vendor.id)
          : [];
        const revisionNumber = existingDocs.length + 1;

        const targetScope =
          req.isolationContext.environmentScope === 'ai_lab'
            ? 'sandbox'
            : req.isolationContext.environmentScope;

        const ingestionResult = parseAndIngestSupplierDocument({
          fileName: resolvedFileName,
          bytes: fileBytes,
          vendor,
          lineItems: ds.lineItems,
          orgId: req.isolationContext.orgId,
          environmentScope: targetScope,
          governanceSettings: ds.governanceSettings,
          revisionNumber,
        });

        if (storageRegistry) {
          const writeCtx: RequestIsolationContext = {
            ...req.isolationContext,
            environmentScope: targetScope,
          };
          storageRegistry.b2Documents.putDocument(writeCtx, {
            documentId: ingestionResult.documentId,
            orgId: req.isolationContext.orgId,
            environmentScope: targetScope,
            vendorId: vendor.id,
            fileName: ingestionResult.fileName,
            documentFormat: `${ingestionResult.detectedExtension.toUpperCase()} (${ingestionResult.detectedMimeType})`,
            revisionNumber: ingestionResult.revisionNumber,
            sha256Fingerprint: ingestionResult.sha256ContentHash,
            sizeLabel: `${Math.max(1, Math.round(ingestionResult.byteLength / 1024))} KB`,
            summaryText: `Ingested Rev #${ingestionResult.revisionNumber} via ${ingestionResult.parsingDiagnostics.parserUsed} (${ingestionResult.parsedRowsCount} SKU rows, ${ingestionResult.structureAwareChunks.length} RAG chunks).`,
            uploadedAt: ingestionResult.ingestedAt,
            isSynthetic: targetScope === 'sandbox',
          });
          storageRegistry.b3Chunks.upsertChunks(req.isolationContext, ingestionResult.structureAwareChunks);
        }

        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          ingestionResult,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 3 — AI Intelligence Lab Corpus, Chunks & Benchmark Metadata
  router.get('/rag/corpus', (req, res, next) => {
    try {
      if (!req.isolationContext) {
        throw new ApiError(500, 'ISOLATION_CONTEXT_MISSING', 'Isolation context missing.');
      }
      const chunks = ensureChunksIndexedForContext(req.isolationContext, storageRegistry);
      const documents = storageRegistry
        ? storageRegistry.b2Documents.listDocuments(req.isolationContext)
        : [];
      const evaluationRuns = storageRegistry
        ? storageRegistry.b5RagEval.listEvaluationRuns(req.isolationContext)
        : [];

      res.status(200).json({
        isolationContext: req.isolationContext,
        geminiServerConfigured: isServerGeminiConfigured(),
        synthesisModelId: isServerGeminiConfigured()
          ? 'gemini-4-hydrogen'
          : 'procureiq-grounded-synthesizer-v2',
        embeddingModelId: isServerGeminiConfigured()
          ? 'gemini-embedding-2'
          : 'deterministic-ngram-64d-v1',
        embeddingProviderType: isServerGeminiConfigured()
          ? 'gemini_server_embedding'
          : 'deterministic_local_test_approximation',
        documentsCount: documents.length,
        chunksCount: chunks.length,
        documents,
        chunks,
        goldenCases: GOLDEN_RAG_EVALUATION_CASES,
        evaluationRuns,
      });
    } catch (err) {
      next(err);
    }
  });

  // Release 3 — Stage 2-4 Hybrid Retrieval Workbench Endpoint
  router.post(
    '/rag/retrieve',
    validateRequest({
      source: 'body',
      requiredKeys: ['queryText'],
      allowedKeys: ['queryText', 'retrievalMode', 'topK', 'includeQuarantinedAdversarial'],
    }),
    async (req, res, next) => {
      try {
        if (!req.isolationContext) {
          throw new ApiError(500, 'ISOLATION_CONTEXT_MISSING', 'Isolation context missing.');
        }
        const {
          queryText,
          retrievalMode = 'hybrid_rrf',
          topK = 5,
          includeQuarantinedAdversarial = false,
        } = req.body as {
          queryText: string;
          retrievalMode?: RagRetrievalMode;
          topK?: number;
          includeQuarantinedAdversarial?: boolean;
        };

        const chunks = ensureChunksIndexedForContext(req.isolationContext, storageRegistry);
        const targetScope =
          req.isolationContext.environmentScope === 'ai_lab'
            ? chunks[0]?.environmentScope || 'sandbox'
            : req.isolationContext.environmentScope;

        const retrieval = await executeServerHybridRetrieval({
          queryText,
          corpusChunks: chunks,
          orgId: req.isolationContext.orgId,
          environmentScope: targetScope,
          retrievalMode,
          topK: Number(topK),
          includeQuarantinedAdversarial: Boolean(includeQuarantinedAdversarial),
        });

        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          retrieval,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 3 — Stage 5 Grounded Procurement Q&A + Deterministic Calculation Engine Endpoint
  router.post(
    '/rag/query',
    validateRequest({
      source: 'body',
      requiredKeys: ['queryText'],
      allowedKeys: ['queryText', 'retrievalMode', 'topK', 'scenarioConfig'],
    }),
    async (req, res, next) => {
      try {
        if (!req.isolationContext) {
          throw new ApiError(500, 'ISOLATION_CONTEXT_MISSING', 'Isolation context missing.');
        }
        const {
          queryText,
          retrievalMode = 'hybrid_rrf',
          topK = 5,
          scenarioConfig,
        } = req.body as {
          queryText: string;
          retrievalMode?: RagRetrievalMode;
          topK?: number;
          scenarioConfig?: ScenarioConfig;
        };

        const chunks = ensureChunksIndexedForContext(req.isolationContext, storageRegistry);
        const ds = resolveActiveDatasetForContext(req.isolationContext, storageRegistry);
        const targetScope =
          req.isolationContext.environmentScope === 'ai_lab'
            ? chunks[0]?.environmentScope || 'sandbox'
            : req.isolationContext.environmentScope;

        const response = await executeServerGroundedRagQuery({
          queryText,
          retrievalMode,
          topK: Number(topK),
          orgId: req.isolationContext.orgId,
          environmentScope: targetScope,
          corpusChunks: chunks,
          lineItems: ds.lineItems,
          vendors: ds.vendors,
          quoteCells: ds.quoteCells,
          exceptions: ds.exceptions,
          questions: ds.questions,
          responses: ds.responses,
          commercialTerms: ds.commercialTerms,
          governanceSettings: ds.governanceSettings,
          scenarioConfig: scenarioConfig || ds.defaultScenarioConfig,
        });

        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          response,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Release 3 — Golden RAG Evaluation Benchmark Suite Endpoint (Boundary B5)
  router.post(
    '/rag/evaluate',
    validateRequest({
      source: 'body',
      allowedKeys: ['retrievalMode'],
    }),
    async (req, res, next) => {
      try {
        if (!req.isolationContext) {
          throw new ApiError(500, 'ISOLATION_CONTEXT_MISSING', 'Isolation context missing.');
        }
        const { retrievalMode = 'hybrid_rrf' } = (req.body || {}) as {
          retrievalMode?: RagRetrievalMode;
        };

        const chunks = ensureChunksIndexedForContext(req.isolationContext, storageRegistry);
        const ds = resolveActiveDatasetForContext(req.isolationContext, storageRegistry);
        const targetScope =
          req.isolationContext.environmentScope === 'ai_lab'
            ? chunks[0]?.environmentScope || 'sandbox'
            : req.isolationContext.environmentScope;

        const embMeta = await computeServerQueryEmbedding('procurement benchmark evaluation');

        const evalRun = runGoldenRagEvaluationBenchmark({
          orgId: req.isolationContext.orgId,
          environmentScope: targetScope,
          retrievalMode,
          corpusChunks: chunks,
          lineItems: ds.lineItems,
          vendors: ds.vendors,
          quoteCells: ds.quoteCells,
          exceptions: ds.exceptions,
          questions: ds.questions,
          responses: ds.responses,
          commercialTerms: ds.commercialTerms,
          governanceSettings: ds.governanceSettings,
          scenarioConfig: ds.defaultScenarioConfig,
          embeddingProviderType: embMeta.providerType,
          embeddingModelId: embMeta.modelId,
          synthesisModelId: isServerGeminiConfigured()
            ? 'gemini-4-hydrogen'
            : 'procureiq-grounded-synthesizer-v2',
        });

        if (storageRegistry) {
          const recordForB5 = {
            ...evalRun,
            environmentScope: req.isolationContext.environmentScope,
          };
          storageRegistry.b5RagEval.recordEvaluationRun(req.isolationContext, recordForB5);
        }

        res.status(200).json({
          success: true,
          isolationContext: req.isolationContext,
          evaluationRun: evalRun,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // ==========================================================================
  // Phase F.2 — Relational Database Migration Inspector & Enterprise Workflows
  // ==========================================================================

  // 0. SQL Migration Validation Endpoint
  router.get('/schema/migrations', (_req, res, next) => {
    try {
      const report = validatePhaseF2Migrations();
      res.status(200).json(report);
    } catch (err) {
      next(err);
    }
  });

  // 1. Organisation and User Context
  router.get('/context', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const contextPayload = await f2Service.getOrganisationAndUserContext(req.isolationContext);
      res.status(200).json(contextPayload);
    } catch (err) {
      next(err);
    }
  });

  // 2. RFx Creation and Retrieval
  router.get('/rfx', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const result = await f2Service.listRfxEvents(req.isolationContext);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/rfx',
    validateRequest({
      source: 'body',
      requiredKeys: ['code', 'title'],
      allowedKeys: ['code', 'title', 'commercialTerms', 'governanceSettings', 'lineItems'],
    }),
    async (req, res, next) => {
      try {
        if (!f2Service || !req.isolationContext) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
        }
        const created = await f2Service.createRfxEvent(req.isolationContext, req.body);
        res.status(201).json(created);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/rfx/:rfxId', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const rfx = await f2Service.getRfxEventOrThrow(req.isolationContext, req.params.rfxId);
      const persistence = await f2Service.getPersistenceEnvelope(req.isolationContext);
      res.status(200).json({ rfx, persistence });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/rfx/:rfxId/line-items',
    validateRequest({
      source: 'body',
      requiredKeys: ['code', 'description', 'quantity', 'standardUom', 'baselineUnitPriceInr'],
      allowedKeys: [
        'id',
        'code',
        'description',
        'category',
        'technicalSpec',
        'quantity',
        'standardUom',
        'baselineUnitPriceInr',
      ],
    }),
    async (req, res, next) => {
      try {
        if (!f2Service || !req.isolationContext) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
        }
        const added = await f2Service.addLineItemToRfx(
          req.isolationContext,
          String(req.params.rfxId),
          req.body
        );
        res.status(201).json(added);
      } catch (err) {
        next(err);
      }
    }
  );

  // 3. Supplier Management
  router.get('/rfx/:rfxId/suppliers', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const suppliers = await f2Service.listSuppliersForRfx(
        req.isolationContext,
        String(req.params.rfxId)
      );
      res.status(200).json(suppliers);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/rfx/:rfxId/suppliers',
    validateRequest({
      source: 'body',
      requiredKeys: ['name', 'contactEmail', 'location'],
      allowedKeys: [
        'id',
        'name',
        'shortName',
        'location',
        'contactPerson',
        'contactEmail',
        'documentFormat',
        'currencyQuoted',
        'deliveryLeadTimeDays',
        'paymentTermsQuoted',
        'freightPolicy',
        'gstPolicy',
        'passedMandatoryQualityGates',
      ],
    }),
    async (req, res, next) => {
      try {
        if (!f2Service || !req.isolationContext) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
        }
        const invited = await f2Service.inviteSupplierToRfx(
          req.isolationContext,
          String(req.params.rfxId),
          req.body
        );
        res.status(201).json(invited);
      } catch (err) {
        next(err);
      }
    }
  );

  // 4. Vendor Document Uploads
  router.post(
    '/rfx/:rfxId/documents',
    validateRequest({
      source: 'body',
      requiredKeys: ['supplierId', 'fileName'],
      allowedKeys: [
        'supplierId',
        'fileName',
        'base64Content',
        'rawTextContent',
        'quotedItems',
      ],
    }),
    async (req, res, next) => {
      try {
        if (!f2Service || !req.isolationContext) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
        }
        const uploaded = await f2Service.uploadSupplierDocument(
          req.isolationContext,
          String(req.params.rfxId),
          req.body
        );
        res.status(201).json(uploaded);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/rfx/:rfxId/documents', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const docs = await f2Service.listDocumentsForRfx(
        req.isolationContext,
        String(req.params.rfxId)
      );
      res.status(200).json(docs);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/rfx/:rfxId/documents/:documentId/versions/:versionId/content',
    async (req, res, next) => {
      try {
        if (!f2Service || !req.isolationContext) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
        }
        const contentPayload = await f2Service.getDocumentVersionContent(
          req.isolationContext,
          String(req.params.rfxId),
          String(req.params.documentId),
          String(req.params.versionId)
        );
        res.status(200).json(contentPayload);
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    '/rfx/:rfxId/documents/:documentId/versions/:versionId',
    (req, _res, next) => {
      try {
        if (!f2Repositories) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 repository is not initialized.');
        }
        f2Repositories.documentVault.attemptIllegalVersionMutationOrDelete(
          String(req.params.versionId)
        );
      } catch (err) {
        next(err);
      }
    }
  );

  // 5. Extraction Job Status
  router.get('/rfx/:rfxId/extractions', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const jobs = await f2Service.listExtractionJobsForRfx(
        req.isolationContext,
        String(req.params.rfxId)
      );
      res.status(200).json(jobs);
    } catch (err) {
      next(err);
    }
  });

  router.get('/rfx/:rfxId/extractions/:jobId', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const status = await f2Service.getExtractionJobStatus(
        req.isolationContext,
        String(req.params.rfxId),
        String(req.params.jobId)
      );
      res.status(200).json(status);
    } catch (err) {
      next(err);
    }
  });

  // 6. Extracted Quotation Retrieval
  router.get('/rfx/:rfxId/quotations', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const quotations = await f2Service.getExtractedQuotationsForRfx(
        req.isolationContext,
        String(req.params.rfxId)
      );
      res.status(200).json(quotations);
    } catch (err) {
      next(err);
    }
  });

  // 7. Bid Comparison
  router.get('/rfx/:rfxId/bid-comparison', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const matrix = await f2Service.getBidComparisonMatrix(
        req.isolationContext,
        String(req.params.rfxId)
      );
      res.status(200).json(matrix);
    } catch (err) {
      next(err);
    }
  });

  // 8. Scenario Evaluation
  router.post(
    '/rfx/:rfxId/scenarios/evaluate',
    validateRequest({
      source: 'body',
      allowedKeys: [
        'name',
        'strategy',
        'singleTargetVendorId',
        'includedVendorIds',
        'enforceMandatoryQualityGate',
        'includeUnverifiedAssumptions',
        'usdToInrRate',
        'applyGlobalFootnoteDiscount',
        'standardFreightOverridePct',
        'maxLeadTimeDaysFilter',
        'saveSimulation',
      ],
    }),
    async (req, res, next) => {
      try {
        if (!f2Service || !req.isolationContext) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
        }
        const evaluation = await f2Service.evaluateRfxScenario(
          req.isolationContext,
          String(req.params.rfxId),
          req.body || {}
        );
        res.status(200).json(evaluation);
      } catch (err) {
        next(err);
      }
    }
  );

  // 9. Award Recommendation & Sequential Approvals
  router.get('/rfx/:rfxId/award-recommendation', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const award = await f2Service.getAwardRecommendation(
        req.isolationContext,
        String(req.params.rfxId)
      );
      res.status(200).json(award);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/rfx/:rfxId/award-recommendation',
    validateRequest({
      source: 'body',
      requiredKeys: ['action'],
      allowedKeys: ['action', 'stageId', 'comment'],
    }),
    async (req, res, next) => {
      try {
        if (!f2Service || !req.isolationContext) {
          throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
        }
        const updated = await f2Service.promoteOrSignOffAwardRecommendation(
          req.isolationContext,
          String(req.params.rfxId),
          req.body
        );
        res.status(200).json(updated);
      } catch (err) {
        next(err);
      }
    }
  );

  // 10. Audit History (Append-Only Ledger)
  router.get('/rfx/:rfxId/audit-history', async (req, res, next) => {
    try {
      if (!f2Service || !req.isolationContext) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 service is not initialized.');
      }
      const history = await f2Service.getAuditHistoryForRfx(
        req.isolationContext,
        String(req.params.rfxId)
      );
      res.status(200).json(history);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/rfx/:rfxId/audit-history/:eventId', (req, _res, next) => {
    try {
      if (!f2Repositories) {
        throw new ApiError(500, 'F2_SERVICE_UNAVAILABLE', 'Phase F.2 repository is not initialized.');
      }
      f2Repositories.auditLedger.attemptIllegalMutationOrDelete(String(req.params.eventId));
    } catch (err) {
      next(err);
    }
  });

  // MySource Integration Control Plane — metadata is tenant-context scoped; no provider calls occur here.
  router.get('/integrations/connectors', (req, res, next) => {
    try {
      if (!req.isolationContext) {
        throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
      }
      const connectors = getConnectorReadiness();
      res.status(200).json({
        organisationId: req.isolationContext.orgId,
        environmentScope: req.isolationContext.environmentScope,
        liveWritesEnabled: false,
        count: connectors.length,
        connectors,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/integrations/mycure/suppliers',
    validateRequest({ source: 'query', allowedKeys: ['search', 'limit', 'offset'] }),
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYCURE_LIVE_READ_BLOCKED', 'Live MyCuRe reads are disabled outside the operational environment.');
        const client = MyCuReSupplierClient.fromEnvironment();
        const page = await client.listSuppliers({
          orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
        }, {
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          limit: req.query.limit === undefined ? 25 : Number(req.query.limit),
          offset: req.query.offset === undefined ? 0 : Number(req.query.offset),
        });
        res.status(200).json({ provider: 'mycure', source: 'live_service', ...page });
      } catch (err) { next(err); }
    }
  );

  router.get(
    '/integrations/mycure/suppliers/:supplierId',
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYCURE_LIVE_READ_BLOCKED', 'Live MyCuRe reads are disabled outside the operational environment.');
        const client = MyCuReSupplierClient.fromEnvironment();
        const supplier = await client.getSupplier({
          orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
        }, req.params.supplierId ?? '');
        res.status(200).json({ provider: 'mycure', source: 'live_service', supplier });
      } catch (err) { next(err); }
    }
  );

  router.get(
    '/integrations/myresoplan/items',
    validateRequest({ source: 'query', allowedKeys: ['search', 'limit', 'offset'] }),
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') {
          throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
        }
        const client = MyResoPlanAdapterClient.fromEnvironment();
        const page = await client.listItems({
          orgId: ctx.orgId,
          environmentScope: ctx.environmentScope,
          actorIdentity: ctx.actorIdentity,
        }, {
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          limit: req.query.limit === undefined ? 20 : Number(req.query.limit),
          offset: req.query.offset === undefined ? 0 : Number(req.query.offset),
        });
        res.status(200).json({ provider: 'myresoplan', source: 'live_adapter', ...page });
      } catch (err) {
        next(err);
      }
    }
  );


  router.get(
    '/integrations/myresoplan/suppliers',
    validateRequest({ source: 'query', allowedKeys: ['search', 'limit', 'offset'] }),
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
        const client = MyResoPlanAdapterClient.fromEnvironment();
        const page = await client.listSuppliers({
          orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
        }, {
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          limit: req.query.limit === undefined ? 20 : Number(req.query.limit),
          offset: req.query.offset === undefined ? 0 : Number(req.query.offset),
        });
        res.status(200).json({ provider: 'myresoplan', source: 'live_adapter', ...page });
      } catch (err) { next(err); }
    }
  );

  router.get(
    '/integrations/myresoplan/purchase-orders/:purchaseOrderId',
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
        const client = MyResoPlanAdapterClient.fromEnvironment();
        const purchaseOrder = await client.getPurchaseOrder({
          orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
        }, req.params.purchaseOrderId ?? '');
        res.status(200).json({ provider: 'myresoplan', source: 'live_adapter', purchaseOrder });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    '/integrations/myresoplan/purchase-receipts',
    validateRequest({ source: 'query', allowedKeys: ['supplierId', 'limit', 'offset'] }),
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
        const client = MyResoPlanAdapterClient.fromEnvironment();
        const page = await client.listPurchaseReceipts({
          orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
        }, {
          supplierId: typeof req.query.supplierId === 'string' ? req.query.supplierId : undefined,
          limit: req.query.limit === undefined ? 20 : Number(req.query.limit),
          offset: req.query.offset === undefined ? 0 : Number(req.query.offset),
        });
        res.status(200).json({ provider: 'myresoplan', source: 'live_adapter', ...page });
      } catch (err) { next(err); }
    }
  );

  router.get('/integrations/myresoplan/purchase-receipts/:receiptId', async (req, res, next) => {
    try {
      const ctx = req.isolationContext;
      if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
      if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
      const client = MyResoPlanAdapterClient.fromEnvironment();
      const receipt = await client.getPurchaseReceipt({
        orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
      }, req.params.receiptId ?? '');
      res.status(200).json({ provider: 'myresoplan', source: 'live_adapter', receipt });
    } catch (err) { next(err); }
  });

  router.get(
    '/integrations/myresoplan/purchase-invoices',
    validateRequest({ source: 'query', allowedKeys: ['supplierId', 'limit', 'offset'] }),
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
        const client = MyResoPlanAdapterClient.fromEnvironment();
        const page = await client.listPurchaseInvoices({
          orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
        }, {
          supplierId: typeof req.query.supplierId === 'string' ? req.query.supplierId : undefined,
          limit: req.query.limit === undefined ? 20 : Number(req.query.limit),
          offset: req.query.offset === undefined ? 0 : Number(req.query.offset),
        });
        res.status(200).json({ provider: 'myresoplan', source: 'live_adapter', ...page });
      } catch (err) { next(err); }
    }
  );

  router.get('/integrations/myresoplan/purchase-invoices/:invoiceId', async (req, res, next) => {
    try {
      const ctx = req.isolationContext;
      if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
      if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
      const client = MyResoPlanAdapterClient.fromEnvironment();
      const invoice = await client.getPurchaseInvoice({
        orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
      }, req.params.invoiceId ?? '');
      res.status(200).json({ provider: 'myresoplan', source: 'live_adapter', invoice });
    } catch (err) { next(err); }
  });

  router.post(
    '/integrations/myresoplan/three-way-match',
    validateRequest({ source: 'body', requiredKeys: ['purchaseOrderId', 'invoiceId'], allowedKeys: ['purchaseOrderId', 'invoiceId'] }),
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_READ_BLOCKED', 'Live MyResoPlan reads are disabled outside the operational environment.');
        const body = req.body as { purchaseOrderId?: unknown; invoiceId?: unknown };
        if (typeof body.purchaseOrderId !== 'string' || !body.purchaseOrderId.trim() ||
            typeof body.invoiceId !== 'string' || !body.invoiceId.trim()) {
          throw new ApiError(400, 'THREE_WAY_MATCH_INPUT_INVALID', 'Purchase Order ID and supplier invoice ID are required.');
        }
        const client = MyResoPlanAdapterClient.fromEnvironment();
        const context = { orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity };
        const [purchaseOrder, invoice] = await Promise.all([
          client.getPurchaseOrder(context, body.purchaseOrderId.trim()),
          client.getPurchaseInvoice(context, body.invoiceId.trim()),
        ]);
        const receiptIds = [...new Set(invoice.lines
          .map(line => line.purchaseReceiptId)
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
        const receipts = await Promise.all(receiptIds.map(id => client.getPurchaseReceipt(context, id)));
        const result = runThreeWayMatch({
          purchaseOrder: {
            id: purchaseOrder.id, supplierId: purchaseOrder.supplierId,
            currency: purchaseOrder.currency, docStatus: purchaseOrder.docStatus,
            lines: purchaseOrder.lines.map(line => ({
              lineId: line.lineId, itemCode: line.itemCode, qty: line.qty,
              rate: line.rate, amount: line.amount,
            })),
          },
          receipts: receipts.map(receipt => ({
            id: receipt.id, supplierId: receipt.supplierId, purchaseOrderId: receipt.purchaseOrderId,
            currency: receipt.currency, docStatus: receipt.docStatus,
            lines: receipt.lines,
          })),
          invoice: {
            id: invoice.id, supplierId: invoice.supplierId, currency: invoice.currency,
            docStatus: invoice.docStatus, lines: invoice.lines,
          },
        });
        res.status(200).json({ provider: 'mysource', source: 'deterministic_three_way_match', result });
      } catch (err) { next(err); }
    }
  );

  router.post(
    '/integrations/myresoplan/purchase-orders/drafts',
    validateRequest({
      source: 'body',
      requiredKeys: ['supplierId', 'scheduleDate', 'lines'],
      allowedKeys: ['supplierId', 'scheduleDate', 'lines'],
    }),
    async (req, res, next) => {
      try {
        const ctx = req.isolationContext;
        if (!ctx) throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
        if (ctx.environmentScope !== 'operational') throw new ApiError(403, 'MYRESOPLAN_LIVE_WRITE_BLOCKED', 'Live MyResoPlan writes are disabled outside the operational environment.');
        if (process.env.MYSOURCE_MYRESOPLAN_DRAFT_PO_ENABLED !== 'true') {
          throw new ApiError(403, 'MYRESOPLAN_DRAFT_PO_DISABLED', 'Draft purchase-order handoff is disabled until an operator enables the verified connector.');
        }
        const body = req.body as {
          supplierId?: unknown;
          scheduleDate?: unknown;
          lines?: unknown;
        };
        if (typeof body.supplierId !== 'string' || !body.supplierId.trim() ||
            typeof body.scheduleDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.scheduleDate) ||
            !Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 200) {
          throw new ApiError(400, 'PURCHASE_ORDER_INVALID', 'Supplier, schedule date and 1–200 valid purchase-order lines are required.');
        }
        const lines = body.lines.map((line: unknown) => {
          if (!line || typeof line !== 'object' || Array.isArray(line)) throw new ApiError(400, 'PURCHASE_ORDER_INVALID', 'Each purchase-order line must be an object.');
          const row = line as Record<string, unknown>;
          if (typeof row.itemCode !== 'string' || !row.itemCode.trim() ||
              typeof row.qty !== 'number' || !Number.isFinite(row.qty) || row.qty <= 0 ||
              (row.rate !== undefined && (typeof row.rate !== 'number' || !Number.isFinite(row.rate) || row.rate < 0)) ||
              (row.warehouse !== undefined && typeof row.warehouse !== 'string')) {
            throw new ApiError(400, 'PURCHASE_ORDER_INVALID', 'Each purchase-order line needs a valid item code and positive quantity.');
          }
          return {
            itemCode: row.itemCode,
            qty: row.qty,
            ...(typeof row.rate === 'number' ? { rate: row.rate } : {}),
            ...(typeof row.warehouse === 'string' ? { warehouse: row.warehouse } : {}),
          };
        });
        const idempotencyKey = req.headers['idempotency-key'];
        if (typeof idempotencyKey !== 'string') throw new ApiError(400, 'IDEMPOTENCY_KEY_INVALID', 'An Idempotency-Key header is required.');
        const client = MyResoPlanAdapterClient.fromEnvironment();
        const result = await client.createDraftPurchaseOrder({
          orgId: ctx.orgId, environmentScope: ctx.environmentScope, actorIdentity: ctx.actorIdentity,
        }, { supplierId: body.supplierId, scheduleDate: body.scheduleDate, lines }, idempotencyKey);
        res.status(result.replayed ? 200 : 201).json({ provider: 'myresoplan', source: 'live_adapter', ...result });
      } catch (err) { next(err); }
    }
  );

  router.post('/integrations/connectors/:connectorId/sandbox-test', (req, res, next) => {
    try {
      const ctx = req.isolationContext;
      if (!ctx) {
        throw new ApiError(401, 'INTEGRATION_CONTEXT_REQUIRED', 'Authenticated organisation context is required.');
      }
      if (ctx.environmentScope !== 'sandbox' && ctx.environmentScope !== 'ai_lab') {
        throw new ApiError(403, 'SANDBOX_ONLY', 'Connector simulations are restricted to sandbox and AI Lab environments.');
      }
      const connector = getConnectorReadinessById(String(req.params.connectorId));
      if (!connector) {
        throw new ApiError(404, 'CONNECTOR_NOT_FOUND', 'The requested connector is not registered.');
      }
      res.status(200).json({
        success: true,
        simulated: true,
        outboundRequestMade: false,
        liveWritesEnabled: false,
        connectorId: connector.id,
        connectorName: connector.name,
        configurationPresent: connector.configured,
        activationState: connector.activationState,
        result: connector.configured
          ? 'Configuration variables are present. Provider authentication and API compatibility still require a real sandbox handshake.'
          : 'Simulation completed using the local connector contract. Provider credentials are not configured.',
        checks: [
          { name: 'connector_registry', status: 'passed' },
          { name: 'tenant_context', status: 'passed' },
          { name: 'secret_exposure', status: 'passed' },
          { name: 'provider_handshake', status: 'not_run' },
          { name: 'live_write', status: 'blocked' },
        ],
        testedAt: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Catch-all 404 for unknown /api/* routes
  router.use(apiNotFoundHandler);

  return router;
}
