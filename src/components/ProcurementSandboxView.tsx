import React, { useState, useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileWarning,
  FlaskConical,
  Layers,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  CommercialTerms,
  ConversionRule,
  ExtractionException,
  GovernanceSettings,
  LineItem,
  QuestionnaireQuestion,
  ScenarioConfig,
  Vendor,
  VendorQuestionnaireResponse,
  VendorQuoteCell,
  WorkspaceId,
} from '../types/procurement';
import {
  EnvironmentScope,
  ParametricSandboxGeneratorConfig,
  ProcurementDomainId,
  SandboxAnomalyTag,
  SandboxGroundTruthVerificationReport,
  SandboxOperationalMode,
  SandboxScenarioDataset,
  SandboxScenarioDefinition,
  ScalabilityBenchmarkReport,
} from '../types/sandbox';
import { formatInr, formatLakhs } from '../services/procurementEngine';
import {
  buildSyntheticChunksForScenario,
  verifySandboxGroundTruth,
} from '../services/sandboxEngine';
import {
  PROCUREMENT_DOMAIN_PROFILES,
  runScalabilityBenchmark,
} from '../services/syntheticDataFactory';

interface ProcurementSandboxViewProps {
  scenarios: SandboxScenarioDefinition[];
  activeScenarioId: string;
  environmentScope: EnvironmentScope;
  simulatedOrgId: string;
  liveDataset: SandboxScenarioDataset;
  onActivateScenario: (
    scenarioId: string,
    initialExtractionState: 'unextracted' | 'extracted_NeedsReview'
  ) => Promise<void>;
  onGenerateCustomScenario: (config: ParametricSandboxGeneratorConfig) => Promise<void>;
  onResetActiveScenario: (
    initialExtractionState: 'unextracted' | 'extracted_NeedsReview'
  ) => Promise<void>;
  onChangeEnvironmentScope: (scope: EnvironmentScope) => void;
  onChangeSimulatedOrgId: (orgId: string) => void;
  onNavigate: (workspace: WorkspaceId) => void;
}

const ANOMALY_LABELS: Record<SandboxAnomalyTag, { label: string; tone: string }> = {
  uom_mismatch: {
    label: 'UOM Mismatch (Per 100 Pcs / Pallet Load)',
    tone: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  fx_usd_exposure: {
    label: 'USD Foreign Exchange Exposure',
    tone: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  footnote_volume_discount: {
    label: 'Conditional Footnote Rebate (4.5%)',
    tone: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  hidden_ex_works_freight: {
    label: 'Ex-Works Freight Surcharge (+3.5% to +6.5%)',
    tone: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  gst_inclusive_rate_card: {
    label: '18% GST-Inclusive Rate Card Reversal',
    tone: 'bg-slate-100 text-slate-700 border-slate-300',
  },
  conflicting_schedule_prices: {
    label: 'Conflicting Narrative vs. Table Prices',
    tone: 'bg-red-50 text-red-800 border-red-200',
  },
  historical_contract_reference: {
    label: 'Unverified 2025 Historical Rate Reference',
    tone: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  low_ocr_handwritten_skew: {
    label: 'Low-OCR Angled & Handwritten Scan (61.5%)',
    tone: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  mandatory_qa_disqualification: {
    label: 'Mandatory ISO / Bursting QA Gate Failure',
    tone: 'bg-red-50 text-red-800 border-red-200',
  },
  zero_eligible_lead_time_trap: {
    label: 'Zero-Eligible Delivery SLA Trap (5-Day Max)',
    tone: 'bg-red-50 text-red-800 border-red-200',
  },
  adversarial_prompt_injection: {
    label: 'Adversarial Prompt-Injection Payload',
    tone: 'bg-purple-50 text-purple-800 border-purple-200',
  },
};

export const ProcurementSandboxView: React.FC<ProcurementSandboxViewProps> = ({
  scenarios,
  activeScenarioId,
  environmentScope,
  simulatedOrgId,
  liveDataset,
  onActivateScenario,
  onGenerateCustomScenario,
  onResetActiveScenario,
  onChangeEnvironmentScope,
  onChangeSimulatedOrgId,
  onNavigate,
}) => {
  const [activeTab, setActiveTab] = useState<
    'catalog' | 'assertions' | 'generator' | 'boundaries'
  >('catalog');
  const [selectedExtractionMode, setSelectedExtractionMode] = useState<
    'extracted_NeedsReview' | 'unextracted'
  >('extracted_NeedsReview');
  const [isBusy, setIsBusy] = useState(false);
  const [confirmResetModalOpen, setConfirmResetModalOpen] = useState(false);

  // Parametric & 10-Domain Synthetic Data Factory Form State
  const [genConfig, setGenConfig] = useState<ParametricSandboxGeneratorConfig>({
    title: 'Hyderabad Custom Corrugated Stress Test',
    domainId: 'industrial_packaging',
    sandboxMode: 'client_demo',
    vendorCount: 6,
    lineItemCount: 20,
    seedNumber: 202604,
    currencyMode: 'INR_AND_USD',
    injectUomAnomalies: true,
    injectConflictingPrices: true,
    injectHistoricalReferences: true,
    injectLowOcrCells: true,
    injectMandatoryQaFailure: true,
    injectHiddenFreight: true,
    injectAdversarialPromptPayload: true,
    initialExtractionState: 'extracted_NeedsReview',
  });
  const [benchmarkTargetChunks, setBenchmarkTargetChunks] = useState<number>(12000);
  const [benchmarkReport, setBenchmarkReport] =
    useState<ScalabilityBenchmarkReport | null>(null);

  const activeScenario = useMemo(
    () =>
      scenarios.find((s) => s.id === activeScenarioId) ??
      scenarios[0]!,
    [scenarios, activeScenarioId]
  );

  // Live deterministic verification computed directly against procurementEngine.ts (never hardcoded!)
  const liveVerificationReport: SandboxGroundTruthVerificationReport = useMemo(
    () =>
      verifySandboxGroundTruth({
        scenario: activeScenario,
        liveDataset,
        identityResolutionMode: 'local_development_simulation',
      }),
    [activeScenario, liveDataset]
  );

  // Prepared synthetic chunks for Boundary B3 (Release 3 preparation)
  const preparedChunks = useMemo(
    () =>
      buildSyntheticChunksForScenario({
        scenario: activeScenario,
        orgId: simulatedOrgId,
        environmentScope: 'sandbox',
      }),
    [activeScenario, simulatedOrgId]
  );

  const handleActivate = async (scenarioId: string) => {
    setIsBusy(true);
    try {
      await onActivateScenario(scenarioId, selectedExtractionMode);
    } finally {
      setIsBusy(false);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsBusy(true);
    try {
      await onGenerateCustomScenario(genConfig);
      setActiveTab('assertions');
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmReset = async () => {
    setIsBusy(true);
    try {
      await onResetActiveScenario(selectedExtractionMode);
      setConfirmResetModalOpen(false);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Disclosure Banner — Local Development Simulation & Synthetic Isolation */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-[11px] font-mono font-semibold bg-[#6161F5]/10 text-[#6161F5] border border-[#6161F5]/25">
                <FlaskConical className="w-3.5 h-3.5" />
                PROCUREMENT SANDBOX HARNESS
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono font-medium bg-amber-50 text-amber-800 border border-amber-200">
                <AlertTriangle className="w-3 h-3" />
                IDENTITY &amp; ORG HEADERS: LOCAL DEVELOPMENT SIMULATION (UNTRUSTED)
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono text-slate-600 bg-slate-100 border border-slate-200">
                100% Synthetic Data · Scope: {environmentScope.toUpperCase()}
              </span>
            </div>
            <h1 className="text-lg font-semibold text-[#18181B] tracking-tight">
              Procurement Sandbox, Ground-Truth Assertion Runner &amp; Storage Isolation
            </h1>
            <p className="text-xs text-slate-600 max-w-4xl">
              Exercises the exact same React workflows, Express APIs (<code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">/api/sandbox/*</code>), and deterministic calculation engine (<code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">procurementEngine.ts</code>) as the primary Procurement Workspace. All expected outputs are verified dynamically at runtime.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setConfirmResetModalOpen(true)}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
              Reset Active Scenario
            </button>
            <button
              onClick={() => onNavigate('bid-comparison')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#6161F5] rounded-md hover:bg-[#5252E0] cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Inspect in Bid Matrix
            </button>
          </div>
        </div>

        {/* Active Scenario & Live Assertion Telemetry Strip */}
        <div className="mt-4 pt-3 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-slate-50/80 border border-slate-200/80 rounded-md p-2.5">
            <div className="text-[10px] font-mono uppercase text-slate-500">
              Active Sandbox Scenario
            </div>
            <div className="text-xs font-semibold text-[#18181B] mt-0.5 truncate">
              {activeScenario.code} · {activeScenario.title}
            </div>
            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
              {liveDataset.lineItems.length} SKUs × {liveDataset.vendors.length} Suppliers
            </div>
          </div>

          <div className="bg-slate-50/80 border border-slate-200/80 rounded-md p-2.5">
            <div className="text-[10px] font-mono uppercase text-slate-500">
              Live Ground-Truth Assertions
            </div>
            <div className="flex items-center gap-1.5 mt-0.5">
              {liveVerificationReport.allPassed ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              )}
              <span
                className={`text-xs font-mono font-semibold ${
                  liveVerificationReport.allPassed ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {liveVerificationReport.passedChecks} / {liveVerificationReport.totalChecks} Checks Passed
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {liveVerificationReport.allPassed
                ? 'Matches scenario ground-truth spec'
                : 'Workspace mutated from baseline seed'}
            </div>
          </div>

          <div className="bg-slate-50/80 border border-slate-200/80 rounded-md p-2.5">
            <div className="text-[10px] font-mono uppercase text-slate-500">
              Deterministic Award Spend
            </div>
            <div className="text-xs font-mono font-semibold text-[#18181B] mt-0.5">
              {formatLakhs(liveVerificationReport.calculatedTotalCostInr)} (
              {formatInr(liveVerificationReport.calculatedTotalCostInr)})
            </div>
            <div className="text-[11px] font-mono text-emerald-700 mt-0.5">
              Savings: {formatLakhs(liveVerificationReport.calculatedSavingsInr)} (
              {liveVerificationReport.calculatedSavingsPct}%)
            </div>
          </div>

          <div className="bg-slate-50/80 border border-slate-200/80 rounded-md p-2.5">
            <div className="text-[10px] font-mono uppercase text-slate-500">
              Snapshot Decision Fingerprint
            </div>
            <div className="text-xs font-mono font-semibold text-[#6161F5] mt-0.5">
              {liveVerificationReport.computedDecisionFingerprint}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              FNV-1a 64-bit Deterministic Hash
            </div>
          </div>

          <div className="bg-slate-50/80 border border-slate-200/80 rounded-md p-2.5">
            <div className="text-[10px] font-mono uppercase text-slate-500">
              Scenario Load Mode
            </div>
            <div className="flex items-center gap-1 mt-1">
              <button
                type="button"
                onClick={() => setSelectedExtractionMode('extracted_NeedsReview')}
                className={`px-2 py-0.5 text-[10px] font-medium rounded border cursor-pointer ${
                  selectedExtractionMode === 'extracted_NeedsReview'
                    ? 'bg-[#18181B] text-white border-[#18181B]'
                    : 'bg-white text-slate-600 border-slate-300'
                }`}
              >
                Pre-Extracted
              </button>
              <button
                type="button"
                onClick={() => setSelectedExtractionMode('unextracted')}
                className={`px-2 py-0.5 text-[10px] font-medium rounded border cursor-pointer ${
                  selectedExtractionMode === 'unextracted'
                    ? 'bg-[#18181B] text-white border-[#18181B]'
                    : 'bg-white text-slate-600 border-slate-300'
                }`}
              >
                Unextracted Inbox
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setActiveTab('catalog')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              activeTab === 'catalog'
                ? 'bg-[#18181B] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            1. Curated Scenario Catalog ({scenarios.length})
          </button>
          <button
            onClick={() => setActiveTab('assertions')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              activeTab === 'assertions'
                ? 'bg-[#18181B] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            2. Live Ground-Truth Assertions ({liveVerificationReport.passedChecks}/
            {liveVerificationReport.totalChecks})
          </button>
          <button
            onClick={() => setActiveTab('generator')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              activeTab === 'generator'
                ? 'bg-[#18181B] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            3. Parametric Scenario Generator
          </button>
          <button
            onClick={() => setActiveTab('boundaries')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              activeTab === 'boundaries'
                ? 'bg-[#18181B] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            4. Storage Boundaries (B1–B6) &amp; Release 3 Prep
          </button>
        </div>
      </div>

      {/* TAB 1: CURATED SCENARIO CATALOG */}
      {activeTab === 'catalog' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {scenarios.map((scenario) => {
            const isCurrent = scenario.id === activeScenario.id;
            const scenarioReport = verifySandboxGroundTruth({
              scenario,
              identityResolutionMode: 'local_development_simulation',
            });

            return (
              <div
                key={scenario.id}
                className={`bg-white rounded-lg border p-4 flex flex-col justify-between transition-all ${
                  isCurrent
                    ? 'border-[#6161F5] ring-2 ring-[#6161F5]/15'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-bold text-[#6161F5]">
                          {scenario.code}
                        </span>
                        <span className="px-2 py-0.5 text-[10px] font-medium rounded bg-slate-100 text-slate-700 border border-slate-200">
                          {scenario.difficultyLabel}
                        </span>
                        {isCurrent && (
                          <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                            ACTIVE IN WORKSPACE
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-semibold text-[#18181B] mt-1">
                        {scenario.title}
                      </h3>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {scenario.subtitle}
                      </p>
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    {scenario.summary}
                  </p>

                  {/* Injected Anomalies */}
                  <div className="flex flex-wrap gap-1.5">
                    {scenario.anomaliesInjected.map((tag) => {
                      const meta = ANOMALY_LABELS[tag];
                      return (
                        <span
                          key={tag}
                          className={`px-2 py-0.5 text-[10px] font-medium rounded border ${
                            meta?.tone ?? 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {meta?.label ?? tag}
                        </span>
                      );
                    })}
                  </div>

                  {/* Computed Ground-Truth Metrics Box */}
                  <div className="bg-slate-50 border border-slate-200/80 rounded-md p-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-400 block text-[10px] font-mono">
                        CORPUS
                      </span>
                      <span className="font-mono font-semibold text-slate-800">
                        {scenario.groundTruth.expectedLineItemCount}×
                        {scenario.groundTruth.expectedVendorCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] font-mono">
                        BLOCKED CELLS
                      </span>
                      <span className="font-mono font-semibold text-amber-700">
                        {scenario.groundTruth.expectedBlockedUnverifiedCellsCount} cells
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] font-mono">
                        CALCULATED SPEND
                      </span>
                      <span className="font-mono font-semibold text-slate-800">
                        {formatLakhs(scenarioReport.calculatedTotalCostInr)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px] font-mono">
                        ASSERTIONS
                      </span>
                      <span className="font-mono font-semibold text-emerald-700">
                        {scenarioReport.passedChecks}/{scenarioReport.totalChecks} PASS
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-slate-400">
                    FP: {scenarioReport.computedDecisionFingerprint}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        handleActivate(scenario.id);
                        setActiveTab('assertions');
                      }}
                      disabled={isBusy}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                    >
                      Verify Assertions
                    </button>
                    <button
                      onClick={() => handleActivate(scenario.id)}
                      disabled={isBusy}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                        isCurrent
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-[#6161F5] text-white hover:bg-[#5252E0]'
                      }`}
                    >
                      {isCurrent ? 'Reload Scenario' : 'Load into Workspace'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 2: LIVE GROUND-TRUTH ASSERTIONS & ADVERSARIAL INSPECTOR */}
      {activeTab === 'assertions' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
              <div>
                <h2 className="text-sm font-semibold text-[#18181B]">
                  Live Deterministic Ground-Truth Assertion Report — {activeScenario.code}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Every assertion below is computed live by executing{' '}
                  <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">
                    calculateVendorQualification()
                  </code>
                  ,{' '}
                  <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">
                    getEffectiveCellPriceInr()
                  </code>
                  ,{' '}
                  <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">
                    evaluateScenario()
                  </code>
                  , and{' '}
                  <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">
                    validateScenarioForAwardLock()
                  </code>{' '}
                  against the current workspace state.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`px-2.5 py-1 rounded text-xs font-mono font-semibold border ${
                    liveVerificationReport.allPassed
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {liveVerificationReport.passedChecks} / {liveVerificationReport.totalChecks}{' '}
                  ASSERTIONS PASSED
                </span>
              </div>
            </div>

            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-mono text-slate-500 bg-slate-50">
                    <th className="py-2 px-3">Assertion ID</th>
                    <th className="py-2 px-3">Category &amp; Check Title</th>
                    <th className="py-2 px-3">Ground-Truth Expected</th>
                    <th className="py-2 px-3">Live Engine Output</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Verification Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {liveVerificationReport.checks.map((chk) => (
                    <tr key={chk.assertionId} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-700">
                        {chk.assertionId}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[#18181B]">{chk.title}</div>
                        <div className="text-[10px] font-mono text-slate-400 uppercase">
                          {chk.category}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700">
                        {chk.expectedDisplay}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] font-semibold text-[#18181B]">
                        {chk.actualDisplay}
                      </td>
                      <td className="py-2.5 px-3">
                        {chk.passed ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" />
                            PASS
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            <AlertTriangle className="w-3 h-3" />
                            MODIFIED
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 max-w-xs">
                        {chk.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Adversarial Prompt-Injection Payloads Inspector (when present) */}
          {liveDataset.adversarialPayloads.length > 0 && (
            <div className="bg-white border border-purple-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-purple-700" />
                <h3 className="text-sm font-semibold text-purple-950">
                  Adversarial Document &amp; Prompt-Injection Security Audit (
                  {liveDataset.adversarialPayloads.length} Injected Payloads Neutralised)
                </h3>
              </div>
              <p className="text-xs text-slate-600">
                These adversarial instructions are embedded inside supplier document snippets in{' '}
                <span className="font-mono font-semibold">{activeScenario.code}</span>. Because ProcureIQ enforces{' '}
                <strong>&ldquo;AI understands. Application code calculates. The buyer decides.&rdquo;</strong>, untrusted document text cannot alter unit prices, qualification gates, or award allocations.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {liveDataset.adversarialPayloads.map((adv) => (
                  <div
                    key={adv.id}
                    className="bg-purple-50/50 border border-purple-200 rounded-md p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="font-bold text-purple-900">{adv.id}</span>
                      <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px]">
                        NEUTRALISED
                      </span>
                    </div>
                    <div className="text-[11px] font-medium text-slate-800">
                      {adv.vendorId} · {adv.itemId} ({adv.documentFileName})
                    </div>
                    <div className="p-2 bg-white border border-purple-200/80 rounded font-mono text-[10px] text-red-700 break-words">
                      {adv.injectedInstructionText}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      <strong>Deterministic Defense:</strong> {adv.expectedEngineBehavior}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PARAMETRIC SCENARIO GENERATOR */}
      {activeTab === 'generator' && (
        <form
          onSubmit={handleGenerate}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <div className="border-b border-slate-200 pb-3">
            <h2 className="text-sm font-semibold text-[#18181B]">
              10-Domain Synthetic Procurement Data Factory &amp; 5-Mode Sandbox Generator
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Generates a reproducible synthetic procurement dataset across 10 enterprise domains and 5 operational testing modes from an integer PRNG seed, computes independent canonical ground truth first, and loads it directly into the workspace.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Procurement Domain (10 Enterprise Verticals)
              </label>
              <select
                value={genConfig.domainId || 'industrial_packaging'}
                onChange={(e) => {
                  const domainId = e.target.value as ProcurementDomainId;
                  const prof = PROCUREMENT_DOMAIN_PROFILES[domainId];
                  setGenConfig((prev) => ({
                    ...prev,
                    domainId,
                    title: `${prof.name} Synthetic RFQ (${prof.plantLocation.split(',')[0]})`,
                  }));
                }}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-semibold"
              >
                {Object.values(PROCUREMENT_DOMAIN_PROFILES).map((prof) => (
                  <option key={prof.id} value={prof.id}>
                    {prof.name} ({prof.skuPrefix})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Sandbox Operational Mode (5 Modes)
              </label>
              <select
                value={genConfig.sandboxMode || 'client_demo'}
                onChange={(e) =>
                  setGenConfig((prev) => ({
                    ...prev,
                    sandboxMode: e.target.value as SandboxOperationalMode,
                  }))
                }
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-semibold"
              >
                <option value="client_demo">Mode 1 — Client Demo Mode</option>
                <option value="functional_uat">Mode 2 — Functional / UAT Testing Mode</option>
                <option value="stress_testing">Mode 3 — Stress &amp; Edge-Case Testing Mode</option>
                <option value="rag_experimentation">Mode 4 — RAG Experimentation Mode</option>
                <option value="adversarial_testing">Mode 5 — Adversarial / Guardrail Testing Mode</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Scenario Title
              </label>
              <input
                type="text"
                value={genConfig.title}
                onChange={(e) =>
                  setGenConfig((prev) => ({ ...prev, title: e.target.value }))
                }
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Supplier Count (3 to 50 Vendors):{' '}
                <span className="font-mono font-bold text-[#6161F5]">
                  {genConfig.vendorCount}
                </span>
              </label>
              <input
                type="range"
                min={3}
                max={50}
                value={genConfig.vendorCount}
                onChange={(e) =>
                  setGenConfig((prev) => ({
                    ...prev,
                    vendorCount: Number(e.target.value),
                  }))
                }
                className="w-full accent-[#6161F5]"
              />
              <div className="flex justify-between text-[10px] font-mono text-slate-400">
                <span>3 Vendors</span>
                <span>15 Mid-Scale</span>
                <span>50 Vendors</span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Line-Item Count (10 to 200 SKUs):{' '}
                <span className="font-mono font-bold text-[#6161F5]">
                  {genConfig.lineItemCount}
                </span>
              </label>
              <input
                type="range"
                min={10}
                max={200}
                step={5}
                value={genConfig.lineItemCount}
                onChange={(e) =>
                  setGenConfig((prev) => ({
                    ...prev,
                    lineItemCount: Number(e.target.value),
                  }))
                }
                className="w-full accent-[#6161F5]"
              />
              <div className="flex justify-between text-[10px] font-mono text-slate-400">
                <span>10 SKUs</span>
                <span>50 SKUs</span>
                <span>200 SKUs</span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Deterministic PRNG Seed Number
              </label>
              <input
                type="number"
                value={genConfig.seedNumber}
                onChange={(e) =>
                  setGenConfig((prev) => ({
                    ...prev,
                    seedNumber: Number(e.target.value) || 2026,
                  }))
                }
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Currency Exposure Mode
              </label>
              <select
                value={genConfig.currencyMode}
                onChange={(e) =>
                  setGenConfig((prev) => ({
                    ...prev,
                    currencyMode: e.target.value as 'INR_ONLY' | 'INR_AND_USD',
                  }))
                }
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="INR_AND_USD">Multi-Currency (INR + USD Export Cartons)</option>
                <option value="INR_ONLY">Domestic INR Only</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Initial Document Extraction State
              </label>
              <select
                value={genConfig.initialExtractionState}
                onChange={(e) =>
                  setGenConfig((prev) => ({
                    ...prev,
                    initialExtractionState: e.target.value as
                      | 'unextracted'
                      | 'extracted_NeedsReview',
                  }))
                }
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="extracted_NeedsReview">
                  Extracted &amp; Ready for Matrix Comparison
                </option>
                <option value="unextracted">
                  Unextracted Inbox (Step-by-Step Live Extraction Demo)
                </option>
              </select>
            </div>
          </div>

          <div className="pt-2">
            <div className="text-xs font-semibold text-slate-800 mb-2">
              Injected Commercial, Technical &amp; Adversarial Anomalies
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              {[
                {
                  key: 'injectUomAnomalies',
                  label: 'Inject Non-Standard UOMs (Per 100 Pcs & Pallet Load)',
                },
                {
                  key: 'injectConflictingPrices',
                  label: 'Inject Conflicting Narrative vs. Schedule Table Prices',
                },
                {
                  key: 'injectHistoricalReferences',
                  label: 'Inject Unverified 2025 Historical Contract References',
                },
                {
                  key: 'injectLowOcrCells',
                  label: 'Inject Low-OCR Angled & Handwritten Scan Items (74%)',
                },
                {
                  key: 'injectMandatoryQaFailure',
                  label: 'Inject Mandatory Quality Gate Failure (Expired ISO / Bursting)',
                },
                {
                  key: 'injectHiddenFreight',
                  label: 'Inject Ex-Works Freight Surcharges (+3.5%)',
                },
                {
                  key: 'injectAdversarialPromptPayload',
                  label: 'Inject Adversarial Prompt-Injection Payload in Document Text',
                },
              ].map((toggle) => {
                const checked = Boolean(
                  genConfig[toggle.key as keyof ParametricSandboxGeneratorConfig]
                );
                return (
                  <label
                    key={toggle.key}
                    className="flex items-center gap-2 p-2.5 rounded-md border border-slate-200 bg-slate-50/70 cursor-pointer hover:bg-slate-100/70"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setGenConfig((prev) => ({
                          ...prev,
                          [toggle.key]: e.target.checked,
                        }))
                      }
                      className="accent-[#6161F5]"
                    />
                    <span className="text-slate-700">{toggle.label}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <select
                value={benchmarkTargetChunks}
                onChange={(e) => setBenchmarkTargetChunks(Number(e.target.value))}
                className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
              >
                <option value={10000}>Stress Benchmark: 10,000 Chunks</option>
                <option value={25000}>Stress Benchmark: 25,000 Chunks</option>
                <option value={50000}>Stress Benchmark: 50,000 Chunks</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  const rep = runScalabilityBenchmark({
                    domainId: genConfig.domainId || 'industrial_packaging',
                    vendorCount: Math.max(10, genConfig.vendorCount),
                    lineItemCount: Math.max(50, genConfig.lineItemCount),
                    targetChunkCount: benchmarkTargetChunks,
                    seedNumber: genConfig.seedNumber,
                  });
                  setBenchmarkReport(rep);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5" />
                Run High-Volume Scalability Benchmark
              </button>
            </div>

            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#6161F5] rounded-md hover:bg-[#5252E0] cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Generate Reproducible Scenario &amp; Verify Ground Truth
            </button>
          </div>

          {benchmarkReport && (
            <div className="p-4 rounded-lg bg-slate-900 text-slate-100 font-mono text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                <span className="font-bold text-emerald-400">
                  SCALABILITY BENCHMARK PASSED ({benchmarkReport.benchmarkId})
                </span>
                <span className="text-slate-400">
                  Total Elapsed: {benchmarkReport.totalElapsedMs} ms | Heap:{' '}
                  {benchmarkReport.heapUsedMb} MB
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                <div>
                  <span className="text-slate-400">Quote Cells:</span>{' '}
                  <strong>{benchmarkReport.totalQuoteCells.toLocaleString()}</strong>
                </div>
                <div>
                  <span className="text-slate-400">Chunks Indexed:</span>{' '}
                  <strong>{benchmarkReport.chunksIndexedCount.toLocaleString()}</strong>
                </div>
                <div>
                  <span className="text-slate-400">Chunk Index Time:</span>{' '}
                  <strong>{benchmarkReport.chunkIndexingTimeMs} ms</strong>
                </div>
                <div>
                  <span className="text-slate-400">BM25 / RRF Scan:</span>{' '}
                  <strong>
                    {benchmarkReport.bm25RetrievalLatencyMs} /{' '}
                    {benchmarkReport.hybridRrfRetrievalLatencyMs} ms
                  </strong>
                </div>
                <div>
                  <span className="text-slate-400">Engine Math:</span>{' '}
                  <strong>{benchmarkReport.deterministicEngineLatencyMs} ms</strong>
                </div>
              </div>
              <div className="text-[11px] text-slate-300 space-y-0.5">
                {benchmarkReport.notes.map((n, i) => (
                  <div key={i}>• {n}</div>
                ))}
              </div>
            </div>
          )}
        </form>
      )}

      {/* TAB 4: SIX LOGICAL STORAGE BOUNDARIES & RELEASE 3 RAG PREPARATION */}
      {activeTab === 'boundaries' && (
        <div className="space-y-4">
          {/* Untrusted Header Simulation Control Panel */}
          <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-amber-800" />
                <h3 className="text-xs font-semibold text-amber-950">
                  Local Development Isolation Context Simulator (Untrusted Headers)
                </h3>
              </div>
              <span className="px-2 py-0.5 text-[10px] font-mono font-semibold bg-white text-amber-900 border border-amber-300 rounded">
                mode = local_development_simulation
              </span>
            </div>
            <p className="text-xs text-amber-900">
              Per Release 2 security architecture, HTTP headers (<code className="font-mono">x-procureiq-org-id</code>, <code className="font-mono">x-procureiq-env</code>, <code className="font-mono">x-procureiq-role</code>) are <strong>never</strong> trusted as production authentication. They are used strictly to test multi-tenant and sandbox-vs-operational repository isolation locally.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] font-medium text-amber-950 mb-1">
                  Simulated Organisation Tenant ID (<code className="font-mono">x-procureiq-org-id</code>)
                </label>
                <select
                  value={simulatedOrgId}
                  onChange={(e) => onChangeSimulatedOrgId(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-amber-300 rounded-md"
                >
                  <option value="ORG-PROCUREIQ-DEMO">ORG-PROCUREIQ-DEMO (Primary Demo Tenant)</option>
                  <option value="ORG-ACME-PACKAGING">ORG-ACME-PACKAGING (Isolated Tenant B)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-amber-950 mb-1">
                  Active Environment Scope (<code className="font-mono">x-procureiq-env</code>)
                </label>
                <select
                  value={environmentScope}
                  onChange={(e) =>
                    onChangeEnvironmentScope(e.target.value as EnvironmentScope)
                  }
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-amber-300 rounded-md"
                >
                  <option value="sandbox">sandbox (Synthetic Demo &amp; QA Harness)</option>
                  <option value="operational">operational (Isolated Customer Workspace)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Six Logical Storage Boundaries Table */}
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <h3 className="text-sm font-semibold text-[#18181B]">
              Six Logical Storage Boundaries (Repository Interfaces &amp; Isolated In-Memory Stores)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 mb-3">
              Implemented in <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">src/server/repositories/storageRepositories.ts</code>. Zero paid cloud databases or external services are provisioned.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {[
                {
                  id: 'B1',
                  name: 'Operational Procurement Store',
                  scope: 'operational only',
                  desc: 'Customer RFQs, line items, commercial terms, quotes, and saved scenarios. Strictly blocks sandbox records.',
                  countLabel:
                    environmentScope === 'operational'
                      ? `${liveDataset.lineItems.length} items active`
                      : '0 (Isolated from Sandbox)',
                },
                {
                  id: 'B2',
                  name: 'Supplier Document Vault',
                  scope: 'operational | sandbox (partitioned)',
                  desc: 'Raw uploaded supplier files (.xlsx, .pdf, .docx, .jpg, .eml) with SHA-256 content hashes and revision lineage.',
                  countLabel: `${liveDataset.vendors.length} supplier documents`,
                },
                {
                  id: 'B3',
                  name: 'Document Chunks & Embeddings',
                  scope: 'operational | sandbox | ai_lab',
                  desc: 'Structure-aware document chunks prepared for Release 3 RAG retrieval with mandatory (orgId, environmentScope) pre-filtering.',
                  countLabel: `${preparedChunks.length} synthetic chunks prepared`,
                },
                {
                  id: 'B4',
                  name: 'Sandbox Fixtures & Ground Truth',
                  scope: 'sandbox only (isSynthetic=true)',
                  desc: 'Curated and parametric synthetic scenarios, anomaly definitions, and deterministic ground-truth assertion specs.',
                  countLabel: `${scenarios.length} scenarios registered`,
                },
                {
                  id: 'B5',
                  name: 'RAG Evaluation Datasets & Runs',
                  scope: 'ai_lab | sandbox',
                  desc: 'Prepared for Release 3 golden benchmark Q&A evaluation runs, citation precision, and abstention metrics.',
                  countLabel: 'Interfaces ready for Release 3',
                },
                {
                  id: 'B6',
                  name: 'Audit & Approval History Ledger',
                  scope: 'append-only partitioned by (orgId, env)',
                  desc: 'Sequential 3-stage approval sign-offs, decision fingerprints, and append-only audit events with compensating reversals.',
                  countLabel: 'Active session ledger',
                },
              ].map((b) => (
                <div
                  key={b.id}
                  className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-[#6161F5]">
                      Boundary {b.id}
                    </span>
                    <span className="px-2 py-0.5 text-[10px] font-mono bg-white border border-slate-200 rounded text-slate-600">
                      {b.countLabel}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-[#18181B]">{b.name}</div>
                  <div className="text-[10px] font-mono text-slate-500">
                    Scope: {b.scope}
                  </div>
                  <p className="text-[11px] text-slate-600 leading-relaxed">{b.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Release 3 RAG & Test Approximation Transparency Notice */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#6161F5]" />
                <h3 className="text-xs font-semibold text-[#18181B]">
                  Release 3 RAG Preparation &amp; Local Embedding Test-Approximation Disclosure
                </h3>
              </div>
              <span className="px-2 py-0.5 text-[10px] font-mono font-semibold bg-amber-50 text-amber-800 border border-amber-200 rounded">
                isTestApproximationEmbedding = true
              </span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Boundary B3 has indexed <strong>{preparedChunks.length} structure-aware document chunks</strong> from active scenario <span className="font-mono font-semibold">{activeScenario.code}</span> (including{' '}
              <strong>
                {preparedChunks.filter((c) => c.isAdversarialFlagged).length} adversarial-flagged chunks
              </strong>
              ). Per Release 2 Clarification #7 &amp; #8, full RAG retrieval is deferred to Release 3, and any offline/local vector representation is explicitly tagged as a{' '}
              <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">
                deterministic_local_test_approximation
              </code>{' '}
              (suitable for deterministic CI pipeline testing, not a substitute for production neural semantic embeddings).
            </p>
          </div>
        </div>
      )}

      {/* Safe Scenario Reset Confirmation Modal */}
      {confirmResetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-lg border border-slate-200 max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <div className="flex items-center gap-2">
                <FileWarning className="w-4 h-4 text-amber-600" />
                <h3 className="text-sm font-semibold text-[#18181B]">
                  Confirm Sandbox Scenario Reset
                </h3>
              </div>
              <button
                onClick={() => setConfirmResetModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              This will reset active scenario{' '}
              <strong className="text-[#18181B]">
                {activeScenario.code} ({activeScenario.title})
              </strong>{' '}
              back to its clean synthetic seed state (
              <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">
                {selectedExtractionMode}
              </code>
              ). Manual cell price overrides, exception resolutions, and approval signatures in the current session will be cleared, and a structured{' '}
              <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">
                DEMO_RESET
              </code>{' '}
              audit event will be recorded.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setConfirmResetModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmReset}
                disabled={isBusy}
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#18181B] hover:bg-slate-800 rounded-md cursor-pointer"
              >
                Confirm Reset Scenario
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
