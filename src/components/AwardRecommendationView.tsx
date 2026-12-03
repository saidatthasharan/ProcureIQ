import React, { useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  FileSearch,
  Download,
  ShieldAlert,
  Sparkles,
  Check,
  X,
  FileText,
  Truck,
  ShieldCheck,
  Lock,
  AlertTriangle,
  Fingerprint,
} from 'lucide-react';
import {
  LineItem,
  Vendor,
  VendorQuoteCell,
  QuestionnaireQuestion,
  VendorQuestionnaireResponse,
  ExtractionException,
  ScenarioConfig,
  GovernanceSettings,
  ApprovalSignoffStage,
  ApprovalStageId,
  ProcurementRole,
} from '../types/procurement';
import {
  evaluateScenario,
  formatInr,
  formatLakhs,
  validateScenarioForAwardLock,
  DEFAULT_GOVERNANCE_SETTINGS,
} from '../services/procurementEngine';
import { TrustBadge } from './GovernanceUI';

interface AwardRecommendationViewProps {
  lineItems: LineItem[];
  vendors: Vendor[];
  quoteCells: VendorQuoteCell[];
  questions: QuestionnaireQuestion[];
  responses: VendorQuestionnaireResponse[];
  exceptions: ExtractionException[];
  scenarioConfig: ScenarioConfig;
  governanceSettings?: GovernanceSettings;
  approvalStages: ApprovalSignoffStage[];
  activeRole: ProcurementRole;
  currentFingerprint: string;
  awardApprovedByBuyer: boolean;
  onSignoffApprovalStage: (stageId: ApprovalStageId, comment: string) => void;
  onChangeActiveRole: (role: ProcurementRole) => void;
  onApproveAwardByBuyer: () => void;
  onOpenCellEvidence: (itemId: string, vendorId: string) => void;
  onExportRecommendationCsv: () => void;
  onNotify: (msg: string, type?: 'success' | 'info' | 'warning') => void;
}

const ROLE_LABELS: Record<ProcurementRole, string> = {
  category_buyer: 'Category Buyer (Vikramaditya Rao)',
  procurement_head: 'Procurement Head (Ananya Deshmukh, VP)',
  finance_controller: 'Finance Controller (Rajesh Kulkarni, CFO Office)',
  auditor: 'Internal Auditor (Read-Only Governance Audit)',
};

export const AwardRecommendationView: React.FC<AwardRecommendationViewProps> = ({
  lineItems,
  vendors,
  quoteCells,
  questions,
  responses,
  exceptions,
  scenarioConfig,
  governanceSettings = DEFAULT_GOVERNANCE_SETTINGS,
  approvalStages,
  activeRole,
  currentFingerprint,
  awardApprovedByBuyer,
  onSignoffApprovalStage,
  onChangeActiveRole,
  onApproveAwardByBuyer,
  onOpenCellEvidence,
  onExportRecommendationCsv,
  onNotify,
}) => {
  const [isEditingMemo, setIsEditingMemo] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [pendingStageForModal, setPendingStageForModal] = useState<ApprovalStageId>('STAGE_1_BUYER');
  const [signoffComment, setSignoffComment] = useState(
    'Verified normalised landed rates, mandatory QA gates, and commercial risk addenda.'
  );
  const [showEvidenceModal, setShowEvidenceModal] = useState(false);
  const [executiveRationale, setExecutiveRationale] = useState(
    'Recommend a multi-vendor best-of-breed split award across our 4 quality-qualified suppliers (EcoWrap Packaging, PrimePack Solutions, Global Corrugators Ltd., and Apex Packaging Industries) while enforcing hard disqualification on Southern Box Manufacturing due to lapsed ISO 9001 certification and insufficient 14 kg/cm² bursting strength capability. This allocation locks in 9.7% savings against the 2026 baseline while eliminating single-plant corrugator downtime risk.'
  );

  const effectiveVendors: Vendor[] = vendors.map((v) => ({
    ...v,
    processingStatus:
      v.processingStatus === 'unextracted' ? 'extracted_NeedsReview' : v.processingStatus,
  }));

  const scenarioResult = evaluateScenario(
    scenarioConfig,
    lineItems,
    effectiveVendors,
    quoteCells,
    questions,
    responses,
    exceptions,
    governanceSettings
  );

  const awardValidation = validateScenarioForAwardLock(scenarioConfig, scenarioResult);
  const awardedSuppliers = scenarioResult.vendorSummaries.filter((s) => s.itemsAwarded > 0);
  const openExceptions = exceptions.filter((e) => e.status !== 'Resolved (Buyer Verified)');

  const stage1 = approvalStages.find((s) => s.stageId === 'STAGE_1_BUYER')!;
  const stage2 = approvalStages.find((s) => s.stageId === 'STAGE_2_HEAD')!;
  const stage3 = approvalStages.find((s) => s.stageId === 'STAGE_3_FINANCE')!;

  const allThreeStagesApproved =
    stage1?.status === 'approved' &&
    stage2?.status === 'approved' &&
    stage3?.status === 'approved';
  const hasStaleApprovals = approvalStages.some((s) => s.status === 'stale');

  // Determine the next actionable stage in sequence
  const nextSequentialStage: ApprovalSignoffStage | null =
    stage1?.status !== 'approved'
      ? stage1
      : stage2?.status !== 'approved'
      ? stage2
      : stage3?.status !== 'approved'
      ? stage3
      : null;

  const strategyTitle =
    scenarioConfig.strategy === 'cheapest_eligible_split'
      ? 'Best-of-Breed Multi-Vendor Split'
      : scenarioConfig.strategy === 'dual_vendor_resilient_split'
      ? 'Dual-Supplier Resilient Split (70/30)'
      : 'Consolidated Single-Vendor Award';

  return (
    <div className="space-y-5">
      {/* Executive Page Header & 5 Governance Actions */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-4 border-b border-slate-200/90">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-semibold tracking-tight text-[#18181B]">
              Award Recommendation Memo
            </h1>
            {allThreeStagesApproved ? (
              <TrustBadge
                type="buyer_verified"
                labelOverride="All 3 Stages Approved (Ready for ERP PO Release)"
              />
            ) : hasStaleApprovals ? (
              <TrustBadge
                type="requires_clarification"
                labelOverride="Stale Signatures — Re-Approval Required After Data Change"
              />
            ) : awardApprovedByBuyer ? (
              <TrustBadge
                type="source_verified"
                labelOverride="Stage 1 Buyer Signed — Awaiting Executive & Finance Sign-Off"
              />
            ) : (
              <TrustBadge
                type="ai_generated"
                labelOverride="Draft Decision Package — Requires 3-Stage Human Approval"
              />
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Governance Policy: ProcureIQ never autonomously approves awards or releases Purchase Orders. Final sign-off requires sequential 3-stage human verification.
          </p>
        </div>

        {/* 5 Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            onClick={() =>
              onNotify(
                'Synchronised Award Recommendation memo with active Scenario Simulator configuration.',
                'info'
              )
            }
            className="px-3 py-1.5 text-xs font-medium text-[#6161F5] bg-[#6161F5]/[0.08] hover:bg-[#6161F5]/[0.14] border border-[#6161F5]/20 rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Generate Recommendation</span>
          </button>

          <button
            onClick={() => setShowEvidenceModal(true)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <FileSearch className="w-3.5 h-3.5 text-slate-500" />
            <span>Review Evidence</span>
          </button>

          <button
            onClick={() => setIsEditingMemo(!isEditingMemo)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Edit3 className="w-3.5 h-3.5 text-slate-500" />
            <span>{isEditingMemo ? 'Lock Memo' : 'Edit Recommendation'}</span>
          </button>

          <button
            onClick={onExportRecommendationCsv}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" />
            <span>Export Report</span>
          </button>

          <button
            onClick={() => {
              if (nextSequentialStage) {
                setPendingStageForModal(nextSequentialStage.stageId);
                setShowConfirmModal(true);
              }
            }}
            disabled={!awardValidation.valid || allThreeStagesApproved}
            title={
              !awardValidation.valid
                ? awardValidation.errors[0]
                : allThreeStagesApproved
                ? 'All 3 sequential approval stages completed'
                : `Sign off ${nextSequentialStage?.roleTitle}`
            }
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-md inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>
              {allThreeStagesApproved
                ? 'All 3 Stages Approved'
                : nextSequentialStage
                ? `Approve Stage ${nextSequentialStage.stageOrder} (${nextSequentialStage.roleTitle})`
                : 'Approve Award'}
            </span>
          </button>
        </div>
      </div>

      {/* Zero-Vendor / Zero-Allocation Validation Blocker */}
      {!awardValidation.valid && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-900 flex items-center justify-between gap-3">
          <div>
            <strong className="font-semibold">Award Approval Blocked (Workflow Safety Rule):</strong>{' '}
            {awardValidation.errors[0]}
          </div>
          <span className="font-mono text-[11px] text-rose-700 shrink-0">
            0 Eligible Allocations
          </span>
        </div>
      )}

      {/* Stale Approval Warning Banner */}
      {hasStaleApprovals && (
        <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-lg text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong className="font-semibold">
                Post-Approval Modification Detected — Stale Signatures Invalidated:
              </strong>{' '}
              Underlying award data (prices, commercial terms, governance thresholds, or scenario parameters) changed after sign-off. All affected stages are marked <strong>STALE</strong> and require re-approval against fingerprint <code className="font-mono font-semibold">{currentFingerprint}</code>.
            </div>
          </div>
        </div>
      )}

      {/* Sequential 3-Stage Approval Governance & Fingerprint Panel */}
      <div className="bg-white rounded-lg border border-slate-200/90 p-4 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-200/80">
          <div className="flex flex-wrap items-center gap-2.5">
            <Fingerprint className="w-4 h-4 text-[#6161F5]" />
            <span className="text-xs font-semibold text-[#18181B] uppercase tracking-wider">
              3-Stage Sequential Approval Chain & Decision Snapshot Fingerprint
            </span>
            <span
              className="px-2 py-0.5 text-[11px] font-mono bg-slate-100 text-slate-800 border border-slate-200 rounded"
              title="Deterministic hash of RFQ items, vendor allocations, verified quote prices, commercial terms, governance rules, and total award value"
            >
              Snapshot Hash: {currentFingerprint}
            </span>
          </div>

          {/* Development / Testing Role Simulation Switcher */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
              Dev/Testing Role Simulation:
            </span>
            <select
              aria-label="Development and Testing Role Simulation Selector"
              value={activeRole}
              onChange={(e) => onChangeActiveRole(e.target.value as ProcurementRole)}
              className="px-2.5 py-1 text-xs font-medium bg-[#FAFAFC] border border-slate-300 rounded-md text-[#18181B]"
            >
              {(Object.keys(ROLE_LABELS) as ProcurementRole[]).map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {approvalStages.map((stage) => {
            const prevStage = approvalStages.find((s) => s.stageOrder === stage.stageOrder - 1);
            const isSequentialLocked = Boolean(prevStage && prevStage.status !== 'approved');
            const isRoleAuthorized = activeRole === stage.requiredRole;
            const canSignThisStage =
              awardValidation.valid &&
              !isSequentialLocked &&
              stage.status !== 'approved' &&
              isRoleAuthorized;

            return (
              <div
                key={stage.stageId}
                className={`p-3.5 rounded-lg border flex flex-col justify-between gap-2.5 ${
                  stage.status === 'approved'
                    ? 'bg-emerald-50/40 border-emerald-200'
                    : stage.status === 'stale'
                    ? 'bg-amber-50/50 border-amber-300'
                    : isSequentialLocked
                    ? 'bg-slate-50/70 border-slate-200/80 opacity-80'
                    : 'bg-white border-slate-200/90'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#18181B]">
                      Stage {stage.stageOrder}: {stage.roleTitle}
                    </span>
                    {stage.status === 'approved' ? (
                      <TrustBadge type="buyer_verified" labelOverride="Approved" />
                    ) : stage.status === 'stale' ? (
                      <TrustBadge type="requires_clarification" labelOverride="Stale (Re-Sign)" />
                    ) : isSequentialLocked ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium bg-slate-200/70 text-slate-600 rounded">
                        <Lock className="w-2.5 h-2.5" />
                        Awaiting Stage {stage.stageOrder - 1}
                      </span>
                    ) : (
                      <TrustBadge type="ai_generated" labelOverride="Pending Sign-Off" />
                    )}
                  </div>

                  <div className="text-[11px] text-slate-500">
                    Required Role: <strong className="text-slate-700">{stage.roleTitle}</strong> ({stage.defaultApproverName})
                  </div>

                  {stage.status === 'approved' && (
                    <div className="text-[11px] text-emerald-900 bg-emerald-100/60 p-2 rounded border border-emerald-200/80 space-y-0.5">
                      <div>
                        Signed by <strong>{stage.approvedBy}</strong>
                      </div>
                      <div className="font-mono text-[10px] text-emerald-800">
                        Hash: {stage.approvedFingerprint} · {stage.approvedAt?.replace('T', ' ').slice(0, 19)}
                      </div>
                    </div>
                  )}

                  {stage.status === 'stale' && (
                    <div className="text-[11px] text-amber-900 bg-amber-100/60 p-2 rounded border border-amber-200 space-y-0.5">
                      <div>
                        <strong>Invalidated:</strong> {stage.staleReason}
                      </div>
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between gap-2">
                  {stage.status === 'approved' ? (
                    <span className="text-[11px] text-emerald-700 font-medium flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Verified & Locked
                    </span>
                  ) : (
                    <button
                      onClick={() => {
                        setPendingStageForModal(stage.stageId);
                        setShowConfirmModal(true);
                      }}
                      disabled={!canSignThisStage}
                      title={
                        !awardValidation.valid
                          ? awardValidation.errors[0]
                          : isSequentialLocked
                          ? `Locked until Stage ${stage.stageOrder - 1} is approved`
                          : !isRoleAuthorized
                          ? `Switch simulated role to ${stage.roleTitle} to sign Stage ${stage.stageOrder}`
                          : `Sign off Stage ${stage.stageOrder}`
                      }
                      className="w-full py-1.5 px-3 text-xs font-medium rounded-md bg-[#18181B] text-white hover:bg-[#32323A] disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer transition-colors"
                    >
                      {isSequentialLocked
                        ? `Locked (Complete Stage ${stage.stageOrder - 1} First)`
                        : !isRoleAuthorized
                        ? `Requires ${stage.roleTitle} Role`
                        : stage.status === 'stale'
                        ? `Re-Approve Stage ${stage.stageOrder}`
                        : `Sign Off Stage ${stage.stageOrder}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Executive Summary Report Block (5 Core Executive Pillars from Section 11) */}
      <div className="bg-white rounded-lg border border-slate-200/90 overflow-hidden">
        <div className="px-5 py-3 bg-[#18181B] text-white flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-[#6161F5]" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Executive Sourcing Committee Memorandum — PRJ-HYD-2026-004
            </span>
          </div>
          <span className="text-[11px] font-mono text-slate-300">
            Active Scenario: {scenarioConfig.name}
          </span>
        </div>

        {/* 5-Pillar Executive Summary Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80 border-b border-slate-200/80">
          <div className="p-4">
            <div className="text-[11px] font-medium text-slate-500">
              1. Recommended Award Strategy
            </div>
            <div className="text-xs font-semibold text-[#18181B] mt-1">
              {strategyTitle}
            </div>
            <div className="text-[11px] text-[#6161F5] font-medium mt-1">
              {scenarioResult.awardedLineItemsCount} / 30 Line Items Allocated
            </div>
          </div>

          <div className="p-4">
            <div className="text-[11px] font-medium text-slate-500">
              2. Total Award Value
            </div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#18181B] mt-0.5">
              {formatLakhs(scenarioResult.totalProcurementCostInr)}
            </div>
            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
              {formatInr(scenarioResult.totalProcurementCostInr)} DDP Net
            </div>
          </div>

          <div className="p-4">
            <div className="text-[11px] font-medium text-slate-500">
              3. Savings Opportunity
            </div>
            <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700 mt-0.5">
              {formatLakhs(scenarioResult.totalSavingsInr)} ({scenarioResult.savingsPct}%)
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              vs {formatLakhs(scenarioResult.totalBaselineCostInr)} Baseline
            </div>
          </div>

          <div className="p-4">
            <div className="text-[11px] font-medium text-slate-500">
              4. Selected Vendors ({awardedSuppliers.length})
            </div>
            <div className="text-xs font-semibold text-[#18181B] mt-1">
              {awardedSuppliers.map((s) => s.vendorName.split(' ')[0]).join(', ')}
            </div>
            <div className="text-[11px] text-emerald-700 mt-1">
              100% Mandatory QA Gate Compliant
            </div>
          </div>

          <div className="p-4">
            <div className="text-[11px] font-medium text-slate-500">
              5. Outstanding Risks
            </div>
            <div className="text-xs font-semibold text-amber-800 mt-1">
              {openExceptions.length} Commercial Clarifications
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Southern Box Mfg. Excluded (QA Fail)
            </div>
          </div>
        </div>

        {/* Executive Decision Memo Narrative & Selected Suppliers Table */}
        <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[#18181B] uppercase tracking-wider">
                Executive Decision Rationale & Supplier Allocation
              </div>
              {!isEditingMemo && (
                <button
                  onClick={() => setIsEditingMemo(true)}
                  className="text-[11px] font-medium text-[#6161F5] hover:underline cursor-pointer"
                >
                  Edit Memo Narrative
                </button>
              )}
            </div>

            {isEditingMemo ? (
              <div className="space-y-2">
                <textarea
                  rows={4}
                  value={executiveRationale}
                  onChange={(e) => setExecutiveRationale(e.target.value)}
                  className="w-full p-3 text-xs border border-[#6161F5] rounded-md focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setIsEditingMemo(false)}
                    className="px-3 py-1 text-xs text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      setIsEditingMemo(false);
                      onNotify('Executive rationale updated by buyer.', 'success');
                    }}
                    className="px-3 py-1 text-xs font-medium text-white bg-[#6161F5] rounded-md cursor-pointer"
                  >
                    Save Rationale
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-700 leading-relaxed bg-[#FAFAFC] p-4 rounded-md border border-slate-200/90">
                {executiveRationale}
              </p>
            )}

            {/* Selected Vendors Table */}
            <div className="overflow-x-auto border border-slate-200/90 rounded-md">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#FAFAFC] border-b border-slate-200/90 text-[11px] font-medium text-slate-500">
                    <th className="py-2 px-3">Selected Supplier</th>
                    <th className="py-2 px-3 text-right">SKUs Awarded</th>
                    <th className="py-2 px-3 text-right">Award Value (INR)</th>
                    <th className="py-2 px-3 text-right">Share</th>
                    <th className="py-2 px-3">Lead Time & Terms</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {awardedSuppliers.map((s) => {
                    const v = vendors.find((vend) => vend.id === s.vendorId);
                    return (
                      <tr key={s.vendorId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-[#18181B]">{s.vendorName}</div>
                          <div className="text-[10px] font-mono text-slate-400">
                            {v?.documentFormat} · Conf: {v?.extractionConfidencePct}%
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                          {s.itemsAwarded} SKUs
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-[#18181B]">
                          {formatInr(s.totalSpendInr)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#6161F5] font-medium">
                          {s.shareOfSpendPct}%
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          {s.avgLeadTimeDays}d · {v?.paymentTermsQuoted}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right Column: Supporting Commercial, Quality, and Delivery Evidence */}
          <div className="lg:col-span-5 space-y-3 text-xs">
            <div className="text-xs font-semibold text-[#18181B] uppercase tracking-wider">
              Supporting Commercial, Quality & Delivery Evidence
            </div>

            <div className="p-3.5 bg-white border border-slate-200/90 rounded-md space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span>Quality & Technical Gate Evidence</span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                All selected suppliers hold active ISO 9001:2015 certification, in-house bursting/BCT test labs (&ge;18–24 kg/cm²), and historical lot defect rates &le;0.62%. Southern Box Mfg. (46.2/100) is excluded due to mandatory QA failure.
              </p>
            </div>

            <div className="p-3.5 bg-white border border-slate-200/90 rounded-md space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-[#18181B]">
                <Truck className="w-3.5 h-3.5 text-[#6161F5]" />
                <span>Delivery & Supply Chain Resilience Evidence</span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                100% of awarded line items meet the &le;15-day Pashamylaram delivery SLA (avg {scenarioResult.avgDeliveryDays} days; EcoWrap located 9 km from plant; Apex 38 km from Medchal with 48-hr VMI buffer).
              </p>
            </div>

            <div className="p-3.5 bg-amber-50/60 border border-amber-200/90 rounded-md space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-amber-950">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                <span>
                  Commercial Risks & Pre-PO Conditions ({openExceptions.length} Open)
                </span>
              </div>
              <ul className="space-y-1 text-[11px] text-amber-900 leading-relaxed">
                <li>
                  • <strong>Global Corrugators Footnote *:</strong> Confirm in PO addendum that the 4.5% volume rebate applies to the split-award value.
                </li>
                <li>
                  • <strong>PrimePack Item 012 Conflict:</strong> Lock Ex-Works rate at ₹74.76/Box (Page 2 Para 4) rather than Schedule B (₹79.50).
                </li>
                <li>
                  • <strong>EcoWrap Historical & Pallet Refs:</strong> Items 009, 010, 018, 019 withheld from EcoWrap unless written 2026 confirmation is logged.
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* Line-Item Award Allocation & Evidence Schedule (All 30 Items) */}
      <div className="bg-white rounded-lg border border-slate-200/90 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200/80 bg-[#FAFAFC] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-[#18181B] uppercase tracking-wider">
              Line-by-Line Award Schedule & Supporting Source Evidence (30 Line Items)
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Click any row to inspect the original vendor document snippet and normalisation math
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Total DDP Net: {formatInr(scenarioResult.totalProcurementCostInr)}
          </span>
        </div>

        <div className="overflow-x-auto max-h-[480px]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-[#FAFAFC] border-b border-slate-200 text-[11px] font-medium text-slate-500">
              <tr>
                <th className="py-2.5 px-3">Item ID</th>
                <th className="py-2.5 px-3">Product Description</th>
                <th className="py-2.5 px-3 text-right">Qty & UOM</th>
                <th className="py-2.5 px-3">Awarded Supplier</th>
                <th className="py-2.5 px-3 text-right">Awarded Rate</th>
                <th className="py-2.5 px-3 text-right">Extended Award Total</th>
                <th className="py-2.5 px-3 text-right">Line Savings</th>
                <th className="py-2.5 px-3">Supporting Evidence</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70">
              {scenarioResult.itemAllocations.map((alloc) => {
                const item = lineItems.find((i) => i.id === alloc.itemId)!;
                const v = vendors.find((vend) => vend.id === alloc.awardedVendorId);
                const cell = quoteCells.find(
                  (c) => c.itemId === alloc.itemId && c.vendorId === alloc.awardedVendorId
                );

                return (
                  <tr
                    key={alloc.itemId}
                    onClick={() => {
                      if (alloc.awardedVendorId) {
                        onOpenCellEvidence(alloc.itemId, alloc.awardedVendorId);
                      }
                    }}
                    className="hover:bg-[#6161F5]/[0.04] cursor-pointer transition-colors"
                  >
                    <td className="py-2 px-3 font-mono font-medium text-[#18181B]">
                      {alloc.itemId}
                    </td>
                    <td className="py-2 px-3 font-medium text-[#18181B]">
                      {item.description}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                      {item.quantity.toLocaleString('en-IN')} {item.standardUom}
                    </td>
                    <td className="py-2 px-3 font-medium text-[#6161F5]">
                      {v ? v.shortName : 'Unallocated'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-[#18181B]">
                      {alloc.unitPriceInr !== null ? `₹${alloc.unitPriceInr.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-[#18181B]">
                      {formatInr(alloc.totalLineCostInr)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700">
                      +{formatInr(alloc.savingsInr)}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-500 truncate max-w-[200px]">
                      {cell?.sourceReference || 'Click to inspect'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Human Governance Confirmation Modal for Approving Award */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-lg border border-slate-200 max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-[#18181B]">
                Confirm Sequential Stage Sign-Off ({pendingStageForModal})
              </h3>
              <button
                onClick={() => setShowConfirmModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs text-slate-600 leading-relaxed">
              <p>
                You are signing off <strong>{scenarioConfig.name}</strong> totaling{' '}
                <strong className="font-mono text-[#18181B]">
                  {formatInr(scenarioResult.totalProcurementCostInr)}
                </strong>{' '}
                across <strong>{awardedSuppliers.length} suppliers</strong> against snapshot fingerprint{' '}
                <code className="font-mono font-semibold text-[#6161F5]">{currentFingerprint}</code>.
              </p>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Approval Audit Rationale / Comment
                </label>
                <textarea
                  rows={2}
                  value={signoffComment}
                  onChange={(e) => setSignoffComment(e.target.value)}
                  className="w-full p-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-amber-900">
                <strong>Governance Safeguard:</strong> If any line item, price, commercial term, or scenario setting changes after your signature, this approval will automatically become <strong>STALE</strong> and require re-approval.
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setShowConfirmModal(false)}
                className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  onSignoffApprovalStage(pendingStageForModal, signoffComment);
                  if (pendingStageForModal === 'STAGE_1_BUYER') {
                    onApproveAwardByBuyer();
                  }
                  setShowConfirmModal(false);
                }}
                className="px-4 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Confirm Stage Sign-Off</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Evidence Audit Summary Modal */}
      {showEvidenceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="bg-white rounded-lg border border-slate-200 max-w-2xl w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-[#18181B]">
                Supporting Documentary Evidence Dossier
              </h3>
              <button
                onClick={() => setShowEvidenceModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs max-h-[60vh] overflow-y-auto">
              {vendors.map((v) => (
                <div
                  key={v.id}
                  className="p-3 bg-[#FAFAFC] border border-slate-200/90 rounded-md flex items-center justify-between"
                >
                  <div>
                    <div className="font-semibold text-[#18181B]">
                      {v.code}: {v.name} ({v.documentFileName})
                    </div>
                    <div className="text-slate-500 text-[11px] mt-0.5">
                      {v.documentScenarioSummary}
                    </div>
                  </div>
                  <span className="font-mono text-[#6161F5] font-medium shrink-0 ml-3">
                    Conf: {v.extractionConfidencePct}%
                  </span>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                onClick={() => setShowEvidenceModal(false)}
                className="px-4 py-1.5 text-xs font-medium bg-[#18181B] text-white rounded-md cursor-pointer"
              >
                Close Dossier
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
