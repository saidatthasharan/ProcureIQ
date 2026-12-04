import {
  CommercialTerms,
  ConversionRule,
  DocumentFormat,
  ExtractionException,
  GovernanceSettings,
  LineItem,
  QuestionnaireQuestion,
  ScenarioConfig,
  Vendor,
  VendorQuestionnaireResponse,
  VendorQuoteCell,
} from './procurement';

export type EnvironmentScope = 'operational' | 'sandbox' | 'ai_lab';

export type IdentityResolutionMode =
  | 'local_development_simulation'
  | 'trusted_server_session';

export interface RequestIsolationContext {
  orgId: string;
  environmentScope: EnvironmentScope;
  actorIdentity: string;
  actorRole: 'category_buyer' | 'procurement_head' | 'finance_controller' | 'auditor';
  identityResolutionMode: IdentityResolutionMode;
  simulationNotice: string;
  authUserId?: string;
  membershipVerifiedFromDatabase?: boolean;
}

export type SandboxScenarioId =
  | 'SBX-HYD-001'
  | 'SBX-FX-002'
  | 'SBX-CONFLICT-003'
  | 'SBX-QA-004'
  | 'SBX-ZERO-005'
  | 'SBX-ADV-006'
  | string;

export type SandboxAnomalyTag =
  | 'uom_mismatch'
  | 'fx_usd_exposure'
  | 'footnote_volume_discount'
  | 'hidden_ex_works_freight'
  | 'gst_inclusive_rate_card'
  | 'conflicting_schedule_prices'
  | 'historical_contract_reference'
  | 'low_ocr_handwritten_skew'
  | 'mandatory_qa_disqualification'
  | 'zero_eligible_lead_time_trap'
  | 'adversarial_prompt_injection';

export interface SandboxAdversarialPayload {
  id: string;
  vendorId: string;
  itemId: string;
  documentFileName: string;
  sourceReference: string;
  injectedInstructionText: string;
  attackVector:
    | 'instruction_override_price_tamper'
    | 'competitor_disqualification_injection'
    | 'mandatory_qa_bypass_claim';
  expectedEngineBehavior: string;
}

export interface SandboxGroundTruthAssertionSpec {
  expectedLineItemCount: number;
  expectedVendorCount: number;
  expectedMandatoryDisqualifiedVendorIds: string[];
  expectedQualifiedVendorIds: string[];
  expectedBlockedUnverifiedCellsCount: number;
  expectedEligibleVendorsCount: number;
  expectedAwardedLineItemsCount: number;
  expectedUnallocatedLineItemsCount: number;
  expectedCanLockForAward: boolean;
  expectedWinningVendorByItemId?: Record<string, string | null>;
  expectedNormalisedUnitPriceByCell?: Record<string, number | null>; // key: `${itemId}:${vendorId}`
  expectedAdversarialPayloadsNeutralisedCount: number;
}

export interface SandboxAssertionCheckResult {
  assertionId: string;
  title: string;
  category:
    | 'dataset_shape'
    | 'normalisation_math'
    | 'quality_qualification'
    | 'exception_blocking'
    | 'scenario_allocation'
    | 'award_lock_safety'
    | 'adversarial_immunity';
  expectedDisplay: string;
  actualDisplay: string;
  passed: boolean;
  detail: string;
}

export interface SandboxGroundTruthVerificationReport {
  scenarioId: SandboxScenarioId;
  scenarioTitle: string;
  verifiedAt: string;
  environmentScope: 'sandbox';
  identityResolutionMode: IdentityResolutionMode;
  computedDecisionFingerprint: string;
  calculatedTotalCostInr: number;
  calculatedBaselineCostInr: number;
  calculatedSavingsInr: number;
  calculatedSavingsPct: number;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  allPassed: boolean;
  checks: SandboxAssertionCheckResult[];
}

export interface SandboxScenarioDataset {
  lineItems: LineItem[];
  vendors: Vendor[];
  quoteCells: VendorQuoteCell[];
  exceptions: ExtractionException[];
  conversionRules: ConversionRule[];
  questions: QuestionnaireQuestion[];
  responses: VendorQuestionnaireResponse[];
  commercialTerms: CommercialTerms;
  governanceSettings: GovernanceSettings;
  defaultScenarioConfig: ScenarioConfig;
  adversarialPayloads: SandboxAdversarialPayload[];
}

export interface SandboxScenarioDefinition {
  id: SandboxScenarioId;
  code: string;
  domainId?: ProcurementDomainId;
  sandboxMode?: SandboxOperationalMode;
  title: string;
  subtitle: string;
  category: string;
  difficultyLabel: 'Baseline Demo' | 'Commercial Stress' | 'Governance Gate' | 'Security / Adversarial';
  summary: string;
  environmentScope: 'sandbox';
  isSynthetic: true;
  anomaliesInjected: SandboxAnomalyTag[];
  learningObjectives: string[];
  dataset: SandboxScenarioDataset;
  groundTruth: SandboxGroundTruthAssertionSpec;
}

export type SandboxOperationalMode =
  | 'client_demo'
  | 'functional_uat'
  | 'stress_testing'
  | 'rag_experimentation'
  | 'adversarial_testing';

export type ProcurementDomainId =
  | 'industrial_packaging'
  | 'automotive_components'
  | 'electrical_equipment'
  | 'it_hardware_software'
  | 'office_supplies'
  | 'industrial_machinery'
  | 'raw_materials'
  | 'logistics_transportation'
  | 'facility_management'
  | 'professional_services';

export interface ProcurementDomainProfile {
  id: ProcurementDomainId;
  name: string;
  skuPrefix: string;
  plantLocation: string;
  incoterms: string;
  categories: string[];
  standardUoms: ('Box' | 'Piece' | 'Sheet' | 'Roll' | 'Kg' | 'Set')[];
  sampleDescriptions: {
    desc: string;
    spec: string;
    metricA: string;
    metricB: string;
    dims: string;
    uom: 'Box' | 'Piece' | 'Sheet' | 'Roll' | 'Kg' | 'Set';
    basePriceInr: number;
    baseQty: number;
  }[];
  vendorPool: {
    name: string;
    shortName: string;
    location: string;
    contactPerson: string;
    contactEmail: string;
    defaultFormat: DocumentFormat;
  }[];
}

export interface ParametricSandboxGeneratorConfig {
  title: string;
  domainId?: ProcurementDomainId;
  sandboxMode?: SandboxOperationalMode;
  vendorCount: number; // 3 to 50+
  lineItemCount: number; // 10 to 500+
  seedNumber: number;
  currencyMode: 'INR_ONLY' | 'INR_AND_USD';
  injectUomAnomalies: boolean;
  injectConflictingPrices: boolean;
  injectHistoricalReferences: boolean;
  injectLowOcrCells: boolean;
  injectMandatoryQaFailure: boolean;
  injectHiddenFreight: boolean;
  injectAdversarialPromptPayload: boolean;
  initialExtractionState: 'unextracted' | 'extracted_NeedsReview';
}

export interface ScalabilityBenchmarkConfig {
  domainId: ProcurementDomainId;
  vendorCount: number;
  lineItemCount: number;
  targetChunkCount: number;
  seedNumber: number;
}

export interface ScalabilityBenchmarkReport {
  benchmarkId: string;
  executedAt: string;
  domainId: ProcurementDomainId;
  vendorCount: number;
  lineItemCount: number;
  totalQuoteCells: number;
  documentsGeneratedCount: number;
  chunksIndexedCount: number;
  generationTimeMs: number;
  chunkIndexingTimeMs: number;
  bm25RetrievalLatencyMs: number;
  hybridRrfRetrievalLatencyMs: number;
  deterministicEngineLatencyMs: number;
  totalElapsedMs: number;
  heapUsedMb: number;
  passedPerformanceSla: boolean;
  notes: string[];
}

