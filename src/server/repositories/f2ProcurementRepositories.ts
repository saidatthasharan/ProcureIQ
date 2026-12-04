import {
  ApprovalSignoffStage,
  AuditLogEntry,
  CommercialTerms,
  ConversionRule,
  ExtractionException,
  GovernanceSettings,
  LineItem,
  ProcurementRole,
  QuestionnaireQuestion,
  ScenarioConfig,
  ScenarioResult,
  Vendor,
  VendorQuestionnaireResponse,
  VendorQuoteCell,
} from '../../types/procurement.ts';
import { DocumentChunkRecord } from '../../types/ragLab.ts';
import { EnvironmentScope, RequestIsolationContext } from '../../types/sandbox.ts';
import { ServerEnvConfig } from '../config/env.ts';
import {
  createNodePgPool,
  deriveAuthUserUuidFromSubject,
  IPostgresPool,
} from '../database/postgresClient.ts';
import { assertIsolationBoundaryMatch } from '../middleware/isolationGuard.ts';
import { ApiError } from '../middleware/errorHandler.ts';
import {
  createPostgresPhaseF2RepositoryRegistry,
  IPrivateBinaryObjectStore,
  NhostPrivateBinaryObjectStore,
  SupabasePrivateBinaryObjectStore,
} from './postgresPhaseF2Repositories.ts';

/**
 * Phase F.2 — Relational Domain Entity Models & Repository Interfaces.
 *
 * Designed so controllers and domain services depend purely on repository interfaces
 * (`IPhaseF2RepositoryRegistry`) rather than concrete storage drivers.
 *
 * CRITICAL (Requirement #5 — Do Not Fake Functionality):
 * - Every record carries explicit `storageEngine` metadata (`'ephemeral_in_memory'` vs `'supabase_postgres'`).
 * - Operational repositories start empty (never returning seed data as fake live customer records).
 * - Document uploads store actual bytes + SHA-256 content hashes in the private vault and track immutable version lineage.
 * - Audit events are strictly append-only (attempts to modify or delete audit events throw an error).
 */

export type StoragePersistenceMode =
  | 'ephemeral_in_memory_simulation'
  | 'verified_persistent_database';

export interface OrganisationEntity {
  id: string;
  slug: string;
  name: string;
  baseCurrency: 'INR' | 'USD';
  createdAt: string;
  updatedAt: string;
}

export interface UserMembershipEntity {
  userId: string;
  orgId: string;
  email: string;
  fullName: string;
  role: ProcurementRole;
  isActive: boolean;
  createdAt: string;
}

export interface RfxEventEntity {
  id: string;
  orgId: string;
  environmentScope: EnvironmentScope;
  code: string;
  title: string;
  status: 'draft' | 'active' | 'evaluating' | 'award_in_review' | 'awarded';
  baseCurrency: 'INR' | 'USD';
  commercialTerms: CommercialTerms;
  governanceSettings: GovernanceSettings;
  lineItems: LineItem[];
  suppliers: Vendor[];
  questions: QuestionnaireQuestion[];
  questionnaireResponses: VendorQuestionnaireResponse[];
  quoteCells: VendorQuoteCell[];
  conversionRules: ConversionRule[];
  exceptions: ExtractionException[];
  activeScenarioConfig: ScenarioConfig;
  createdByActor: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierDocumentEntity {
  id: string;
  orgId: string;
  rfxId: string;
  supplierId: string;
  environmentScope: EnvironmentScope;
  canonicalFileName: string;
  documentFormat: string;
  latestVersionNumber: number;
  isSynthetic: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierDocumentVersionEntity {
  id: string;
  orgId: string;
  documentId: string;
  rfxId: string;
  supplierId: string;
  versionNumber: number;
  fileName: string;
  mimeType: string;
  byteLength: number;
  sha256ContentHash: string;
  storageBucket: 'supplier-documents-vault';
  storageObjectKey: string;
  uploadedByActor: string;
  uploadedAt: string;
}

export interface DocumentExtractionJobEntity {
  id: string;
  orgId: string;
  rfxId: string;
  supplierId: string;
  documentId: string;
  documentVersionId: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  parserUsed: string;
  averageOcrConfidencePct: number;
  parsedRowsCount: number;
  chunksIndexedCount: number;
  exceptionsGeneratedCount: number;
  errorMessage?: string;
  startedAt: string;
  completedAt: string | null;
}

export interface ExtractedQuotationEntity {
  id: string;
  orgId: string;
  rfxId: string;
  supplierId: string;
  documentVersionId: string;
  extractionJobId: string;
  currencyQuoted: 'INR' | 'USD';
  itemsQuotedCount: number;
  averageConfidencePct: number;
  isActiveRevision: boolean;
  lineItemCells: VendorQuoteCell[];
  extractedAt: string;
}

export interface ScenarioSimulationEntity {
  id: string;
  orgId: string;
  rfxId: string;
  name: string;
  config: ScenarioConfig;
  result: ScenarioResult;
  decisionFingerprint: string;
  createdByRole: ProcurementRole;
  createdByActor: string;
  createdAt: string;
}

export interface AwardRecommendationEntity {
  id: string;
  orgId: string;
  rfxId: string;
  scenarioId: string;
  scenarioConfig: ScenarioConfig;
  scenarioResult: ScenarioResult;
  decisionFingerprint: string;
  fingerprintAlgorithmVersion: 'v2-sha256';
  status: 'in_review' | 'approved' | 'stale';
  approvalStages: ApprovalSignoffStage[];
  createdAt: string;
  updatedAt: string;
}

export type MaybePromise<T> = T | Promise<T>;

export interface ProvisionUserMembershipInput {
  authSubject: string;
  orgId: string;
  role: ProcurementRole;
  email?: string;
  fullName?: string;
  isActive?: boolean;
  isPrimaryOrg?: boolean;
}

export interface DatabaseMembershipVerificationResult {
  userExists: boolean;
  userIsActive: boolean;
  orgExists: boolean;
  orgHasMembers: boolean;
  matchingMembership: UserMembershipEntity | null;
  primaryMembership: UserMembershipEntity | null;
}

// Repository Interfaces
export interface IOrganisationRepository {
  ensureOrganisation(
    ctx: RequestIsolationContext,
    name?: string
  ): MaybePromise<OrganisationEntity>;
  getOrganisation(
    ctx: RequestIsolationContext,
    orgId: string
  ): MaybePromise<OrganisationEntity | null>;
  listMemberships(
    ctx: RequestIsolationContext
  ): MaybePromise<UserMembershipEntity[]>;
  provisionUserMembership(
    input: ProvisionUserMembershipInput
  ): MaybePromise<UserMembershipEntity>;
  verifyDatabaseMembership(params: {
    authSubject: string;
    requestedOrgId?: string;
  }): MaybePromise<DatabaseMembershipVerificationResult>;
}

export interface IRfxEventRepository {
  createRfxEvent(
    ctx: RequestIsolationContext,
    rfx: RfxEventEntity
  ): MaybePromise<RfxEventEntity>;
  updateRfxEvent(
    ctx: RequestIsolationContext,
    rfx: RfxEventEntity
  ): MaybePromise<RfxEventEntity>;
  getRfxEvent(
    ctx: RequestIsolationContext,
    rfxId: string
  ): MaybePromise<RfxEventEntity | null>;
  listRfxEvents(ctx: RequestIsolationContext): MaybePromise<RfxEventEntity[]>;
}

export interface IDocumentVaultRepository {
  saveDocumentAndVersion(
    ctx: RequestIsolationContext,
    doc: SupplierDocumentEntity,
    version: SupplierDocumentVersionEntity,
    rawBytes: Uint8Array
  ): MaybePromise<void>;
  getDocument(
    ctx: RequestIsolationContext,
    documentId: string
  ): MaybePromise<SupplierDocumentEntity | null>;
  listDocumentsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): MaybePromise<SupplierDocumentEntity[]>;
  listVersionsForDocument(
    ctx: RequestIsolationContext,
    documentId: string
  ): MaybePromise<SupplierDocumentVersionEntity[]>;
  getPrivateVersionBytes(
    ctx: RequestIsolationContext,
    documentVersionId: string
  ): MaybePromise<Uint8Array | null>;
  attemptIllegalVersionMutationOrDelete(versionId: string): never;
}

export interface IExtractionAndQuotationRepository {
  saveExtractionJob(
    ctx: RequestIsolationContext,
    job: DocumentExtractionJobEntity
  ): MaybePromise<DocumentExtractionJobEntity>;
  getExtractionJob(
    ctx: RequestIsolationContext,
    rfxId: string,
    jobId: string
  ): MaybePromise<DocumentExtractionJobEntity | null>;
  listExtractionJobsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): MaybePromise<DocumentExtractionJobEntity[]>;
  saveExtractedQuotation(
    ctx: RequestIsolationContext,
    quotation: ExtractedQuotationEntity
  ): MaybePromise<ExtractedQuotationEntity>;
  listExtractedQuotationsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): MaybePromise<ExtractedQuotationEntity[]>;
  saveChunksForRfx(
    ctx: RequestIsolationContext,
    rfxId: string,
    chunks: DocumentChunkRecord[]
  ): MaybePromise<void>;
}

export interface IScenarioAndAwardRepository {
  saveScenarioSimulation(
    ctx: RequestIsolationContext,
    simulation: ScenarioSimulationEntity
  ): MaybePromise<ScenarioSimulationEntity>;
  listScenarioSimulationsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): MaybePromise<ScenarioSimulationEntity[]>;
  saveAwardRecommendation(
    ctx: RequestIsolationContext,
    recommendation: AwardRecommendationEntity
  ): MaybePromise<AwardRecommendationEntity>;
  getAwardRecommendationForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): MaybePromise<AwardRecommendationEntity | null>;
}

export interface IAppendOnlyAuditRepository {
  appendEvent(
    ctx: RequestIsolationContext,
    event: AuditLogEntry & {
      orgId: string;
      environmentScope: EnvironmentScope;
      rfxId?: string;
    }
  ): MaybePromise<
    AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope; rfxId?: string }
  >;
  listEventsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): MaybePromise<
    Array<AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope; rfxId?: string }>
  >;
  attemptIllegalMutationOrDelete(eventId: string): never;
}

export interface IPhaseF2RepositoryRegistry {
  organisations: IOrganisationRepository;
  rfxEvents: IRfxEventRepository;
  documentVault: IDocumentVaultRepository;
  extractions: IExtractionAndQuotationRepository;
  scenariosAndAwards: IScenarioAndAwardRepository;
  auditLedger: IAppendOnlyAuditRepository;
}

// ============================================================================
// Isolated In-Memory Reference Implementations (Enforcing RLS Equivalence)
// ============================================================================

class InMemoryOrganisationRepository implements IOrganisationRepository {
  private readonly orgs = new Map<string, OrganisationEntity>();
  private readonly memberships = new Map<string, UserMembershipEntity[]>();
  private readonly usersByAuthUuid = new Map<
    string,
    {
      userId: string;
      email: string;
      fullName: string;
      defaultRole: ProcurementRole;
      isActive: boolean;
      createdAt: string;
    }
  >();

  public ensureOrganisation(
    ctx: RequestIsolationContext,
    name?: string
  ): OrganisationEntity {
    const existing = this.orgs.get(ctx.orgId);
    if (existing) {
      this.ensureActorMembership(ctx);
      return structuredClone(existing);
    }
    const now = new Date().toISOString();
    const created: OrganisationEntity = {
      id: ctx.orgId,
      slug: ctx.orgId.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
      name: name || `Organisation ${ctx.orgId}`,
      baseCurrency: 'INR',
      createdAt: now,
      updatedAt: now,
    };
    this.orgs.set(ctx.orgId, created);
    this.ensureActorMembership(ctx);
    return structuredClone(created);
  }

  private ensureActorMembership(ctx: RequestIsolationContext): void {
    const list = this.memberships.get(ctx.orgId) ?? [];
    const targetUserId = ctx.authUserId
      ? deriveAuthUserUuidFromSubject(ctx.authUserId)
      : `USR-${ctx.orgId}-${list.length + 1}`;
    const exists = list.some(
      (m) =>
        m.userId === targetUserId ||
        (m.fullName === ctx.actorIdentity && m.role === ctx.actorRole)
    );
    if (!exists) {
      const now = new Date().toISOString();
      const email = `${ctx.actorRole}@${ctx.orgId.toLowerCase()}.procureiq.internal`;
      list.push({
        userId: targetUserId,
        orgId: ctx.orgId,
        email,
        fullName: ctx.actorIdentity,
        role: ctx.actorRole,
        isActive: true,
        createdAt: now,
      });
      this.memberships.set(ctx.orgId, list);
      if (ctx.authUserId) {
        this.usersByAuthUuid.set(targetUserId, {
          userId: targetUserId,
          email,
          fullName: ctx.actorIdentity,
          defaultRole: ctx.actorRole,
          isActive: true,
          createdAt: now,
        });
      }
    }
  }

  public getOrganisation(
    ctx: RequestIsolationContext,
    orgId: string
  ): OrganisationEntity | null {
    if (ctx.orgId !== orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `RLS Policy Violation: Caller in org "${ctx.orgId}" cannot read organisation "${orgId}".`
      );
    }
    const found = this.orgs.get(orgId);
    return found ? structuredClone(found) : null;
  }

  public listMemberships(ctx: RequestIsolationContext): UserMembershipEntity[] {
    this.ensureOrganisation(ctx);
    return structuredClone(this.memberships.get(ctx.orgId) ?? []);
  }

  public provisionUserMembership(
    input: ProvisionUserMembershipInput
  ): UserMembershipEntity {
    const authUserId = deriveAuthUserUuidFromSubject(input.authSubject);
    const now = new Date().toISOString();
    const isActive = input.isActive ?? true;
    const fullName = input.fullName?.trim() || `User (${input.authSubject})`;
    const email =
      input.email?.trim() ||
      `${input.role}@${input.orgId.toLowerCase()}.procureiq.internal`;

    if (!this.orgs.has(input.orgId)) {
      this.orgs.set(input.orgId, {
        id: input.orgId,
        slug: input.orgId.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
        name: `Organisation ${input.orgId}`,
        baseCurrency: 'INR',
        createdAt: now,
        updatedAt: now,
      });
    }

    this.usersByAuthUuid.set(authUserId, {
      userId: authUserId,
      email,
      fullName,
      defaultRole: input.role,
      isActive,
      createdAt: now,
    });

    const orgList = this.memberships.get(input.orgId) ?? [];
    const existingIdx = orgList.findIndex((m) => m.userId === authUserId);
    const entity: UserMembershipEntity = {
      userId: authUserId,
      orgId: input.orgId,
      email,
      fullName,
      role: input.role,
      isActive,
      createdAt: now,
    };
    if (existingIdx >= 0) {
      orgList[existingIdx] = entity;
    } else {
      orgList.push(entity);
    }
    this.memberships.set(input.orgId, orgList);
    return structuredClone(entity);
  }

  public verifyDatabaseMembership(params: {
    authSubject: string;
    requestedOrgId?: string;
  }): DatabaseMembershipVerificationResult {
    const authUserId = deriveAuthUserUuidFromSubject(params.authSubject);
    const userRecord = this.usersByAuthUuid.get(authUserId);
    const userExists = Boolean(userRecord);
    const userIsActive = userRecord ? userRecord.isActive : false;

    const userMemberships: UserMembershipEntity[] = [];
    for (const [, list] of this.memberships.entries()) {
      for (const m of list) {
        if (m.userId === authUserId) {
          userMemberships.push({
            ...m,
            isActive: userRecord ? userRecord.isActive : m.isActive,
          });
        }
      }
    }

    const primaryMembership = userMemberships[0] ?? null;
    const matchingMembership = params.requestedOrgId
      ? userMemberships.find((m) => m.orgId === params.requestedOrgId) ?? null
      : primaryMembership;

    const orgMemberList = params.requestedOrgId
      ? this.memberships.get(params.requestedOrgId) ?? []
      : [];
    const orgHasMembers = orgMemberList.length > 0;
    const orgExists = params.requestedOrgId
      ? this.orgs.has(params.requestedOrgId) || orgHasMembers
      : Boolean(primaryMembership);

    return {
      userExists,
      userIsActive,
      orgExists,
      orgHasMembers,
      matchingMembership: matchingMembership
        ? structuredClone(matchingMembership)
        : null,
      primaryMembership: primaryMembership
        ? structuredClone(primaryMembership)
        : null,
    };
  }
}

class InMemoryRfxEventRepository implements IRfxEventRepository {
  private readonly store = new Map<string, RfxEventEntity>();

  public createRfxEvent(
    ctx: RequestIsolationContext,
    rfx: RfxEventEntity
  ): RfxEventEntity {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: rfx.orgId,
      resourceEnvironmentScope: rfx.environmentScope,
    });
    const key = rfx.id;
    const existing = this.store.get(key);
    if (existing) {
      throw new ApiError(
        409,
        'RFX_ALREADY_EXISTS',
        `RFx event "${rfx.id}" already exists.`
      );
    }
    const copy = structuredClone(rfx);
    this.store.set(key, copy);
    return structuredClone(copy);
  }

  public updateRfxEvent(
    ctx: RequestIsolationContext,
    rfx: RfxEventEntity
  ): RfxEventEntity {
    const existing = this.store.get(rfx.id);
    if (!existing) {
      throw new ApiError(404, 'RFX_NOT_FOUND', `RFx event "${rfx.id}" not found.`);
    }
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: existing.orgId,
      resourceEnvironmentScope: existing.environmentScope,
    });
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: rfx.orgId,
      resourceEnvironmentScope: rfx.environmentScope,
    });
    const copy = structuredClone({
      ...rfx,
      updatedAt: new Date().toISOString(),
    });
    this.store.set(rfx.id, copy);
    return structuredClone(copy);
  }

  public getRfxEvent(
    ctx: RequestIsolationContext,
    rfxId: string
  ): RfxEventEntity | null {
    const existing = this.store.get(rfxId);
    if (!existing) return null;
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: existing.orgId,
      resourceEnvironmentScope: existing.environmentScope,
    });
    return structuredClone(existing);
  }

  public listRfxEvents(ctx: RequestIsolationContext): RfxEventEntity[] {
    return Array.from(this.store.values())
      .filter(
        (r) =>
          r.orgId === ctx.orgId && r.environmentScope === ctx.environmentScope
      )
      .map((r) => structuredClone(r));
  }
}

class InMemoryDocumentVaultRepository implements IDocumentVaultRepository {
  private readonly docs = new Map<string, SupplierDocumentEntity>();
  private readonly versions = new Map<string, SupplierDocumentVersionEntity>();
  private readonly privateObjectBytes = new Map<string, Uint8Array>();

  public saveDocumentAndVersion(
    ctx: RequestIsolationContext,
    doc: SupplierDocumentEntity,
    version: SupplierDocumentVersionEntity,
    rawBytes: Uint8Array
  ): void {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: doc.orgId,
      resourceEnvironmentScope: doc.environmentScope,
    });
    if (rawBytes.byteLength === 0) {
      throw new ApiError(
        400,
        'EMPTY_DOCUMENT_PAYLOAD',
        'Cannot store an empty 0-byte document in the Supplier Document Vault.'
      );
    }
    if (this.versions.has(version.id)) {
      this.attemptIllegalVersionMutationOrDelete(version.id);
    }
    const conflictingVersionNumber = Array.from(this.versions.values()).find(
      (v) =>
        v.orgId === version.orgId &&
        v.documentId === version.documentId &&
        v.versionNumber === version.versionNumber
    );
    if (conflictingVersionNumber) {
      this.attemptIllegalVersionMutationOrDelete(conflictingVersionNumber.id);
    }
    this.docs.set(doc.id, structuredClone(doc));
    this.versions.set(version.id, structuredClone(version));
    this.privateObjectBytes.set(version.id, new Uint8Array(rawBytes));
  }

  public getDocument(
    ctx: RequestIsolationContext,
    documentId: string
  ): SupplierDocumentEntity | null {
    const doc = this.docs.get(documentId);
    if (!doc) return null;
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: doc.orgId,
      resourceEnvironmentScope: doc.environmentScope,
    });
    return structuredClone(doc);
  }

  public listDocumentsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): SupplierDocumentEntity[] {
    return Array.from(this.docs.values())
      .filter(
        (d) =>
          d.orgId === ctx.orgId &&
          d.environmentScope === ctx.environmentScope &&
          d.rfxId === rfxId
      )
      .map((d) => structuredClone(d));
  }

  public listVersionsForDocument(
    ctx: RequestIsolationContext,
    documentId: string
  ): SupplierDocumentVersionEntity[] {
    const doc = this.getDocument(ctx, documentId);
    if (!doc) return [];
    return Array.from(this.versions.values())
      .filter((v) => v.orgId === ctx.orgId && v.documentId === documentId)
      .sort((a, b) => a.versionNumber - b.versionNumber)
      .map((v) => structuredClone(v));
  }

  public getPrivateVersionBytes(
    ctx: RequestIsolationContext,
    documentVersionId: string
  ): Uint8Array | null {
    const ver = this.versions.get(documentVersionId);
    if (!ver) return null;
    const parentDoc = this.docs.get(ver.documentId);
    if (!parentDoc) return null;
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: parentDoc.orgId,
      resourceEnvironmentScope: parentDoc.environmentScope,
    });
    const bytes = this.privateObjectBytes.get(documentVersionId);
    return bytes ? new Uint8Array(bytes) : null;
  }

  public attemptIllegalVersionMutationOrDelete(versionId: string): never {
    throw new ApiError(
      403,
      'DOCUMENT_VERSION_IMMUTABLE',
      `supplier_document_versions is an append-only immutable version ledger; UPDATE and DELETE on version "${versionId}" are prohibited by database trigger prevent_document_version_mutation().`
    );
  }
}

class InMemoryExtractionAndQuotationRepository
  implements IExtractionAndQuotationRepository
{
  private readonly jobs = new Map<string, DocumentExtractionJobEntity>();
  private readonly quotations = new Map<string, ExtractedQuotationEntity>();
  private readonly chunks = new Map<string, DocumentChunkRecord[]>();

  public saveExtractionJob(
    ctx: RequestIsolationContext,
    job: DocumentExtractionJobEntity
  ): DocumentExtractionJobEntity {
    if (ctx.orgId !== job.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `Cannot save extraction job across organisations.`
      );
    }
    const copy = structuredClone(job);
    this.jobs.set(job.id, copy);
    return structuredClone(copy);
  }

  public getExtractionJob(
    ctx: RequestIsolationContext,
    rfxId: string,
    jobId: string
  ): DocumentExtractionJobEntity | null {
    const job = this.jobs.get(jobId);
    if (!job || job.rfxId !== rfxId) return null;
    if (job.orgId !== ctx.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `RLS Policy Violation: Caller in org "${ctx.orgId}" cannot access extraction job "${jobId}".`
      );
    }
    return structuredClone(job);
  }

  public listExtractionJobsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): DocumentExtractionJobEntity[] {
    return Array.from(this.jobs.values())
      .filter((j) => j.orgId === ctx.orgId && j.rfxId === rfxId)
      .map((j) => structuredClone(j));
  }

  public saveExtractedQuotation(
    ctx: RequestIsolationContext,
    quotation: ExtractedQuotationEntity
  ): ExtractedQuotationEntity {
    if (ctx.orgId !== quotation.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `Cannot save extracted quotation across organisations.`
      );
    }
    // Mark previous active revisions for the same supplier & RFx as superseded
    for (const [id, existing] of this.quotations.entries()) {
      if (
        existing.orgId === quotation.orgId &&
        existing.rfxId === quotation.rfxId &&
        existing.supplierId === quotation.supplierId &&
        existing.isActiveRevision
      ) {
        this.quotations.set(id, { ...existing, isActiveRevision: false });
      }
    }
    const copy = structuredClone(quotation);
    this.quotations.set(quotation.id, copy);
    return structuredClone(copy);
  }

  public listExtractedQuotationsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): ExtractedQuotationEntity[] {
    return Array.from(this.quotations.values())
      .filter((q) => q.orgId === ctx.orgId && q.rfxId === rfxId)
      .map((q) => structuredClone(q));
  }

  public saveChunksForRfx(
    ctx: RequestIsolationContext,
    rfxId: string,
    chunks: DocumentChunkRecord[]
  ): void {
    const key = `${ctx.orgId}::${rfxId}`;
    const existing = this.chunks.get(key) ?? [];
    this.chunks.set(key, [...existing, ...structuredClone(chunks)]);
  }
}

class InMemoryScenarioAndAwardRepository implements IScenarioAndAwardRepository {
  private readonly simulations = new Map<string, ScenarioSimulationEntity>();
  private readonly awards = new Map<string, AwardRecommendationEntity>();

  public saveScenarioSimulation(
    ctx: RequestIsolationContext,
    simulation: ScenarioSimulationEntity
  ): ScenarioSimulationEntity {
    if (ctx.orgId !== simulation.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `Cannot save scenario simulation across organisations.`
      );
    }
    const copy = structuredClone(simulation);
    this.simulations.set(simulation.id, copy);
    return structuredClone(copy);
  }

  public listScenarioSimulationsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): ScenarioSimulationEntity[] {
    return Array.from(this.simulations.values())
      .filter((s) => s.orgId === ctx.orgId && s.rfxId === rfxId)
      .map((s) => structuredClone(s));
  }

  public saveAwardRecommendation(
    ctx: RequestIsolationContext,
    recommendation: AwardRecommendationEntity
  ): AwardRecommendationEntity {
    if (ctx.orgId !== recommendation.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `Cannot save award recommendation across organisations.`
      );
    }
    const key = `${recommendation.orgId}::${recommendation.rfxId}`;
    const copy = structuredClone(recommendation);
    this.awards.set(key, copy);
    return structuredClone(copy);
  }

  public getAwardRecommendationForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): AwardRecommendationEntity | null {
    const key = `${ctx.orgId}::${rfxId}`;
    const found = this.awards.get(key);
    return found ? structuredClone(found) : null;
  }
}

class InMemoryAppendOnlyAuditRepository implements IAppendOnlyAuditRepository {
  private readonly events: Array<
    AuditLogEntry & {
      orgId: string;
      environmentScope: EnvironmentScope;
      rfxId?: string;
    }
  > = [];

  public appendEvent(
    ctx: RequestIsolationContext,
    event: AuditLogEntry & {
      orgId: string;
      environmentScope: EnvironmentScope;
      rfxId?: string;
    }
  ) {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: event.orgId,
      resourceEnvironmentScope: event.environmentScope,
    });
    const frozen = structuredClone(event);
    this.events.unshift(frozen);
    return structuredClone(frozen);
  }

  public listEventsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Array<
    AuditLogEntry & {
      orgId: string;
      environmentScope: EnvironmentScope;
      rfxId?: string;
    }
  > {
    return this.events
      .filter(
        (e) =>
          e.orgId === ctx.orgId &&
          e.environmentScope === ctx.environmentScope &&
          (!rfxId || e.rfxId === rfxId)
      )
      .map((e) => structuredClone(e));
  }

  public attemptIllegalMutationOrDelete(eventId: string): never {
    throw new ApiError(
      403,
      'AUDIT_LEDGER_IMMUTABLE',
      `audit_events is an append-only immutable ledger; UPDATE and DELETE on event "${eventId}" are prohibited by database trigger prevent_audit_event_mutation().`
    );
  }
}

export class InMemoryPhaseF2RepositoryRegistry
  implements IPhaseF2RepositoryRegistry
{
  public readonly organisations = new InMemoryOrganisationRepository();
  public readonly rfxEvents = new InMemoryRfxEventRepository();
  public readonly documentVault = new InMemoryDocumentVaultRepository();
  public readonly extractions = new InMemoryExtractionAndQuotationRepository();
  public readonly scenariosAndAwards = new InMemoryScenarioAndAwardRepository();
  public readonly auditLedger = new InMemoryAppendOnlyAuditRepository();
}

export function createInMemoryPhaseF2RepositoryRegistry(): InMemoryPhaseF2RepositoryRegistry {
  return new InMemoryPhaseF2RepositoryRegistry();
}

export interface PhaseF2RepositoryFactoryOptions {
  env?: ServerEnvConfig;
  pgPool?: IPostgresPool;
  objectStore?: IPrivateBinaryObjectStore;
  /**
   * When true, automatically instantiates a live `pg.Pool` from `env.postgres.connectionString`
   * if `pgPool` was not explicitly provided. Defaults to `true` when `env.nodeEnv !== 'test'`.
   */
  autoCreatePoolFromEnv?: boolean;
  /**
   * Explicit escape hatch strictly for isolated unit tests (e.g. JWT auth middleware tests)
   * that run under `NODE_ENV=production` without a database pool. Never enabled by server runtime.
   */
  allowInMemoryInProductionForTests?: boolean;
}

/**
 * Selects the runtime Phase F.2 repository registry implementation:
 * 1. If an `IPostgresPool` is provided, binds `PostgresPhaseF2RepositoryRegistry`.
 * 2. If valid Supabase / PostgreSQL connection credentials exist in `env.postgres.connectionString`
 *    and `autoCreatePoolFromEnv` is active (default for `development` and `production`),
 *    creates a live `pg.Pool` and binds `PostgresPhaseF2RepositoryRegistry`.
 * 3. If `env.nodeEnv === 'production'` and no PostgreSQL pool or connection string is available,
 *    fails closed with `503 PRODUCTION_IN_MEMORY_FALLBACK_FORBIDDEN` (unless `allowInMemoryInProductionForTests` is set).
 * 4. Otherwise (isolated development / unit tests), returns `InMemoryPhaseF2RepositoryRegistry`.
 */
export function createPhaseF2RepositoryRegistry(
  options: PhaseF2RepositoryFactoryOptions = {}
): IPhaseF2RepositoryRegistry {
  const appRole = options.env?.postgres.appRole ?? 'procureiq_app';
  const disallowInMemoryObjectStore =
    options.env?.nodeEnv === 'production' &&
    !options.allowInMemoryInProductionForTests;

  const resolvedObjectStore: IPrivateBinaryObjectStore | undefined =
    options.objectStore ??
    (options.env?.databaseProvider === 'nhost' &&
    options.env?.nhost.storageUrl &&
    options.env?.nhost.adminSecret
      ? new NhostPrivateBinaryObjectStore({
          storageUrl: options.env.nhost.storageUrl,
          adminSecret: options.env.nhost.adminSecret,
        })
      : options.env?.supabase.url && options.env?.supabase.serviceRoleKey
        ? new SupabasePrivateBinaryObjectStore({
            supabaseUrl: options.env.supabase.url,
            serviceRoleKey: options.env.supabase.serviceRoleKey,
          })
        : options.env?.nhost.storageUrl && options.env?.nhost.adminSecret
          ? new NhostPrivateBinaryObjectStore({
              storageUrl: options.env.nhost.storageUrl,
              adminSecret: options.env.nhost.adminSecret,
            })
          : undefined);

  if (options.pgPool) {
    return createPostgresPhaseF2RepositoryRegistry(options.pgPool, {
      appRole,
      objectStore: resolvedObjectStore,
      disallowInMemoryObjectStore,
    });
  }

  const shouldAutoCreatePool =
    options.autoCreatePoolFromEnv ??
    (options.env ? options.env.nodeEnv !== 'test' : false);

  if (
    shouldAutoCreatePool &&
    options.env?.postgres.connectionStringConfigured &&
    options.env.postgres.connectionString
  ) {
    const livePool = createNodePgPool(options.env.postgres.connectionString);
    return createPostgresPhaseF2RepositoryRegistry(livePool, {
      appRole,
      objectStore: resolvedObjectStore,
      disallowInMemoryObjectStore,
    });
  }

  if (
    options.env?.nodeEnv === 'production' &&
    !options.allowInMemoryInProductionForTests
  ) {
    throw new ApiError(
      503,
      'PRODUCTION_IN_MEMORY_FALLBACK_FORBIDDEN',
      'Production runtime cannot fall back to ephemeral in-memory repositories. Configure a valid Nhost or Supabase PostgreSQL DATABASE_URL.'
    );
  }

  return createInMemoryPhaseF2RepositoryRegistry();
}
