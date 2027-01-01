/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  LayoutDashboard,
  FileSpreadsheet,
  Inbox,
  FileSearch,
  Table2,
  Bot,
  Sliders,
  Award,
  Download,
  Settings,
  Search,
  Bell,
  HelpCircle,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  CheckCircle2,
  AlertTriangle,
  X,
  Menu,
  Play,
  History,
  FlaskConical,
  Cpu,
  Moon,
  Sun,
  Plug,
  ShieldCheck,
  ClipboardList,
} from 'lucide-react';
import {
  WorkspaceId,
  LineItem,
  Vendor,
  VendorQuoteCell,
  ExtractionException,
  ConversionRule,
  QuestionnaireQuestion,
  VendorQuestionnaireResponse,
  ScenarioConfig,
  CommercialTerms,
  GovernanceSettings,
  SavedScenarioSnapshot,
  ProcurementRole,
  ApprovalSignoffStage,
  ApprovalStageId,
  AuditLogEntry,
  AuditActionCategory,
} from './types/procurement';
import {
  EnvironmentScope,
  ParametricSandboxGeneratorConfig,
  SandboxAdversarialPayload,
  SandboxScenarioDefinition,
} from './types/sandbox';
import {
  PROJECT_METADATA,
  INITIAL_LINE_ITEMS,
  INITIAL_VENDORS,
  INITIAL_QUOTE_CELLS,
  INITIAL_EXCEPTIONS,
  INITIAL_CONVERSION_RULES,
  QUESTIONNAIRE_QUESTIONS,
  INITIAL_QUESTIONNAIRE_RESPONSES,
} from './data/seedData';
import { CURATED_SANDBOX_SCENARIOS } from './data/sandboxScenarios';
import {
  calculateVendorQualification,
  evaluateScenario,
  DEFAULT_GOVERNANCE_SETTINGS,
  INITIAL_APPROVAL_STAGES,
  buildInitialQuoteCellsForNewLineItem,
  buildInitialRecordsForInvitedVendor,
  applyManualCellOverride,
  restoreCellToOriginalFormula,
  validateScenarioForAwardLock,
  computeAwardDecisionFingerprint,
  executeSequentialApprovalSignoff,
  reconcileApprovalsWithFingerprint,
  createAuditLogEntry,
} from './services/procurementEngine';
import { generateParametricSandboxScenario } from './services/sandboxEngine';
import { SourceEvidenceDrawer } from './components/GovernanceUI';
import { OverviewView } from './components/OverviewView';
import { RfxWorkspaceView } from './components/RfxWorkspaceView';
import { VendorResponsesView } from './components/VendorResponsesView';
import { DocumentIntelligenceView } from './components/DocumentIntelligenceView';
import { BidComparisonView } from './components/BidComparisonView';
import { AiAnalystView } from './components/AiAnalystView';
import { ScenarioSimulatorView } from './components/ScenarioSimulatorView';
import { AwardRecommendationView } from './components/AwardRecommendationView';
import { ReportsExportsView } from './components/ReportsExportsView';
import { ProcurementSandboxView } from './components/ProcurementSandboxView';
import { AiIntelligenceLabView } from './components/AiIntelligenceLabView';
import { SettingsView } from './components/SettingsView';
import { IntegrationControlCenter } from './components/IntegrationControlCenter';
import { RequisitionsView } from './components/RequisitionsView';

const NAV_ITEMS: {
  id: WorkspaceId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'requisitions', label: 'Requisitions', icon: ClipboardList },
  { id: 'rfx-workspace', label: 'RFx Workspace', icon: FileSpreadsheet },
  { id: 'vendor-responses', label: 'Vendor Responses', icon: Inbox },
  { id: 'document-intelligence', label: 'Document Intelligence', icon: FileSearch },
  { id: 'bid-comparison', label: 'Bid Comparison', icon: Table2 },
  { id: 'ai-analyst', label: 'AI Procurement Analyst', icon: Bot },
  { id: 'scenario-simulator', label: 'Scenario Simulator', icon: Sliders },
  { id: 'award-recommendations', label: 'Award Recommendations', icon: Award },
  { id: 'reports-exports', label: 'Reports & Exports', icon: Download },
  { id: 'procurement-sandbox', label: 'Procurement Sandbox', icon: FlaskConical },
  { id: 'ai-intelligence-lab', label: 'AI Intelligence Lab', icon: Cpu },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'integrations', label: 'Integrations', icon: Plug },
];

const ROLE_ACTOR_IDENTITY: Record<ProcurementRole, string> = {
  category_buyer: 'Vikramaditya Rao (Category Buyer)',
  procurement_head: 'Ananya Deshmukh (VP Procurement)',
  finance_controller: 'Rajesh Kulkarni (Finance Controller)',
  auditor: 'Priya Nair (Internal Governance Auditor)',
};

export default function App() {
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Core Application State
  const [lineItems, setLineItems] = useState<LineItem[]>(INITIAL_LINE_ITEMS);
  const [vendors, setVendors] = useState<Vendor[]>(INITIAL_VENDORS);
  const [quoteCells, setQuoteCells] = useState<VendorQuoteCell[]>(INITIAL_QUOTE_CELLS);
  const [exceptions, setExceptions] = useState<ExtractionException[]>(INITIAL_EXCEPTIONS);
  const [conversionRules, setConversionRules] =
    useState<ConversionRule[]>(INITIAL_CONVERSION_RULES);
  const [questions, setQuestions] =
    useState<QuestionnaireQuestion[]>(QUESTIONNAIRE_QUESTIONS);
  const [responses, setResponses] = useState<VendorQuestionnaireResponse[]>(
    INITIAL_QUESTIONNAIRE_RESPONSES
  );

  // Release 1 Centralised State: Commercial Terms, Governance Settings, Saved Scenario Snapshots
  const [commercialTerms, setCommercialTerms] = useState<CommercialTerms>({
    rfqTitle: PROJECT_METADATA.name,
    deliveryDays: PROJECT_METADATA.deliveryRequirementDays,
    paymentDays: PROJECT_METADATA.paymentTermsDays,
    incoterms: 'DDP Pashamylaram Plant (Unloading Included)',
    quoteValidityDays: 90,
    warrantyAndDefectLiability:
      '100% free replacement within 7 days for any batch exceeding 0.5% defect rate or failing Cobb60/Bursting test at Hyderabad incoming QA.',
    scopeSummary:
      'Annual rate contract for 30 corrugated packaging SKUs (5-ply heavy duty export cartons, 3-ply shipping boxes, die-cut partitions, protective rolls & E-flute mailers) delivered DDP to Pashamylaram Plant.',
  });
  const [governanceSettings, setGovernanceSettings] = useState<GovernanceSettings>(
    DEFAULT_GOVERNANCE_SETTINGS
  );
  const [savedScenarioSnapshots, setSavedScenarioSnapshots] = useState<
    SavedScenarioSnapshot[]
  >([]);

  // Scenario & Award Governance State
  const [scenarioConfig, setScenarioConfig] = useState<ScenarioConfig>({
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
  });
  const [approvalStages, setApprovalStages] = useState<ApprovalSignoffStage[]>(
    INITIAL_APPROVAL_STAGES
  );
  const [activeRole, setActiveRole] = useState<ProcurementRole>('category_buyer');
  const [awardApprovedByBuyer, setAwardApprovedByBuyer] = useState(false);

  // Central Temporary In-Memory Audit Event Log
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);
  const [showAuditModal, setShowAuditModal] = useState(false);

  // Release 2 — Integrated Procurement Sandbox & Isolation Context State
  const [sandboxScenarios, setSandboxScenarios] = useState<SandboxScenarioDefinition[]>(
    CURATED_SANDBOX_SCENARIOS
  );
  const [activeSandboxScenarioId, setActiveSandboxScenarioId] =
    useState<string>('SBX-HYD-001');
  const [environmentScope, setEnvironmentScope] =
    useState<EnvironmentScope>('sandbox');
  const [simulatedOrgId, setSimulatedOrgId] = useState<string>('ORG-PROCUREIQ-DEMO');
  const [adversarialPayloads, setAdversarialPayloads] = useState<
    SandboxAdversarialPayload[]
  >([]);

  // Navigation filter hints & Selected Vendor in Document Intelligence
  const [selectedDocVendorId, setSelectedDocVendorId] = useState<string>('V-APEX');
  const [bidComparisonFilterHint, setBidComparisonFilterHint] = useState<string | undefined>(
    undefined
  );

  // Evidence Drawer state
  const [evidenceTarget, setEvidenceTarget] = useState<{
    itemId: string;
    vendorId: string;
  } | null>(null);

  // Global Search, Notifications, Help, Project Selector & Toast state
  const [globalSearch, setGlobalSearch] = useState('');
  const [showNotifications, setShowNotifications] = useState(false);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [isExtractingAll, setIsExtractingAll] = useState(false);
  const [toast, setToast] = useState<{
    message: string;
    type: 'success' | 'info' | 'warning';
  } | null>(null);

  const showToast = (
    message: string,
    type: 'success' | 'info' | 'warning' = 'info'
  ) => {
    setToast({ message, type });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  };

  // Central audit event recording helper
  const recordAuditEvent = (params: {
    category: AuditActionCategory;
    actionTitle: string;
    targetEntity: string;
    previousValue: string;
    newValue: string;
    reasonOrComment?: string;
    isCompensatingEvent?: boolean;
    roleOverride?: ProcurementRole;
  }) => {
    const role = params.roleOverride ?? activeRole;
    const entry = createAuditLogEntry({
      actorIdentity: ROLE_ACTOR_IDENTITY[role],
      roleContext: role,
      category: params.category,
      actionTitle: params.actionTitle,
      targetEntity: params.targetEntity,
      previousValue: params.previousValue,
      newValue: params.newValue,
      reasonOrComment: params.reasonOrComment,
      isCompensatingEvent: params.isCompensatingEvent,
      storageType: 'temporary_in_memory',
    });
    setAuditLog((prev) => [entry, ...prev]);
    return entry;
  };

  // Compute live scenario result and deterministic award decision fingerprint
  const effectiveVendorsForAward = useMemo<Vendor[]>(
    () =>
      vendors.map((v) => ({
        ...v,
        processingStatus:
          v.processingStatus === 'unextracted' ? 'extracted_NeedsReview' : v.processingStatus,
      })),
    [vendors]
  );

  const activeScenarioResult = useMemo(
    () =>
      evaluateScenario(
        scenarioConfig,
        lineItems,
        effectiveVendorsForAward,
        quoteCells,
        questions,
        responses,
        exceptions,
        governanceSettings
      ),
    [
      scenarioConfig,
      lineItems,
      effectiveVendorsForAward,
      quoteCells,
      questions,
      responses,
      exceptions,
      governanceSettings,
    ]
  );

  const currentFingerprint = useMemo(
    () =>
      computeAwardDecisionFingerprint({
        lineItems,
        vendors: effectiveVendorsForAward,
        quoteCells,
        questions,
        responses,
        commercialTerms,
        governanceSettings,
        scenarioConfig,
        scenarioResult: activeScenarioResult,
      }),
    [
      lineItems,
      effectiveVendorsForAward,
      quoteCells,
      questions,
      responses,
      commercialTerms,
      governanceSettings,
      scenarioConfig,
      activeScenarioResult,
    ]
  );

  // Automatically reconcile approvals when the deterministic fingerprint changes after approval
  useEffect(() => {
    const reconciled = reconcileApprovalsWithFingerprint(
      approvalStages,
      currentFingerprint,
      'Underlying quotation prices, commercial terms, governance rules, or scenario parameters changed after approval.'
    );
    if (reconciled.invalidatedStageIds.length > 0) {
      setApprovalStages(reconciled.stages);
      setAwardApprovedByBuyer(false);
      recordAuditEvent({
        category: 'APPROVAL_INVALIDATION',
        actionTitle: 'Post-Approval Snapshot Fingerprint Changed (Stale Approval)',
        targetEntity: `ApprovalStages(${reconciled.invalidatedStageIds.join(', ')})`,
        previousValue: 'status=approved',
        newValue: `status=stale (currentFingerprint=${currentFingerprint})`,
        reasonOrComment:
          'Post-approval modification detected; existing approval signatures automatically marked stale.',
      });
      showToast(
        `Post-approval data change detected. Marked ${reconciled.invalidatedStageIds.join(', ')} as STALE — re-approval required.`,
        'warning'
      );
    }
  }, [currentFingerprint]);

  // Navigate helper with contextual filter hints
  const handleNavigate = (workspace: WorkspaceId, hint?: string) => {
    setActiveWorkspace(workspace);
    setMobileMenuOpen(false);
    if (workspace === 'document-intelligence' && hint && hint.startsWith('V-')) {
      setSelectedDocVendorId(hint);
    }
    if (workspace === 'bid-comparison') {
      setBidComparisonFilterHint(hint);
    }
  };

  // Add new line item & initialise quoteCells for all active vendors
  const handleAddLineItem = (newItem: LineItem) => {
    const initializedCells = buildInitialQuoteCellsForNewLineItem(newItem, vendors);
    setLineItems((prev) => [...prev, newItem]);
    setQuoteCells((prev) => [...prev, ...initializedCells]);
    recordAuditEvent({
      category: 'RFX_SPEC_CHANGE',
      actionTitle: 'Added RFQ Line Item & Initialised Vendor Quote Cells',
      targetEntity: `LineItem:${newItem.id}`,
      previousValue: `LineItemsCount=${lineItems.length}`,
      newValue: `Added ${newItem.id} (${newItem.code}) + initialised ${initializedCells.length} vendor quote cells`,
      reasonOrComment: `Created new RFQ line item "${newItem.description}" with quote records for all ${vendors.length} vendors.`,
    });
  };

  // Update existing line item
  const handleUpdateLineItem = (updated: LineItem) => {
    const prevItem = lineItems.find((i) => i.id === updated.id);
    setLineItems((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item))
    );
    recordAuditEvent({
      category: 'RFX_SPEC_CHANGE',
      actionTitle: 'Updated RFQ Line Item Specification',
      targetEntity: `LineItem:${updated.id}`,
      previousValue: prevItem
        ? `qty=${prevItem.quantity}, base=₹${prevItem.baselineUnitPriceInr}`
        : 'N/A',
      newValue: `qty=${updated.quantity}, base=₹${updated.baselineUnitPriceInr}`,
      reasonOrComment: `Updated RFQ line item specification/quantity for ${updated.id}.`,
    });
  };

  // Invite new vendor & initialise quotation cells + questionnaire responses
  const handleInviteVendor = (newVendorInput: {
    name: string;
    location: string;
    contactPerson: string;
    contactEmail: string;
    documentFormat: Vendor['documentFormat'];
    deliveryLeadTimeDays: number;
    paymentTermsQuoted: string;
  }) => {
    const nextIdx = vendors.length + 1;
    const shortName = newVendorInput.name.split(' ').slice(0, 2).join(' ');
    const newVendor: Vendor = {
      id: `V-CUSTOM-${nextIdx}`,
      code: `VEND-0${nextIdx}`,
      name: newVendorInput.name,
      shortName,
      location: newVendorInput.location,
      contactPerson: newVendorInput.contactPerson,
      contactEmail: newVendorInput.contactEmail,
      submissionTimestamp: 'Invited (Quotation Seeded)',
      documentFormat: newVendorInput.documentFormat,
      documentFileName: `${shortName.replace(/[^a-zA-Z0-9]/g, '_')}_Quotation_2026.${
        newVendorInput.documentFormat.includes('.xlsx')
          ? 'xlsx'
          : newVendorInput.documentFormat.includes('.pdf')
          ? 'pdf'
          : newVendorInput.documentFormat.includes('.docx')
          ? 'docx'
          : newVendorInput.documentFormat.includes('.jpg')
          ? 'jpg'
          : 'eml'
      }`,
      documentSize: '210 KB',
      documentScenarioSummary: `Onboarded supplier submission for all ${lineItems.length} RFQ items with full mandatory quality compliance.`,
      itemsQuotedCount: lineItems.length,
      totalItemsCount: lineItems.length,
      questionnaireStatus: 'Completed',
      processingStatus: 'unextracted',
      extractionConfidencePct: 95.0,
      validationStatus: 'Pending Extraction',
      deliveryLeadTimeDays: newVendorInput.deliveryLeadTimeDays,
      paymentTermsQuoted: newVendorInput.paymentTermsQuoted,
      freightPolicy: 'Included (DDP Hyderabad)',
      freightExtraPct: 0,
      footnoteDiscountPct: 0,
      gstPolicy: '18% GST Extra (Standard)',
    };

    const { quoteCells: newVendorCells, questionnaireResponses: newVendorResponses } =
      buildInitialRecordsForInvitedVendor(
        newVendor,
        lineItems,
        questions,
        true
      );
    setVendors((prev) => [...prev, newVendor]);
    setQuoteCells((prev) => [...prev, ...newVendorCells]);
    setResponses((prev) => [...prev, ...newVendorResponses]);
    setScenarioConfig((prev) => ({
      ...prev,
      includedVendorIds: [...prev.includedVendorIds, newVendor.id],
    }));
    recordAuditEvent({
      category: 'VENDOR_INVITATION',
      actionTitle: 'Invited Supplier & Initialised Quotation/Questionnaire Records',
      targetEntity: `Vendor:${newVendor.id}`,
      previousValue: `VendorsCount=${vendors.length}`,
      newValue: `Invited ${newVendor.name} (${newVendor.code}) with ${newVendorCells.length} quote cells & ${newVendorResponses.length} questionnaire records`,
      reasonOrComment: `Onboarded supplier ${newVendor.name} into RFQ event PRJ-HYD-2026-004.`,
    });
    showToast(
      `Invited ${newVendor.name} (${newVendor.code}). Initialised ${newVendorCells.length} quotation cells and ${newVendorResponses.length} questionnaire records.`,
      'success'
    );
  };

  // Update central commercial terms
  const handleUpdateCommercialTerms = (updated: CommercialTerms) => {
    const prevSnapshot = JSON.stringify(commercialTerms);
    setCommercialTerms(updated);
    recordAuditEvent({
      category: 'RFX_SPEC_CHANGE',
      actionTitle: 'Updated Central RFQ Commercial Terms',
      targetEntity: 'RFQ:CommercialTerms',
      previousValue: prevSnapshot,
      newValue: JSON.stringify(updated),
      reasonOrComment: 'Updated RFQ baseline commercial & delivery terms.',
    });
  };

  // Update central governance settings
  const handleUpdateGovernanceSettings = (updated: GovernanceSettings) => {
    const prevSnapshot = JSON.stringify(governanceSettings);
    setGovernanceSettings(updated);
    recordAuditEvent({
      category: 'GOVERNANCE_SETTINGS',
      actionTitle: 'Updated Platform Governance Guardrails',
      targetEntity: 'Platform:GovernanceSettings',
      previousValue: prevSnapshot,
      newValue: JSON.stringify(updated),
      reasonOrComment: `Updated governance guardrails (OCR Threshold: ${updated.ocrThresholdPct}%, GST: ${updated.gstBaselinePct}%, Block Historical: ${updated.blockHistoricalRates}).`,
    });
  };

  // Update scenario configuration with audit logging
  const handleUpdateScenarioConfig = (updated: ScenarioConfig) => {
    const prevSummary = `${scenarioConfig.strategy} | QA=${scenarioConfig.enforceMandatoryQualityGate} | FX=${scenarioConfig.usdToInrRate} | Vendors=${scenarioConfig.includedVendorIds.length}`;
    const nextSummary = `${updated.strategy} | QA=${updated.enforceMandatoryQualityGate} | FX=${updated.usdToInrRate} | Vendors=${updated.includedVendorIds.length}`;
    setScenarioConfig(updated);
    if (prevSummary !== nextSummary) {
      recordAuditEvent({
        category: 'SCENARIO_SNAPSHOT',
        actionTitle: 'Modified Scenario Simulation Parameters',
        targetEntity: `ScenarioConfig:${updated.id}`,
        previousValue: prevSummary,
        newValue: nextSummary,
        reasonOrComment: `Modified active scenario parameters (${updated.name}).`,
      });
    }
  };

  // Save scenario snapshot into persistent central state
  const handleSaveScenarioSnapshot = (snapshotName: string) => {
    const snapshot: SavedScenarioSnapshot = {
      id: `SNAP-${Date.now().toString(36).toUpperCase()}`,
      name: snapshotName,
      savedAt: new Date().toISOString(),
      savedByRole: activeRole,
      config: {
        ...scenarioConfig,
        includedVendorIds: [...scenarioConfig.includedVendorIds],
      },
      result: activeScenarioResult,
    };
    setSavedScenarioSnapshots((prev) => [snapshot, ...prev]);
    recordAuditEvent({
      category: 'SCENARIO_SNAPSHOT',
      actionTitle: 'Saved Persistent Scenario Snapshot',
      targetEntity: `ScenarioSnapshot:${snapshot.id}`,
      previousValue: `SnapshotsCount=${savedScenarioSnapshots.length}`,
      newValue: `${snapshot.name} (Total Spend: ₹${Math.round(snapshot.result.totalProcurementCostInr)})`,
      reasonOrComment: `Saved scenario snapshot "${snapshotName}" for cross-module comparison.`,
    });
    showToast(
      `Saved scenario snapshot "${snapshotName}". Available across modules and in Strategy B comparison.`,
      'success'
    );
  };

  // Load saved scenario snapshot
  const handleLoadScenarioSnapshot = (snapshot: SavedScenarioSnapshot) => {
    setScenarioConfig({
      ...snapshot.config,
      includedVendorIds: [...snapshot.config.includedVendorIds],
    });
    recordAuditEvent({
      category: 'SCENARIO_SNAPSHOT',
      actionTitle: 'Loaded Saved Scenario Snapshot',
      targetEntity: `ScenarioSnapshot:${snapshot.id}`,
      previousValue: scenarioConfig.name,
      newValue: snapshot.config.name,
      reasonOrComment: `Loaded saved scenario snapshot "${snapshot.name}".`,
    });
    showToast(`Loaded saved scenario snapshot "${snapshot.name}".`, 'info');
  };

  // Extract single vendor document
  const handleExtractVendor = (vendorId: string) => {
    setVendors((prev) =>
      prev.map((v) =>
        v.id === vendorId ? { ...v, processingStatus: 'processing' } : v
      )
    );

    setTimeout(() => {
      setVendors((prev) =>
        prev.map((v) => {
          if (v.id !== vendorId) return v;
          const nextValidation: Vendor['validationStatus'] =
            v.id === 'V-SOUTHERN'
              ? 'Disqualified on Quality'
              : v.id === 'V-ECOWRAP' || v.id === 'V-PRIMEPACK' || v.id === 'V-GLOBAL'
              ? 'Exceptions Found'
              : 'Verified';
          return {
            ...v,
            processingStatus: 'extracted_NeedsReview',
            validationStatus: nextValidation,
          };
        })
      );
      const targetVendor = vendors.find((v) => v.id === vendorId);
      recordAuditEvent({
        category: 'EXTRACTION',
        actionTitle: 'Extracted Supplier Quotation Document',
        targetEntity: `Vendor:${vendorId}`,
        previousValue: 'processingStatus=unextracted',
        newValue: 'processingStatus=extracted_NeedsReview',
        reasonOrComment: `Extracted ${targetVendor?.itemsQuotedCount || 30} items from ${targetVendor?.documentFileName}.`,
      });
      showToast(
        `Extracted ${targetVendor?.itemsQuotedCount || 30} items from ${targetVendor?.documentFileName} (${targetVendor?.extractionConfidencePct}% confidence).`,
        'success'
      );
    }, 350);
  };

  // Extract all 5 vendor documents
  const handleExtractAllVendors = () => {
    setIsExtractingAll(true);
    setVendors((prev) =>
      prev.map((v) =>
        v.processingStatus === 'unextracted'
          ? { ...v, processingStatus: 'processing' }
          : v
      )
    );

    setTimeout(() => {
      setVendors((prev) =>
        prev.map((v) => ({
          ...v,
          processingStatus:
            v.processingStatus === 'verified' ? 'verified' : 'extracted_NeedsReview',
          validationStatus:
            v.id === 'V-SOUTHERN'
              ? 'Disqualified on Quality'
              : v.id === 'V-ECOWRAP' || v.id === 'V-PRIMEPACK' || v.id === 'V-GLOBAL'
              ? 'Exceptions Found'
              : 'Verified',
        }))
      );
      setIsExtractingAll(false);
      recordAuditEvent({
        category: 'EXTRACTION',
        actionTitle: 'Batch-Extracted All Supplier Submissions',
        targetEntity: 'VendorSubmissions:All',
        previousValue: 'unextracted',
        newValue: 'extracted_NeedsReview (5 submissions)',
        reasonOrComment:
          'Batch-extracted all pending vendor quotation documents (.xlsx, .pdf, .docx, .jpg, .eml).',
      });
      showToast(
        'Processed all 5 vendor submissions (.xlsx, .pdf, .docx, .jpg, .eml). 139 quoted cells extracted; 8 exceptions queued.',
        'success'
      );
    }, 450);
  };

  // Approve extracted vendor submission
  const handleApproveVendorExtraction = (vendorId: string) => {
    setVendors((prev) =>
      prev.map((v) =>
        v.id === vendorId
          ? {
              ...v,
              processingStatus: 'verified',
              validationStatus:
                v.id === 'V-SOUTHERN' ? 'Disqualified on Quality' : 'Verified',
            }
          : v
      )
    );
    const v = vendors.find((vend) => vend.id === vendorId);
    recordAuditEvent({
      category: 'EXTRACTION',
      actionTitle: 'Buyer Verified Extracted Supplier Submission',
      targetEntity: `Vendor:${vendorId}`,
      previousValue: v?.processingStatus || 'extracted_NeedsReview',
      newValue: 'verified',
      reasonOrComment: `Buyer verified extracted submission for ${v?.name}.`,
    });
    showToast(`Marked ${v?.name} extraction as Buyer Verified.`, 'success');
  };

  // Reject vendor submission
  const handleRejectVendor = (vendorId: string) => {
    setVendors((prev) =>
      prev.map((v) =>
        v.id === vendorId
          ? { ...v, processingStatus: 'rejected', validationStatus: 'Disqualified on Quality' }
          : v
      )
    );
    const v = vendors.find((vend) => vend.id === vendorId);
    recordAuditEvent({
      category: 'EXTRACTION',
      actionTitle: 'Rejected Supplier Submission',
      targetEntity: `Vendor:${vendorId}`,
      previousValue: v?.processingStatus || 'extracted_NeedsReview',
      newValue: 'rejected',
      reasonOrComment: `Rejected supplier submission from ${v?.name}.`,
    });
    showToast(`Rejected submission from ${v?.name}.`, 'warning');
  };

  // Request vendor clarification
  const handleRequestVendorClarification = (vendorId: string, note: string) => {
    setVendors((prev) =>
      prev.map((v) =>
        v.id === vendorId
          ? {
              ...v,
              clarificationRequested: true,
              clarificationNote: note,
              validationStatus: 'Clarification Requested',
            }
          : v
      )
    );
    const v = vendors.find((vend) => vend.id === vendorId);
    recordAuditEvent({
      category: 'EXCEPTION_RESOLUTION',
      actionTitle: 'Requested Supplier Clarification',
      targetEntity: `Vendor:${vendorId}`,
      previousValue: v?.validationStatus || 'Exceptions Found',
      newValue: 'Clarification Requested',
      reasonOrComment: note,
    });
    showToast(`Clarification request dispatched to ${v?.name}.`, 'info');
  };

  // Upload revision document
  const handleUploadRevision = (vendorId: string, fileName: string) => {
    const v = vendors.find((vend) => vend.id === vendorId);
    setVendors((prev) =>
      prev.map((vend) =>
        vend.id === vendorId
          ? {
              ...vend,
              documentFileName: fileName,
              submissionTimestamp: 'Just now (Revision)',
              processingStatus: 'extracted_NeedsReview',
            }
          : vend
      )
    );
    recordAuditEvent({
      category: 'EXTRACTION',
      actionTitle: 'Uploaded Revised Quotation Document',
      targetEntity: `Vendor:${vendorId}`,
      previousValue: v?.documentFileName || 'Original Document',
      newValue: fileName,
      reasonOrComment: `Uploaded revised quotation document ${fileName}.`,
    });
    showToast(`Uploaded ${fileName} and extracted updated fields.`, 'success');
  };

  // Verify individual quote cell & preserve original formula rate on manual override
  const handleVerifyCell = (
    itemId: string,
    vendorId: string,
    newPriceInr?: number
  ) => {
    const existingCell = quoteCells.find(
      (c) => c.itemId === itemId && c.vendorId === vendorId
    );
    setVendors((prev) =>
      prev.map((v) =>
        v.id === vendorId && v.processingStatus === 'unextracted'
          ? { ...v, processingStatus: 'extracted_NeedsReview' }
          : v
      )
    );

    setQuoteCells((prev) =>
      prev.map((cell) => {
        if (cell.itemId !== itemId || cell.vendorId !== vendorId) return cell;
        return applyManualCellOverride(cell, newPriceInr);
      })
    );

    setExceptions((prev) =>
      prev.map((exc) =>
        exc.itemId === itemId && exc.vendorId === vendorId
          ? { ...exc, status: 'Resolved (Buyer Verified)' }
          : exc
      )
    );

    recordAuditEvent({
      category: 'CELL_VERIFICATION',
      actionTitle: newPriceInr
        ? 'Applied Manual Rate Override (Original Formula Preserved)'
        : 'Buyer Verified Quote Cell Normalisation',
      targetEntity: `QuoteCell:${itemId}:${vendorId}`,
      previousValue: `price=${existingCell?.normalisedUnitPriceInr ?? existingCell?.provisionalUnitPriceInr ?? 'null'}, status=${existingCell?.validationStatus}`,
      newValue: `price=${newPriceInr ?? existingCell?.normalisedUnitPriceInr ?? existingCell?.provisionalUnitPriceInr}, status=buyer_verified (originalFormulaPreserved=true)`,
      reasonOrComment: newPriceInr
        ? `Manual commercial rate override applied to ${itemId} (${vendorId}); original formula preserved.`
        : `Buyer verified normalisation rate for ${itemId} (${vendorId}).`,
    });

    showToast(
      `Buyer verified ${itemId} for ${vendorId} (${
        newPriceInr ? '₹' + newPriceInr.toFixed(2) : 'Approved'
      }). Original formula preserved.`,
      'success'
    );
    setEvidenceTarget(null);
  };

  // Restore overridden cell to original normalisation formula (creates compensating audit event)
  const handleRestoreCellFormula = (itemId: string, vendorId: string) => {
    const existingCell = quoteCells.find(
      (c) => c.itemId === itemId && c.vendorId === vendorId
    );
    if (!existingCell) return;

    const restored = restoreCellToOriginalFormula(existingCell);
    setQuoteCells((prev) =>
      prev.map((cell) =>
        cell.itemId === itemId && cell.vendorId === vendorId ? restored : cell
      )
    );

    const priorOverrideEvent = auditLog.find(
      (e) =>
        e.targetEntity === `QuoteCell:${itemId}:${vendorId}` &&
        e.category === 'CELL_VERIFICATION'
    );

    recordAuditEvent({
      category: 'CELL_OVERRIDE_RESTORE',
      actionTitle: 'Compensating Reversal: Restored Original Formula Rate',
      targetEntity: `QuoteCell:${itemId}:${vendorId}`,
      previousValue: `overridePrice=${existingCell.normalisedUnitPriceInr}`,
      newValue: `restoredFormulaPrice=${restored.normalisedUnitPriceInr}, status=${restored.validationStatus}`,
      reasonOrComment: `Compensating reversal (${priorOverrideEvent?.id || 'prior override'}): Restored ${itemId} (${vendorId}) to original deterministic normalisation formula without deleting prior audit history.`,
      isCompensatingEvent: true,
    });

    showToast(
      `Restored ${itemId} (${vendorId}) to original formula rate (₹${
        restored.normalisedUnitPriceInr?.toFixed(2) ??
        restored.provisionalUnitPriceInr?.toFixed(2) ??
        '0.00'
      }). Compensating audit event recorded.`,
      'info'
    );
  };

  // Resolve exception from Exception Queue with full multi-item & rule synchronization
  const handleResolveException = (
    exceptionId: string,
    resolutionValueInr?: number
  ) => {
    const targetExc = exceptions.find((e) => e.id === exceptionId);
    if (!targetExc) return;

    setExceptions((prev) =>
      prev.map((e) =>
        e.id === exceptionId ? { ...e, status: 'Resolved (Buyer Verified)' } : e
      )
    );

    recordAuditEvent({
      category: 'EXCEPTION_RESOLUTION',
      actionTitle: 'Resolved Extraction Exception',
      targetEntity: `Exception:${exceptionId}`,
      previousValue: targetExc.status,
      newValue: 'Resolved (Buyer Verified)',
      reasonOrComment: `Resolved exception "${targetExc.title}" (${targetExc.itemId} / ${targetExc.vendorId}).`,
    });

    if (exceptionId === 'EXC-002') {
      const historicalItems = ['PKG-HYD-009', 'PKG-HYD-010', 'PKG-HYD-018'];
      setQuoteCells((prev) =>
        prev.map((cell) => {
          if (cell.vendorId === 'V-ECOWRAP' && historicalItems.includes(cell.itemId)) {
            return applyManualCellOverride(cell);
          }
          return cell;
        })
      );
      setConversionRules((prev) =>
        prev.map((r) =>
          r.id === 'CONV-008'
            ? {
                ...r,
                verificationStatus: 'Buyer Verified',
                blocksComparisonUntilVerified: false,
              }
            : r
        )
      );
      showToast(
        'Verified EcoWrap Q3 2025 PO rates for PKG-HYD-009, PKG-HYD-010, and PKG-HYD-018.',
        'success'
      );
      return;
    }

    if (exceptionId === 'EXC-001') {
      setConversionRules((prev) =>
        prev.map((r) =>
          r.id === 'CONV-007'
            ? {
                ...r,
                verificationStatus: 'Buyer Verified',
                blocksComparisonUntilVerified: false,
              }
            : r
        )
      );
    }

    if (exceptionId === 'EXC-005') {
      setConversionRules((prev) =>
        prev.map((r) =>
          r.id === 'CONV-004'
            ? {
                ...r,
                verificationStatus: 'Buyer Verified',
                blocksComparisonUntilVerified: false,
              }
            : r
        )
      );
    }

    if (exceptionId === 'EXC-004') {
      const lowOcrItems = ['PKG-HYD-004', 'PKG-HYD-015', 'PKG-HYD-023'];
      setQuoteCells((prev) =>
        prev.map((cell) => {
          if (cell.vendorId === 'V-SOUTHERN' && lowOcrItems.includes(cell.itemId)) {
            return applyManualCellOverride(cell);
          }
          return cell;
        })
      );
      showToast(
        'Buyer verified Southern Box Mfg. low-OCR handwritten items (PKG-HYD-004, 015, 023).',
        'success'
      );
      return;
    }

    if (resolutionValueInr !== undefined) {
      handleVerifyCell(targetExc.itemId, targetExc.vendorId, resolutionValueInr);
    } else {
      showToast(`Exception ${exceptionId} marked as resolved.`, 'success');
    }
  };

  // Verify conversion rule in Standardisation Engine & sync linked Exceptions
  const handleVerifyConversionRule = (ruleId: string) => {
    const rule = conversionRules.find((r) => r.id === ruleId);
    setConversionRules((prev) =>
      prev.map((r) =>
        r.id === ruleId
          ? {
              ...r,
              verificationStatus: 'Buyer Verified',
              blocksComparisonUntilVerified: false,
            }
          : r
      )
    );

    if (rule) {
      setQuoteCells((prev) =>
        prev.map((c) => {
          if (
            c.vendorId === rule.vendorId &&
            rule.affectedItemIds.includes(c.itemId) &&
            c.quoted
          ) {
            return applyManualCellOverride(c);
          }
          return c;
        })
      );

      const linkedExcId =
        ruleId === 'CONV-007'
          ? 'EXC-001'
          : ruleId === 'CONV-008'
          ? 'EXC-002'
          : ruleId === 'CONV-004'
          ? 'EXC-005'
          : null;
      if (linkedExcId) {
        setExceptions((prev) =>
          prev.map((e) =>
            e.id === linkedExcId ? { ...e, status: 'Resolved (Buyer Verified)' } : e
          )
        );
      }

      recordAuditEvent({
        category: 'RULE_VERIFICATION',
        actionTitle: 'Buyer Verified Commercial Standardisation Rule',
        targetEntity: `ConversionRule:${ruleId}`,
        previousValue: rule.verificationStatus,
        newValue: 'Buyer Verified',
        reasonOrComment: `Verified conversion rule ${ruleId} (${rule.conversionFormula}) affecting ${rule.affectedItemIds.length} items.`,
      });

      showToast(
        `Verified Standardisation Rule ${ruleId}. Affected items (${rule.affectedItemIds.length}) unblocked in Bid Matrix.`,
        'success'
      );
    }
  };

  // Sequential 3-Stage Award Approval Sign-off with Server-Side & Domain Role Enforcement
  const handleSignoffApprovalStage = async (
    stageId: ApprovalStageId,
    comment: string
  ) => {
    const validation = validateScenarioForAwardLock(
      scenarioConfig,
      activeScenarioResult
    );
    if (!validation.valid) {
      showToast(validation.errors[0] || 'Cannot approve zero-allocation award.', 'warning');
      return;
    }

    const actorIdentity = ROLE_ACTOR_IDENTITY[activeRole];

    // Also validate via server-side role enforcement endpoint (/api/approvals/signoff)
    try {
      const response = await fetch('/api/approvals/signoff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-procureiq-role': activeRole,
          'x-procureiq-actor': actorIdentity,
        },
        body: JSON.stringify({
          stageId,
          currentStages: approvalStages,
          decisionFingerprint: currentFingerprint,
          comment,
          awardedLineItemsCount: activeScenarioResult.awardedLineItemsCount,
          includedVendorsCount: scenarioConfig.includedVendorIds.length,
        }),
      });
      if (response.ok) {
        const payload = await response.json();
        if (payload.success && payload.updatedStages) {
          setApprovalStages(payload.updatedStages);
          recordAuditEvent({
            category: 'AWARD_APPROVAL',
            actionTitle: `Signed Off Approval Stage ${stageId}`,
            targetEntity: `ApprovalStage:${stageId}`,
            previousValue: 'pending/stale',
            newValue: `approved (fingerprint=${currentFingerprint})`,
            reasonOrComment: comment,
          });
          showToast(
            `Signed off ${stageId} as ${actorIdentity}. Bound to decision snapshot ${currentFingerprint}.`,
            'success'
          );
          return;
        }
      } else {
        const errPayload = await response.json().catch(() => null);
        if (errPayload?.error?.message) {
          showToast(errPayload.error.message, 'warning');
          return;
        }
      }
    } catch {
      // Fallback to deterministic local domain execution if offline
    }

    const localResult = executeSequentialApprovalSignoff({
      stages: approvalStages,
      targetStageId: stageId,
      actorName: actorIdentity,
      actorRole: activeRole,
      currentFingerprint,
      scenarioConfig,
      scenarioResult: activeScenarioResult,
      comment,
    });

    if (!localResult.success) {
      showToast(localResult.error || 'Approval blocked by governance rules.', 'warning');
      return;
    }

    setApprovalStages(localResult.updatedStages);
    recordAuditEvent({
      category: 'AWARD_APPROVAL',
      actionTitle: `Signed Off Approval Stage ${stageId}`,
      targetEntity: `ApprovalStage:${stageId}`,
      previousValue: 'pending/stale',
      newValue: `approved (fingerprint=${currentFingerprint})`,
      reasonOrComment: comment,
    });
    showToast(
      `Signed off ${stageId} as ${actorIdentity}. Bound to decision snapshot ${currentFingerprint}.`,
      'success'
    );
  };

  // Release 2 — Apply a SandboxScenarioDefinition to the central application state
  const applyScenarioDefinitionToWorkspace = (
    scenario: SandboxScenarioDefinition,
    initialExtractionState: 'unextracted' | 'extracted_NeedsReview',
    actionLabel: string
  ) => {
    const adaptedVendors = scenario.dataset.vendors.map((v) => ({
      ...v,
      processingStatus: initialExtractionState,
      validationStatus:
        initialExtractionState === 'unextracted'
          ? ('Pending Extraction' as const)
          : v.id === 'V-SOUTHERN'
          ? ('Disqualified on Quality' as const)
          : v.id === 'V-ECOWRAP' || v.id === 'V-PRIMEPACK' || v.id === 'V-GLOBAL'
          ? ('Exceptions Found' as const)
          : ('Verified' as const),
    }));

    setActiveSandboxScenarioId(scenario.id);
    setLineItems(structuredClone(scenario.dataset.lineItems));
    setVendors(adaptedVendors);
    setQuoteCells(structuredClone(scenario.dataset.quoteCells));
    setExceptions(structuredClone(scenario.dataset.exceptions));
    setConversionRules(structuredClone(scenario.dataset.conversionRules));
    setQuestions(structuredClone(scenario.dataset.questions));
    setResponses(structuredClone(scenario.dataset.responses));
    setCommercialTerms(structuredClone(scenario.dataset.commercialTerms));
    setGovernanceSettings(structuredClone(scenario.dataset.governanceSettings));
    setScenarioConfig(structuredClone(scenario.dataset.defaultScenarioConfig));
    setAdversarialPayloads(structuredClone(scenario.dataset.adversarialPayloads));
    setApprovalStages(INITIAL_APPROVAL_STAGES);
    setAwardApprovedByBuyer(false);

    recordAuditEvent({
      category: 'SANDBOX_SCENARIO',
      actionTitle: actionLabel,
      targetEntity: `SandboxScenario:${scenario.id}`,
      previousValue: activeSandboxScenarioId,
      newValue: `${scenario.id} (${scenario.dataset.lineItems.length}×${scenario.dataset.vendors.length}, mode=${initialExtractionState})`,
      reasonOrComment: `${actionLabel}: Loaded synthetic scenario "${scenario.title}" in Local Development Simulation mode (org=${simulatedOrgId}, env=${environmentScope}).`,
    });
  };

  // Release 2 — Activate Curated Sandbox Scenario via Backend API + Central State
  const handleActivateSandboxScenario = async (
    scenarioId: string,
    initialExtractionState: 'unextracted' | 'extracted_NeedsReview' = 'extracted_NeedsReview'
  ) => {
    try {
      const res = await fetch('/api/sandbox/activate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-procureiq-org-id': simulatedOrgId,
          'x-procureiq-env': 'sandbox',
          'x-procureiq-role': activeRole,
          'x-procureiq-actor': ROLE_ACTOR_IDENTITY[activeRole],
        },
        body: JSON.stringify({ scenarioId, initialExtractionState }),
      });
      if (res.ok) {
        const payload = await res.json();
        if (payload.session?.scenarioDefinition) {
          setEnvironmentScope('sandbox');
          applyScenarioDefinitionToWorkspace(
            payload.session.scenarioDefinition,
            initialExtractionState,
            `Activated Sandbox Scenario ${scenarioId}`
          );
          showToast(
            `Activated Sandbox Scenario ${scenarioId} (${payload.verificationReport?.passedChecks}/${payload.verificationReport?.totalChecks} ground-truth assertions verified).`,
            'success'
          );
          return;
        }
      }
    } catch {
      // Fallback to deterministic local scenario definition if offline
    }

    const found =
      sandboxScenarios.find((s) => s.id === scenarioId) ??
      CURATED_SANDBOX_SCENARIOS[0]!;
    setEnvironmentScope('sandbox');
    applyScenarioDefinitionToWorkspace(
      found,
      initialExtractionState,
      `Activated Sandbox Scenario ${found.id}`
    );
    showToast(`Activated Sandbox Scenario ${found.id}: ${found.title}.`, 'success');
  };

  // Release 2 — Generate Custom Parametric Sandbox Scenario via Backend API + Central State
  const handleGenerateCustomSandboxScenario = async (
    config: ParametricSandboxGeneratorConfig
  ) => {
    try {
      const res = await fetch('/api/sandbox/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-procureiq-org-id': simulatedOrgId,
          'x-procureiq-env': 'sandbox',
          'x-procureiq-role': activeRole,
          'x-procureiq-actor': ROLE_ACTOR_IDENTITY[activeRole],
        },
        body: JSON.stringify(config),
      });
      if (res.ok) {
        const payload = await res.json();
        const generatedScenario: SandboxScenarioDefinition | undefined =
          payload.session?.scenarioDefinition;
        if (generatedScenario) {
          setSandboxScenarios((prev) => [
            generatedScenario,
            ...prev.filter((s) => s.id !== generatedScenario.id),
          ]);
          setEnvironmentScope('sandbox');
          applyScenarioDefinitionToWorkspace(
            generatedScenario,
            config.initialExtractionState,
            `Generated Parametric Scenario ${generatedScenario.id}`
          );
          showToast(
            `Generated & activated parametric scenario ${generatedScenario.id} (${config.lineItemCount} SKUs × ${config.vendorCount} Suppliers, Seed #${config.seedNumber}).`,
            'success'
          );
          return;
        }
      }
    } catch {
      // Fallback to local deterministic generator
    }

    const generated = generateParametricSandboxScenario(config);
    setSandboxScenarios((prev) => [
      generated,
      ...prev.filter((s) => s.id !== generated.id),
    ]);
    setEnvironmentScope('sandbox');
    applyScenarioDefinitionToWorkspace(
      generated,
      config.initialExtractionState,
      `Generated Parametric Scenario ${generated.id}`
    );
    showToast(
      `Generated & activated parametric scenario ${generated.id} (Seed #${config.seedNumber}).`,
      'success'
    );
  };

  // Release 2 — Reset Active Sandbox Scenario (Defect D-05 fix: explicit DEMO_RESET audit event)
  const handleResetActiveSandboxScenario = async (
    initialExtractionState: 'unextracted' | 'extracted_NeedsReview' = 'unextracted'
  ) => {
    await handleActivateSandboxScenario(
      activeSandboxScenarioId,
      initialExtractionState
    );
    recordAuditEvent({
      category: 'DEMO_RESET',
      actionTitle: 'Reset Active Sandbox Scenario to Documented Baseline',
      targetEntity: `SandboxScenario:${activeSandboxScenarioId}`,
      previousValue: 'modified_workspace_state',
      newValue: `baseline_${initialExtractionState}`,
      reasonOrComment: `Reset sandbox scenario ${activeSandboxScenarioId} to documented baseline (${initialExtractionState}).`,
    });
  };

  // Export matrix to CSV helper (Defect D-04 fix: dynamic vendor columns)
  const handleExportMatrixCsv = () => {
    const headers = [
      'Item ID',
      'SKU Code',
      'Description',
      'Category',
      'Quantity',
      'UOM',
      'Baseline INR',
      ...vendors.map(
        (v) => `${v.name.replace(/,/g, '')} INR`
      ),
    ];
    const rows = lineItems.map((item) => {
      const getVal = (vId: string) => {
        const c = quoteCells.find(
          (cell) => cell.itemId === item.id && cell.vendorId === vId
        );
        if (!c || !c.quoted) return 'No Quote';
        return (c.normalisedUnitPriceInr ?? c.provisionalUnitPriceInr ?? '').toString();
      };
      return [
        item.id,
        item.code,
        `"${item.description.replace(/"/g, '""')}"`,
        `"${item.category}"`,
        item.quantity,
        item.standardUom,
        item.baselineUnitPriceInr,
        ...vendors.map((v) => getVal(v.id)),
      ].join(',');
    });
    const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ProcureIQ_${activeSandboxScenarioId}_Bid_Comparison_${lineItems.length}x${vendors.length}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(
      `Exported ${lineItems.length}×${vendors.length} Bid Comparison Matrix to Excel-compatible CSV.`,
      'success'
    );
  };

  // Global search matching
  const searchResults =
    globalSearch.trim().length > 1
      ? {
          items: lineItems
            .filter(
              (i) =>
                i.id.toLowerCase().includes(globalSearch.toLowerCase()) ||
                i.description.toLowerCase().includes(globalSearch.toLowerCase()) ||
                i.code.toLowerCase().includes(globalSearch.toLowerCase())
            )
            .slice(0, 4),
          vendors: vendors.filter((v) =>
            v.name.toLowerCase().includes(globalSearch.toLowerCase())
          ),
          exceptions: exceptions
            .filter(
              (e) =>
                e.title.toLowerCase().includes(globalSearch.toLowerCase()) ||
                e.id.toLowerCase().includes(globalSearch.toLowerCase())
            )
            .slice(0, 3),
        }
      : null;

  // Compute badges for sidebar
  const unextractedCount = vendors.filter(
    (v) => v.processingStatus === 'unextracted'
  ).length;
  const openExceptionsCount = exceptions.filter(
    (e) => e.status !== 'Resolved (Buyer Verified)'
  ).length;

  const activeNavLabel =
    NAV_ITEMS.find((n) => n.id === activeWorkspace)?.label || 'Overview';

  // Evidence Drawer target lookup
  const drawerItem = evidenceTarget
    ? lineItems.find((i) => i.id === evidenceTarget.itemId) || null
    : null;
  const drawerVendor = evidenceTarget
    ? vendors.find((v) => v.id === evidenceTarget.vendorId) || null
    : null;
  const drawerCell = evidenceTarget
    ? quoteCells.find(
        (c) =>
          c.itemId === evidenceTarget.itemId &&
          c.vendorId === evidenceTarget.vendorId
      ) || null
    : null;
  const drawerRule = drawerCell?.conversionRuleId
    ? conversionRules.find((r) => r.id === drawerCell.conversionRuleId)
    : undefined;
  const drawerVendorQual = drawerVendor
    ? calculateVendorQualification(drawerVendor.id, questions, responses)
        .passedAllMandatory
    : true;

  return (
    <div
      className={`h-screen overflow-hidden flex bg-[#FAFAFC] text-[#18181B] ${
        darkMode ? 'dark' : ''
      }`}
    >
      {/* Slim Collapsible Enterprise Sidebar (232px expanded, 64px collapsed) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 bg-[#18181B] text-slate-300 flex flex-col justify-between border-r border-slate-800/80 transition-all duration-200 lg:translate-x-0 lg:static lg:shrink-0 ${
          sidebarCollapsed ? 'w-16' : 'w-[232px]'
        } ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div>
          {/* Brand Header & Collapse Control */}
          <div className="h-14 px-3.5 flex items-center justify-between border-b border-slate-800/80">
            <div className="flex items-center gap-2.5 overflow-hidden">
              <div className="w-7 h-7 rounded-md bg-[#6161F5] flex items-center justify-center text-white font-semibold text-xs shrink-0">
                PQ
              </div>
              {!sidebarCollapsed && (
                <div className="truncate">
                  <div className="text-[9px] font-semibold uppercase tracking-wider text-indigo-400 leading-none">
                    MyMark
                  </div>
                  <div className="text-sm font-semibold tracking-tight text-white leading-tight">
                    ProcureIQ
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">
                    Autonomous Sourcing
                  </div>
                </div>
              )}
            </div>

            <button
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              className="hidden lg:inline-flex p-1 text-slate-400 hover:text-white rounded cursor-pointer"
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>

            <button
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 10 Navigation Items */}
          <nav className="p-2 space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeWorkspace === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => handleNavigate(item.id)}
                  title={sidebarCollapsed ? item.label : undefined}
                  className={`w-full flex items-center justify-between px-2.5 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#6161F5] text-white'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </div>
                  {!sidebarCollapsed &&
                    item.id === 'vendor-responses' &&
                    unextractedCount > 0 && (
                      <span
                        className={`px-1.5 py-0.2 text-[10px] font-mono rounded ${
                          isActive
                            ? 'bg-black/25 text-white'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {unextractedCount}
                      </span>
                    )}
                  {!sidebarCollapsed &&
                    item.id === 'document-intelligence' &&
                    openExceptionsCount > 0 && (
                      <span
                        className={`px-1.5 py-0.2 text-[10px] font-mono rounded ${
                          isActive
                            ? 'bg-black/25 text-white'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {openExceptionsCount}
                      </span>
                    )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Compact Sidebar Footer */}
        {!sidebarCollapsed ? (
          <div className="p-3 m-2.5 rounded-md bg-white/[0.04] border border-slate-800/90 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between text-slate-400">
              <span>Event Status</span>
              <span className="font-mono text-emerald-400">
                INR · {lineItems.length} SKUs
              </span>
            </div>
            <div className="font-medium text-white truncate">
              {commercialTerms.rfqTitle}
            </div>
            <div className="text-slate-400 flex items-center justify-between pt-1 border-t border-slate-800/80">
              <span>Extracted Quotes</span>
              <span className="font-mono text-white">
                {vendors.length - unextractedCount} / {vendors.length}
              </span>
            </div>
          </div>
        ) : (
          <div className="p-2 flex justify-center border-t border-slate-800/80">
            <span
              className="text-[10px] font-mono text-emerald-400"
              title={`${vendors.length - unextractedCount}/${vendors.length} Extracted`}
            >
              {vendors.length - unextractedCount}/{vendors.length}
            </span>
          </div>
        )}
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Slim Enterprise Top Navigation Bar (Section 3) */}
        <header className="h-14 bg-white border-b border-slate-200/90 px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          {/* Left: Mobile toggle + Breadcrumb Navigation + Project Selector */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded-md"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* Breadcrumb Navigation */}
            <nav
              aria-label="Breadcrumb"
              className="hidden sm:flex items-center gap-1.5 text-xs text-slate-500 truncate"
            >
              <button
                onClick={() => handleNavigate('overview')}
                className="hover:text-[#18181B] transition-colors cursor-pointer font-medium"
              >
                MySource by MyMark
              </button>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <select
                aria-label="Active procurement project selector"
                defaultValue="PRJ-HYD-2026-004"
                onChange={(e) => {
                  if (e.target.value !== 'PRJ-HYD-2026-004') {
                    showToast(
                      'Switched view back to active project: Hyderabad Packaging Procurement – 2026.',
                      'info'
                    );
                    e.target.value = 'PRJ-HYD-2026-004';
                  }
                }}
                className="py-1 px-2 text-xs font-medium text-[#18181B] bg-[#FAFAFC] border border-slate-200/90 rounded-md focus:outline-none focus:border-[#6161F5] cursor-pointer"
              >
                <option value="PRJ-HYD-2026-004">
                  Hyderabad Packaging – 2026
                </option>
                <option value="PRJ-PUN-2026-001">
                  Pune Fasteners Q4 (Archived)
                </option>
              </select>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="font-semibold text-[#18181B] truncate">
                {activeNavLabel}
              </span>
            </nav>
          </div>

          {/* Center: Global Search */}
          <div className="relative flex-1 max-w-sm hidden md:block">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="Search SKU (PKG-HYD-012), vendor, or exception..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAFAFC] border border-slate-200/90 rounded-md focus:bg-white focus:outline-none focus:border-[#6161F5]"
            />
            {searchResults && (
              <div className="absolute left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-lg shadow-xl p-3 z-50 space-y-2 text-xs">
                <div className="flex items-center justify-between text-[11px] text-slate-400 border-b border-slate-100 pb-1">
                  <span>Quick Jump Search Results</span>
                  <button
                    onClick={() => setGlobalSearch('')}
                    className="text-slate-500 hover:text-slate-800"
                  >
                    Clear
                  </button>
                </div>
                {searchResults.items.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => {
                      setGlobalSearch('');
                      handleNavigate('bid-comparison');
                      setEvidenceTarget({ itemId: item.id, vendorId: 'V-APEX' });
                    }}
                    className="w-full text-left p-1.5 hover:bg-slate-50 rounded flex items-center justify-between cursor-pointer"
                  >
                    <span className="font-medium text-[#18181B] truncate">
                      <strong className="font-mono text-[#6161F5]">{item.id}</strong> —{' '}
                      {item.description}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 shrink-0 ml-2">
                      {item.quantity} {item.standardUom}
                    </span>
                  </button>
                ))}
                {searchResults.vendors.map((v) => (
                  <button
                    key={v.id}
                    onClick={() => {
                      setGlobalSearch('');
                      handleNavigate('document-intelligence', v.id);
                    }}
                    className="w-full text-left p-1.5 hover:bg-slate-50 rounded flex items-center justify-between cursor-pointer"
                  >
                    <span className="font-medium text-[#18181B]">
                      Supplier: {v.name} ({v.documentFormat})
                    </span>
                    <span className="text-[11px] text-[#6161F5]">Inspect &rarr;</span>
                  </button>
                ))}
                {searchResults.exceptions.map((exc) => (
                  <button
                    key={exc.id}
                    onClick={() => {
                      setGlobalSearch('');
                      handleNavigate('document-intelligence', exc.vendorId);
                    }}
                    className="w-full text-left p-1.5 hover:bg-rose-50 rounded flex items-center justify-between cursor-pointer"
                  >
                    <span className="font-medium text-rose-800 truncate">
                      {exc.id}: {exc.title}
                    </span>
                    <span className="text-[11px] font-mono text-rose-600">{exc.severity}</span>
                  </button>
                ))}
                {searchResults.items.length === 0 &&
                  searchResults.vendors.length === 0 &&
                  searchResults.exceptions.length === 0 && (
                    <div className="text-slate-400 py-2 text-center">
                      No matching items, vendors, or exceptions found.
                    </div>
                  )}
              </div>
            )}
          </div>

          {/* Right: Sandbox Indicator, Quick Extract Action, Audit Trail Button, Notifications, Help, User Profile */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => handleNavigate('procurement-sandbox')}
              className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono font-medium text-[#6161F5] bg-[#6161F5]/[0.08] hover:bg-[#6161F5]/[0.14] border border-[#6161F5]/20 rounded-md transition-colors cursor-pointer"
              title="Open Integrated Procurement Sandbox & Ground-Truth Assertion Runner"
            >
              <FlaskConical className="w-3.5 h-3.5 text-[#6161F5]" />
              <span>{environmentScope.toUpperCase()}: {activeSandboxScenarioId}</span>
            </button>

            {unextractedCount > 0 && (
              <button
                onClick={handleExtractAllVendors}
                className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#6161F5] bg-[#6161F5]/[0.08] hover:bg-[#6161F5]/[0.14] border border-[#6161F5]/20 rounded-md transition-colors cursor-pointer"
                title="Fast-forward demo by extracting all 5 vendor submissions"
              >
                <Play className="w-3 h-3 fill-[#6161F5]" />
                <span>Extract All ({unextractedCount})</span>
              </button>
            )}

            {/* Temporary In-Memory Audit Log Button */}
            <button
              onClick={() => setShowAuditModal(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-[#FAFAFC] hover:bg-slate-100 border border-slate-200/90 rounded-md transition-colors cursor-pointer"
              title="Inspect Temporary In-Memory Audit Event Log"
            >
              <History className="w-3.5 h-3.5 text-[#6161F5]" />
              <span className="hidden lg:inline">Audit Log</span>
              <span className="font-mono text-[10px] px-1.5 py-0.2 bg-slate-200/80 text-slate-800 rounded">
                {auditLog.length}
              </span>
            </button>

            {/* Notification Bell */}
            <div className="relative">
              <button
                onClick={() => {
                  setShowNotifications(!showNotifications);
                  setShowProfileMenu(false);
                }}
                className="p-1.5 text-slate-500 hover:text-[#18181B] hover:bg-slate-100 rounded-md relative cursor-pointer"
                aria-label="Notifications"
              >
                <Bell className="w-4 h-4" />
                {openExceptionsCount > 0 && (
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-600 absolute top-1.5 right-1.5" />
                )}
              </button>

              {showNotifications && (
                <div className="absolute right-0 mt-2 w-80 bg-white border border-slate-200 rounded-lg shadow-xl p-3.5 z-50 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <span className="font-semibold text-[#18181B]">
                      Governance Alerts ({openExceptionsCount})
                    </span>
                    <button
                      onClick={() => setShowNotifications(false)}
                      className="text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="space-y-1.5 max-h-64 overflow-y-auto">
                    {exceptions.slice(0, 4).map((e) => (
                      <div
                        key={e.id}
                        onClick={() => {
                          setShowNotifications(false);
                          handleNavigate('document-intelligence', e.vendorId);
                        }}
                        className="p-2 rounded-md bg-[#FAFAFC] hover:bg-[#6161F5]/[0.06] border border-slate-200/80 cursor-pointer"
                      >
                        <div className="font-medium text-[#18181B]">
                          {e.id} · {e.severity}
                        </div>
                        <div className="text-[11px] text-slate-500 line-clamp-2">
                          {e.title}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Light / Dark Mode Theme Toggle */}
            <button
              onClick={() => setDarkMode((prev) => !prev)}
              className="p-1.5 text-slate-500 hover:text-[#18181B] hover:bg-slate-100 rounded-md cursor-pointer"
              aria-label={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              title={darkMode ? 'Switch to Crisp Light Mode' : 'Switch to Enterprise Dark Mode'}
            >
              {darkMode ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>

            {/* Help Button */}
            <button
              onClick={() => setShowHelpModal(true)}
              className="p-1.5 text-slate-500 hover:text-[#18181B] hover:bg-slate-100 rounded-md cursor-pointer"
              aria-label="Help & Demo Guide"
              title="Walkthrough Guide"
            >
              <HelpCircle className="w-4 h-4" />
            </button>

            {/* User Profile */}
            <div className="relative">
              <button
                onClick={() => {
                  setShowProfileMenu(!showProfileMenu);
                  setShowNotifications(false);
                }}
                className="flex items-center gap-2 pl-1.5 pr-2 py-1 rounded-md hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <div className="w-6 h-6 rounded-full bg-[#18181B] text-white text-[11px] font-semibold flex items-center justify-center">
                  VR
                </div>
                <div className="hidden sm:block text-left">
                  <div className="text-xs font-medium text-[#18181B] leading-none">
                    Vikramaditya Rao
                  </div>
                </div>
                <ChevronDown className="w-3 h-3 text-slate-400" />
              </button>

              {showProfileMenu && (
                <div className="absolute right-0 mt-2 w-60 bg-white border border-slate-200 rounded-lg shadow-xl p-3 z-50 space-y-1.5 text-xs">
                  <div className="pb-2 border-b border-slate-100">
                    <div className="font-semibold text-[#18181B]">
                      {ROLE_ACTOR_IDENTITY[activeRole]}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Simulated Role: {activeRole}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setShowProfileMenu(false);
                      setShowAuditModal(true);
                    }}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-100 rounded text-slate-700 cursor-pointer"
                  >
                    Inspect Audit Event Log ({auditLog.length})
                  </button>
                  <button
                    onClick={() => {
                      setShowProfileMenu(false);
                      handleNavigate('settings');
                    }}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-100 rounded text-slate-700 cursor-pointer"
                  >
                    Governance & Threshold Settings
                  </button>
                  <button
                    onClick={() => {
                      setShowProfileMenu(false);
                      handleNavigate('reports-exports');
                    }}
                    className="w-full text-left px-2.5 py-1.5 hover:bg-slate-100 rounded text-slate-700 cursor-pointer"
                  >
                    Download Audit Package (.CSV / .JSON)
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Workspace Container (Overview scroll root-cause fix: flex-1 overflow-y-auto overscroll-contain) */}
        <main className="flex-1 overflow-y-auto overscroll-contain p-5 lg:p-6 max-w-[1600px] w-full mx-auto">
          {activeWorkspace === 'overview' && (
            <OverviewView
              lineItems={lineItems}
              vendors={vendors}
              quoteCells={quoteCells}
              exceptions={exceptions}
              questions={questions}
              responses={responses}
              scenarioConfig={scenarioConfig}
              governanceSettings={governanceSettings}
              onNavigate={handleNavigate}
              onExtractAllVendors={handleExtractAllVendors}
              isExtractingAll={isExtractingAll}
            />
          )}

          {activeWorkspace === 'requisitions' && (
            <RequisitionsView
              environmentScope={environmentScope}
              onNotify={showToast}
            />
          )}

          {activeWorkspace === 'rfx-workspace' && (
            <RfxWorkspaceView
              lineItems={lineItems}
              questions={questions}
              vendors={vendors}
              commercialTerms={commercialTerms}
              onUpdateCommercialTerms={handleUpdateCommercialTerms}
              onUpdateLineItem={handleUpdateLineItem}
              onAddLineItem={handleAddLineItem}
              onInviteVendor={handleInviteVendor}
              onApproveAllItems={() => {
                setLineItems((prev) =>
                  prev.map((item) => ({ ...item, approvalStatus: 'buyer_approved' }))
                );
                recordAuditEvent({
                  category: 'RFX_SPEC_CHANGE',
                  actionTitle: 'Approved All RFQ Line Items',
                  targetEntity: 'LineItems:All',
                  previousValue: 'mixed approvalStatus',
                  newValue: `buyer_approved (${lineItems.length} items)`,
                  reasonOrComment: 'Approved all RFQ line items for release.',
                });
              }}
              onToggleMandatoryQuestion={(questionId) => {
                const targetQ = questions.find((q) => q.id === questionId);
                setQuestions((prev) =>
                  prev.map((q) =>
                    q.id === questionId
                      ? { ...q, mandatoryCriterion: !q.mandatoryCriterion }
                      : q
                  )
                );
                recordAuditEvent({
                  category: 'RFX_SPEC_CHANGE',
                  actionTitle: 'Toggled Mandatory Qualification Gate',
                  targetEntity: `QuestionnaireQuestion:${questionId}`,
                  previousValue: `mandatory=${targetQ?.mandatoryCriterion}`,
                  newValue: `mandatory=${!targetQ?.mandatoryCriterion}`,
                  reasonOrComment: `Toggled mandatory qualification gate on criterion ${questionId}.`,
                });
              }}
              onNotify={showToast}
            />
          )}

          {activeWorkspace === 'vendor-responses' && (
            <VendorResponsesView
              vendors={vendors}
              questions={questions}
              responses={responses}
              onExtractVendor={handleExtractVendor}
              onExtractAllVendors={handleExtractAllVendors}
              onApproveVendorExtraction={handleApproveVendorExtraction}
              onRejectVendor={handleRejectVendor}
              onRequestVendorClarification={handleRequestVendorClarification}
              onUploadRevision={handleUploadRevision}
              onNavigate={handleNavigate}
            />
          )}

          {activeWorkspace === 'document-intelligence' && (
            <DocumentIntelligenceView
              vendors={vendors}
              lineItems={lineItems}
              quoteCells={quoteCells}
              exceptions={exceptions}
              conversionRules={conversionRules}
              selectedVendorId={selectedDocVendorId}
              onSelectVendor={setSelectedDocVendorId}
              onExtractVendor={handleExtractVendor}
              onExtractAllVendors={handleExtractAllVendors}
              onResolveException={handleResolveException}
              onVerifyConversionRule={handleVerifyConversionRule}
              onOpenCellEvidence={(itemId, vendorId) =>
                setEvidenceTarget({ itemId, vendorId })
              }
            />
          )}

          {activeWorkspace === 'bid-comparison' && (
            <BidComparisonView
              lineItems={lineItems}
              vendors={vendors}
              quoteCells={quoteCells}
              questions={questions}
              responses={responses}
              conversionRules={conversionRules}
              governanceSettings={governanceSettings}
              scenarioConfig={scenarioConfig}
              initialFilterHint={bidComparisonFilterHint}
              onOpenCellEvidence={(itemId, vendorId) =>
                setEvidenceTarget({ itemId, vendorId })
              }
              onExtractAllVendors={handleExtractAllVendors}
              onToggleMandatoryQuestion={(questionId) => {
                const targetQ = questions.find((q) => q.id === questionId);
                setQuestions((prev) =>
                  prev.map((q) =>
                    q.id === questionId
                      ? { ...q, mandatoryCriterion: !q.mandatoryCriterion }
                      : q
                  )
                );
                recordAuditEvent({
                  category: 'RFX_SPEC_CHANGE',
                  actionTitle: 'Toggled Mandatory Qualification Gate',
                  targetEntity: `QuestionnaireQuestion:${questionId}`,
                  previousValue: `mandatory=${targetQ?.mandatoryCriterion}`,
                  newValue: `mandatory=${!targetQ?.mandatoryCriterion}`,
                  reasonOrComment: `Toggled mandatory qualification gate on criterion ${questionId}.`,
                });
              }}
              onExportMatrixCsv={handleExportMatrixCsv}
            />
          )}

          {activeWorkspace === 'ai-analyst' && (
            <AiAnalystView
              lineItems={lineItems}
              vendors={vendors}
              quoteCells={quoteCells}
              questions={questions}
              responses={responses}
              exceptions={exceptions}
            />
          )}

          {activeWorkspace === 'scenario-simulator' && (
            <ScenarioSimulatorView
              lineItems={lineItems}
              vendors={vendors}
              quoteCells={quoteCells}
              questions={questions}
              responses={responses}
              exceptions={exceptions}
              scenarioConfig={scenarioConfig}
              governanceSettings={governanceSettings}
              savedSnapshots={savedScenarioSnapshots}
              onChangeScenarioConfig={handleUpdateScenarioConfig}
              onSaveSnapshot={handleSaveScenarioSnapshot}
              onLoadSnapshot={handleLoadScenarioSnapshot}
              onPromoteToAward={() => {
                const validation = validateScenarioForAwardLock(
                  scenarioConfig,
                  activeScenarioResult
                );
                if (!validation.valid) {
                  showToast(
                    validation.errors[0] || 'Cannot promote zero-allocation scenario.',
                    'warning'
                  );
                  return;
                }
                setActiveWorkspace('award-recommendations');
                recordAuditEvent({
                  category: 'SCENARIO_SNAPSHOT',
                  actionTitle: 'Promoted Scenario to Award Recommendation',
                  targetEntity: `ScenarioConfig:${scenarioConfig.id}`,
                  previousValue: 'simulator_active',
                  newValue: `promoted_to_award (fingerprint=${currentFingerprint})`,
                  reasonOrComment: `Promoted scenario "${scenarioConfig.name}" to Award Recommendations.`,
                });
                showToast(
                  `Promoted "${scenarioConfig.name}" to VP Award Recommendation package.`,
                  'success'
                );
              }}
              onExtractAllVendors={handleExtractAllVendors}
            />
          )}

          {activeWorkspace === 'award-recommendations' && (
            <AwardRecommendationView
              lineItems={lineItems}
              vendors={vendors}
              quoteCells={quoteCells}
              questions={questions}
              responses={responses}
              exceptions={exceptions}
              scenarioConfig={scenarioConfig}
              governanceSettings={governanceSettings}
              approvalStages={approvalStages}
              activeRole={activeRole}
              currentFingerprint={currentFingerprint}
              awardApprovedByBuyer={awardApprovedByBuyer}
              onSignoffApprovalStage={handleSignoffApprovalStage}
              onChangeActiveRole={(role) => {
                const oldRole = activeRole;
                setActiveRole(role);
                recordAuditEvent({
                  category: 'GOVERNANCE_SETTINGS',
                  actionTitle: 'Switched Development/Testing Role Context',
                  targetEntity: 'DevRoleSimulator',
                  previousValue: oldRole,
                  newValue: role,
                  reasonOrComment: `Switched development/testing role context from ${oldRole} to ${role}.`,
                  roleOverride: role,
                });
              }}
              onApproveAwardByBuyer={() => {
                setAwardApprovedByBuyer(true);
              }}
              onOpenCellEvidence={(itemId, vendorId) =>
                setEvidenceTarget({ itemId, vendorId })
              }
              onExportRecommendationCsv={handleExportMatrixCsv}
              onNotify={showToast}
            />
          )}

          {activeWorkspace === 'reports-exports' && (
            <ReportsExportsView
              lineItems={lineItems}
              vendors={vendors}
              quoteCells={quoteCells}
              questions={questions}
              responses={responses}
              exceptions={exceptions}
              scenarioConfig={scenarioConfig}
              onNotify={showToast}
            />
          )}

          {activeWorkspace === 'procurement-sandbox' && (
            <ProcurementSandboxView
              scenarios={sandboxScenarios}
              activeScenarioId={activeSandboxScenarioId}
              environmentScope={environmentScope}
              simulatedOrgId={simulatedOrgId}
              liveDataset={{
                lineItems,
                vendors,
                quoteCells,
                exceptions,
                conversionRules,
                questions,
                responses,
                commercialTerms,
                governanceSettings,
                defaultScenarioConfig: scenarioConfig,
                adversarialPayloads,
              }}
              onActivateScenario={handleActivateSandboxScenario}
              onGenerateCustomScenario={handleGenerateCustomSandboxScenario}
              onResetActiveScenario={handleResetActiveSandboxScenario}
              onChangeEnvironmentScope={(scope) => {
                setEnvironmentScope(scope);
                showToast(
                  `Switched local development isolation scope to "${scope}".`,
                  'info'
                );
              }}
              onChangeSimulatedOrgId={(orgId) => {
                setSimulatedOrgId(orgId);
                showToast(
                  `Switched simulated organisation header to "${orgId}".`,
                  'info'
                );
              }}
              onNavigate={handleNavigate}
            />
          )}

          {activeWorkspace === 'ai-intelligence-lab' && (
            <AiIntelligenceLabView
              activeOrgId={simulatedOrgId}
              activeEnvironmentScope={environmentScope}
              vendors={vendors}
              lineItems={lineItems}
              quoteCells={quoteCells}
              questions={questions}
              responses={responses}
              exceptions={exceptions}
              commercialTerms={commercialTerms}
              governanceSettings={governanceSettings}
              scenarioConfig={scenarioConfig}
              adversarialPayloads={adversarialPayloads}
              onRecordAuditEvent={(params) =>
                recordAuditEvent({
                  category: 'RAG_EVALUATION',
                  ...params,
                })
              }
            />
          )}

          {activeWorkspace === 'integrations' && (
            <div className="space-y-6">
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#6161F5]"><Plug className="w-3.5 h-3.5" /> MyMark ecosystem</div>
                  <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#18181B]">Integration control centre</h1>
                  <p className="mt-1 text-sm text-slate-500">Connect procurement, finance, ERP, CRM and collaboration systems through governed adapters.</p>
                </div>
                <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"><ShieldCheck className="w-4 h-4" /> Live writes disabled · Sandbox enabled</div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="bg-white border border-slate-200 rounded-lg p-4"><div className="text-xs text-slate-500">Connector catalogue</div><div className="mt-1 text-2xl font-semibold text-[#18181B]">15</div><div className="text-[11px] text-slate-400 mt-1">Priority A–C adapters</div></div>
                <div className="bg-white border border-slate-200 rounded-lg p-4"><div className="text-xs text-slate-500">Verified live connections</div><div className="mt-1 text-2xl font-semibold text-[#18181B]">0</div><div className="text-[11px] text-slate-400 mt-1">No vendor credentials provisioned</div></div>
                <div className="bg-white border border-slate-200 rounded-lg p-4"><div className="text-xs text-slate-500">Demo actions this session</div><div className="mt-1 text-2xl font-semibold text-[#18181B]">{auditLog.filter((entry) => entry.category === 'INTEGRATION_EVENT').length}</div><div className="text-[11px] text-slate-400 mt-1">Synthetic activity only</div></div>
              </div>
              <IntegrationControlCenter onNotify={showToast} onRecordDemoAction={() => recordAuditEvent({category: 'INTEGRATION_EVENT' as AuditActionCategory,actionTitle: 'Simulated connector activity',targetEntity: 'MySource Integration Sandbox',previousValue: 'idle',newValue: 'simulated_event',reasonOrComment: 'Demo-only connector interaction. No external system contacted.'})} />
            </div>
          )}

          {activeWorkspace === 'settings' && (
            <SettingsView
              scenarioConfig={scenarioConfig}
              governanceSettings={governanceSettings}
              activeRole={activeRole}
              auditLogCount={auditLog.length}
              onChangeScenarioConfig={handleUpdateScenarioConfig}
              onUpdateGovernanceSettings={handleUpdateGovernanceSettings}
              onChangeActiveRole={(role) => {
                const oldRole = activeRole;
                setActiveRole(role);
                recordAuditEvent({
                  category: 'GOVERNANCE_SETTINGS',
                  actionTitle: 'Switched Development/Testing Role Context',
                  targetEntity: 'DevRoleSimulator',
                  previousValue: oldRole,
                  newValue: role,
                  reasonOrComment: `Switched development/testing role context from ${oldRole} to ${role}.`,
                  roleOverride: role,
                });
              }}
              onOpenAuditLogModal={() => setShowAuditModal(true)}
              onResetToUnextractedDemoState={() => {
                setVendors(INITIAL_VENDORS);
                setQuoteCells(INITIAL_QUOTE_CELLS);
                setExceptions(INITIAL_EXCEPTIONS);
                setConversionRules(INITIAL_CONVERSION_RULES);
                setApprovalStages(INITIAL_APPROVAL_STAGES);
                setAwardApprovedByBuyer(false);
                recordAuditEvent({
                  category: 'DEMO_RESET',
                  actionTitle: 'Reset Demo State to Unextracted Seed',
                  targetEntity: 'DemoWorkspace:All',
                  previousValue: 'extracted/modified',
                  newValue: 'initial_unextracted_seed',
                  reasonOrComment: 'Reset vendor submissions and approvals to initial unextracted demo state.',
                });
                showToast(
                  'Reset all 5 vendor submissions to initial Unextracted demo state.',
                  'info'
                );
              }}
              onFastForwardExtractedDemoState={handleExtractAllVendors}
              onNotify={showToast}
            />
          )}
        </main>
      </div>

      {/* Shared Source Evidence & Normalisation Math Drawer */}
      <SourceEvidenceDrawer
        isOpen={Boolean(evidenceTarget)}
        onClose={() => setEvidenceTarget(null)}
        item={drawerItem}
        vendor={drawerVendor}
        cell={drawerCell}
        conversionRule={drawerRule}
        isVendorQualityQualified={drawerVendorQual}
        onVerifyCell={handleVerifyCell}
        onRestoreCellFormula={handleRestoreCellFormula}
        onRequestClarification={(vendorId, itemId, note) => {
          handleRequestVendorClarification(vendorId, `[${itemId}] ${note}`);
          setEvidenceTarget(null);
        }}
      />

      {/* Temporary In-Memory Audit Event Log Modal */}
      {showAuditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-lg border border-slate-200 max-w-4xl w-full p-5 space-y-4 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-[#18181B]">
                    Structured Governance Audit Event Log ({auditLog.length} Events)
                  </h3>
                  <span className="px-2 py-0.5 text-[10px] font-mono font-medium bg-amber-50 text-amber-800 border border-amber-200 rounded">
                    Storage: Temporary In-Memory Session Log (Not Immutable DB)
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Captures every RFQ edit, vendor invite, extraction, manual rate override, compensating formula restoration, scenario change, and approval sign-off/invalidation.
                </p>
              </div>
              <button
                onClick={() => setShowAuditModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-[60vh] overflow-y-auto border border-slate-200/80 rounded-md">
              {auditLog.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No domain mutations recorded in this session yet. Perform any extraction, edit, override, or approval to inspect structured audit records.
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Event ID & Timestamp</th>
                      <th className="py-2 px-3">Actor & Role</th>
                      <th className="py-2 px-3">Category & Target</th>
                      <th className="py-2 px-3">Previous &rarr; New Value</th>
                      <th className="py-2 px-3">Reason / Comment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {auditLog.map((entry) => (
                      <tr
                        key={entry.id}
                        className={
                          entry.isCompensatingEvent
                            ? 'bg-[#6161F5]/[0.05]'
                            : entry.category === 'APPROVAL_INVALIDATION'
                            ? 'bg-amber-50/60'
                            : 'hover:bg-slate-50/80'
                        }
                      >
                        <td className="py-2.5 px-3 align-top font-mono text-[11px]">
                          <div className="font-semibold text-[#18181B]">{entry.id}</div>
                          <div className="text-slate-400">
                            {entry.timestamp.replace('T', ' ').slice(0, 19)}
                          </div>
                          {entry.isCompensatingEvent && (
                            <span className="inline-block mt-1 px-1.5 py-0.2 text-[10px] bg-[#6161F5]/15 text-[#6161F5] rounded font-sans font-medium">
                              Compensating Event
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 align-top">
                          <div className="font-medium text-slate-900">{entry.actorIdentity}</div>
                          <div className="font-mono text-[10px] text-slate-500">
                            role={entry.roleContext} · {entry.storageType}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 align-top">
                          <div className="font-mono font-semibold text-[11px] text-[#6161F5]">
                            {entry.category}
                          </div>
                          <div className="text-[11px] font-medium text-slate-800">
                            {entry.actionTitle}
                          </div>
                          <div className="font-mono text-[10px] text-slate-500">
                            {entry.targetEntity}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 align-top font-mono text-[11px] max-w-[240px]">
                          <div className="text-slate-400 truncate" title={entry.previousValue}>
                            Prev: {entry.previousValue}
                          </div>
                          <div className="text-slate-800 truncate" title={entry.newValue}>
                            New: {entry.newValue}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 align-top text-slate-600 max-w-[260px]">
                          {entry.reasonOrComment}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="flex justify-end">
              <button
                onClick={() => setShowAuditModal(false)}
                className="px-4 py-1.5 text-xs font-medium bg-[#18181B] text-white rounded-md cursor-pointer"
              >
                Close Audit Log
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Help & Product Walkthrough Modal */}
      {showHelpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-lg border border-slate-200 max-w-2xl w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-[#18181B]">
                MySource — Procurement Intelligence Walkthrough
              </h3>
              <button
                onClick={() => setShowHelpModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs text-slate-600 leading-relaxed">
              <p>
                <strong className="text-[#18181B]">1. RFx Authoring (RFx Workspace):</strong>{' '}
                Use the conversational AI Copilot on the left and live RFQ preview on the right to inspect the 30 corrugated packaging line items and 12-point vendor qualification questionnaire.
              </p>
              <p>
                <strong className="text-[#18181B]">2. Multi-Format Ingestion (Vendor Responses):</strong>{' '}
                All 5 vendor submissions (.xlsx, .pdf, .docx, .jpg rate card photo, .eml email) load initially in <em>Pending Extraction</em> state. Click <strong>Preview</strong> to open the inline side document viewer or <strong>Extract</strong> to parse fields.
              </p>
              <p>
                <strong className="text-[#18181B]">3. Document Intelligence & Standardisation Engine:</strong>{' '}
                Review original vendor documents side-by-side with extracted structured fields, filter by confidence/exceptions, and verify conversion rules.
              </p>
              <p>
                <strong className="text-[#18181B]">4. Side-by-Side Bid Comparison & Questionnaire:</strong>{' '}
                Compare 30 items × 5 vendors with sticky item columns, filter pills, and 1-click source evidence inspection.
              </p>
              <p>
                <strong className="text-[#18181B]">5. AI Analyst, Scenario Simulator & Award Memo:</strong>{' '}
                Run structured analytical queries, simulate single vs. split awards with before/after impact comparisons, and approve/export the executive decision package.
              </p>
            </div>
            <div className="flex justify-end pt-2">
              <button
                onClick={() => setShowHelpModal(false)}
                className="px-4 py-1.5 text-xs font-medium text-white bg-[#6161F5] rounded-md cursor-pointer"
              >
                Got It
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification Banner */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-md bg-[#18181B] text-white px-4 py-3 rounded-lg shadow-xl border border-slate-700 flex items-center gap-3 text-xs">
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : toast.type === 'warning' ? (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-[#6161F5] shrink-0" />
          )}
          <span className="leading-snug">{toast.message}</span>
          <button
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white ml-auto"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
