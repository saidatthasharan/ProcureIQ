import { QUESTIONNAIRE_QUESTIONS } from '../../data/seedData.ts';
import {
  parseAndIngestSupplierDocument,
} from '../../services/documentPipeline.ts';
import {
  ApprovalStageId,
  CommercialTerms,
  GovernanceSettings,
  LineItem,
  ProcurementRole,
  ScenarioConfig,
  Vendor,
  VendorQuoteCell,
} from '../../types/procurement.ts';
import { RequestIsolationContext } from '../../types/sandbox.ts';
import {
  buildInitialQuoteCellsForNewLineItem,
  buildInitialRecordsForInvitedVendor,
  calculateVendorQualification,
  computeAwardDecisionFingerprint,
  createAuditLogEntry,
  DEFAULT_GOVERNANCE_SETTINGS,
  evaluateScenario,
  executeSequentialApprovalSignoff,
  getEffectiveCellPriceInr,
  INITIAL_APPROVAL_STAGES,
  reconcileApprovalsWithFingerprint,
  sha256Hex,
  validateScenarioForAwardLock,
} from '../../services/procurementEngine.ts';
import { IDatabaseAdapter } from '../database/supabaseAdapter.ts';
import { ApiError } from '../middleware/errorHandler.ts';
import {
  AwardRecommendationEntity,
  DocumentExtractionJobEntity,
  ExtractedQuotationEntity,
  IPhaseF2RepositoryRegistry,
  RfxEventEntity,
  ScenarioSimulationEntity,
  StoragePersistenceMode,
  SupplierDocumentEntity,
  SupplierDocumentVersionEntity,
} from '../repositories/f2ProcurementRepositories.ts';

const MUTATING_ROLES: ProcurementRole[] = [
  'category_buyer',
  'procurement_head',
  'finance_controller',
];

export const MAX_DOCUMENT_VAULT_BYTES = 26_214_400; // 25 MB matching storage.buckets.file_size_limit

export const ALLOWED_VAULT_EXTENSIONS = new Set([
  'pdf',
  'xlsx',
  'docx',
  'csv',
  'eml',
  'png',
  'jpg',
  'jpeg',
]);

export const ALLOWED_VAULT_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/csv',
  'message/rfc822',
  'image/png',
  'image/jpeg',
]);

function assertCallerCanMutate(
  ctx: RequestIsolationContext,
  actionDescription: string,
  allowedRoles: ProcurementRole[] = MUTATING_ROLES
): void {
  if (!allowedRoles.includes(ctx.actorRole)) {
    throw new ApiError(
      403,
      'FORBIDDEN_ROLE',
      `Role "${ctx.actorRole}" is not authorised to ${actionDescription}. Allowed roles: ${allowedRoles.join(', ')}.`
    );
  }
}

export interface PersistenceTelemetryEnvelope {
  storageMode: StoragePersistenceMode;
  persistentDatabaseConnected: boolean;
  identityResolutionMode: RequestIsolationContext['identityResolutionMode'];
  orgId: string;
  environmentScope: RequestIsolationContext['environmentScope'];
  notice: string;
}

export class PhaseF2ProcurementService {
  private readonly repos: IPhaseF2RepositoryRegistry;
  private readonly dbAdapter: IDatabaseAdapter;

  constructor(repos: IPhaseF2RepositoryRegistry, dbAdapter: IDatabaseAdapter) {
    this.repos = repos;
    this.dbAdapter = dbAdapter;
  }

  public async getPersistenceEnvelope(
    ctx: RequestIsolationContext
  ): Promise<PersistenceTelemetryEnvelope> {
    const health = await this.dbAdapter.checkHealth();
    const isPersistent = health.persistentStorageActive === true;
    return {
      storageMode: isPersistent
        ? 'verified_persistent_database'
        : 'ephemeral_in_memory_simulation',
      persistentDatabaseConnected: isPersistent,
      identityResolutionMode: ctx.identityResolutionMode,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      notice: isPersistent
        ? 'Connected to verified Supabase PostgreSQL persistent storage.'
        : 'Persistent Supabase PostgreSQL database is not connected. Records are stored in isolated server memory for this runtime session.',
    };
  }

  // 1. Organisation and User Context Workflow
  public async getOrganisationAndUserContext(ctx: RequestIsolationContext) {
    const org = await this.repos.organisations.ensureOrganisation(ctx);
    const memberships = await this.repos.organisations.listMemberships(ctx);
    const persistence = await this.getPersistenceEnvelope(ctx);

    return {
      organisation: org,
      currentUser: {
        actorIdentity: ctx.actorIdentity,
        role: ctx.actorRole,
        identityResolutionMode: ctx.identityResolutionMode,
        membershipVerifiedFromDatabase: Boolean(ctx.membershipVerifiedFromDatabase),
        simulationNotice: ctx.simulationNotice,
        permissions: {
          canCreateOrEditRfx: ['category_buyer', 'procurement_head'].includes(ctx.actorRole),
          canInviteSuppliers: ['category_buyer', 'procurement_head'].includes(ctx.actorRole),
          canUploadSupplierDocuments: ['category_buyer', 'procurement_head'].includes(ctx.actorRole),
          canRunScenarioSimulations: ['category_buyer', 'procurement_head', 'finance_controller'].includes(
            ctx.actorRole
          ),
          canSignStage1Buyer: ctx.actorRole === 'category_buyer',
          canSignStage2ProcurementHead: ctx.actorRole === 'procurement_head',
          canSignStage3FinanceController: ctx.actorRole === 'finance_controller',
          isReadOnlyAuditor: ctx.actorRole === 'auditor',
        },
      },
      memberships,
      persistence,
    };
  }

  // 2. RFx Creation and Retrieval Workflow
  public async createRfxEvent(
    ctx: RequestIsolationContext,
    input: {
      code: string;
      title: string;
      commercialTerms?: Partial<CommercialTerms>;
      governanceSettings?: Partial<GovernanceSettings>;
      lineItems?: Array<{
        id?: string;
        code: string;
        description: string;
        category: string;
        technicalSpec?: string;
        quantity: number;
        standardUom: string;
        baselineUnitPriceInr: number;
      }>;
    }
  ) {
    assertCallerCanMutate(ctx, 'create an RFx event', [
      'category_buyer',
      'procurement_head',
    ]);

    const code = String(input.code || '').trim();
    const title = String(input.title || '').trim();
    if (code.length < 3 || title.length < 3) {
      throw new ApiError(
        400,
        'INVALID_RFX_INPUT',
        'RFx code and title must each be at least 3 characters.'
      );
    }

    await this.repos.organisations.ensureOrganisation(ctx);

    const rfxId = `RFX-${code.toUpperCase().replace(/[^A-Z0-9_-]/g, '-')}`;
    const now = new Date().toISOString();

    const commercialTerms: CommercialTerms = {
      rfqTitle: title,
      deliveryDays: Number(input.commercialTerms?.deliveryDays ?? 15),
      paymentDays: Number(input.commercialTerms?.paymentDays ?? 45),
      incoterms:
        input.commercialTerms?.incoterms ||
        'DDP Destination Plant (Unloading Included)',
      quoteValidityDays: Number(input.commercialTerms?.quoteValidityDays ?? 90),
      warrantyAndDefectLiability:
        input.commercialTerms?.warrantyAndDefectLiability ||
        '100% replacement within 14 days for quality non-conformance.',
      scopeSummary:
        input.commercialTerms?.scopeSummary ||
        `Enterprise RFx event for ${title}.`,
    };

    const governanceSettings: GovernanceSettings = {
      ocrThresholdPct: Number(
        input.governanceSettings?.ocrThresholdPct ??
          DEFAULT_GOVERNANCE_SETTINGS.ocrThresholdPct
      ),
      gstBaselinePct: Number(
        input.governanceSettings?.gstBaselinePct ??
          DEFAULT_GOVERNANCE_SETTINGS.gstBaselinePct
      ),
      blockHistoricalRates:
        input.governanceSettings?.blockHistoricalRates ??
        DEFAULT_GOVERNANCE_SETTINGS.blockHistoricalRates,
    };

    const lineItems: LineItem[] = (input.lineItems ?? []).map((li, index) => {
      if (Number(li.quantity) <= 0 || Number(li.baselineUnitPriceInr) < 0) {
        throw new ApiError(
          400,
          'INVALID_LINE_ITEM_VALUES',
          `Line item "${li.code}" must have quantity > 0 and baselineUnitPriceInr >= 0.`
        );
      }
      const baseline = Number(li.baselineUnitPriceInr);
      return {
        id: li.id || `${code.toUpperCase()}-${String(index + 1).padStart(3, '0')}`,
        code: li.code,
        description: li.description,
        category: li.category || 'General Procurement',
        technicalSpec: li.technicalSpec || li.description,
        burstingStrengthCS: 'Standard Industrial Spec',
        gsmAndFlute: 'Standard Industrial Grade',
        dimensionsMm: 'Standard Spec',
        quantity: Number(li.quantity),
        standardUom: li.standardUom,
        targetDeliveryDays: 14,
        qualityRequirement: 'ISO 9001:2015 Certified',
        expectedPriceMinInr: Number((baseline * 0.85).toFixed(2)),
        expectedPriceMaxInr: Number((baseline * 1.1).toFixed(2)),
        baselineUnitPriceInr: baseline,
        approvalStatus: 'buyer_approved',
      };
    });

    const defaultScenarioConfig: ScenarioConfig = {
      id: `SCEN-${rfxId}-DEFAULT`,
      name: 'Cheapest Quality-Qualified Split',
      strategy: 'cheapest_eligible_split',
      includedVendorIds: [],
      enforceMandatoryQualityGate: true,
      includeUnverifiedAssumptions: false,
      usdToInrRate: 83.5,
      applyGlobalFootnoteDiscount: true,
      standardFreightOverridePct: null,
      maxLeadTimeDaysFilter: 21,
    };

    const rfx: RfxEventEntity = {
      id: rfxId,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      code,
      title,
      status: 'active',
      baseCurrency: 'INR',
      commercialTerms,
      governanceSettings,
      lineItems,
      suppliers: [],
      questions: structuredClone(QUESTIONNAIRE_QUESTIONS),
      questionnaireResponses: [],
      quoteCells: [],
      conversionRules: [],
      exceptions: [],
      activeScenarioConfig: defaultScenarioConfig,
      createdByActor: ctx.actorIdentity,
      createdAt: now,
      updatedAt: now,
    };

    const created = await this.repos.rfxEvents.createRfxEvent(ctx, rfx);
    const persistence = await this.getPersistenceEnvelope(ctx);

    const audit = createAuditLogEntry({
      actorIdentity: ctx.actorIdentity,
      roleContext: ctx.actorRole,
      category: 'RFX_SPEC_CHANGE',
      actionTitle: `Created RFx Event ${created.id}`,
      targetEntity: `RfxEvent:${created.id}`,
      previousValue: 'NONE',
      newValue: `${created.title} (${created.lineItems.length} line items)`,
      reasonOrComment: `Created RFx event via Phase F.2 API workflow.`,
      storageType: persistence.persistentDatabaseConnected
        ? 'persistent_server'
        : 'temporary_in_memory',
    });
    await this.repos.auditLedger.appendEvent(ctx, {
      ...audit,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      rfxId: created.id,
    });

    return { rfx: created, persistence };
  }

  public async listRfxEvents(ctx: RequestIsolationContext) {
    const events = await this.repos.rfxEvents.listRfxEvents(ctx);
    const persistence = await this.getPersistenceEnvelope(ctx);
    return { count: events.length, rfxEvents: events, persistence };
  }

  public async getRfxEventOrThrow(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<RfxEventEntity> {
    const found = await this.repos.rfxEvents.getRfxEvent(ctx, rfxId);
    if (!found) {
      throw new ApiError(
        404,
        'RFX_NOT_FOUND',
        `RFx event "${rfxId}" was not found in organisation "${ctx.orgId}" (${ctx.environmentScope}).`
      );
    }
    return found;
  }

  public async addLineItemToRfx(
    ctx: RequestIsolationContext,
    rfxId: string,
    input: {
      id?: string;
      code: string;
      description: string;
      category: string;
      technicalSpec?: string;
      quantity: number;
      standardUom: string;
      baselineUnitPriceInr: number;
    }
  ) {
    assertCallerCanMutate(ctx, 'add a line item to an RFx event', [
      'category_buyer',
      'procurement_head',
    ]);
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);

    if (Number(input.quantity) <= 0 || Number(input.baselineUnitPriceInr) < 0) {
      throw new ApiError(
        400,
        'INVALID_LINE_ITEM_VALUES',
        'Line item quantity must be > 0 and baselineUnitPriceInr must be >= 0.'
      );
    }

    const nextNumber = rfx.lineItems.length + 1;
    const baseline = Number(input.baselineUnitPriceInr);
    const newItem: LineItem = {
      id:
        input.id ||
        `${rfx.code.toUpperCase()}-${String(nextNumber).padStart(3, '0')}`,
      code: input.code,
      description: input.description,
      category: input.category || 'General Procurement',
      technicalSpec: input.technicalSpec || input.description,
      burstingStrengthCS: 'Standard Industrial Spec',
      gsmAndFlute: 'Standard Industrial Grade',
      dimensionsMm: 'Standard Spec',
      quantity: Number(input.quantity),
      standardUom: input.standardUom,
      targetDeliveryDays: 14,
      qualityRequirement: 'ISO 9001:2015 Certified',
      expectedPriceMinInr: Number((baseline * 0.85).toFixed(2)),
      expectedPriceMaxInr: Number((baseline * 1.1).toFixed(2)),
      baselineUnitPriceInr: baseline,
      approvalStatus: 'buyer_approved',
    };

    const newCells = buildInitialQuoteCellsForNewLineItem(newItem, rfx.suppliers);
    rfx.lineItems.push(newItem);
    rfx.quoteCells.push(...newCells);

    const updated = await this.repos.rfxEvents.updateRfxEvent(ctx, rfx);
    await this.reconcileAwardIfStale(
      ctx,
      updated,
      `Added line item ${newItem.id} to RFx ${rfxId}`
    );

    const persistence = await this.getPersistenceEnvelope(ctx);
    const audit = createAuditLogEntry({
      actorIdentity: ctx.actorIdentity,
      roleContext: ctx.actorRole,
      category: 'RFX_SPEC_CHANGE',
      actionTitle: `Added Line Item ${newItem.id}`,
      targetEntity: `RfxLineItem:${rfxId}:${newItem.id}`,
      previousValue: `${rfx.lineItems.length - 1} items`,
      newValue: `${newItem.code} (${newItem.quantity} ${newItem.standardUom})`,
      reasonOrComment: `Initialised ${newCells.length} supplier quote slot(s).`,
      storageType: persistence.persistentDatabaseConnected
        ? 'persistent_server'
        : 'temporary_in_memory',
    });
    await this.repos.auditLedger.appendEvent(ctx, {
      ...audit,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      rfxId,
    });

    return { lineItem: newItem, initializedQuoteCellsCount: newCells.length, rfx: updated, persistence };
  }

  // 3. Supplier Management Workflow
  public async inviteSupplierToRfx(
    ctx: RequestIsolationContext,
    rfxId: string,
    input: {
      id?: string;
      name: string;
      shortName?: string;
      location: string;
      contactPerson?: string;
      contactEmail: string;
      documentFormat?: string;
      currencyQuoted?: 'INR' | 'USD';
      deliveryLeadTimeDays?: number;
      paymentTermsQuoted?: string;
      freightPolicy?: Vendor['freightPolicy'];
      gstPolicy?: Vendor['gstPolicy'];
      passedMandatoryQualityGates?: boolean;
    }
  ) {
    assertCallerCanMutate(ctx, 'invite a supplier to an RFx event', [
      'category_buyer',
      'procurement_head',
    ]);
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);

    const name = String(input.name || '').trim();
    const contactEmail = String(input.contactEmail || '').trim();
    if (name.length < 2 || !contactEmail.includes('@')) {
      throw new ApiError(
        400,
        'INVALID_SUPPLIER_INPUT',
        'Valid supplier name and contactEmail are required.'
      );
    }

    const vendorIndex = rfx.suppliers.length + 1;
    const supplierId =
      input.id ||
      `V-${name
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 8)}-${vendorIndex}`;

    if (rfx.suppliers.some((s) => s.id === supplierId)) {
      throw new ApiError(
        409,
        'SUPPLIER_ALREADY_INVITED',
        `Supplier "${supplierId}" is already registered in RFx "${rfxId}".`
      );
    }

    const shortName = input.shortName || name.split(' ').slice(0, 2).join(' ');
    const newVendor: Vendor = {
      id: supplierId,
      code: `VEND-${String(vendorIndex).padStart(2, '0')}`,
      name,
      shortName,
      location: input.location || 'Hyderabad, India',
      contactPerson: input.contactPerson || `Commercial Desk (${shortName})`,
      contactEmail,
      submissionTimestamp: 'Pending Document Upload',
      documentFormat: input.documentFormat || 'Excel (.xlsx)',
      documentFileName: `${shortName.replace(/\s+/g, '_')}_Pending.xlsx`,
      documentSize: '0 KB',
      documentScenarioSummary: 'Invited supplier awaiting document upload and extraction.',
      itemsQuotedCount: 0,
      totalItemsCount: rfx.lineItems.length,
      questionnaireStatus:
        input.passedMandatoryQualityGates === false
          ? 'Completed (Failed Mandatory)'
          : 'Completed',
      processingStatus: 'unextracted',
      extractionConfidencePct: 0,
      validationStatus: 'Pending Extraction',
      deliveryLeadTimeDays: Number(input.deliveryLeadTimeDays ?? 12),
      paymentTermsQuoted: input.paymentTermsQuoted || 'Net 45 Days',
      freightPolicy: input.freightPolicy || 'Included (DDP Hyderabad)',
      freightExtraPct:
        input.freightPolicy === 'Extra (+3.5% Ex-Works)'
          ? 3.5
          : input.freightPolicy === 'Extra (+4.0% Freight)'
          ? 4.0
          : 0,
      footnoteDiscountPct: 0,
      gstPolicy: input.gstPolicy || '18% GST Extra (Standard)',
      currencyQuoted: input.currencyQuoted || 'INR',
    };

    const invitedRecords = buildInitialRecordsForInvitedVendor(
      newVendor,
      rfx.lineItems,
      rfx.questions,
      false
    );

    // If caller explicitly configured a mandatory quality gate failure, mark Q-01 failed
    const adjustedResponses = invitedRecords.questionnaireResponses.map((resp) => {
      if (input.passedMandatoryQualityGates === false && resp.questionId === 'Q-01') {
        return {
          ...resp,
          score: 0,
          passedMandatoryCheck: false,
          answerText: 'Expired ISO 9001:2015 certification declared.',
          failureReason: 'Mandatory ISO 9001:2015 quality gate failed.',
        };
      }
      return resp;
    });

    rfx.suppliers.push(newVendor);
    rfx.quoteCells.push(...invitedRecords.quoteCells);
    rfx.questionnaireResponses.push(...adjustedResponses);
    if (!rfx.activeScenarioConfig.includedVendorIds.includes(newVendor.id)) {
      rfx.activeScenarioConfig.includedVendorIds.push(newVendor.id);
    }

    const updated = await this.repos.rfxEvents.updateRfxEvent(ctx, rfx);
    const qualification = calculateVendorQualification(
      newVendor.id,
      updated.questions,
      updated.questionnaireResponses
    );
    const persistence = await this.getPersistenceEnvelope(ctx);

    const audit = createAuditLogEntry({
      actorIdentity: ctx.actorIdentity,
      roleContext: ctx.actorRole,
      category: 'VENDOR_INVITATION',
      actionTitle: `Invited Supplier ${newVendor.name} (${newVendor.id})`,
      targetEntity: `Supplier:${rfxId}:${newVendor.id}`,
      previousValue: `${rfx.suppliers.length - 1} suppliers`,
      newValue: `${newVendor.id} (${invitedRecords.quoteCells.length} quote slots, ${adjustedResponses.length} QA responses)`,
      reasonOrComment: `Qualification passedAllMandatory=${qualification.passedAllMandatory}`,
      storageType: persistence.persistentDatabaseConnected
        ? 'persistent_server'
        : 'temporary_in_memory',
    });
    await this.repos.auditLedger.appendEvent(ctx, {
      ...audit,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      rfxId,
    });

    return {
      supplier: newVendor,
      qualification,
      initializedQuoteCellsCount: invitedRecords.quoteCells.length,
      initializedQuestionnaireResponsesCount: adjustedResponses.length,
      persistence,
    };
  }

  public async listSuppliersForRfx(ctx: RequestIsolationContext, rfxId: string) {
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);
    const persistence = await this.getPersistenceEnvelope(ctx);
    const suppliersWithQualification = rfx.suppliers.map((s) => ({
      supplier: s,
      qualification: calculateVendorQualification(
        s.id,
        rfx.questions,
        rfx.questionnaireResponses
      ),
    }));
    return {
      rfxId,
      count: suppliersWithQualification.length,
      suppliers: suppliersWithQualification,
      persistence,
    };
  }

  // 4. Vendor Document Uploads & Real Extraction Job Execution Workflow
  public async uploadSupplierDocument(
    ctx: RequestIsolationContext,
    rfxId: string,
    input: {
      supplierId: string;
      fileName: string;
      base64Content?: string;
      rawTextContent?: string;
      quotedItems?: Array<{
        itemId: string;
        unitPrice: number;
        currency?: 'INR' | 'USD';
        uom?: string;
        confidencePct?: number;
        sourceReference?: string;
      }>;
    }
  ) {
    assertCallerCanMutate(ctx, 'upload a supplier quotation document', [
      'category_buyer',
      'procurement_head',
    ]);
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);
    const supplier = rfx.suppliers.find((s) => s.id === input.supplierId);
    if (!supplier) {
      throw new ApiError(
        404,
        'SUPPLIER_NOT_FOUND',
        `Supplier "${input.supplierId}" is not invited to RFx "${rfxId}".`
      );
    }

    const fileName = String(input.fileName || '').trim();
    if (
      !fileName ||
      fileName.includes('..') ||
      fileName.includes('/') ||
      fileName.includes('\\') ||
      fileName.startsWith('.')
    ) {
      throw new ApiError(
        400,
        'INVALID_DOCUMENT_FILENAME',
        'A valid fileName without path separators or traversal sequences is required for document upload.'
      );
    }

    const rawExt = fileName.includes('.')
      ? fileName.split('.').pop()!.toLowerCase().trim()
      : '';
    if (!rawExt || !ALLOWED_VAULT_EXTENSIONS.has(rawExt)) {
      throw new ApiError(
        415,
        'UNSUPPORTED_DOCUMENT_MEDIA_TYPE',
        `Unsupported document extension ".${rawExt}". Allowed supplier document formats: .pdf, .xlsx, .docx, .csv, .eml, .png, .jpg, .jpeg.`
      );
    }

    let fileBytes: Uint8Array;
    if (input.base64Content && input.base64Content.trim().length > 0) {
      fileBytes = new Uint8Array(Buffer.from(input.base64Content.trim(), 'base64'));
    } else if (input.rawTextContent && input.rawTextContent.trim().length > 0) {
      fileBytes = new Uint8Array(Buffer.from(input.rawTextContent, 'utf8'));
    } else if (Array.isArray(input.quotedItems) && input.quotedItems.length > 0) {
      // Build RFC-4180 CSV bytes from explicitly supplied quotedItems
      const header = 'Item_ID,SKU_Code,Description,Quantity,Quoted_UOM,Quoted_Unit_Price,Currency,GST_Treatment,Delivery_Lead_Time_Days';
      const lines = input.quotedItems.map((qi) => {
        const li = rfx.lineItems.find((item) => item.id === qi.itemId) || rfx.lineItems[0];
        return [
          qi.itemId,
          li?.code || qi.itemId,
          `"${(li?.description || 'Item').replace(/"/g, '""')}"`,
          li?.quantity ?? 100,
          qi.uom || li?.standardUom || 'Box',
          qi.unitPrice,
          qi.currency || supplier.currencyQuoted || 'INR',
          `"${supplier.gstPolicy}"`,
          supplier.deliveryLeadTimeDays,
        ].join(',');
      });
      const csvText = [header, ...lines].join('\n');
      fileBytes = new Uint8Array(Buffer.from(csvText, 'utf8'));
    } else {
      throw new ApiError(
        400,
        'MISSING_DOCUMENT_CONTENT',
        'Document upload requires base64Content, rawTextContent, or quotedItems payload. Uploads cannot be simulated without file content.'
      );
    }

    if (fileBytes.byteLength === 0) {
      throw new ApiError(
        400,
        'EMPTY_DOCUMENT_CONTENT',
        'Uploaded document content decoded to 0 bytes.'
      );
    }

    if (fileBytes.byteLength > MAX_DOCUMENT_VAULT_BYTES) {
      throw new ApiError(
        413,
        'DOCUMENT_FILE_TOO_LARGE',
        `Uploaded document size (${fileBytes.byteLength} bytes) exceeds private vault limit of ${MAX_DOCUMENT_VAULT_BYTES} bytes (25 MB).`
      );
    }

    const existingDocs = (
      await this.repos.documentVault.listDocumentsForRfx(ctx, rfxId)
    ).filter((d) => d.supplierId === supplier.id);
    const parentDoc = existingDocs[0];
    const docId = parentDoc?.id || `DOC-${rfxId}-${supplier.id}`;
    const existingVersions = parentDoc
      ? await this.repos.documentVault.listVersionsForDocument(ctx, docId)
      : [];

    // Content-hash duplicate upload idempotency check:
    // If an identical document payload (matching SHA-256 over raw file bytes) has already been
    // ingested for this (orgId, rfxId, supplierId), return the existing immutable version,
    // extraction job, and quotation idempotently without creating a duplicate version.
    const incomingContentHash = sha256Hex(Buffer.from(fileBytes).toString('hex'));
    const existingDuplicateVersion = existingVersions.find(
      (v) => v.sha256ContentHash === incomingContentHash
    );
    if (parentDoc && existingDuplicateVersion) {
      const existingJobs = await this.repos.extractions.listExtractionJobsForRfx(
        ctx,
        rfxId
      );
      const matchingJob =
        existingJobs.find(
          (j) => j.documentVersionId === existingDuplicateVersion.id
        ) || existingJobs[existingJobs.length - 1]!;
      const existingQuotations =
        await this.repos.extractions.listExtractedQuotationsForRfx(ctx, rfxId);
      const matchingQuotation =
        existingQuotations.find(
          (q) => q.documentVersionId === existingDuplicateVersion.id
        ) || existingQuotations[existingQuotations.length - 1]!;
      const persistence = await this.getPersistenceEnvelope(ctx);

      return {
        document: parentDoc,
        documentVersion: existingDuplicateVersion,
        extractionJob: matchingJob,
        quotation: matchingQuotation,
        idempotentDuplicate: true,
        persistence,
      };
    }

    const nextVersionNumber = existingVersions.length + 1;

    // Parse & ingest the real uploaded bytes using the multi-format document pipeline
    const parsed = parseAndIngestSupplierDocument({
      fileName,
      bytes: fileBytes,
      vendor: supplier,
      lineItems: rfx.lineItems,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      governanceSettings: rfx.governanceSettings,
      revisionNumber: nextVersionNumber,
    });

    const canonicalMimeType = parsed.detectedMimeType
      .split(';')[0]!
      .trim()
      .toLowerCase();
    if (!ALLOWED_VAULT_MIME_TYPES.has(canonicalMimeType)) {
      throw new ApiError(
        415,
        'UNSUPPORTED_DOCUMENT_MEDIA_TYPE',
        `Detected MIME type "${parsed.detectedMimeType}" is not permitted in the private supplier document vault.`
      );
    }

    const now = new Date().toISOString();
    const docEntity: SupplierDocumentEntity = {
      id: docId,
      orgId: ctx.orgId,
      rfxId,
      supplierId: supplier.id,
      environmentScope: ctx.environmentScope,
      canonicalFileName: fileName,
      documentFormat: `${parsed.detectedExtension.toUpperCase()} (${parsed.detectedMimeType})`,
      latestVersionNumber: nextVersionNumber,
      isSynthetic: ctx.environmentScope === 'sandbox',
      createdAt: parentDoc?.createdAt || now,
      updatedAt: now,
    };

    const versionId = `DOCVER-${rfxId}-${supplier.id}-V${nextVersionNumber}`;
    const versionEntity: SupplierDocumentVersionEntity = {
      id: versionId,
      orgId: ctx.orgId,
      documentId: docId,
      rfxId,
      supplierId: supplier.id,
      versionNumber: nextVersionNumber,
      fileName,
      mimeType: parsed.detectedMimeType,
      byteLength: parsed.byteLength,
      sha256ContentHash: parsed.sha256ContentHash,
      storageBucket: 'supplier-documents-vault',
      storageObjectKey: `supplier-documents-vault/${ctx.orgId}/${rfxId}/${supplier.id}/v${nextVersionNumber}_${fileName}`,
      uploadedByActor: ctx.actorIdentity,
      uploadedAt: now,
    };

    await this.repos.documentVault.saveDocumentAndVersion(
      ctx,
      docEntity,
      versionEntity,
      fileBytes
    );

    // Apply any explicit item overrides from input.quotedItems if provided
    let extractedCells: VendorQuoteCell[] = parsed.extractedQuoteCells;
    if (Array.isArray(input.quotedItems) && input.quotedItems.length > 0) {
      extractedCells = rfx.lineItems.map((li) => {
        const match = input.quotedItems!.find((q) => q.itemId === li.id);
        if (!match) {
          return {
            itemId: li.id,
            vendorId: supplier.id,
            quoted: false,
            rawQuotedPrice: null,
            rawCurrency: supplier.currencyQuoted || 'INR',
            rawUom: li.standardUom,
            conversionFactorToStandard: 1,
            discountAppliedPct: supplier.footnoteDiscountPct,
            freightAdjustmentPct: supplier.freightExtraPct,
            gstNormalisationAdjustmentPct:
              supplier.gstPolicy === 'Inclusive of 18% GST' ? -15.2542 : 0,
            normalisedUnitPriceInr: null,
            provisionalUnitPriceInr: null,
            confidencePct: 0,
            sourceReference: 'Not quoted in uploaded document',
            sourceSnippet: 'Unquoted line item',
            validationStatus: 'missing',
            buyerVerified: false,
            isComparable: false,
          };
        }
        const curr = match.currency || supplier.currencyQuoted || 'INR';
        const fx = curr === 'USD' ? rfx.activeScenarioConfig.usdToInrRate : 1;
        const rawUom = match.uom || li.standardUom;
        const isUnknownUom =
          rawUom.toLowerCase() !== li.standardUom.toLowerCase();
        const normInr = Number((match.unitPrice * fx).toFixed(2));
        const conf = Number(match.confidencePct ?? 98.2);
        const isLowOcr = conf < rfx.governanceSettings.ocrThresholdPct;

        return {
          itemId: li.id,
          vendorId: supplier.id,
          quoted: true,
          rawQuotedPrice: Number(match.unitPrice),
          rawCurrency: curr,
          rawUom,
          conversionFactorToStandard: 1,
          discountAppliedPct: supplier.footnoteDiscountPct,
          freightAdjustmentPct: supplier.freightExtraPct,
          gstNormalisationAdjustmentPct:
            supplier.gstPolicy === 'Inclusive of 18% GST' ? -15.2542 : 0,
          normalisedUnitPriceInr: isUnknownUom ? null : normInr,
          provisionalUnitPriceInr: normInr,
          confidencePct: conf,
          sourceReference:
            match.sourceReference || `${fileName} (Rev #${nextVersionNumber})`,
          sourceSnippet: `${li.id} (${li.code}) | ${match.unitPrice} ${curr}/${rawUom}`,
          validationStatus: isUnknownUom
            ? 'unknown_unit'
            : isLowOcr
            ? 'low_confidence'
            : 'verified',
          buyerVerified: !isUnknownUom && !isLowOcr,
          isComparable: !isUnknownUom && !isLowOcr,
        };
      });
    }

    const jobId = `JOB-${rfxId}-${supplier.id}-V${nextVersionNumber}`;
    const jobEntity: DocumentExtractionJobEntity = {
      id: jobId,
      orgId: ctx.orgId,
      rfxId,
      supplierId: supplier.id,
      documentId: docId,
      documentVersionId: versionId,
      status: 'completed',
      parserUsed: parsed.parsingDiagnostics.parserUsed,
      averageOcrConfidencePct: parsed.overallOcrAndParseConfidencePct,
      parsedRowsCount: extractedCells.filter((c) => c.quoted).length,
      chunksIndexedCount: parsed.structureAwareChunks.length,
      exceptionsGeneratedCount: parsed.generatedExceptions.length,
      startedAt: now,
      completedAt: new Date().toISOString(),
    };
    await this.repos.extractions.saveExtractionJob(ctx, jobEntity);

    const quotationId = `QUOT-${rfxId}-${supplier.id}-V${nextVersionNumber}`;
    const quotationEntity: ExtractedQuotationEntity = {
      id: quotationId,
      orgId: ctx.orgId,
      rfxId,
      supplierId: supplier.id,
      documentVersionId: versionId,
      extractionJobId: jobId,
      currencyQuoted: supplier.currencyQuoted || 'INR',
      itemsQuotedCount: extractedCells.filter((c) => c.quoted).length,
      averageConfidencePct: parsed.overallOcrAndParseConfidencePct,
      isActiveRevision: true,
      lineItemCells: extractedCells,
      extractedAt: now,
    };
    await this.repos.extractions.saveExtractedQuotation(ctx, quotationEntity);
    await this.repos.extractions.saveChunksForRfx(
      ctx,
      rfxId,
      parsed.structureAwareChunks
    );

    // Update RFx event quotation cells, exceptions, and supplier extraction state
    rfx.quoteCells = [
      ...rfx.quoteCells.filter((c) => c.vendorId !== supplier.id),
      ...extractedCells,
    ];
    rfx.exceptions = [
      ...rfx.exceptions.filter((e) => e.vendorId !== supplier.id),
      ...parsed.generatedExceptions,
    ];
    const qual = calculateVendorQualification(
      supplier.id,
      rfx.questions,
      rfx.questionnaireResponses
    );
    rfx.suppliers = rfx.suppliers.map((s) =>
      s.id === supplier.id
        ? {
            ...s,
            documentFileName: fileName,
            documentSize: `${Math.max(1, Math.round(fileBytes.byteLength / 1024))} KB`,
            submissionTimestamp: now,
            itemsQuotedCount: extractedCells.filter((c) => c.quoted).length,
            processingStatus: 'extracted_NeedsReview',
            extractionConfidencePct: parsed.overallOcrAndParseConfidencePct,
            validationStatus: !qual.passedAllMandatory
              ? 'Disqualified on Quality'
              : parsed.generatedExceptions.length > 0
              ? 'Exceptions Found'
              : 'Verified',
          }
        : s
    );

    const updatedRfx = await this.repos.rfxEvents.updateRfxEvent(ctx, rfx);
    await this.reconcileAwardIfStale(
      ctx,
      updatedRfx,
      `Uploaded supplier quotation document ${fileName} (Rev #${nextVersionNumber}) for ${supplier.id}`
    );

    const persistence = await this.getPersistenceEnvelope(ctx);
    const audit = createAuditLogEntry({
      actorIdentity: ctx.actorIdentity,
      roleContext: ctx.actorRole,
      category: 'DOCUMENT_INGESTION',
      actionTitle: `Uploaded & Extracted Document ${fileName} (Rev #${nextVersionNumber})`,
      targetEntity: `SupplierDocument:${rfxId}:${supplier.id}:V${nextVersionNumber}`,
      previousValue:
        nextVersionNumber > 1 ? `Rev #${nextVersionNumber - 1}` : 'unextracted',
      newValue: `SHA256=${parsed.sha256ContentHash.slice(0, 16)}... (${jobEntity.parsedRowsCount} quoted items)`,
      reasonOrComment: `Parser: ${jobEntity.parserUsed}`,
      storageType: persistence.persistentDatabaseConnected
        ? 'persistent_server'
        : 'temporary_in_memory',
    });
    await this.repos.auditLedger.appendEvent(ctx, {
      ...audit,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      rfxId,
    });

    return {
      document: docEntity,
      documentVersion: versionEntity,
      extractionJob: jobEntity,
      quotation: quotationEntity,
      idempotentDuplicate: false,
      persistence,
    };
  }

  public async listDocumentsForRfx(ctx: RequestIsolationContext, rfxId: string) {
    await this.getRfxEventOrThrow(ctx, rfxId);
    const documents = await this.repos.documentVault.listDocumentsForRfx(
      ctx,
      rfxId
    );
    const documentsWithVersions = await Promise.all(
      documents.map(async (doc) => ({
        ...doc,
        versions: await this.repos.documentVault.listVersionsForDocument(
          ctx,
          doc.id
        ),
      }))
    );
    const persistence = await this.getPersistenceEnvelope(ctx);
    return {
      rfxId,
      count: documentsWithVersions.length,
      documents: documentsWithVersions,
      persistence,
    };
  }

  public async getDocumentVersionContent(
    ctx: RequestIsolationContext,
    rfxId: string,
    documentId: string,
    versionId: string
  ) {
    await this.getRfxEventOrThrow(ctx, rfxId);
    const documents = await this.repos.documentVault.listDocumentsForRfx(
      ctx,
      rfxId
    );
    const doc = documents.find((d) => d.id === documentId);
    if (!doc) {
      throw new ApiError(
        404,
        'DOCUMENT_NOT_FOUND',
        `Supplier document "${documentId}" was not found in RFx "${rfxId}".`
      );
    }

    const versions = await this.repos.documentVault.listVersionsForDocument(
      ctx,
      doc.id
    );
    const version = versions.find((v) => v.id === versionId);
    if (!version) {
      throw new ApiError(
        404,
        'DOCUMENT_VERSION_NOT_FOUND',
        `Document version "${versionId}" was not found on document "${documentId}".`
      );
    }

    const rawBytes = await this.repos.documentVault.getPrivateVersionBytes(
      ctx,
      versionId
    );
    if (!rawBytes) {
      throw new ApiError(
        404,
        'DOCUMENT_BYTES_NOT_FOUND',
        `Private vault object "${version.storageObjectKey}" is unavailable.`
      );
    }

    const persistence = await this.getPersistenceEnvelope(ctx);
    return {
      rfxId,
      documentId: doc.id,
      versionId: version.id,
      versionNumber: version.versionNumber,
      fileName: version.fileName,
      mimeType: version.mimeType,
      byteLength: version.byteLength,
      sha256ContentHash: version.sha256ContentHash,
      storageBucket: version.storageBucket,
      storageObjectKey: version.storageObjectKey,
      publicUrl: null,
      accessControl: 'private_authenticated_stream',
      base64Content: Buffer.from(rawBytes).toString('base64'),
      persistence,
    };
  }

  // 5. Extraction Job Status Workflow
  public async getExtractionJobStatus(
    ctx: RequestIsolationContext,
    rfxId: string,
    jobId: string
  ) {
    await this.getRfxEventOrThrow(ctx, rfxId);
    const job = await this.repos.extractions.getExtractionJob(ctx, rfxId, jobId);
    if (!job) {
      throw new ApiError(
        404,
        'EXTRACTION_JOB_NOT_FOUND',
        `Extraction job "${jobId}" not found for RFx "${rfxId}".`
      );
    }
    const persistence = await this.getPersistenceEnvelope(ctx);
    return { extractionJob: job, persistence };
  }

  public async listExtractionJobsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ) {
    await this.getRfxEventOrThrow(ctx, rfxId);
    const jobs = await this.repos.extractions.listExtractionJobsForRfx(
      ctx,
      rfxId
    );
    const persistence = await this.getPersistenceEnvelope(ctx);
    return { rfxId, count: jobs.length, extractionJobs: jobs, persistence };
  }

  // 6. Extracted Quotation Retrieval Workflow
  public async getExtractedQuotationsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ) {
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);
    const quotations =
      await this.repos.extractions.listExtractedQuotationsForRfx(ctx, rfxId);
    const persistence = await this.getPersistenceEnvelope(ctx);
    return {
      rfxId,
      activeQuotationRevisionsCount: quotations.filter((q) => q.isActiveRevision)
        .length,
      totalQuotationRevisionsCount: quotations.length,
      quotations,
      quoteCells: rfx.quoteCells,
      conversionRules: rfx.conversionRules,
      exceptions: rfx.exceptions,
      persistence,
    };
  }

  // 7. Deterministic Bid Comparison Workflow
  public async getBidComparisonMatrix(
    ctx: RequestIsolationContext,
    rfxId: string
  ) {
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);
    const persistence = await this.getPersistenceEnvelope(ctx);

    const supplierQualifications = new Map(
      rfx.suppliers.map((s) => [
        s.id,
        calculateVendorQualification(
          s.id,
          rfx.questions,
          rfx.questionnaireResponses
        ),
      ])
    );

    const matrixRows = rfx.lineItems.map((item) => {
      const vendorOffers = rfx.suppliers.map((supplier) => {
        const cell = rfx.quoteCells.find(
          (c) => c.itemId === item.id && c.vendorId === supplier.id
        );
        const qual = supplierQualifications.get(supplier.id)!;
        if (!cell) {
          return {
            supplierId: supplier.id,
            supplierName: supplier.name,
            quoted: false,
            isComparable: false,
            passedMandatoryQualityGate: qual.passedAllMandatory,
            effectiveUnitPriceInr: null,
            extendedPriceInr: null,
            blockReason: 'Not Quoted',
          };
        }
        const eff = getEffectiveCellPriceInr(
          cell,
          supplier,
          rfx.activeScenarioConfig,
          rfx.governanceSettings
        );
        const eligibleForComparison =
          eff.isComparable &&
          eff.priceInr !== null &&
          (!rfx.activeScenarioConfig.enforceMandatoryQualityGate ||
            qual.passedAllMandatory);

        return {
          supplierId: supplier.id,
          supplierName: supplier.name,
          quoted: cell.quoted,
          rawQuotedPrice: cell.rawQuotedPrice,
          rawCurrency: cell.rawCurrency,
          rawUom: cell.rawUom,
          isComparable: eff.isComparable,
          eligibleForComparison,
          passedMandatoryQualityGate: qual.passedAllMandatory,
          effectiveUnitPriceInr: eff.priceInr,
          extendedPriceInr:
            eff.priceInr !== null
              ? Number((eff.priceInr * item.quantity).toFixed(2))
              : null,
          validationStatus: cell.validationStatus,
          confidencePct: cell.confidencePct,
          sourceReference: cell.sourceReference,
        };
      });

      const eligibleOffers = vendorOffers
        .filter(
          (o): o is typeof o & { effectiveUnitPriceInr: number } =>
            Boolean(o.eligibleForComparison) && o.effectiveUnitPriceInr !== null
        )
        .sort((a, b) => a.effectiveUnitPriceInr - b.effectiveUnitPriceInr);

      const lowestEligibleOffer = eligibleOffers[0] ?? null;

      return {
        itemId: item.id,
        skuCode: item.code,
        description: item.description,
        quantity: item.quantity,
        standardUom: item.standardUom,
        baselineUnitPriceInr: item.baselineUnitPriceInr,
        baselineExtendedCostInr: Number(
          (item.baselineUnitPriceInr * item.quantity).toFixed(2)
        ),
        lowestEligibleSupplierId: lowestEligibleOffer?.supplierId ?? null,
        lowestEligibleUnitPriceInr:
          lowestEligibleOffer?.effectiveUnitPriceInr ?? null,
        vendorOffers,
      };
    });

    return {
      rfxId,
      rfxTitle: rfx.title,
      lineItemsCount: rfx.lineItems.length,
      suppliersCount: rfx.suppliers.length,
      governanceSettings: rfx.governanceSettings,
      matrixRows,
      persistence,
    };
  }

  // 8. Deterministic Scenario Evaluation Workflow
  public async evaluateRfxScenario(
    ctx: RequestIsolationContext,
    rfxId: string,
    input: {
      name?: string;
      strategy?: ScenarioConfig['strategy'];
      singleTargetVendorId?: string;
      includedVendorIds?: string[];
      enforceMandatoryQualityGate?: boolean;
      includeUnverifiedAssumptions?: boolean;
      usdToInrRate?: number;
      applyGlobalFootnoteDiscount?: boolean;
      standardFreightOverridePct?: number | null;
      maxLeadTimeDaysFilter?: number;
      saveSimulation?: boolean;
    }
  ) {
    assertCallerCanMutate(ctx, 'evaluate or save a procurement scenario', [
      'category_buyer',
      'procurement_head',
      'finance_controller',
    ]);
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);

    const config: ScenarioConfig = {
      id: `SCEN-${rfxId}-${Date.now()}`,
      name: input.name || 'Custom Scenario Evaluation',
      strategy: input.strategy || rfx.activeScenarioConfig.strategy,
      singleTargetVendorId:
        input.singleTargetVendorId ??
        rfx.activeScenarioConfig.singleTargetVendorId,
      includedVendorIds:
        input.includedVendorIds ?? rfx.suppliers.map((s) => s.id),
      enforceMandatoryQualityGate:
        input.enforceMandatoryQualityGate ??
        rfx.activeScenarioConfig.enforceMandatoryQualityGate,
      includeUnverifiedAssumptions:
        input.includeUnverifiedAssumptions ??
        rfx.activeScenarioConfig.includeUnverifiedAssumptions,
      usdToInrRate: Number(
        input.usdToInrRate ?? rfx.activeScenarioConfig.usdToInrRate
      ),
      applyGlobalFootnoteDiscount:
        input.applyGlobalFootnoteDiscount ??
        rfx.activeScenarioConfig.applyGlobalFootnoteDiscount,
      standardFreightOverridePct:
        input.standardFreightOverridePct !== undefined
          ? input.standardFreightOverridePct
          : rfx.activeScenarioConfig.standardFreightOverridePct,
      maxLeadTimeDaysFilter: Number(
        input.maxLeadTimeDaysFilter ??
          rfx.activeScenarioConfig.maxLeadTimeDaysFilter
      ),
    };

    const result = evaluateScenario(
      config,
      rfx.lineItems,
      rfx.suppliers,
      rfx.quoteCells,
      rfx.questions,
      rfx.questionnaireResponses,
      rfx.exceptions,
      rfx.governanceSettings
    );

    const decisionFingerprint = computeAwardDecisionFingerprint({
      lineItems: rfx.lineItems,
      vendors: rfx.suppliers,
      quoteCells: rfx.quoteCells,
      questions: rfx.questions,
      responses: rfx.questionnaireResponses,
      commercialTerms: rfx.commercialTerms,
      governanceSettings: rfx.governanceSettings,
      scenarioConfig: config,
      scenarioResult: result,
    });

    rfx.activeScenarioConfig = config;
    const updatedRfx = await this.repos.rfxEvents.updateRfxEvent(ctx, rfx);
    await this.reconcileAwardIfStale(
      ctx,
      updatedRfx,
      `Evaluated scenario "${config.name}" with strategy "${config.strategy}"`
    );

    const simulationEntity: ScenarioSimulationEntity = {
      id: config.id,
      orgId: ctx.orgId,
      rfxId,
      name: config.name,
      config,
      result,
      decisionFingerprint,
      createdByRole: ctx.actorRole,
      createdByActor: ctx.actorIdentity,
      createdAt: new Date().toISOString(),
    };

    if (input.saveSimulation !== false) {
      await this.repos.scenariosAndAwards.saveScenarioSimulation(
        ctx,
        simulationEntity
      );
    }

    const persistence = await this.getPersistenceEnvelope(ctx);
    return {
      simulation: simulationEntity,
      lockValidation: validateScenarioForAwardLock(config, result),
      persistence,
    };
  }

  // 9. Award Recommendation & Sequential 3-Stage Sign-Off Workflow
  public async getAwardRecommendation(
    ctx: RequestIsolationContext,
    rfxId: string
  ) {
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);
    const persistence = await this.getPersistenceEnvelope(ctx);
    const existing =
      await this.repos.scenariosAndAwards.getAwardRecommendationForRfx(
        ctx,
        rfxId
      );

    const liveResult = evaluateScenario(
      rfx.activeScenarioConfig,
      rfx.lineItems,
      rfx.suppliers,
      rfx.quoteCells,
      rfx.questions,
      rfx.questionnaireResponses,
      rfx.exceptions,
      rfx.governanceSettings
    );
    const liveFingerprint = computeAwardDecisionFingerprint({
      lineItems: rfx.lineItems,
      vendors: rfx.suppliers,
      quoteCells: rfx.quoteCells,
      questions: rfx.questions,
      responses: rfx.questionnaireResponses,
      commercialTerms: rfx.commercialTerms,
      governanceSettings: rfx.governanceSettings,
      scenarioConfig: rfx.activeScenarioConfig,
      scenarioResult: liveResult,
    });

    return {
      rfxId,
      liveDecisionFingerprint: liveFingerprint,
      awardRecommendation: existing,
      persistence,
    };
  }

  public async promoteOrSignOffAwardRecommendation(
    ctx: RequestIsolationContext,
    rfxId: string,
    input: {
      action: 'promote_active_scenario' | 'signoff_stage';
      stageId?: ApprovalStageId;
      comment?: string;
    }
  ) {
    const rfx = await this.getRfxEventOrThrow(ctx, rfxId);
    const persistence = await this.getPersistenceEnvelope(ctx);

    const liveResult = evaluateScenario(
      rfx.activeScenarioConfig,
      rfx.lineItems,
      rfx.suppliers,
      rfx.quoteCells,
      rfx.questions,
      rfx.questionnaireResponses,
      rfx.exceptions,
      rfx.governanceSettings
    );
    const lockValidation = validateScenarioForAwardLock(
      rfx.activeScenarioConfig,
      liveResult
    );
    if (!lockValidation.valid) {
      throw new ApiError(
        422,
        'ZERO_ALLOCATION_AWARD_BLOCKED',
        lockValidation.errors[0] ||
          'Cannot promote or approve a zero-allocation award scenario.'
      );
    }

    const liveFingerprint = computeAwardDecisionFingerprint({
      lineItems: rfx.lineItems,
      vendors: rfx.suppliers,
      quoteCells: rfx.quoteCells,
      questions: rfx.questions,
      responses: rfx.questionnaireResponses,
      commercialTerms: rfx.commercialTerms,
      governanceSettings: rfx.governanceSettings,
      scenarioConfig: rfx.activeScenarioConfig,
      scenarioResult: liveResult,
    });

    const now = new Date().toISOString();
    let rec = await this.repos.scenariosAndAwards.getAwardRecommendationForRfx(
      ctx,
      rfxId
    );

    if (input.action === 'promote_active_scenario' || !rec) {
      assertCallerCanMutate(ctx, 'promote scenario to award recommendation', [
        'category_buyer',
        'procurement_head',
      ]);

      const stages = rec
        ? reconcileApprovalsWithFingerprint(
            rec.approvalStages,
            liveFingerprint,
            'Promoted updated scenario configuration to Award Recommendation'
          ).stages
        : structuredClone(INITIAL_APPROVAL_STAGES);

      rec = {
        id: rec?.id || `AWARD-${rfxId}`,
        orgId: ctx.orgId,
        rfxId,
        scenarioId: rfx.activeScenarioConfig.id,
        scenarioConfig: structuredClone(rfx.activeScenarioConfig),
        scenarioResult: liveResult,
        decisionFingerprint: liveFingerprint,
        fingerprintAlgorithmVersion: 'v2-sha256',
        status: stages.every((s) => s.status === 'approved')
          ? 'approved'
          : stages.some((s) => s.status === 'stale')
          ? 'stale'
          : 'in_review',
        approvalStages: stages,
        createdAt: rec?.createdAt || now,
        updatedAt: now,
      };
      await this.repos.scenariosAndAwards.saveAwardRecommendation(ctx, rec);

      if (input.action === 'promote_active_scenario') {
        const audit = createAuditLogEntry({
          actorIdentity: ctx.actorIdentity,
          roleContext: ctx.actorRole,
          category: 'SCENARIO_SNAPSHOT',
          actionTitle: `Promoted Scenario to Award Recommendation (${rec.id})`,
          targetEntity: `AwardRecommendation:${rfxId}`,
          previousValue: 'simulator_active',
          newValue: `fingerprint=${liveFingerprint}`,
          reasonOrComment: input.comment || 'Promoted scenario for 3-stage sign-off.',
          storageType: persistence.persistentDatabaseConnected
            ? 'persistent_server'
            : 'temporary_in_memory',
        });
        await this.repos.auditLedger.appendEvent(ctx, {
          ...audit,
          orgId: ctx.orgId,
          environmentScope: ctx.environmentScope,
          rfxId,
        });
        return { awardRecommendation: rec, persistence };
      }
    }

    if (!input.stageId) {
      throw new ApiError(
        400,
        'MISSING_APPROVAL_STAGE_ID',
        'stageId (STAGE_1_BUYER, STAGE_2_HEAD, or STAGE_3_FINANCE) is required when action="signoff_stage".'
      );
    }

    const signoff = executeSequentialApprovalSignoff({
      stages: rec.approvalStages,
      targetStageId: input.stageId,
      actorName: ctx.actorIdentity,
      actorRole: ctx.actorRole,
      currentFingerprint: liveFingerprint,
      scenarioConfig: rfx.activeScenarioConfig,
      scenarioResult: liveResult,
      comment: input.comment,
    });

    if (!signoff.success) {
      const isRoleError = signoff.error?.includes('Unauthorized role');
      throw new ApiError(
        isRoleError ? 403 : 409,
        isRoleError
          ? 'UNAUTHORIZED_APPROVAL_ROLE'
          : 'SEQUENTIAL_APPROVAL_VIOLATION',
        signoff.error || 'Approval sign-off rejected.'
      );
    }

    rec = {
      ...rec,
      decisionFingerprint: liveFingerprint,
      scenarioConfig: structuredClone(rfx.activeScenarioConfig),
      scenarioResult: liveResult,
      approvalStages: signoff.updatedStages,
      status: signoff.updatedStages.every((s) => s.status === 'approved')
        ? 'approved'
        : 'in_review',
      updatedAt: now,
    };
    await this.repos.scenariosAndAwards.saveAwardRecommendation(ctx, rec);

    const audit = createAuditLogEntry({
      actorIdentity: ctx.actorIdentity,
      roleContext: ctx.actorRole,
      category: 'AWARD_APPROVAL',
      actionTitle: `Signed Off Approval Stage ${input.stageId}`,
      targetEntity: `AwardApproval:${rfxId}:${input.stageId}`,
      previousValue: 'pending',
      newValue: `approved (fingerprint=${liveFingerprint})`,
      reasonOrComment: input.comment || 'Verified and approved.',
      storageType: persistence.persistentDatabaseConnected
        ? 'persistent_server'
        : 'temporary_in_memory',
    });
    await this.repos.auditLedger.appendEvent(ctx, {
      ...audit,
      orgId: ctx.orgId,
      environmentScope: ctx.environmentScope,
      rfxId,
    });

    return { awardRecommendation: rec, persistence };
  }

  // 10. Audit History Workflow
  public async getAuditHistoryForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ) {
    await this.getRfxEventOrThrow(ctx, rfxId);
    const events = await this.repos.auditLedger.listEventsForRfx(ctx, rfxId);
    const persistence = await this.getPersistenceEnvelope(ctx);
    return {
      rfxId,
      count: events.length,
      immutableAppendOnly: true,
      auditEvents: events,
      persistence,
    };
  }

  private async reconcileAwardIfStale(
    ctx: RequestIsolationContext,
    rfx: RfxEventEntity,
    reason: string
  ): Promise<void> {
    const existing =
      await this.repos.scenariosAndAwards.getAwardRecommendationForRfx(
        ctx,
        rfx.id
      );
    if (!existing) return;

    const liveResult = evaluateScenario(
      rfx.activeScenarioConfig,
      rfx.lineItems,
      rfx.suppliers,
      rfx.quoteCells,
      rfx.questions,
      rfx.questionnaireResponses,
      rfx.exceptions,
      rfx.governanceSettings
    );
    const liveFingerprint = computeAwardDecisionFingerprint({
      lineItems: rfx.lineItems,
      vendors: rfx.suppliers,
      quoteCells: rfx.quoteCells,
      questions: rfx.questions,
      responses: rfx.questionnaireResponses,
      commercialTerms: rfx.commercialTerms,
      governanceSettings: rfx.governanceSettings,
      scenarioConfig: rfx.activeScenarioConfig,
      scenarioResult: liveResult,
    });

    const reconciled = reconcileApprovalsWithFingerprint(
      existing.approvalStages,
      liveFingerprint,
      reason
    );
    if (reconciled.invalidatedStageIds.length > 0) {
      await this.repos.scenariosAndAwards.saveAwardRecommendation(ctx, {
        ...existing,
        status: 'stale',
        approvalStages: reconciled.stages,
        updatedAt: new Date().toISOString(),
      });
    }
  }
}
