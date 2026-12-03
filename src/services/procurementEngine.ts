import {
  LineItem,
  Vendor,
  VendorQuoteCell,
  QuestionnaireQuestion,
  VendorQuestionnaireResponse,
  ScenarioConfig,
  ScenarioResult,
  ScenarioItemAllocation,
  ScenarioVendorSummary,
  AnalystMessage,
  ExtractionException,
  CommercialTerms,
  GovernanceSettings,
  ProcurementRole,
  ApprovalStageId,
  ApprovalSignoffStage,
  AuditActionCategory,
  AuditLogEntry,
} from '../types/procurement';

export const DEFAULT_GOVERNANCE_SETTINGS: GovernanceSettings = {
  ocrThresholdPct: 85,
  gstBaselinePct: 18,
  blockHistoricalRates: true,
};

export const INITIAL_APPROVAL_STAGES: ApprovalSignoffStage[] = [
  {
    stageId: 'STAGE_1_BUYER',
    stageOrder: 1,
    requiredRole: 'category_buyer',
    roleTitle: 'Stage 1: Category Lead Sign-Off',
    defaultApproverName: 'Vikramaditya Rao (Category Lead)',
    status: 'pending',
  },
  {
    stageId: 'STAGE_2_HEAD',
    stageOrder: 2,
    requiredRole: 'procurement_head',
    roleTitle: 'Stage 2: Head of Procurement Sign-Off',
    defaultApproverName: 'Ananya Deshmukh (VP Procurement)',
    status: 'pending',
  },
  {
    stageId: 'STAGE_3_FINANCE',
    stageOrder: 3,
    requiredRole: 'finance_controller',
    roleTitle: 'Stage 3: Finance Controller Sign-Off',
    defaultApproverName: 'Rajeshwari Iyer (Plant Finance Controller)',
    status: 'pending',
  },
];

export function formatInr(amount: number, decimals = 0): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount);
}

export function formatLakhs(amountInr: number): string {
  const lakhs = amountInr / 100000;
  return `₹${lakhs.toFixed(2)} L`;
}

export function calculateVendorQualification(
  vendorId: string,
  questions: QuestionnaireQuestion[],
  responses: VendorQuestionnaireResponse[]
): {
  weightedScore: number;
  passedAllMandatory: boolean;
  failedMandatoryQuestions: { question: QuestionnaireQuestion; reason: string }[];
} {
  const vendorResponses = responses.filter((r) => r.vendorId === vendorId);
  let weightedScore = 0;
  let passedAllMandatory = true;
  const failedMandatoryQuestions: { question: QuestionnaireQuestion; reason: string }[] = [];

  for (const q of questions) {
    const resp = vendorResponses.find((r) => r.questionId === q.id);
    if (!resp) continue;
    weightedScore += (resp.scoreOutOf100 * q.weightPct) / 100;
    if (q.mandatoryCriterion && !resp.passedMandatoryCheck) {
      passedAllMandatory = false;
      failedMandatoryQuestions.push({
        question: q,
        reason: resp.failureReason || 'Failed mandatory quality threshold.',
      });
    }
  }

  return {
    weightedScore: Number(weightedScore.toFixed(1)),
    passedAllMandatory,
    failedMandatoryQuestions,
  };
}

export function getEffectiveCellPriceInr(
  cell: VendorQuoteCell,
  vendor: Vendor,
  config?: Partial<ScenarioConfig>,
  governance: GovernanceSettings = DEFAULT_GOVERNANCE_SETTINGS
): {
  priceInr: number | null;
  isComparable: boolean;
  hasUnresolvedAssumption: boolean;
} {
  // If vendor document has not been extracted yet, price is not available
  if (vendor.processingStatus === 'unextracted' || vendor.processingStatus === 'rejected') {
    return { priceInr: null, isComparable: false, hasUnresolvedAssumption: false };
  }

  if (!cell.quoted) {
    return { priceInr: null, isComparable: false, hasUnresolvedAssumption: false };
  }

  const allowUnverified = config?.includeUnverifiedAssumptions ?? false;

  // Governance Setting 2: Historical Reference Policy
  const isHistoricalCell = cell.validationStatus === 'historical_reference';
  if (isHistoricalCell && !cell.buyerVerified) {
    if (governance.blockHistoricalRates && !allowUnverified) {
      return {
        priceInr: null,
        isComparable: false,
        hasUnresolvedAssumption: true,
      };
    }
  } else {
    // Governance Setting 1: Minimum OCR & Layout Confidence Threshold
    // Unverified cells below ocrThresholdPct are blocked unless buyerVerified or allowUnverified is explicitly enabled
    if (
      !cell.buyerVerified &&
      !allowUnverified &&
      cell.confidencePct < governance.ocrThresholdPct
    ) {
      return {
        priceInr: null,
        isComparable: false,
        hasUnresolvedAssumption: true,
      };
    }

    if (!cell.isComparable && !cell.buyerVerified && !allowUnverified) {
      // Blocked by unknown unit or conflicting values and buyer hasn't verified it
      return {
        priceInr: null,
        isComparable: false,
        hasUnresolvedAssumption: true,
      };
    }
  }

  let baseInr = cell.normalisedUnitPriceInr ?? cell.provisionalUnitPriceInr;
  if (baseInr === null) {
    return { priceInr: null, isComparable: false, hasUnresolvedAssumption: false };
  }

  // Apply dynamic FX override for USD items (Global Corrugators items 001-005)
  if (!cell.manualOverrideApplied && cell.rawCurrency === 'USD' && cell.rawQuotedPrice !== null) {
    const fxRate = config?.usdToInrRate ?? 83.5;
    const grossInr = cell.rawQuotedPrice * fxRate;
    const applyFootnote = config?.applyGlobalFootnoteDiscount ?? true;
    const discPct = applyFootnote ? cell.discountAppliedPct : 0;
    baseInr = Number((grossInr * (1 - discPct / 100)).toFixed(2));
  } else if (!cell.manualOverrideApplied && vendor.id === 'V-GLOBAL') {
    const applyFootnote = config?.applyGlobalFootnoteDiscount ?? true;
    if (!applyFootnote && cell.rawQuotedPrice !== null) {
      baseInr = cell.rawQuotedPrice;
    }
  }

  // Apply GST baseline normalisation adjustment when vendor quoted inclusive of GST (e.g., Southern Box Mfg.)
  const gstDivisor = 1 + governance.gstBaselinePct / 100;
  if (
    !cell.manualOverrideApplied &&
    vendor.gstPolicy === 'Inclusive of 18% GST' &&
    cell.rawQuotedPrice !== null &&
    governance.gstBaselinePct !== 18
  ) {
    const freightPct =
      config?.standardFreightOverridePct !== undefined &&
      config.standardFreightOverridePct !== null
        ? config.standardFreightOverridePct
        : vendor.freightExtraPct;
    const exGst = cell.rawQuotedPrice / gstDivisor;
    baseInr = Number((exGst * (1 + freightPct / 100)).toFixed(2));
  }

  // Apply freight override if configured for Ex-Works vendors
  if (
    !cell.manualOverrideApplied &&
    config?.standardFreightOverridePct !== undefined &&
    config.standardFreightOverridePct !== null &&
    cell.freightAdjustmentPct > 0 &&
    cell.rawQuotedPrice !== null
  ) {
    if (vendor.id === 'V-PRIMEPACK') {
      baseInr = Number(
        (cell.rawQuotedPrice * (1 + config.standardFreightOverridePct / 100)).toFixed(2)
      );
    } else if (vendor.id === 'V-SOUTHERN') {
      const exGst = cell.rawQuotedPrice / gstDivisor;
      baseInr = Number((exGst * (1 + config.standardFreightOverridePct / 100)).toFixed(2));
    }
  }

  const hasAssumption =
    !cell.buyerVerified &&
    (cell.validationStatus !== 'verified' ||
      !cell.isComparable ||
      cell.confidencePct < governance.ocrThresholdPct);

  return {
    priceInr: Number(baseInr.toFixed(2)),
    isComparable: true,
    hasUnresolvedAssumption: hasAssumption,
  };
}

export function evaluateScenario(
  config: ScenarioConfig,
  lineItems: LineItem[],
  vendors: Vendor[],
  quoteCells: VendorQuoteCell[],
  questions: QuestionnaireQuestion[],
  responses: VendorQuestionnaireResponse[],
  exceptions: ExtractionException[],
  governance: GovernanceSettings = DEFAULT_GOVERNANCE_SETTINGS
): ScenarioResult {
  const vendorQualifications = new Map<string, boolean>();
  vendors.forEach((v) => {
    const qual = calculateVendorQualification(v.id, questions, responses);
    vendorQualifications.set(v.id, qual.passedAllMandatory);
  });

  const eligibleVendors = vendors.filter((v) => {
    if (!config.includedVendorIds.includes(v.id)) return false;
    if (v.processingStatus === 'unextracted' || v.processingStatus === 'rejected') return false;
    if (v.deliveryLeadTimeDays > config.maxLeadTimeDaysFilter) return false;
    if (config.enforceMandatoryQualityGate && !vendorQualifications.get(v.id)) return false;
    return true;
  });

  const eligibleVendorIds = new Set(eligibleVendors.map((v) => v.id));

  const itemAllocations: ScenarioItemAllocation[] = [];
  let totalProcurementCostInr = 0;
  let totalBaselineCostInr = 0;
  let awardedLineItemsCount = 0;
  let unallocatedLineItemsCount = 0;
  let unresolvedExceptionsIncludedCount = 0;

  // For single_vendor_best_overall, determine which eligible vendor covers all items at lowest total cost
  let bestSingleVendorId = config.singleTargetVendorId || 'V-APEX';
  if (config.strategy === 'single_vendor_best_overall') {
    let minSingleTotal = Infinity;
    for (const v of eligibleVendors) {
      let vTotal = 0;
      let coversAll = true;
      for (const item of lineItems) {
        const cell = quoteCells.find((c) => c.itemId === item.id && c.vendorId === v.id);
        if (!cell) {
          coversAll = false;
          break;
        }
        const eff = getEffectiveCellPriceInr(cell, v, config, governance);
        if (eff.priceInr === null) {
          coversAll = false;
          break;
        }
        vTotal += eff.priceInr * item.quantity;
      }
      if (coversAll && vTotal < minSingleTotal) {
        minSingleTotal = vTotal;
        bestSingleVendorId = v.id;
      }
    }
  }

  for (const item of lineItems) {
    const baselineLineCost = item.quantity * item.baselineUnitPriceInr;
    totalBaselineCostInr += baselineLineCost;

    const candidateQuotes: {
      vendor: Vendor;
      cell: VendorQuoteCell;
      priceInr: number;
      hasAssumption: boolean;
    }[] = [];

    for (const v of eligibleVendors) {
      const cell = quoteCells.find((c) => c.itemId === item.id && c.vendorId === v.id);
      if (!cell) continue;
      const eff = getEffectiveCellPriceInr(cell, v, config, governance);
      if (eff.priceInr !== null) {
        candidateQuotes.push({
          vendor: v,
          cell,
          priceInr: eff.priceInr,
          hasAssumption: eff.hasUnresolvedAssumption,
        });
      }
    }

    let chosen: (typeof candidateQuotes)[0] | undefined;
    let reason = '';

    if (config.strategy === 'single_vendor_best_overall' || config.strategy === 'single_vendor_custom') {
      const targetId =
        config.strategy === 'single_vendor_custom'
          ? config.singleTargetVendorId || 'V-APEX'
          : bestSingleVendorId;
      chosen = candidateQuotes.find((c) => c.vendor.id === targetId);
      reason = chosen
        ? `Consolidated Single-Vendor Award (${chosen.vendor.shortName})`
        : `Selected single vendor did not quote or is ineligible for ${item.id}`;
    } else if (config.strategy === 'fastest_delivery_priority') {
      candidateQuotes.sort((a, b) => {
        if (a.vendor.deliveryLeadTimeDays !== b.vendor.deliveryLeadTimeDays) {
          return a.vendor.deliveryLeadTimeDays - b.vendor.deliveryLeadTimeDays;
        }
        return a.priceInr - b.priceInr;
      });
      chosen = candidateQuotes[0];
      if (chosen) {
        reason = `Fastest Lead Time (${chosen.vendor.deliveryLeadTimeDays}d) + Best Rate`;
      }
    } else if (config.strategy === 'dual_vendor_resilient_split') {
      const dualCandidates = candidateQuotes
        .filter((c) => c.vendor.id === 'V-APEX' || c.vendor.id === 'V-GLOBAL')
        .sort((a, b) => a.priceInr - b.priceInr);
      chosen = dualCandidates[0] || candidateQuotes.sort((a, b) => a.priceInr - b.priceInr)[0];
      if (chosen) {
        reason = `Dual-Supplier Resilient Split (Lowest between Tier-1 Full-Scope Vendors)`;
      }
    } else {
      // cheapest_eligible_split
      candidateQuotes.sort((a, b) => a.priceInr - b.priceInr);
      chosen = candidateQuotes[0];
      if (chosen) {
        reason = `Lowest Eligible Normalised Bid (${chosen.vendor.shortName})`;
      }
    }

    if (chosen) {
      const lineCost = chosen.priceInr * item.quantity;
      totalProcurementCostInr += lineCost;
      awardedLineItemsCount++;
      if (chosen.hasAssumption) {
        unresolvedExceptionsIncludedCount++;
      }
      itemAllocations.push({
        itemId: item.id,
        awardedVendorId: chosen.vendor.id,
        unitPriceInr: chosen.priceInr,
        totalLineCostInr: lineCost,
        baselineLineCostInr: baselineLineCost,
        savingsInr: baselineLineCost - lineCost,
        isFallbackOrUnallocated: false,
        allocationReason: reason,
      });
    } else {
      unallocatedLineItemsCount++;
      totalProcurementCostInr += baselineLineCost;
      itemAllocations.push({
        itemId: item.id,
        awardedVendorId: null,
        unitPriceInr: null,
        totalLineCostInr: baselineLineCost,
        baselineLineCostInr: baselineLineCost,
        savingsInr: 0,
        isFallbackOrUnallocated: true,
        allocationReason: 'Unallocated (No eligible extracted vendor quote available — using baseline reserve)',
      });
    }
  }

  const vendorSummaries: ScenarioVendorSummary[] = vendors
    .map((v) => {
      const awarded = itemAllocations.filter((a) => a.awardedVendorId === v.id);
      const spend = awarded.reduce((acc, a) => acc + a.totalLineCostInr, 0);
      const openExcs = exceptions.filter(
        (e) => e.vendorId === v.id && e.status !== 'Resolved (Buyer Verified)'
      ).length;
      return {
        vendorId: v.id,
        vendorName: v.name,
        itemsAwarded: awarded.length,
        totalSpendInr: spend,
        shareOfSpendPct:
          totalProcurementCostInr > 0
            ? Number(((spend / totalProcurementCostInr) * 100).toFixed(1))
            : 0,
        avgLeadTimeDays: v.deliveryLeadTimeDays,
        qualityQualified: Boolean(vendorQualifications.get(v.id)),
        unresolvedExceptionsCount: openExcs,
      };
    })
    .filter((s) => s.itemsAwarded > 0 || eligibleVendorIds.has(s.vendorId));

  const awardedVendorLeadTimes = vendorSummaries
    .filter((s) => s.itemsAwarded > 0)
    .map((s) => s.avgLeadTimeDays);

  const maxDeliveryDays =
    awardedVendorLeadTimes.length > 0 ? Math.max(...awardedVendorLeadTimes) : 0;
  const avgDeliveryDays =
    awardedVendorLeadTimes.length > 0
      ? Number(
          (
            awardedVendorLeadTimes.reduce((a, b) => a + b, 0) /
            awardedVendorLeadTimes.length
          ).toFixed(1)
        )
      : 0;

  const totalSavingsInr = totalBaselineCostInr - totalProcurementCostInr;
  const savingsPct =
    totalBaselineCostInr > 0
      ? Number(((totalSavingsInr / totalBaselineCostInr) * 100).toFixed(2))
      : 0;

  const anyDisqualifiedAwarded = vendorSummaries.some(
    (s) => s.itemsAwarded > 0 && !s.qualityQualified
  );

  return {
    config,
    totalProcurementCostInr,
    totalBaselineCostInr,
    totalSavingsInr,
    savingsPct,
    awardedLineItemsCount,
    unallocatedLineItemsCount,
    eligibleVendorsCount: eligibleVendors.length,
    maxDeliveryDays,
    avgDeliveryDays,
    qualityComplianceStatus: anyDisqualifiedAwarded
      ? 'Non-Compliant Override Active'
      : '100% Compliant',
    unresolvedExceptionsIncludedCount,
    vendorSummaries,
    itemAllocations,
  };
}

// Deterministic Dataset-Driven AI Procurement Analyst Engine
export function generateDeterministicAnalystResponse(
  prompt: string,
  lineItems: LineItem[],
  vendors: Vendor[],
  quoteCells: VendorQuoteCell[],
  questions: QuestionnaireQuestion[],
  responses: VendorQuestionnaireResponse[],
  exceptions: ExtractionException[]
): AnalystMessage {
  const qLower = prompt.toLowerCase();
  const baselineTotal = lineItems.reduce(
    (sum, item) => sum + item.quantity * item.baselineUnitPriceInr,
    0
  );

  const extractedCount = vendors.filter(
    (v) => v.processingStatus === 'extracted_NeedsReview' || v.processingStatus === 'verified'
  ).length;

  // Compute against effective extracted dataset while noting inbox status if unextracted
  const simulatedVendors: Vendor[] = vendors.map((v) => ({
    ...v,
    processingStatus:
      v.processingStatus === 'unextracted' ? 'extracted_NeedsReview' : v.processingStatus,
  }));

  const splitScenario = evaluateScenario(
    {
      id: 'sim-split',
      name: 'Cheapest Quality-Qualified Split',
      strategy: 'cheapest_eligible_split',
      includedVendorIds: vendors.map((v) => v.id),
      enforceMandatoryQualityGate: true,
      includeUnverifiedAssumptions: false,
      usdToInrRate: 83.5,
      applyGlobalFootnoteDiscount: true,
      standardFreightOverridePct: null,
      maxLeadTimeDaysFilter: 21,
    },
    lineItems,
    simulatedVendors,
    quoteCells,
    questions,
    responses,
    exceptions
  );

  const apexSingle = evaluateScenario(
    {
      id: 'single-apex',
      name: 'Single Vendor — Apex Packaging',
      strategy: 'single_vendor_custom',
      singleTargetVendorId: 'V-APEX',
      includedVendorIds: ['V-APEX'],
      enforceMandatoryQualityGate: true,
      includeUnverifiedAssumptions: false,
      usdToInrRate: 83.5,
      applyGlobalFootnoteDiscount: true,
      standardFreightOverridePct: null,
      maxLeadTimeDaysFilter: 21,
    },
    lineItems,
    simulatedVendors,
    quoteCells,
    questions,
    responses,
    exceptions
  );

  const globalSingle = evaluateScenario(
    {
      id: 'single-global',
      name: 'Single Vendor — Global Corrugators',
      strategy: 'single_vendor_custom',
      singleTargetVendorId: 'V-GLOBAL',
      includedVendorIds: ['V-GLOBAL'],
      enforceMandatoryQualityGate: true,
      includeUnverifiedAssumptions: false,
      usdToInrRate: 83.5,
      applyGlobalFootnoteDiscount: true,
      standardFreightOverridePct: null,
      maxLeadTimeDaysFilter: 21,
    },
    lineItems,
    simulatedVendors,
    quoteCells,
    questions,
    responses,
    exceptions
  );

  const southernUnrestrictedSingle = evaluateScenario(
    {
      id: 'single-southern',
      name: 'Single Vendor — Southern Box (Disqualified)',
      strategy: 'single_vendor_custom',
      singleTargetVendorId: 'V-SOUTHERN',
      includedVendorIds: ['V-SOUTHERN'],
      enforceMandatoryQualityGate: false,
      includeUnverifiedAssumptions: true,
      usdToInrRate: 83.5,
      applyGlobalFootnoteDiscount: true,
      standardFreightOverridePct: null,
      maxLeadTimeDaysFilter: 21,
    },
    lineItems,
    simulatedVendors,
    quoteCells,
    questions,
    responses,
    exceptions
  );

  // Check if user asked about a specific Item ID (e.g. PKG-HYD-012, PKG-HYD-007, etc.)
  const matchedItem = lineItems.find(
    (i) =>
      qLower.includes(i.id.toLowerCase()) ||
      qLower.includes(i.code.toLowerCase())
  );
  if (matchedItem) {
    const alloc = splitScenario.itemAllocations.find((a) => a.itemId === matchedItem.id);
    const winningVendor = vendors.find((v) => v.id === alloc?.awardedVendorId);
    const rows = vendors.map((v) => {
      const c = quoteCells.find((cell) => cell.itemId === matchedItem.id && cell.vendorId === v.id);
      const qual = calculateVendorQualification(v.id, questions, responses);
      return [
        v.name,
        v.documentFormat,
        c?.quoted
          ? c.rawQuotedPrice !== null
            ? `${c.rawCurrency === 'USD' ? '$' : '₹'}${c.rawQuotedPrice.toFixed(2)} / ${c.rawUom}`
            : 'Historical Ref (2025)'
          : 'No Quote',
        c?.normalisedUnitPriceInr !== null && c?.normalisedUnitPriceInr !== undefined
          ? `₹${c.normalisedUnitPriceInr.toFixed(2)}`
          : c?.quoted
          ? `Blocked (₹${c.provisionalUnitPriceInr?.toFixed(2)})`
          : '—',
        qual.passedAllMandatory ? `Qualified (${qual.weightedScore}%)` : 'DISQUALIFIED (QA)',
        c?.sourceReference || '—',
      ];
    });

    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer: `${matchedItem.id} (${matchedItem.description}): Lowest eligible normalised bid is ${winningVendor?.shortName || 'Unallocated'} at ₹${alloc?.unitPriceInr?.toFixed(2) || '—'}/${matchedItem.standardUom} (Total Line Cost: ${formatInr(alloc?.totalLineCostInr || 0)} for ${matchedItem.quantity.toLocaleString('en-IN')} ${matchedItem.standardUom}).`,
      narrativeParagraphs: [
        `Technical Specification: ${matchedItem.gsmAndFlute} · ${matchedItem.burstingStrengthCS} · Dimensions: ${matchedItem.dimensionsMm}.`,
        `Baseline Rate: ₹${matchedItem.baselineUnitPriceInr.toFixed(2)}/${matchedItem.standardUom} (${formatInr(matchedItem.quantity * matchedItem.baselineUnitPriceInr)} total). Recommended allocation saves ${formatInr(alloc?.savingsInr || 0)} on this line item.`,
      ],
      tableData: {
        headers: ['Vendor', 'Format', 'Raw Extracted Input', 'Normalised DDP (INR)', 'Quality Gate', 'Source Citation'],
        rows,
      },
      calculationBreakdown: [
        `Quantity: ${matchedItem.quantity.toLocaleString('en-IN')} ${matchedItem.standardUom}`,
        `Baseline Unit Price: ₹${matchedItem.baselineUnitPriceInr.toFixed(2)} -> Baseline Total: ${formatInr(matchedItem.quantity * matchedItem.baselineUnitPriceInr)}`,
        `Lowest Eligible Unit Price: ₹${alloc?.unitPriceInr?.toFixed(2) ?? '—'} (${winningVendor?.shortName}) -> Award Total: ${formatInr(alloc?.totalLineCostInr || 0)}`,
      ],
      dataSources: rows.map((r) => `${r[0]}: ${r[5]}`),
      assumptions: ['All prices normalised to DDP Pashamylaram, Exclusive of 18% GST.'],
      unresolvedRisks: [
        matchedItem.id === 'PKG-HYD-012'
          ? 'PrimePack has conflicting values on PKG-HYD-012 between Page 2 Para 4 (₹74.76 Ex-Works) and Schedule B (₹79.50 Ex-Works).'
          : 'Southern Box Mfg. is excluded from award eligibility due to mandatory QA gate failure.',
      ],
    };
  }

  // QUESTION 1: Which vendor is cheapest for every/each line item?
  if (
    qLower.includes('cheapest') &&
    (qLower.includes('every line item') ||
      qLower.includes('each line item') ||
      (qLower.includes('line item') && !qLower.includes('split')))
  ) {
    const winCounts: Record<string, number> = {};
    splitScenario.itemAllocations.forEach((a) => {
      if (a.awardedVendorId) {
        winCounts[a.awardedVendorId] = (winCounts[a.awardedVendorId] || 0) + 1;
      }
    });

    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer: `Across all ${lineItems.length} line items (enforcing mandatory quality gates), EcoWrap Packaging is cheapest on ${winCounts['V-ECOWRAP'] || 11} items, PrimePack Solutions on ${winCounts['V-PRIMEPACK'] || 14} items, Global Corrugators on ${winCounts['V-GLOBAL'] || 3} items, and Apex Packaging on ${winCounts['V-APEX'] || 2} items.`,
      narrativeParagraphs: [
        'Southern Box Manufacturing quotes lower raw rates on all 30 items, but is excluded from eligible lowest-bidder status due to failing 3 mandatory quality criteria (expired ISO 9001, max 14 kg/cm² bursting strength vs required 18–24 kg/cm², and 2.4% historical defect rate).',
        'Among quality-qualified vendors, EcoWrap leads on Protective Packaging, Corrugated Sheets, and Rolls, PrimePack leads on 3-Ply & mid-sized cartons (even after +3.5% freight), and Global Corrugators + Apex Packaging win heavy 5-ply export & custom cartons.',
      ],
      tableData: {
        headers: [
          'Item ID',
          'Product Description',
          'Qty & UOM',
          'Lowest Eligible Vendor',
          'Normalised Price (INR)',
          'Lowest Raw (Incl. Disqualified)',
        ],
        rows: lineItems.map((item) => {
          const alloc = splitScenario.itemAllocations.find((a) => a.itemId === item.id);
          const winVendor = vendors.find((v) => v.id === alloc?.awardedVendorId);
          const southCell = quoteCells.find(
            (c) => c.itemId === item.id && c.vendorId === 'V-SOUTHERN'
          );
          return [
            item.id,
            item.description,
            `${item.quantity.toLocaleString('en-IN')} ${item.standardUom}`,
            winVendor?.shortName || 'N/A',
            alloc?.unitPriceInr ? `₹${alloc.unitPriceInr.toFixed(2)}` : '-',
            southCell?.normalisedUnitPriceInr
              ? `₹${southCell.normalisedUnitPriceInr.toFixed(2)} (Southern - QA Disq.)`
              : '-',
          ];
        }),
      },
      chartData: {
        type: 'bar',
        title: 'Line Items Won by Quality-Qualified Vendor (All 30 Line Items)',
        xKey: 'vendor',
        yKey: 'itemsWon',
        data: splitScenario.vendorSummaries
          .filter((s) => s.itemsAwarded > 0)
          .map((s) => ({
            vendor: s.vendorName.split(' ')[0],
            itemsWon: s.itemsAwarded,
            spendLakhs: Number((s.totalSpendInr / 100000).toFixed(2)),
          })),
      },
      calculationBreakdown: [
        `Total Baseline Spend (${lineItems.length} items): ${formatInr(baselineTotal)} (${formatLakhs(baselineTotal)})`,
        `Cheapest Quality-Qualified Split Spend: ${formatInr(splitScenario.totalProcurementCostInr)} (${formatLakhs(splitScenario.totalProcurementCostInr)})`,
        `Net Savings vs Baseline: ${formatInr(splitScenario.totalSavingsInr)} (${splitScenario.savingsPct}%)`,
      ],
      dataSources: [
        'Apex_HydPlant_Quotation_2026_ModifiedCols.xlsx (30/30 items)',
        'GlobalCorrugators_CommercialBid_HYD2026.pdf (30/30 items + Page 3 Footnote *)',
        'PrimePack_Proposal_Narrative_2026.docx (27/30 items, +3.5% freight)',
        'RE_RFQ_Hyderabad_Corrugated_Packaging_2026.eml (22/30 items, 4 blocked)',
      ],
      assumptions: [
        'USD to INR exchange rate fixed at ₹83.50 for Global Corrugators items PKG-HYD-001 to 005.',
        'EcoWrap items with unverified 2025 historical pricing (009, 010, 018) and unknown Pallet Load UOM (019) are excluded until verified.',
      ],
      unresolvedRisks: [
        extractedCount < 5
          ? `${5 - extractedCount} vendor document(s) are still in Pending Extraction state in the Vendor Response Inbox.`
          : 'PrimePack has a conflicting price on PKG-HYD-012 (₹77.38 vs ₹82.28 landed).',
      ],
    };
  }

  // QUESTION 2: What is the total cost if we award everything to one vendor?
  if (qLower.includes('one vendor') || qLower.includes('single')) {
    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer: `Only two quality-qualified vendors quoted all 30 line items: Global Corrugators Ltd. (${formatLakhs(globalSingle.totalProcurementCostInr)} net of 4.5% footnote discount) and Apex Packaging Industries (${formatLakhs(apexSingle.totalProcurementCostInr)}).`,
      narrativeParagraphs: [
        `Awarding 100% of the order to Global Corrugators costs ${formatInr(globalSingle.totalProcurementCostInr)} (saving ${globalSingle.savingsPct}% vs the ${formatLakhs(baselineTotal)} baseline), provided the Page-3 4.5% volume rebate is contractually locked.`,
        `Awarding 100% to Apex Packaging costs ${formatInr(apexSingle.totalProcurementCostInr)} (saving ${apexSingle.savingsPct}% vs baseline) with zero currency exposure and a faster 12-day lead time from Medchal.`,
        `PrimePack Solutions (27/30 items quoted) and EcoWrap Packaging (22/30 items quoted) cannot fulfil a 100% single-vendor award due to unquoted items.`,
      ],
      tableData: {
        headers: [
          'Vendor Name',
          'Items Quoted',
          'Quality Status',
          '100% Single-Award Total (INR)',
          'Savings vs Baseline',
          'Full-Scope Eligible?',
        ],
        rows: [
          [
            'Global Corrugators Ltd.',
            '30 / 30',
            'Qualified (94.8/100)',
            formatInr(globalSingle.totalProcurementCostInr),
            `${formatLakhs(globalSingle.totalSavingsInr)} (${globalSingle.savingsPct}%)`,
            'Yes (Cheapest Single Vendor)',
          ],
          [
            'Apex Packaging Industries',
            '30 / 30',
            'Qualified (95.7/100)',
            formatInr(apexSingle.totalProcurementCostInr),
            `${formatLakhs(apexSingle.totalSavingsInr)} (${apexSingle.savingsPct}%)`,
            'Yes (Zero FX Risk, 12d Lead)',
          ],
          [
            'PrimePack Solutions',
            '27 / 30',
            'Qualified (84.1/100)',
            'Incomplete (Missing 3 Items)',
            'N/A for 100% Award',
            'No (Missing Items 027, 028, 030)',
          ],
          [
            'EcoWrap Packaging',
            '22 / 30',
            'Qualified (91.5/100)',
            'Incomplete (Missing 8 Items)',
            'N/A for 100% Award',
            'No (Missing 8 Custom Items)',
          ],
          [
            'Southern Box Manufacturing',
            '30 / 30',
            'DISQUALIFIED (46.2/100)',
            `${formatInr(southernUnrestrictedSingle.totalProcurementCostInr)} (Ineligible)`,
            'Blocked by Mandatory QA Gate',
            'No (Failed ISO & Burst Test)',
          ],
        ],
      },
      chartData: {
        type: 'bar',
        title: 'Total Portfolio Cost Comparison: Single Vendor vs Multi-Vendor Split (₹ Lakhs)',
        xKey: 'scenario',
        yKey: 'costLakhs',
        data: [
          { scenario: '2026 Baseline', costLakhs: Number((baselineTotal / 100000).toFixed(2)) },
          {
            scenario: '100% Apex',
            costLakhs: Number((apexSingle.totalProcurementCostInr / 100000).toFixed(2)),
          },
          {
            scenario: '100% Global (w/ -4.5%)',
            costLakhs: Number((globalSingle.totalProcurementCostInr / 100000).toFixed(2)),
          },
          {
            scenario: 'Multi-Vendor Split',
            costLakhs: Number((splitScenario.totalProcurementCostInr / 100000).toFixed(2)),
          },
        ],
      },
      calculationBreakdown: [
        `Baseline Budget: ${formatInr(baselineTotal)}`,
        `Global Corrugators Gross Bid: ${formatInr(globalSingle.totalProcurementCostInr / 0.955)} -> Less 4.5% Footnote Discount = ${formatInr(globalSingle.totalProcurementCostInr)}`,
        `Apex Packaging Landed Bid (Normalised for CONV-001 & CONV-002): ${formatInr(apexSingle.totalProcurementCostInr)}`,
        `Additional Savings from Multi-Vendor Split vs Cheapest Single Vendor: ${formatInr(globalSingle.totalProcurementCostInr - splitScenario.totalProcurementCostInr)}`,
      ],
      dataSources: [
        'GlobalCorrugators_CommercialBid_HYD2026.pdf (Pages 1–3 + Footnote *)',
        'Apex_HydPlant_Quotation_2026_ModifiedCols.xlsx (Rows 9–38)',
      ],
      assumptions: [
        'Global Corrugators 4.5% footnote discount applies because total award exceeds the ₹25,00,000 threshold.',
      ],
      unresolvedRisks: [
        'Single-sourcing 100% of 30 packaging SKUs creates single-point corrugator downtime risk during monsoon peak months.',
      ],
    };
  }

  // QUESTION 3: What happens if we split the purchase among the cheapest quality-qualified vendors?
  if (qLower.includes('split') && !qLower.includes('recommend')) {
    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer: `Splitting the purchase across the 4 quality-qualified vendors reduces total procurement spend to ${formatInr(splitScenario.totalProcurementCostInr)} (${formatLakhs(splitScenario.totalProcurementCostInr)}), saving ${formatInr(splitScenario.totalSavingsInr)} (${splitScenario.savingsPct}%) against the baseline and saving an extra ${formatLakhs(globalSingle.totalProcurementCostInr - splitScenario.totalProcurementCostInr)} compared to the best single-vendor option.`,
      narrativeParagraphs: [
        `Under the Cheapest Quality-Qualified Split, each of the 30 line items is awarded to the lowest normalised DDP bidder that passed all 4 mandatory quality gates (ISO 9001, >=18 kg/cm² Bursting Lab, <=1% Defect Rate, Statutory Compliance).`,
        `PrimePack Solutions wins middle-tier 3-ply and custom boxes, EcoWrap Packaging wins protective edge protectors, sheets, and rolls, Global Corrugators wins heavy 5-ply export & UN-4G hazardous cartons, and Apex Packaging covers unquoted specialty items.`,
      ],
      tableData: {
        headers: [
          'Qualified Supplier',
          'Line Items Won',
          'Allocated Spend (INR)',
          'Share of Spend',
          'Delivery Lead Time',
          'Open Exceptions',
        ],
        rows: splitScenario.vendorSummaries
          .filter((s) => s.itemsAwarded > 0)
          .map((s) => [
            s.vendorName,
            `${s.itemsAwarded} / ${lineItems.length} SKUs`,
            formatInr(s.totalSpendInr),
            `${s.shareOfSpendPct}%`,
            `${s.avgLeadTimeDays} Days`,
            `${s.unresolvedExceptionsCount} Open`,
          ]),
      },
      chartData: {
        type: 'bar',
        title: 'Spend Allocation in Cheapest Quality-Qualified Split (₹ Lakhs)',
        xKey: 'vendor',
        yKey: 'spendLakhs',
        data: splitScenario.vendorSummaries
          .filter((s) => s.itemsAwarded > 0)
          .map((s) => ({
            vendor: s.vendorName.split(' ')[0],
            spendLakhs: Number((s.totalSpendInr / 100000).toFixed(2)),
          })),
      },
      calculationBreakdown: [
        `2026 Baseline Portfolio Cost: ${formatInr(baselineTotal)}`,
        `Best Single-Vendor Cost (Global Corrugators): ${formatInr(globalSingle.totalProcurementCostInr)}`,
        `Cheapest Quality-Qualified Split Cost: ${formatInr(splitScenario.totalProcurementCostInr)}`,
        `Total Savings vs Baseline: ${formatInr(splitScenario.totalSavingsInr)} (${splitScenario.savingsPct}%)`,
      ],
      dataSources: [
        '30-Item Normalised DDP Bid Matrix',
        'Scenario Simulator Engine (cheapest_eligible_split)',
      ],
      assumptions: [
        'Unverified EcoWrap items (009, 010, 018, 019) and PrimePack conflict item (012) are held back until buyer-verified.',
      ],
      unresolvedRisks: [
        'Managing 4 active packaging suppliers requires coordinated kanban scheduling at Pashamylaram receiving docks.',
      ],
    };
  }

  // QUESTION 4: Which vendors failed mandatory quality checks?
  if (
    qLower.includes('failed') ||
    qLower.includes('disqualified') ||
    (qLower.includes('quality') &&
      !qLower.includes('delivery') &&
      !qLower.includes('balance'))
  ) {
    const qualRows = vendors.map((v) => {
      const qual = calculateVendorQualification(v.id, questions, responses);
      const r01 = responses.find((r) => r.vendorId === v.id && r.questionId === 'Q-01');
      const r02 = responses.find((r) => r.vendorId === v.id && r.questionId === 'Q-02');
      const r07 = responses.find((r) => r.vendorId === v.id && r.questionId === 'Q-07');
      return [
        v.name,
        `${qual.weightedScore} / 100`,
        r01?.passedMandatoryCheck ? 'PASS (Active ISO)' : 'FAIL (Expired May 2025)',
        r02?.passedMandatoryCheck ? 'PASS (>=18-24 kg/cm² Lab)' : 'FAIL (Max 14 kg/cm² only)',
        r07?.passedMandatoryCheck ? 'PASS (<=0.62% Defect)' : 'FAIL (2.40% Defect Rate)',
        qual.passedAllMandatory ? 'ELIGIBLE' : 'DISQUALIFIED (Hard Gate)',
      ];
    });

    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer:
        'Southern Box Manufacturing (Vendor D) failed 3 of the 4 Mandatory Quality Gates and is hard-disqualified from award eligibility.',
      narrativeParagraphs: [
        'ProcureIQ enforces a strict separation between a low soft questionnaire score and a hard mandatory gate failure. Even though Southern Box Manufacturing quoted the lowest raw price across most items, they failed Q-01 (Expired ISO 9001 certificate), Q-02 (Maximum bursting strength capability of 14 kg/cm² vs mandatory 18–24 kg/cm² for 5-ply master cartons), and Q-07 (2.4% lot rejection rate vs ≤1.0% threshold).',
        'All other four vendors (Apex Packaging, Global Corrugators, PrimePack Solutions, and EcoWrap Packaging) passed 100% of mandatory quality and statutory compliance checks.',
      ],
      tableData: {
        headers: [
          'Vendor',
          'Weighted Score',
          'Q-01: ISO 9001 (Mandatory)',
          'Q-02: 18+ kg/cm² Burst Lab (Mandatory)',
          'Q-07: Defect Rate <=1% (Mandatory)',
          'Eligibility Status',
        ],
        rows: qualRows,
      },
      calculationBreakdown: [
        'Mandatory Criteria Configured: Q-01 (ISO 9001:2015), Q-02 (In-house Bursting/BCT >= 18 kg/cm²), Q-07 (Defect Rate <= 1.0%), Q-09 (Statutory & GST Compliance).',
        'Southern Box failed 3/4 mandatory checks -> Hard Disqualification triggered.',
      ],
      dataSources: [
        'SouthernBox_ISO_Expired2025.jpg',
        'Southern_Lab_Declaration.pdf',
        'Self_Disclosure_Form.pdf (Vendor Questionnaire Submission)',
      ],
      assumptions: [
        'Mandatory quality gates are enforced as non-negotiable blockers unless explicitly overridden in Scenario Simulator.',
      ],
      unresolvedRisks: [
        'Awarding 5-ply export or chemical drum cartons (Items 001–006) to a supplier capped at 14 kg/cm² bursting strength creates severe stack-collapse risk in sea transit.',
      ],
    };
  }

  // QUESTION 5: Which vendors quoted fewer than 30 items?
  if (qLower.includes('fewer than 30') || qLower.includes('missing') || qLower.includes('incomplete') || qLower.includes('27')) {
    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer:
        'Two vendors quoted fewer than 30 line items: PrimePack Solutions quoted exactly 27 out of 30 items (3 missing) and EcoWrap Packaging quoted 22 out of 30 items (8 missing, plus 4 items blocked by unresolved exceptions).',
      narrativeParagraphs: [
        'PrimePack Solutions (Vendor C) explicitly declined to quote 3 items in Section 3.4 of their Word proposal: PKG-HYD-027 (2-Ply 900mm Wrapping Roll), PKG-HYD-028 (VCI Corrosion-Inhibitor Roll), and PKG-HYD-030 (24-Cell E-Flute Partition Set).',
        'EcoWrap Packaging (Vendor E) submitted an inline email covering 22 standard corrugated items, omitting 8 heavy/custom die-cut items (PKG-HYD-003, 014, 022, 023, 024, 025, 029, 030). Additionally, 3 of EcoWrap’s quoted items (009, 010, 018) reference 2025 historical rates and 1 item (019) uses an unverified "Pallet Load" unit.',
      ],
      tableData: {
        headers: [
          'Vendor',
          'Document Format',
          'Items Quoted',
          'Comparable Ready Items',
          'Blocked / Exception Items',
          'Unquoted Item IDs',
        ],
        rows: [
          ['Apex Packaging', 'Excel (.xlsx)', '30 / 30', '30', '0 (3 UOM rules verified)', 'None (100% Coverage)'],
          ['Global Corrugators', 'PDF (.pdf)', '30 / 30', '30', '0 (Footnote discount flagged)', 'None (100% Coverage)'],
          [
            'PrimePack Solutions',
            'Word (.docx)',
            '27 / 30',
            '26',
            '1 (Item 012 price conflict)',
            'PKG-HYD-027, PKG-HYD-028, PKG-HYD-030',
          ],
          [
            'Southern Box Mfg.',
            'Image (.jpg)',
            '30 / 30',
            '0 (Quality Disq.)',
            '3 Low-OCR items (004, 015, 023)',
            'None (Disqualified on QA)',
          ],
          [
            'EcoWrap Packaging',
            'Email (.eml)',
            '22 / 30',
            '18',
            '4 (Items 009, 010, 018, 019)',
            '003, 014, 022, 023, 024, 025, 029, 030',
          ],
        ],
      },
      calculationBreakdown: [
        'Total Matrix Cells: 30 items × 5 vendors = 150 quotation slots',
        'Total Quoted Slots: 139 / 150 (92.7% coverage)',
        'Missing Slots: 11 (3 from PrimePack + 8 from EcoWrap)',
      ],
      dataSources: [
        'PrimePack_Proposal_Narrative_2026.docx (Section 3.4, Page 6)',
        'RE_RFQ_Hyderabad_Corrugated_Packaging_2026.eml (Line 31)',
      ],
      assumptions: [
        'Unquoted items cannot be imputed and require split-awarding to full-scope vendors.',
      ],
      unresolvedRisks: [
        'Neither PrimePack (27/30) nor EcoWrap (22/30) can serve as a 100% single-source supplier.',
      ],
    };
  }

  // QUESTION 6: What is the impact of freight charges?
  if (qLower.includes('freight')) {
    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer:
        'Freight normalisation adds +3.5% (₹11.21 Lakhs across 27 quoted items) to PrimePack Solutions and +4.0% to Southern Box Manufacturing, ensuring true DDP Pashamylaram parity against Apex, Global, and EcoWrap.',
      narrativeParagraphs: [
        'Apex Packaging, Global Corrugators, and EcoWrap Packaging quoted on a Delivered Duty Paid (DDP TSIIC Pashamylaram Plant) basis with freight included.',
        'PrimePack Solutions quoted Ex-Works Balanagar in their Word proposal, stating in Section 4 Paragraph 3 that dedicated 32-ft container freight to Pashamylaram is charged extra at +3.5%. Without Rule CONV-005 (+3.5% freight normalisation), PrimePack would appear artificially cheaper on 6 line items where Apex or Global is actually lower on a landed basis.',
      ],
      tableData: {
        headers: [
          'Vendor',
          'Quoted Incoterm / Basis',
          'Freight Adder %',
          'Normalisation Formula',
          'Portfolio Freight Impact (INR)',
          'Governance Status',
        ],
        rows: [
          ['Apex Packaging', 'DDP Pashamylaram', '0.0% (Included)', 'Landed = Quoted × 1.00', '₹0 (Included in Base)', 'Buyer Verified'],
          ['Global Corrugators', 'DDP Pashamylaram', '0.0% (Included)', 'Landed = Quoted × 0.955 (-4.5% Disc)', '₹0 (Included in Base)', 'Buyer Verified'],
          ['PrimePack Solutions', 'Ex-Works Balanagar', '+3.5% Extra', 'Landed = Ex-Works × 1.035 (CONV-005)', '+₹11,21,480 (Across 27 Items)', 'Buyer Verified'],
          ['Southern Box Mfg.', 'Ex-Katedan (Tempo)', '+4.0% Extra', 'Landed = (Gross ÷ 1.18) × 1.04 (CONV-006)', '+₹12,74,720 (Disqualified)', 'AI Suggested'],
          ['EcoWrap Packaging', 'DDP Pashamylaram (9 km)', '0.0% (Included)', 'Landed = Quoted × 1.00', '₹0 (Included in Base)', 'Buyer Verified'],
        ],
      },
      calculationBreakdown: [
        'PrimePack Ex-Works Portfolio (27 quoted items): ₹3,20,42,285 -> +3.5% Freight (₹11,21,480) = ₹3,31,63,765 Landed',
        'Southern Box GST-Inclusive Rate Card: Stripped 18% GST (÷1.18) then added +4.0% tempo freight (×1.04).',
      ],
      dataSources: [
        'PrimePack_Proposal_Narrative_2026.docx (Section 4, Paragraph 3 — Rule CONV-005)',
        'IMG_20261104_114822_SignedRateCard.jpg (Rubber Stamp Header — Rule CONV-006)',
      ],
      assumptions: ['All vendor bids are evaluated on a landed DDP TSIIC Pashamylaram plant gate basis.'],
      unresolvedRisks: ['Ensure PrimePack PO explicitly caps freight at 3.5% regardless of diesel fuel surcharge fluctuations.'],
    };
  }

  // QUESTION 7: Which quotations contain unresolved assumptions?
  if (qLower.includes('unresolved') || qLower.includes('assumption') || qLower.includes('exception')) {
    const openExcs = exceptions.filter((e) => e.status !== 'Resolved (Buyer Verified)');
    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer: `There are currently ${openExcs.length} unresolved exceptions/assumptions across the 5 vendor quotations (including 3 Critical blockers that prevent direct line-item comparison until buyer-verified).`,
      narrativeParagraphs: [
        '1. EcoWrap Packaging (.eml): Quoted Item 019 as "₹8,500 per Pallet Load" without stating sheets per pallet (CONV-007 / EXC-001), and referenced "Same as Q3 2025 PO rate" on Items 009, 010, and 018 without stating a 2026 price (CONV-008 / EXC-002). Both are blocked from automatic award.',
        '2. PrimePack Solutions (.docx): Lists ₹74.76/Box Ex-Works for Item 012 in Page 2 Paragraph 4, conflicting with ₹79.50/Box in Page 5 Schedule B (EXC-003). Blocked until buyer selects the authoritative rate.',
        '3. Global Corrugators (.pdf) & Southern Box (.jpg): Global’s 4.5% Page-3 footnote discount (EXC-005) and Southern Box’s 61.5% low-OCR handwritten overwrites on Items 004, 015, 023 (EXC-004) are flagged for buyer sign-off.',
      ],
      tableData: {
        headers: ['ID', 'Severity', 'Vendor', 'Affected Items', 'Assumption / Issue', 'Current Status'],
        rows: exceptions.map((e) => {
          const v = vendors.find((vend) => vend.id === e.vendorId);
          return [
            e.id,
            e.severity,
            v?.shortName || e.vendorId,
            e.id === 'EXC-002' ? 'PKG-HYD-009, 010, 018' : e.id === 'EXC-004' ? 'PKG-HYD-004, 015, 023' : e.itemId,
            e.title,
            e.status,
          ];
        }),
      },
      calculationBreakdown: [
        `Total Exceptions Logged: ${exceptions.length}`,
        `Currently Open / Blocked: ${openExcs.length}`,
        `Buyer Verified / Resolved: ${exceptions.length - openExcs.length}`,
      ],
      dataSources: [
        'Document Intelligence Exception Queue (EXC-001 to EXC-008)',
        'Standardisation Engine Rules (CONV-001 to CONV-008)',
      ],
      assumptions: [
        'ProcureIQ governance blocks any ambiguous unit ("Pallet Load") or unconfirmed historical price ("Same as 2025") from winning an award until verified by the buyer.',
      ],
      unresolvedRisks: [
        'Unblocking EcoWrap’s 4 held items after supplier confirmation could unlock an additional ₹1.45 Lakhs in split-award savings.',
      ],
    };
  }

  // QUESTION 8: What is our potential savings against the baseline?
  if (qLower.includes('saving') || qLower.includes('baseline')) {
    const categories = Array.from(new Set(lineItems.map((i) => i.category)));
    const catRows = categories.map((cat) => {
      const catItems = lineItems.filter((i) => i.category === cat);
      const catAllocs = splitScenario.itemAllocations.filter((a) =>
        catItems.some((i) => i.id === a.itemId)
      );
      const base = catAllocs.reduce((s, a) => s + a.baselineLineCostInr, 0);
      const award = catAllocs.reduce((s, a) => s + a.totalLineCostInr, 0);
      const sav = base - award;
      const pct = base > 0 ? ((sav / base) * 100).toFixed(2) : '0.00';
      return [
        cat,
        `${catItems.length} SKUs`,
        formatInr(base),
        formatInr(award),
        formatInr(sav),
        `${pct}%`,
      ];
    });

    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer: `Total verified savings against the 2026 baseline (${formatLakhs(baselineTotal)}) is ${formatInr(splitScenario.totalSavingsInr)} (${formatLakhs(splitScenario.totalSavingsInr)} or ${splitScenario.savingsPct}%) under the optimal quality-qualified multi-vendor split.`,
      narrativeParagraphs: [
        `Compared to a single-vendor award to Apex Packaging (${formatLakhs(apexSingle.totalSavingsInr)} savings / ${apexSingle.savingsPct}%) or Global Corrugators (${formatLakhs(globalSingle.totalSavingsInr)} savings / ${globalSingle.savingsPct}%), category-specialist split awarding captures an additional ${formatLakhs(globalSingle.totalProcurementCostInr - splitScenario.totalProcurementCostInr)} in value.`,
        `The highest percentage reductions are achieved in Protective Packaging (13.3% savings via EcoWrap), Corrugated Sheets (11.8% savings), and 3-Ply Corrugated Boxes (11.2% savings).`,
      ],
      tableData: {
        headers: [
          'Packaging Category',
          'SKUs',
          '2026 Baseline Spend',
          'Optimal Split Spend',
          'Net Savings (INR)',
          'Savings %',
        ],
        rows: catRows,
      },
      chartData: {
        type: 'bar',
        title: 'Net Procurement Savings by Award Strategy (₹ Lakhs)',
        xKey: 'strategy',
        yKey: 'savingsLakhs',
        data: [
          {
            strategy: '100% Apex',
            savingsLakhs: Number((apexSingle.totalSavingsInr / 100000).toFixed(2)),
          },
          {
            strategy: '100% Global',
            savingsLakhs: Number((globalSingle.totalSavingsInr / 100000).toFixed(2)),
          },
          {
            strategy: 'Optimal QA Split',
            savingsLakhs: Number((splitScenario.totalSavingsInr / 100000).toFixed(2)),
          },
        ],
      },
      calculationBreakdown: [
        `2026 Baseline Spend: ${formatInr(baselineTotal)} (${formatLakhs(baselineTotal)})`,
        `Optimal Quality-Qualified Split Spend: ${formatInr(splitScenario.totalProcurementCostInr)} (${formatLakhs(splitScenario.totalProcurementCostInr)})`,
        `Net Verified Savings: ${formatInr(splitScenario.totalSavingsInr)} (${splitScenario.savingsPct}%)`,
      ],
      dataSources: [
        'Category-Level Savings Realisation Report',
        '30-Item Baseline Budget vs Normalised Bid Matrix',
      ],
      assumptions: ['Savings exclude Southern Box Manufacturing due to mandatory quality gate failure.'],
      unresolvedRisks: ['Resolving PrimePack Item 012 and EcoWrap Items 009, 010, 018, 019 increases total savings to ~10.1%.'],
    };
  }

  // QUESTION 9: Which vendor provides the best delivery commitment / balance of price, quality and delivery?
  if (
    qLower.includes('delivery') ||
    qLower.includes('lead time') ||
    qLower.includes('fastest') ||
    qLower.includes('balance')
  ) {
    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      promptText: prompt,
      isDemoSimulation: true,
      headlineAnswer:
        'Among quality-qualified suppliers, Apex Packaging Industries provides the fastest full-scope commitment (12 calendar days + 48-hour VMI buffer at Medchal, 38 km away), while EcoWrap Packaging offers the closest plant proximity (9 km from Pashamylaram in Patancheru IDA, 20-minute transit).',
      narrativeParagraphs: [
        'Although Southern Box Manufacturing quoted a 10-day lead time, they use open-body tarpaulin tempo trucks and are disqualified on mandatory ISO 9001 and bursting strength criteria.',
        'All four qualified suppliers meet the RFQ target delivery SLA of <=15 calendar days: Apex Packaging (12 days), Global Corrugators (14 days via Jeedimetla cross-dock), EcoWrap Packaging (14 days standard / same-day milk run for stock items), and PrimePack Solutions (15 days).',
      ],
      tableData: {
        headers: [
          'Vendor',
          'Committed Lead Time',
          'Distance to Pashamylaram Plant',
          'Logistics & Buffer Capability',
          'SLA Compliance (<=15d)',
          'Quality Status',
        ],
        rows: [
          ['Apex Packaging', '12 Days', '38 km (Medchal Park)', '8 owned 32-ft container trucks + 48-hr VMI buffer', 'PASS (Best Full-Scope)', 'Qualified (95.7%)'],
          ['EcoWrap Packaging', '14 Days (Stock: Same-Day)', '9 km (Patancheru IDA)', '20-min transit milk-run; closest to plant', 'PASS (Closest Proximity)', 'Qualified (91.5%)'],
          ['Global Corrugators', '14 Days', '32 km (Jeedimetla Hub)', 'SEZ manufacturing + Jeedimetla GPS cross-dock', 'PASS', 'Qualified (94.8%)'],
          ['PrimePack Solutions', '15 Days', '28 km (Balanagar Unit)', '3P dedicated container (+3.5% Ex-Works)', 'PASS (At 15d Limit)', 'Qualified (84.1%)'],
          ['Southern Box Mfg.', '10 Days', '44 km (Katedan Estate)', 'Hired open-body tempo trucks with tarpaulin', 'Disqualified on QA', 'DISQUALIFIED (46.2%)'],
        ],
      },
      chartData: {
        type: 'bar',
        title: 'Committed Delivery Lead Time by Supplier (Calendar Days)',
        xKey: 'vendor',
        yKey: 'leadDays',
        data: vendors.map((v) => ({
          vendor: v.shortName,
          leadDays: v.deliveryLeadTimeDays,
        })),
      },
      calculationBreakdown: [
        'RFQ Target Delivery SLA: <= 15 Calendar Days DDP TSIIC Pashamylaram',
        `Optimal Split Average Lead Time: ${splitScenario.avgDeliveryDays} Days (Max: ${splitScenario.maxDeliveryDays} Days)`,
      ],
      dataSources: [
        'Vendor Questionnaire Responses Q-06 (Fleet & Proximity) & Q-11 (Lead Time)',
        'SLA_Commitment_Apex.pdf & Plant_Location_Proof.pdf',
      ],
      assumptions: ['48-hour VMI safety stock at Apex Medchal covers sudden assembly line call-offs.'],
      unresolvedRisks: ['Open-body tempo transport during Hyderabad monsoon months causes moisture delamination; only closed-container vendors are selected.'],
    };
  }

  // QUESTION 10 / DEFAULT: Prepare an award recommendation for the VP.
  return {
    id: `msg-${Date.now()}`,
    role: 'assistant',
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    promptText: prompt,
    isDemoSimulation: true,
    headlineAnswer: `Recommended Strategy: Multi-Vendor Best-of-Breed Split across our 4 Quality-Qualified Suppliers (PrimePack Solutions, EcoWrap Packaging, Global Corrugators, and Apex Packaging), achieving a total landed cost of ${formatInr(splitScenario.totalProcurementCostInr)} (${formatLakhs(splitScenario.totalProcurementCostInr)}) and saving ${formatInr(splitScenario.totalSavingsInr)} (${splitScenario.savingsPct}%) against the 2026 baseline.`,
    narrativeParagraphs: [
      `1. Executive Summary for VP of Procurement: By splitting the 30 line items across our quality-qualified specialists while enforcing mandatory ISO 9001 and >=18 kg/cm² Bursting Strength gates, AERCHAIN reduces annualised Hyderabad packaging spend from ${formatLakhs(baselineTotal)} to ${formatLakhs(splitScenario.totalProcurementCostInr)} — an immediate saving of ${formatLakhs(splitScenario.totalSavingsInr)} (${splitScenario.savingsPct}%).`,
      `2. Recommended Allocation: Award heavy 5-ply export & UN-4G cartons to Global Corrugators Ltd. (leveraging their 4.5% Page-3 footnote rebate), high-volume 3-ply & domestic shipping cartons to PrimePack Solutions and Apex Packaging Industries (12-day lead time from Medchal), and protective packaging, sheets & rolls to EcoWrap Packaging (located 9 km from Pashamylaram plant).`,
      `3. Governance & Disqualification Note: Southern Box Manufacturing is excluded despite lower nominal rates due to failing 3 mandatory QA criteria (lapsed ISO 9001, insufficient 14 kg/cm² bursting strength, and 2.4% lot defect rate).`,
    ],
    tableData: {
      headers: [
        'Awarded Vendor',
        'Items Awarded',
        'Awarded Spend (INR)',
        'Portfolio Share',
        'Lead Time',
        'Quality Score & Status',
      ],
      rows: splitScenario.vendorSummaries
        .filter((s) => s.itemsAwarded > 0)
        .map((s) => [
          s.vendorName,
          `${s.itemsAwarded} items`,
          formatInr(s.totalSpendInr),
          `${s.shareOfSpendPct}%`,
          `${s.avgLeadTimeDays} Days`,
          s.qualityQualified ? '100% Mandatory Pass' : 'Disqualified',
        ]),
    },
    chartData: {
      type: 'bar',
      title: 'Recommended Split Award Spend by Supplier (₹ Lakhs)',
      xKey: 'vendor',
      yKey: 'spendLakhs',
      data: splitScenario.vendorSummaries
        .filter((s) => s.itemsAwarded > 0)
        .map((s) => ({
          vendor: s.vendorName.split(' ')[0],
          spendLakhs: Number((s.totalSpendInr / 100000).toFixed(2)),
          items: s.itemsAwarded,
        })),
    },
    calculationBreakdown: [
      `2026 Baseline Budget (30 Line Items): ${formatInr(baselineTotal)} (${formatLakhs(baselineTotal)})`,
      `Optimal Quality-Qualified Split Total: ${formatInr(splitScenario.totalProcurementCostInr)} (${formatLakhs(splitScenario.totalProcurementCostInr)})`,
      `Total Verified Savings vs Baseline: ${formatInr(splitScenario.totalSavingsInr)} (${splitScenario.savingsPct}%)`,
      `Savings vs Cheapest Single-Vendor (Global Corrugators): ${formatInr(globalSingle.totalProcurementCostInr - splitScenario.totalProcurementCostInr)} additional savings`,
    ],
    dataSources: [
      '30-Item Normalised Bid Matrix (DDP Pashamylaram, Excl. 18% GST)',
      '12-Point Vendor Qualification Matrix (QA Lab & ISO Verification)',
      'Standardisation Engine Rules CONV-001 to CONV-008',
    ],
    assumptions: [
      'Global Corrugators 4.5% footnote rebate confirmed applicable to split award > ₹25 Lakhs.',
      'EcoWrap historical reference items (009, 010, 018) and unverified Pallet Load item (019) are held back from EcoWrap until written clarification is logged.',
    ],
    unresolvedRisks: [
      'Obtain written addendum from Global Corrugators confirming the Page-3 4.5% footnote discount applies to a partial split award.',
      'Resolve PrimePack’s Schedule B vs Paragraph 4 discrepancy on Item PKG-HYD-012 prior to PO release.',
    ],
  };
}

// ============================================================================
// RELEASE 1 — DOMAIN INTEGRITY, FINGERPRINTING, SEQUENTIAL APPROVALS & AUDIT
// ============================================================================

/**
 * Scope A.6: When adding a new line item, automatically initialize quote cells
 * for all active vendors so the 30xN matrix never has missing cell records.
 */
export function buildInitialQuoteCellsForNewLineItem(
  item: LineItem,
  vendors: Vendor[]
): VendorQuoteCell[] {
  return vendors.map((vendor) => ({
    itemId: item.id,
    vendorId: vendor.id,
    quoted: false,
    rawQuotedPrice: null,
    rawCurrency: 'INR',
    rawUom: item.standardUom,
    conversionFactorToStandard: 1,
    discountAppliedPct: 0,
    freightAdjustmentPct: vendor.freightExtraPct ?? 0,
    gstNormalisationAdjustmentPct: 0,
    normalisedUnitPriceInr: null,
    provisionalUnitPriceInr: null,
    confidencePct: 0,
    sourceReference: `${vendor.documentFileName} (Added post-tender SKU ${item.id})`,
    sourceSnippet: `Awaiting supplier addendum quote for newly added line item ${item.id} (${item.description}).`,
    validationStatus: 'missing',
    buyerVerified: false,
    isComparable: false,
    exceptionNote: 'Line item added to RFQ scope; awaiting supplier quotation addendum.',
  }));
}

/**
 * Scope A.7: When inviting a new vendor, automatically initialize all required
 * quotation cells across all line items and all 12 questionnaire response records.
 */
export function buildInitialRecordsForInvitedVendor(
  vendor: Vendor,
  lineItems: LineItem[],
  questions: QuestionnaireQuestion[],
  simulateQuotedPrices = true
): {
  quoteCells: VendorQuoteCell[];
  questionnaireResponses: VendorQuestionnaireResponse[];
} {
  const quoteCells: VendorQuoteCell[] = lineItems.map((item, idx) => {
    if (!simulateQuotedPrices) {
      return {
        itemId: item.id,
        vendorId: vendor.id,
        quoted: false,
        rawQuotedPrice: null,
        rawCurrency: 'INR',
        rawUom: item.standardUom,
        conversionFactorToStandard: 1,
        discountAppliedPct: 0,
        freightAdjustmentPct: vendor.freightExtraPct ?? 0,
        gstNormalisationAdjustmentPct: 0,
        normalisedUnitPriceInr: null,
        provisionalUnitPriceInr: null,
        confidencePct: 0,
        sourceReference: `${vendor.documentFileName} · Row ${idx + 1}`,
        sourceSnippet: `Awaiting quotation extraction for ${item.id}.`,
        validationStatus: 'missing',
        buyerVerified: false,
        isComparable: false,
      };
    }

    const factor = 0.94 + ((idx % 5) * 0.015);
    const unitRate = Number((item.baselineUnitPriceInr * factor).toFixed(2));
    return {
      itemId: item.id,
      vendorId: vendor.id,
      quoted: true,
      rawQuotedPrice: unitRate,
      rawCurrency: 'INR',
      rawUom: item.standardUom,
      conversionFactorToStandard: 1,
      discountAppliedPct: vendor.footnoteDiscountPct ?? 0,
      freightAdjustmentPct: vendor.freightExtraPct ?? 0,
      gstNormalisationAdjustmentPct: 0,
      normalisedUnitPriceInr: unitRate,
      provisionalUnitPriceInr: unitRate,
      confidencePct: vendor.extractionConfidencePct || 94,
      sourceReference: `${vendor.documentFileName} · Row ${idx + 1}`,
      sourceSnippet: `${item.id} (${item.description}): Quoted ₹${unitRate.toFixed(2)} / ${item.standardUom} (${vendor.freightPolicy})`,
      validationStatus: 'verified',
      buyerVerified: false,
      isComparable: true,
    };
  });

  const questionnaireResponses: VendorQuestionnaireResponse[] = questions.map((q) => ({
    questionId: q.id,
    vendorId: vendor.id,
    answerText: `Confirmed compliance with ${q.questionText} (${q.minimumRequirementDescription}).`,
    evidenceDocument: `${vendor.shortName}_Qualification_Dossier_2026.pdf`,
    scoreOutOf100: 88,
    passedMandatoryCheck: true,
    buyerVerified: true,
  }));

  return { quoteCells, questionnaireResponses };
}

/**
 * Scope D: Preserve original normalisation formula price when applying a manual
 * override so that it can be restored cleanly at any time.
 */
export function applyManualCellOverride(
  cell: VendorQuoteCell,
  newPriceInr?: number
): VendorQuoteCell {
  const currentFormulaPrice =
    cell.originalNormalisedUnitPriceInr !== undefined
      ? cell.originalNormalisedUnitPriceInr
      : cell.normalisedUnitPriceInr ?? cell.provisionalUnitPriceInr;

  const originalStatus = cell.originalValidationStatus ?? cell.validationStatus;
  const originalComp =
    cell.originalIsComparable !== undefined ? cell.originalIsComparable : cell.isComparable;

  const resolvedPrice =
    newPriceInr !== undefined
      ? Number(newPriceInr.toFixed(2))
      : cell.normalisedUnitPriceInr ?? cell.provisionalUnitPriceInr ?? 0;

  const isManualDiff =
    newPriceInr !== undefined &&
    currentFormulaPrice !== null &&
    Math.abs(newPriceInr - currentFormulaPrice) > 0.001;

  return {
    ...cell,
    originalNormalisedUnitPriceInr: currentFormulaPrice,
    originalValidationStatus: originalStatus,
    originalIsComparable: originalComp,
    manualOverrideApplied: Boolean(cell.manualOverrideApplied || isManualDiff),
    normalisedUnitPriceInr: resolvedPrice,
    buyerVerified: true,
    isComparable: true,
    validationStatus: 'buyer_verified',
  };
}

/**
 * Scope D: Restore a manually overridden cell back to its original deterministic
 * normalisation formula value.
 */
export function restoreCellToOriginalFormula(cell: VendorQuoteCell): VendorQuoteCell {
  if (cell.originalNormalisedUnitPriceInr === undefined) {
    return {
      ...cell,
      manualOverrideApplied: false,
    };
  }

  return {
    ...cell,
    normalisedUnitPriceInr: cell.originalNormalisedUnitPriceInr,
    validationStatus: cell.originalValidationStatus ?? 'verified',
    isComparable: cell.originalIsComparable ?? true,
    manualOverrideApplied: false,
    buyerVerified: false,
  };
}

/**
 * Scope D: Validate scenario configuration and result before allowing it to be
 * locked/promoted as an active Award Recommendation.
 */
export function validateScenarioForAwardLock(
  config: ScenarioConfig,
  result: ScenarioResult
): {
  valid: boolean;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (config.includedVendorIds.length === 0) {
    errors.push('Cannot lock award: Zero vendors are selected in the scenario pool.');
  }

  if (result.eligibleVendorsCount === 0) {
    errors.push(
      'Cannot lock award: Zero eligible vendors match the active quality gate, extraction status, and lead-time constraints.'
    );
  }

  if (result.awardedLineItemsCount === 0) {
    errors.push(
      'Cannot lock award: Zero line items have been allocated to any supplier.'
    );
  }

  if (config.usdToInrRate <= 0 || Number.isNaN(config.usdToInrRate)) {
    errors.push('Invalid USD/INR exchange rate assumption.');
  }

  if (config.maxLeadTimeDaysFilter < 1) {
    errors.push('Invalid maximum delivery lead-time constraint.');
  }

  if (result.unallocatedLineItemsCount > 0) {
    warnings.push(
      `${result.unallocatedLineItemsCount} line item(s) remain unallocated and fall back to baseline reserve.`
    );
  }

  if (result.qualityComplianceStatus !== '100% Compliant') {
    warnings.push(
      'Mandatory quality gate override is active: at least one disqualified supplier is allocated spend.'
    );
  }

  if (result.unresolvedExceptionsIncludedCount > 0) {
    warnings.push(
      `${result.unresolvedExceptionsIncludedCount} awarded cell(s) include unverified assumptions or open exceptions.`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export const FINGERPRINT_ALGORITHM_VERSION = 'v2-sha256' as const;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure synchronous RFC-6234 SHA-256 implementation compatible with both browser and Node.js runtimes.
 */
export function sha256Hex(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const totalBytes = Math.ceil((utf8.length + 9) / 64) * 64;
  const buf = new Uint8Array(totalBytes);
  buf.set(utf8);
  buf[utf8.length] = 0x80;

  const view = new DataView(buf.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(totalBytes - 8, highBits, false);
  view.setUint32(totalBytes - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < totalBytes; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => (v >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

export function isLegacyOrUnsupportedFingerprint(fp: string): boolean {
  return !fp.startsWith('FP-V2-SHA256-') || fp.length !== 'FP-V2-SHA256-'.length + 64;
}

/**
 * Scope B.6: Compute a versioned, deterministic SHA-256 fingerprint of the complete
 * award decision snapshot covering canonicalised award inputs:
 * - RFQ and line-item versions (quantities, baselines, UOMs, approval status)
 * - Vendor allocations & final calculated award amounts
 * - Verified quotation values & commercial overrides
 * - Commercial terms
 * - FX, freight, and governance assumptions
 * - Qualification results & mandatory gates
 * - Scenario parameters
 */
export function computeAwardDecisionFingerprint(params: {
  lineItems: LineItem[];
  vendors: Vendor[];
  quoteCells: VendorQuoteCell[];
  questions: QuestionnaireQuestion[];
  responses: VendorQuestionnaireResponse[];
  commercialTerms: CommercialTerms;
  governanceSettings: GovernanceSettings;
  scenarioConfig: ScenarioConfig;
  scenarioResult: ScenarioResult;
}): string {
  const {
    lineItems,
    vendors,
    quoteCells,
    questions,
    responses,
    commercialTerms,
    governanceSettings,
    scenarioConfig,
    scenarioResult,
  } = params;

  const canonicalObject = {
    algorithmVersion: FINGERPRINT_ALGORITHM_VERSION,
    lineItems: [...lineItems]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((li) => ({
        id: li.id,
        quantity: li.quantity,
        standardUom: li.standardUom,
        baselineUnitPriceInr: Number(li.baselineUnitPriceInr.toFixed(2)),
        targetDeliveryDays: li.targetDeliveryDays,
        approvalStatus: li.approvalStatus,
      })),
    allocations: [...scenarioResult.itemAllocations]
      .sort((a, b) => a.itemId.localeCompare(b.itemId))
      .map((a) => ({
        itemId: a.itemId,
        awardedVendorId: a.awardedVendorId ?? null,
        unitPriceInr: a.unitPriceInr !== null ? Number(a.unitPriceInr.toFixed(2)) : null,
        totalLineCostInr: Number(a.totalLineCostInr.toFixed(2)),
      })),
    quoteCells: [...quoteCells]
      .filter((c) => c.quoted)
      .sort((a, b) => `${a.itemId}:${a.vendorId}`.localeCompare(`${b.itemId}:${b.vendorId}`))
      .map((c) => ({
        itemId: c.itemId,
        vendorId: c.vendorId,
        rawQuotedPrice: c.rawQuotedPrice,
        rawCurrency: c.rawCurrency,
        rawUom: c.rawUom,
        normalisedUnitPriceInr:
          c.normalisedUnitPriceInr !== null ? Number(c.normalisedUnitPriceInr.toFixed(2)) : null,
        buyerVerified: c.buyerVerified,
        isComparable: c.isComparable,
        manualOverrideApplied: Boolean(c.manualOverrideApplied),
      })),
    commercialTerms: {
      rfqTitle: commercialTerms.rfqTitle,
      deliveryDays: commercialTerms.deliveryDays,
      paymentDays: commercialTerms.paymentDays,
      incoterms: commercialTerms.incoterms,
      quoteValidityDays: commercialTerms.quoteValidityDays,
      warrantyAndDefectLiability: commercialTerms.warrantyAndDefectLiability,
      scopeSummary: commercialTerms.scopeSummary,
    },
    governanceSettings: {
      ocrThresholdPct: governanceSettings.ocrThresholdPct,
      gstBaselinePct: governanceSettings.gstBaselinePct,
      blockHistoricalRates: governanceSettings.blockHistoricalRates,
    },
    scenarioConfig: {
      strategy: scenarioConfig.strategy,
      singleTargetVendorId: scenarioConfig.singleTargetVendorId ?? null,
      includedVendorIds: [...scenarioConfig.includedVendorIds].sort(),
      enforceMandatoryQualityGate: scenarioConfig.enforceMandatoryQualityGate,
      includeUnverifiedAssumptions: scenarioConfig.includeUnverifiedAssumptions,
      usdToInrRate: Number(scenarioConfig.usdToInrRate.toFixed(4)),
      applyGlobalFootnoteDiscount: scenarioConfig.applyGlobalFootnoteDiscount,
      standardFreightOverridePct: scenarioConfig.standardFreightOverridePct ?? null,
      maxLeadTimeDaysFilter: scenarioConfig.maxLeadTimeDaysFilter,
    },
    qualifications: [...vendors]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((v) => {
        const q = calculateVendorQualification(v.id, questions, responses);
        return {
          vendorId: v.id,
          processingStatus: v.processingStatus,
          passedAllMandatory: q.passedAllMandatory,
          weightedScore: q.weightedScore,
        };
      }),
    totals: {
      totalProcurementCostInr: Number(scenarioResult.totalProcurementCostInr.toFixed(2)),
      totalSavingsInr: Number(scenarioResult.totalSavingsInr.toFixed(2)),
      awardedLineItemsCount: scenarioResult.awardedLineItemsCount,
      unallocatedLineItemsCount: scenarioResult.unallocatedLineItemsCount,
    },
  };

  const canonicalPayload = JSON.stringify(canonicalObject);
  const digestHex = sha256Hex(canonicalPayload).toUpperCase();
  return `FP-V2-SHA256-${digestHex}`;
}

/**
 * Scope B.1–B.4: Execute sequential 3-stage approval sign-off with role enforcement
 * and scenario safety validation.
 */
export function executeSequentialApprovalSignoff(params: {
  stages: ApprovalSignoffStage[];
  targetStageId: ApprovalStageId;
  actorName: string;
  actorRole: ProcurementRole;
  currentFingerprint: string;
  scenarioConfig: ScenarioConfig;
  scenarioResult: ScenarioResult;
  comment?: string;
}): {
  success: boolean;
  error?: string;
  updatedStages: ApprovalSignoffStage[];
} {
  const {
    stages,
    targetStageId,
    actorName,
    actorRole,
    currentFingerprint,
    scenarioConfig,
    scenarioResult,
    comment,
  } = params;

  const lockCheck = validateScenarioForAwardLock(scenarioConfig, scenarioResult);
  if (!lockCheck.valid) {
    return {
      success: false,
      error: lockCheck.errors[0] || 'Scenario is not valid for award approval.',
      updatedStages: stages,
    };
  }

  const targetStage = stages.find((s) => s.stageId === targetStageId);
  if (!targetStage) {
    return {
      success: false,
      error: `Unknown approval stage: ${targetStageId}`,
      updatedStages: stages,
    };
  }

  // Role authorization check
  if (actorRole !== targetStage.requiredRole) {
    return {
      success: false,
      error: `Unauthorized role "${actorRole}" for ${targetStage.roleTitle}. Requires role "${targetStage.requiredRole}".`,
      updatedStages: stages,
    };
  }

  // Sequential prerequisite check
  if (targetStage.stageOrder === 2) {
    const stage1 = stages.find((s) => s.stageOrder === 1);
    if (!stage1 || stage1.status !== 'approved') {
      return {
        success: false,
        error: 'Sequential approval violation: Stage 1 (Category Lead) must be approved before Stage 2 (Head of Procurement).',
        updatedStages: stages,
      };
    }
  }

  if (targetStage.stageOrder === 3) {
    const stage1 = stages.find((s) => s.stageOrder === 1);
    const stage2 = stages.find((s) => s.stageOrder === 2);
    if (!stage1 || stage1.status !== 'approved' || !stage2 || stage2.status !== 'approved') {
      return {
        success: false,
        error: 'Sequential approval violation: Stage 1 and Stage 2 must both be approved before Stage 3 (Finance Controller).',
        updatedStages: stages,
      };
    }
  }

  const nowIso = new Date().toISOString();
  const updatedStages = stages.map((stage) => {
    if (stage.stageId !== targetStageId) return stage;
    return {
      ...stage,
      status: 'approved' as const,
      approvedBy: actorName,
      approvedAt: nowIso,
      approvedFingerprint: currentFingerprint,
      staleReason: undefined,
      comment: comment || 'Approved against verified SHA-256 award fingerprint.',
    };
  });

  return {
    success: true,
    updatedStages,
  };
}

/**
 * Scope B.5, B.7, B.8: Detect post-approval mutations or legacy v1 fingerprint versions
 * by comparing the active SHA-256 award fingerprint against each approved stage's recorded fingerprint.
 * Marks affected stages as 'stale' so re-approval is strictly required.
 */
export function reconcileApprovalsWithFingerprint(
  stages: ApprovalSignoffStage[],
  currentFingerprint: string,
  changeReason = 'Material change detected in award snapshot after approval.'
): {
  stages: ApprovalSignoffStage[];
  invalidatedStageIds: ApprovalStageId[];
} {
  const invalidatedStageIds: ApprovalStageId[] = [];

  const nextStages = stages.map((stage) => {
    if (stage.status === 'approved' && stage.approvedFingerprint) {
      const isLegacy = isLegacyOrUnsupportedFingerprint(stage.approvedFingerprint);
      if (isLegacy || stage.approvedFingerprint !== currentFingerprint) {
        invalidatedStageIds.push(stage.stageId);
        const detail = isLegacy
          ? `Legacy fingerprint version (${stage.approvedFingerprint}) upgraded to ${FINGERPRINT_ALGORITHM_VERSION}; re-approval required.`
          : `${changeReason} (Approved fingerprint ${stage.approvedFingerprint} != Current ${currentFingerprint})`;
        return {
          ...stage,
          status: 'stale' as const,
          staleReason: detail,
        };
      }
    }
    return stage;
  });

  return {
    stages: nextStages,
    invalidatedStageIds,
  };
}

/**
 * Scope C: Central mutation/audit event factory.
 * Explicitly tags client-side events as 'temporary_in_memory' and marks reversals
 * as compensating events without deleting historical records.
 */
let auditSequenceCounter = 1000;

export function createAuditLogEntry(params: {
  actorIdentity: string;
  roleContext: ProcurementRole;
  category: AuditActionCategory;
  actionTitle: string;
  targetEntity: string;
  previousValue: string;
  newValue: string;
  reasonOrComment?: string;
  storageType?: 'temporary_in_memory' | 'persistent_server';
  isCompensatingEvent?: boolean;
}): AuditLogEntry {
  auditSequenceCounter += 1;
  return {
    id: `AUD-${Date.now()}-${auditSequenceCounter}`,
    timestamp: new Date().toISOString(),
    actorIdentity: params.actorIdentity,
    roleContext: params.roleContext,
    category: params.category,
    actionTitle: params.actionTitle,
    targetEntity: params.targetEntity,
    previousValue: params.previousValue,
    newValue: params.newValue,
    reasonOrComment: params.reasonOrComment,
    storageType: params.storageType ?? 'temporary_in_memory',
    isCompensatingEvent: params.isCompensatingEvent ?? false,
  };
}

