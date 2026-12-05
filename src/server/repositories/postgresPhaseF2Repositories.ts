import {
  ApprovalSignoffStage,
  AuditLogEntry,
  ProcurementRole,
  ScenarioConfig,
  ScenarioResult,
  VendorQuoteCell,
} from '../../types/procurement.ts';
import { DocumentChunkRecord } from '../../types/ragLab.ts';
import { EnvironmentScope, RequestIsolationContext } from '../../types/sandbox.ts';
import { calculateVendorQualification, sha256Hex } from '../../services/procurementEngine.ts';
import {
  deriveAuthUserUuidFromSubject,
  deriveDeterministicAuthUserId,
  executeTenantScopedTransaction,
  IPostgresPool,
  IPostgresPoolClient,
} from '../database/postgresClient.ts';
import { ApiError } from '../middleware/errorHandler.ts';
import { assertIsolationBoundaryMatch } from '../middleware/isolationGuard.ts';
import {
  AwardRecommendationEntity,
  DatabaseMembershipVerificationResult,
  DocumentExtractionJobEntity,
  ExtractedQuotationEntity,
  IAppendOnlyAuditRepository,
  IDocumentVaultRepository,
  IExtractionAndQuotationRepository,
  IOrganisationRepository,
  IPhaseF2RepositoryRegistry,
  IRfxEventRepository,
  IScenarioAndAwardRepository,
  OrganisationEntity,
  ProvisionUserMembershipInput,
  RfxEventEntity,
  ScenarioSimulationEntity,
  SupplierDocumentEntity,
  SupplierDocumentVersionEntity,
  UserMembershipEntity,
} from './f2ProcurementRepositories.ts';

export const PRIVATE_SUPPLIER_DOCUMENTS_BUCKET = 'supplier-documents-vault' as const;
const MAX_VAULT_OBJECT_BYTES = 26_214_400; // 25 MB

export interface IPrivateBinaryObjectStore {
  readonly implementationName:
    | 'NhostPrivateBinaryObjectStore'
    | 'SupabasePrivateBinaryObjectStore'
    | 'InMemoryPrivateBinaryObjectStore';
  putObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    bytes: Uint8Array,
    expectedSha256: string
  ): Promise<void>;
  getObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    expectedSha256: string
  ): Promise<Uint8Array | null>;
}

export interface ValidatedOrganisationObjectPath {
  bucketName: typeof PRIVATE_SUPPLIER_DOCUMENTS_BUCKET;
  bucketRelativePath: string;
  canonicalObjectKey: string;
  orgIdSegment: string;
  rfxIdSegment: string;
  supplierIdSegment: string;
}

/**
 * Validates and normalizes an object key inside the private `supplier-documents-vault` bucket.
 * Enforces:
 * - Zero path traversal (`..`, `\`, leading `/`, empty segments, or control chars).
 * - Minimum 3 folder segments (`{org_id}/{rfx_id}/{supplier_id}/{version_filename}`),
 *   matching PostgreSQL `storage.objects` RLS policy `array_length(storage.foldername(name), 1) >= 3`.
 * - Strict tenant confinement: `(storage.foldername(name))[1]` MUST equal `callerOrgId`.
 */
export function validateOrganisationScopedObjectPath(
  callerOrgId: string,
  storageObjectKey: string
): ValidatedOrganisationObjectPath {
  const rawKey = String(storageObjectKey || '').trim();
  if (
    !rawKey ||
    rawKey.includes('..') ||
    rawKey.includes('\\') ||
    rawKey.startsWith('/') ||
    rawKey.endsWith('/') ||
    rawKey.includes('//') ||
    /[\u0000-\u001f]/.test(rawKey)
  ) {
    throw new ApiError(
      400,
      'INVALID_STORAGE_OBJECT_KEY',
      'Storage object key contains invalid path segments or traversal sequences.'
    );
  }

  const bucketPrefix = `${PRIVATE_SUPPLIER_DOCUMENTS_BUCKET}/`;
  const bucketRelativePath = rawKey.startsWith(bucketPrefix)
    ? rawKey.slice(bucketPrefix.length)
    : rawKey;

  const segments = bucketRelativePath.split('/').filter((s) => s.length > 0);
  if (segments.length < 4) {
    throw new ApiError(
      400,
      'INVALID_STORAGE_OBJECT_KEY',
      `Storage object key must follow "{org_id}/{rfx_id}/{supplier_id}/{version_filename}" inside private bucket "${PRIVATE_SUPPLIER_DOCUMENTS_BUCKET}".`
    );
  }

  const [orgIdSegment, rfxIdSegment, supplierIdSegment, ...fileSegments] =
    segments as [string, string, string, ...string[]];
  const fileLeaf = fileSegments.join('/');

  if (!/^v[1-9]\d*_.+/i.test(fileLeaf)) {
    throw new ApiError(
      400,
      'INVALID_STORAGE_OBJECT_KEY',
      `Storage object key filename segment "${fileLeaf}" must include an explicit immutable version prefix ("v{n}_{filename}").`
    );
  }

  if (orgIdSegment !== callerOrgId) {
    throw new ApiError(
      403,
      'CROSS_ORGANISATION_ACCESS_DENIED',
      `Cross-organisation storage access denied: caller in organisation "${callerOrgId}" cannot access storage path owned by organisation "${orgIdSegment}".`
    );
  }

  return {
    bucketName: PRIVATE_SUPPLIER_DOCUMENTS_BUCKET,
    bucketRelativePath,
    canonicalObjectKey: `${PRIVATE_SUPPLIER_DOCUMENTS_BUCKET}/${bucketRelativePath}`,
    orgIdSegment,
    rfxIdSegment,
    supplierIdSegment,
  };
}

export interface SupabasePrivateBinaryObjectStoreOptions {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucketName?: typeof PRIVATE_SUPPLIER_DOCUMENTS_BUCKET;
  fetchImpl?: typeof fetch;
}

/**
 * Production Private Supabase Storage Adapter for `IPrivateBinaryObjectStore`.
 *
 * Security & Integrity Guarantees:
 * 1. Uses dedicated private bucket `supplier-documents-vault` (`public = FALSE`).
 * 2. Never exposes or constructs public URLs (`/storage/v1/object/public/...` is never used).
 * 3. Keeps `serviceRoleKey` strictly server-side in a private field and redacts tokens from errors.
 * 4. Enforces organisation-scoped object paths (`{org_id}/{rfx_id}/{supplier_id}/v{n}_{filename}`)
 *    on both upload (`putObject`) and download (`getObject`).
 * 5. Enforces `x-upsert: false` on upload so existing immutable document versions can never be overwritten.
 * 6. Verifies SHA-256 content hashes before upload and after download against the PostgreSQL version ledger.
 */
export class SupabasePrivateBinaryObjectStore implements IPrivateBinaryObjectStore {
  public readonly implementationName = 'SupabasePrivateBinaryObjectStore' as const;
  private readonly baseUrl: string;
  readonly #serviceRoleKey: string;
  private readonly bucketName: typeof PRIVATE_SUPPLIER_DOCUMENTS_BUCKET;
  private readonly fetchFn: typeof fetch;

  constructor(options: SupabasePrivateBinaryObjectStoreOptions) {
    const trimmedUrl = String(options.supabaseUrl || '').trim().replace(/\/+$/, '');
    const trimmedKey = String(options.serviceRoleKey || '').trim();
    if (!trimmedUrl || !/^https?:\/\//i.test(trimmedUrl)) {
      throw new ApiError(
        500,
        'SUPABASE_STORAGE_URL_INVALID',
        'SupabasePrivateBinaryObjectStore requires a valid HTTP/HTTPS SUPABASE_URL.'
      );
    }
    if (!trimmedKey) {
      throw new ApiError(
        500,
        'SUPABASE_STORAGE_KEY_MISSING',
        'SupabasePrivateBinaryObjectStore requires a server-side SUPABASE_SERVICE_ROLE_KEY.'
      );
    }
    this.baseUrl = trimmedUrl;
    this.#serviceRoleKey = trimmedKey;
    this.bucketName = options.bucketName ?? PRIVATE_SUPPLIER_DOCUMENTS_BUCKET;
    this.fetchFn = options.fetchImpl ?? fetch;
  }

  public getBucketName(): typeof PRIVATE_SUPPLIER_DOCUMENTS_BUCKET {
    return this.bucketName;
  }

  private redactErrorText(raw: string): string {
    if (!raw) return 'Unknown storage error';
    return raw
      .split(this.#serviceRoleKey)
      .join('[REDACTED_SERVICE_ROLE_KEY]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  }

  private encodeBucketRelativePath(bucketRelativePath: string): string {
    return bucketRelativePath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  public async putObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    bytes: Uint8Array,
    expectedSha256: string
  ): Promise<void> {
    if (bytes.byteLength === 0) {
      throw new ApiError(
        400,
        'EMPTY_DOCUMENT_PAYLOAD',
        'Cannot upload an empty 0-byte document to private Supabase Storage.'
      );
    }
    if (bytes.byteLength > MAX_VAULT_OBJECT_BYTES) {
      throw new ApiError(
        413,
        'DOCUMENT_FILE_TOO_LARGE',
        `Document payload (${bytes.byteLength} bytes) exceeds 25 MB vault limit.`
      );
    }

    const actualSha256 = sha256Hex(Buffer.from(bytes).toString('hex'));
    if (actualSha256 !== expectedSha256) {
      throw new ApiError(
        422,
        'DOCUMENT_HASH_MISMATCH',
        `Document SHA-256 integrity check failed prior to Supabase Storage upload (expected ${expectedSha256}, actual ${actualSha256}).`
      );
    }

    const validatedPath = validateOrganisationScopedObjectPath(
      ctx.orgId,
      storageObjectKey
    );
    const encodedPath = this.encodeBucketRelativePath(
      validatedPath.bucketRelativePath
    );
    const targetUrl = `${this.baseUrl}/storage/v1/object/${this.bucketName}/${encodedPath}`;

    let response: Response;
    try {
      response = await this.fetchFn(targetUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.#serviceRoleKey}`,
          apikey: this.#serviceRoleKey,
          'Content-Type': 'application/octet-stream',
          'x-upsert': 'false',
          'x-procureiq-org-id': ctx.orgId,
          'x-procureiq-sha256': expectedSha256,
        },
        body: Buffer.from(bytes),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_WRITE_FAILED',
        `Private Supabase Storage upload failed (${this.redactErrorText(msg)}).`
      );
    }

    if (response.status === 409) {
      throw new ApiError(
        403,
        'DOCUMENT_VERSION_IMMUTABLE',
        `Immutable document version object "${validatedPath.canonicalObjectKey}" already exists in private bucket "${this.bucketName}" and cannot be overwritten.`
      );
    }

    if (!response.ok) {
      let errSnippet = '';
      try {
        errSnippet = (await response.text()).slice(0, 200);
      } catch {
        errSnippet = `HTTP ${response.status}`;
      }
      if (response.status === 400 && /Duplicate|already exists/i.test(errSnippet)) {
        throw new ApiError(
          403,
          'DOCUMENT_VERSION_IMMUTABLE',
          `Immutable document version object "${validatedPath.canonicalObjectKey}" already exists in private bucket "${this.bucketName}" and cannot be overwritten.`
        );
      }
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_WRITE_FAILED',
        `Private Supabase Storage rejected upload with HTTP ${response.status} (${this.redactErrorText(
          errSnippet
        )}).`
      );
    }
  }

  public async getObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    expectedSha256: string
  ): Promise<Uint8Array | null> {
    const validatedPath = validateOrganisationScopedObjectPath(
      ctx.orgId,
      storageObjectKey
    );
    const encodedPath = this.encodeBucketRelativePath(
      validatedPath.bucketRelativePath
    );
    const targetUrl = `${this.baseUrl}/storage/v1/object/authenticated/${this.bucketName}/${encodedPath}`;

    let response: Response;
    try {
      response = await this.fetchFn(targetUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.#serviceRoleKey}`,
          apikey: this.#serviceRoleKey,
          'x-procureiq-org-id': ctx.orgId,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_READ_FAILED',
        `Private Supabase Storage download failed (${this.redactErrorText(msg)}).`
      );
    }

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      let errSnippet = '';
      try {
        errSnippet = (await response.text()).slice(0, 200);
      } catch {
        errSnippet = `HTTP ${response.status}`;
      }
      if (response.status === 400 && /not_found|not found/i.test(errSnippet)) {
        return null;
      }
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_READ_FAILED',
        `Private Supabase Storage download failed with HTTP ${response.status} (${this.redactErrorText(
          errSnippet
        )}).`
      );
    }

    const arrayBuf = await response.arrayBuffer();
    const downloadedBytes = new Uint8Array(arrayBuf);
    const actualSha256 = sha256Hex(Buffer.from(downloadedBytes).toString('hex'));
    if (actualSha256 !== expectedSha256) {
      throw new ApiError(
        500,
        'DOCUMENT_INTEGRITY_VERIFICATION_FAILED',
        `Downloaded object "${validatedPath.canonicalObjectKey}" from private bucket "${this.bucketName}" failed SHA-256 verification against PostgreSQL version ledger.`
      );
    }

    return downloadedBytes;
  }
}

export interface NhostPrivateBinaryObjectStoreOptions {
  storageUrl: string;
  adminSecret: string;
  bucketName?: typeof PRIVATE_SUPPLIER_DOCUMENTS_BUCKET;
  fetchImpl?: typeof fetch;
}

/**
 * Derives a deterministic RFC-4122 UUIDv5-style identifier from a canonical
 * supplier document vault object key (`supplier-documents-vault/{org_id}/{rfx_id}/{supplier_id}/v{n}_{filename}`).
 *
 * Because Nhost Storage (`hasura-storage`) indexes files in `storage.files` by UUID `id`,
 * deriving a deterministic UUID from the immutable canonical object key guarantees:
 * 1. Stateless 1:1 resolution between PostgreSQL `storage_object_key` and Nhost Storage `fileId`.
 * 2. Database-level primary key rejection (`409 Conflict` / duplicate key) if any caller attempts
 *    to overwrite an existing immutable document version key.
 */
export function deriveDeterministicNhostFileId(canonicalObjectKey: string): string {
  const hashHex = sha256Hex(`procureiq:nhost-storage-file:${canonicalObjectKey}`);
  const timeLow = hashHex.slice(0, 8);
  const timeMid = hashHex.slice(8, 12);
  const timeHiAndVersion = `5${hashHex.slice(13, 16)}`;
  const variantNibble = ((parseInt(hashHex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  const clockSeq = `${variantNibble}${hashHex.slice(17, 20)}`;
  const node = hashHex.slice(20, 32);
  return `${timeLow}-${timeMid}-${timeHiAndVersion}-${clockSeq}-${node}`;
}

/**
 * Production Private Nhost Storage Adapter for `IPrivateBinaryObjectStore`.
 *
 * Uses the officially supported Nhost Storage REST API (`hasura-storage` `/v1/files`):
 * - Upload: `POST ${storageUrl}/files` (`multipart/form-data` with `bucket-id`, `metadata[]`, `file[]`)
 * - Download: `GET ${storageUrl}/files/${fileId}`
 *
 * Security & Integrity Guarantees:
 * 1. Uses dedicated private bucket `supplier-documents-vault` (`storage.buckets`).
 * 2. Never exposes or constructs public or presigned URLs; all access is authenticated backend-only.
 * 3. Uses a server-side Hasura admin session scoped to the database-verified user, organisation,
 *    and procurement role; the admin secret is never exposed to clients and is redacted from errors.
 * 4. Enforces organisation-scoped object paths (`{org_id}/{rfx_id}/{supplier_id}/v{n}_{filename}`)
 *    on both upload (`putObject`) and download (`getObject`).
 * 5. Enforces immutable document versions via deterministic file UUIDs (rejects duplicate uploads with `403 DOCUMENT_VERSION_IMMUTABLE`).
 * 6. Enforces 25 MB maximum file size (`413 DOCUMENT_FILE_TOO_LARGE`) and SHA-256 verification before upload and after download.
 */
export class NhostPrivateBinaryObjectStore implements IPrivateBinaryObjectStore {
  public readonly implementationName = 'NhostPrivateBinaryObjectStore' as const;
  private readonly storageUrl: string;
  readonly #adminSecret: string;
  private readonly bucketName: typeof PRIVATE_SUPPLIER_DOCUMENTS_BUCKET;
  private readonly fetchFn: typeof fetch;

  constructor(options: NhostPrivateBinaryObjectStoreOptions) {
    const trimmedUrl = String(options.storageUrl || '').trim().replace(/\/+$/, '');
    const trimmedSecret = String(options.adminSecret || '').trim();
    if (!trimmedUrl || !/^https?:\/\//i.test(trimmedUrl)) {
      throw new ApiError(
        500,
        'NHOST_STORAGE_URL_INVALID',
        'NhostPrivateBinaryObjectStore requires a valid HTTP/HTTPS NHOST_STORAGE_URL.'
      );
    }
    if (!trimmedSecret) {
      throw new ApiError(
        500,
        'NHOST_ADMIN_SECRET_MISSING',
        'NhostPrivateBinaryObjectStore requires a server-side NHOST_ADMIN_SECRET.'
      );
    }
    this.storageUrl = trimmedUrl;
    this.#adminSecret = trimmedSecret;
    this.bucketName = options.bucketName ?? PRIVATE_SUPPLIER_DOCUMENTS_BUCKET;
    this.fetchFn = options.fetchImpl ?? fetch;
  }

  public getBucketName(): typeof PRIVATE_SUPPLIER_DOCUMENTS_BUCKET {
    return this.bucketName;
  }

  public getStorageUrl(): string {
    return this.storageUrl;
  }

  private redactErrorText(raw: string): string {
    if (!raw) return 'Unknown storage error';
    return raw
      .split(this.#adminSecret)
      .join('[REDACTED_NHOST_ADMIN_SECRET]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  }

  private buildAdminSessionHeaders(ctx: RequestIsolationContext): Record<string, string> {
    if (
      ctx.identityResolutionMode !== 'trusted_server_session' ||
      !ctx.authUserId ||
      !ctx.membershipVerifiedFromDatabase
    ) {
      throw new ApiError(
        403,
        'NHOST_STORAGE_SESSION_UNVERIFIED',
        'Nhost private storage requires an authenticated user with an active database-verified organisation membership.'
      );
    }

    // Escape LIKE metacharacters in the organisation identifier so a tenant ID
    // cannot widen its own Storage permission prefix.
    const safeOrgId = ctx.orgId.replace(/[\\%_]/g, '\\    return {
      'x-hasura-admin-secret': this.#adminSecret,
      'x-hasura-role': 'user',
      'x-hasura-user-id': ctx.authUserId,
      'x-hasura-org-id': ctx.orgId,
      'x-hasura-procureiq-role': ctx.actorRole,
    };');
    return {
      'x-hasura-admin-secret': this.#adminSecret,
      'x-hasura-role': 'user',
      'x-hasura-user-id': ctx.authUserId,
      'x-hasura-org-id': ctx.orgId,
      'x-hasura-procureiq-role': ctx.actorRole,
      'x-hasura-procureiq-storage-path-prefix': `${safeOrgId}/%`,
    };
  }

  public async putObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    bytes: Uint8Array,
    expectedSha256: string
  ): Promise<void> {
    if (bytes.byteLength === 0) {
      throw new ApiError(
        400,
        'EMPTY_DOCUMENT_PAYLOAD',
        'Cannot upload an empty 0-byte document to private Nhost Storage.'
      );
    }
    if (bytes.byteLength > MAX_VAULT_OBJECT_BYTES) {
      throw new ApiError(
        413,
        'DOCUMENT_FILE_TOO_LARGE',
        `Document payload (${bytes.byteLength} bytes) exceeds 25 MB vault limit.`
      );
    }

    const actualSha256 = sha256Hex(Buffer.from(bytes).toString('hex'));
    if (actualSha256 !== expectedSha256) {
      throw new ApiError(
        422,
        'DOCUMENT_HASH_MISMATCH',
        `Document SHA-256 integrity check failed prior to Nhost Storage upload (expected ${expectedSha256}, actual ${actualSha256}).`
      );
    }

    const validatedPath = validateOrganisationScopedObjectPath(
      ctx.orgId,
      storageObjectKey
    );
    const fileId = deriveDeterministicNhostFileId(validatedPath.canonicalObjectKey);
    const targetUrl = `${this.storageUrl}/files`;
    const sessionHeaders = this.buildAdminSessionHeaders(ctx);

    const formData = new FormData();
    formData.append('bucket-id', this.bucketName);
    formData.append(
      'metadata[]',
      JSON.stringify({
        id: fileId,
        name: validatedPath.bucketRelativePath,
        metadata: {
          orgId: ctx.orgId,
          rfxId: validatedPath.rfxIdSegment,
          supplierId: validatedPath.supplierIdSegment,
          sha256: expectedSha256,
          immutableVersion: true,
        },
      })
    );
    const blob = new Blob([Buffer.from(bytes)], {
      type: 'application/octet-stream',
    });
    formData.append('file[]', blob, validatedPath.bucketRelativePath);

    let response: Response;
    try {
      response = await this.fetchFn(targetUrl, {
        method: 'POST',
        headers: sessionHeaders,
        body: formData,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_WRITE_FAILED',
        `Private Nhost Storage upload failed (${this.redactErrorText(msg)}).`
      );
    }

    if (response.status === 409) {
      throw new ApiError(
        403,
        'DOCUMENT_VERSION_IMMUTABLE',
        `Immutable document version object "${validatedPath.canonicalObjectKey}" already exists in private Nhost bucket "${this.bucketName}" and cannot be overwritten.`
      );
    }

    if (!response.ok) {
      let errSnippet = '';
      try {
        errSnippet = (await response.text()).slice(0, 200);
      } catch {
        errSnippet = `HTTP ${response.status}`;
      }
      if (
        (response.status === 400 || response.status === 500) &&
        /duplicate key|unique constraint|already exists|files_pkey/i.test(errSnippet)
      ) {
        throw new ApiError(
          403,
          'DOCUMENT_VERSION_IMMUTABLE',
          `Immutable document version object "${validatedPath.canonicalObjectKey}" already exists in private Nhost bucket "${this.bucketName}" and cannot be overwritten.`
        );
      }
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_WRITE_FAILED',
        `Private Nhost Storage rejected upload with HTTP ${response.status} (${this.redactErrorText(
          errSnippet
        )}).`
      );
    }
  }

  public async getObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    expectedSha256: string
  ): Promise<Uint8Array | null> {
    const validatedPath = validateOrganisationScopedObjectPath(
      ctx.orgId,
      storageObjectKey
    );
    const fileId = deriveDeterministicNhostFileId(validatedPath.canonicalObjectKey);
    const targetUrl = `${this.storageUrl}/files/${encodeURIComponent(fileId)}`;
    const sessionHeaders = this.buildAdminSessionHeaders(ctx);

    let response: Response;
    try {
      response = await this.fetchFn(targetUrl, {
        method: 'GET',
        headers: sessionHeaders,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_READ_FAILED',
        `Private Nhost Storage download failed (${this.redactErrorText(msg)}).`
      );
    }

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      let errSnippet = '';
      try {
        errSnippet = (await response.text()).slice(0, 200);
      } catch {
        errSnippet = `HTTP ${response.status}`;
      }
      if (response.status === 400 && /not_found|not found/i.test(errSnippet)) {
        return null;
      }
      throw new ApiError(
        503,
        'DOCUMENT_STORAGE_READ_FAILED',
        `Private Nhost Storage download failed with HTTP ${response.status} (${this.redactErrorText(
          errSnippet
        )}).`
      );
    }

    const arrayBuf = await response.arrayBuffer();
    const downloadedBytes = new Uint8Array(arrayBuf);
    const actualSha256 = sha256Hex(Buffer.from(downloadedBytes).toString('hex'));
    if (actualSha256 !== expectedSha256) {
      throw new ApiError(
        500,
        'DOCUMENT_INTEGRITY_VERIFICATION_FAILED',
        `Downloaded object "${validatedPath.canonicalObjectKey}" from private Nhost bucket "${this.bucketName}" failed SHA-256 verification against PostgreSQL version ledger.`
      );
    }

    return downloadedBytes;
  }
}

/**
 * In-memory private binary object store strictly for local development and unit tests.
 * Enforces the exact same organisation-scoped path validation, immutability, and SHA-256 verification.
 * Blocked in production runtime unless `allowInMemoryInProductionForTests` is explicitly set.
 */
export class InMemoryPrivateBinaryObjectStore implements IPrivateBinaryObjectStore {
  public readonly implementationName = 'InMemoryPrivateBinaryObjectStore' as const;
  private readonly objects = new Map<
    string,
    { orgId: string; sha256: string; bytes: Uint8Array }
  >();

  public async putObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    bytes: Uint8Array,
    expectedSha256: string
  ): Promise<void> {
    const validatedPath = validateOrganisationScopedObjectPath(
      ctx.orgId,
      storageObjectKey
    );
    const actualSha256 = sha256Hex(Buffer.from(bytes).toString('hex'));
    if (actualSha256 !== expectedSha256) {
      throw new ApiError(
        422,
        'DOCUMENT_HASH_MISMATCH',
        `Document SHA-256 integrity check failed on upload (expected ${expectedSha256}, actual ${actualSha256}).`
      );
    }
    if (this.objects.has(validatedPath.canonicalObjectKey)) {
      throw new ApiError(
        403,
        'DOCUMENT_VERSION_IMMUTABLE',
        `Immutable document version object "${validatedPath.canonicalObjectKey}" already exists and cannot be overwritten.`
      );
    }
    this.objects.set(validatedPath.canonicalObjectKey, {
      orgId: ctx.orgId,
      sha256: actualSha256,
      bytes: new Uint8Array(bytes),
    });
  }

  public async getObject(
    ctx: RequestIsolationContext,
    storageObjectKey: string,
    expectedSha256: string
  ): Promise<Uint8Array | null> {
    const validatedPath = validateOrganisationScopedObjectPath(
      ctx.orgId,
      storageObjectKey
    );
    const entry = this.objects.get(validatedPath.canonicalObjectKey);
    if (!entry) return null;
    if (entry.orgId !== ctx.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `Cross-organisation storage access denied for object "${storageObjectKey}".`
      );
    }
    const actualSha256 = sha256Hex(Buffer.from(entry.bytes).toString('hex'));
    if (actualSha256 !== expectedSha256) {
      throw new ApiError(
        500,
        'DOCUMENT_INTEGRITY_VERIFICATION_FAILED',
        `Stored object "${storageObjectKey}" failed SHA-256 verification against PostgreSQL version ledger.`
      );
    }
    return new Uint8Array(entry.bytes);
  }
}

export interface PostgresRepositoryOptions {
  appRole?: string;
  objectStore?: IPrivateBinaryObjectStore;
  disallowInMemoryObjectStore?: boolean;
}

// ============================================================================
// 1. PostgreSQL Organisation & Tenant Membership Repository
// ============================================================================

export class PostgresOrganisationRepository implements IOrganisationRepository {
  private readonly pool: IPostgresPool;
  private readonly appRole: string;

  constructor(pool: IPostgresPool, appRole: string = 'procureiq_app') {
    this.pool = pool;
    this.appRole = appRole;
  }

  public async ensureOrganisation(
    ctx: RequestIsolationContext,
    name?: string
  ): Promise<OrganisationEntity> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const now = new Date().toISOString();
        const slug = ctx.orgId.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        const orgName = name || `Organisation ${ctx.orgId}`;

        const orgRes = await client.query<{
          id: string;
          slug: string;
          name: string;
          base_currency: string;
          created_at: string;
          updated_at: string;
        }>(
          `INSERT INTO public.organisations (id, slug, name, base_currency, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE
             SET updated_at = EXCLUDED.updated_at
           RETURNING id, slug, name, base_currency, created_at, updated_at`,
          [ctx.orgId, slug, orgName, 'INR', now, now]
        );

        await this.ensureActorMembershipInTx(client, ctx, now);

        const row = orgRes.rows[0]!;
        return {
          id: row.id,
          slug: row.slug,
          name: row.name,
          baseCurrency: (row.base_currency?.trim() === 'USD' ? 'USD' : 'INR') as
            | 'INR'
            | 'USD',
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
        };
      }
    );
  }

  private async ensureActorMembershipInTx(
    client: IPostgresPoolClient,
    ctx: RequestIsolationContext,
    now: string
  ): Promise<void> {
    const authUserId = deriveDeterministicAuthUserId(ctx);
    const safeActorSlug = ctx.actorIdentity
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '');
    const email = `${safeActorSlug || ctx.actorRole}.${ctx.orgId.toLowerCase()}@procureiq.internal`;

    const userRes = await client.query<{ id: string }>(
      `INSERT INTO public.users (id, auth_user_id, email, full_name, default_role, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)
       ON CONFLICT (auth_user_id) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             default_role = EXCLUDED.default_role,
             updated_at = EXCLUDED.updated_at
       RETURNING id`,
      [authUserId, authUserId, email, ctx.actorIdentity, ctx.actorRole, now, now]
    );
    const userId = userRes.rows[0]?.id || authUserId;

    await client.query(
      `INSERT INTO public.organisation_memberships (org_id, user_id, role, is_primary_org, created_at)
       VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT (org_id, user_id) DO UPDATE
         SET role = EXCLUDED.role`,
      [ctx.orgId, userId, ctx.actorRole, now]
    );
  }

  public async getOrganisation(
    ctx: RequestIsolationContext,
    orgId: string
  ): Promise<OrganisationEntity | null> {
    if (ctx.orgId !== orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        `RLS Policy Violation: Caller in org "${ctx.orgId}" cannot read organisation "${orgId}".`
      );
    }
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          slug: string;
          name: string;
          base_currency: string;
          created_at: string;
          updated_at: string;
        }>(
          `SELECT id, slug, name, base_currency, created_at, updated_at
           FROM public.organisations
           WHERE id = $1
           LIMIT 1`,
          [orgId]
        );
        const row = res.rows[0];
        if (!row) return null;
        return {
          id: row.id,
          slug: row.slug,
          name: row.name,
          baseCurrency: (row.base_currency?.trim() === 'USD' ? 'USD' : 'INR') as
            | 'INR'
            | 'USD',
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
        };
      }
    );
  }

  public async listMemberships(
    ctx: RequestIsolationContext
  ): Promise<UserMembershipEntity[]> {
    await this.ensureOrganisation(ctx);
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          user_id: string;
          org_id: string;
          email: string;
          full_name: string;
          role: ProcurementRole;
          is_active: boolean;
          created_at: string;
        }>(
          `SELECT
             om.user_id,
             om.org_id,
             u.email,
             u.full_name,
             om.role,
             u.is_active,
             om.created_at
           FROM public.organisation_memberships om
           JOIN public.users u ON u.id = om.user_id
           WHERE om.org_id = $1
           ORDER BY om.created_at ASC`,
          [ctx.orgId]
        );
        return res.rows.map((r) => ({
          userId: r.user_id,
          orgId: r.org_id,
          email: r.email,
          fullName: r.full_name,
          role: r.role,
          isActive: Boolean(r.is_active),
          createdAt: String(r.created_at),
        }));
      }
    );
  }

  public async provisionUserMembership(
    input: ProvisionUserMembershipInput
  ): Promise<UserMembershipEntity> {
    const authUserId = deriveAuthUserUuidFromSubject(input.authSubject);
    const isActive = input.isActive ?? true;
    const isPrimaryOrg = input.isPrimaryOrg ?? true;
    const fullName = input.fullName?.trim() || `User (${input.authSubject})`;
    const safeSlug = input.authSubject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '');
    const email =
      input.email?.trim() ||
      `${safeSlug || input.role}.${input.orgId.toLowerCase()}@procureiq.internal`;

    const txCtx: RequestIsolationContext = {
      orgId: input.orgId,
      environmentScope: 'operational',
      actorIdentity: fullName,
      actorRole: input.role,
      identityResolutionMode: 'trusted_server_session',
      simulationNotice: 'Trusted membership provisioning transaction',
      authUserId: input.authSubject,
    };

    return executeTenantScopedTransaction(
      this.pool,
      txCtx,
      { appRole: this.appRole, authUserId },
      async (client) => {
        const now = new Date().toISOString();
        const orgSlug = input.orgId.toLowerCase().replace(/[^a-z0-9-]+/g, '-');

        await client.query(
          `INSERT INTO public.organisations (id, slug, name, base_currency, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE
             SET updated_at = EXCLUDED.updated_at
           RETURNING id, slug, name, base_currency, created_at, updated_at`,
          [input.orgId, orgSlug, `Organisation ${input.orgId}`, 'INR', now, now]
        );

        const userRes = await client.query<{ id: string }>(
          `INSERT INTO public.users (id, auth_user_id, email, full_name, default_role, is_active, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (auth_user_id) DO UPDATE
             SET full_name = EXCLUDED.full_name,
                 default_role = EXCLUDED.default_role,
                 is_active = EXCLUDED.is_active,
                 updated_at = EXCLUDED.updated_at
           RETURNING id`,
          [authUserId, authUserId, email, fullName, input.role, isActive, now, now]
        );
        const userId = userRes.rows[0]?.id || authUserId;

        await client.query(
          `INSERT INTO public.organisation_memberships (org_id, user_id, role, is_primary_org, created_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (org_id, user_id) DO UPDATE
             SET role = EXCLUDED.role`,
          [input.orgId, userId, input.role, isPrimaryOrg, now]
        );

        return {
          userId,
          orgId: input.orgId,
          email,
          fullName,
          role: input.role,
          isActive,
          createdAt: now,
        };
      }
    );
  }

  public async verifyDatabaseMembership(params: {
    authSubject: string;
    requestedOrgId?: string;
  }): Promise<DatabaseMembershipVerificationResult> {
    const authUserId = deriveAuthUserUuidFromSubject(params.authSubject);
    const lookupOrgId = params.requestedOrgId?.trim() || 'ORG-LOOKUP-PROBE';

    const lookupCtx: RequestIsolationContext = {
      orgId: lookupOrgId,
      environmentScope: 'operational',
      actorIdentity: `AuthVerifier (${params.authSubject})`,
      actorRole: 'category_buyer',
      identityResolutionMode: 'trusted_server_session',
      simulationNotice: 'Database membership verification transaction',
      authUserId: params.authSubject,
    };

    return executeTenantScopedTransaction(
      this.pool,
      lookupCtx,
      { appRole: this.appRole, authUserId },
      async (client) => {
        const userRes = await client.query<{
          id: string;
          auth_user_id: string;
          email: string;
          full_name: string;
          default_role: ProcurementRole;
          is_active: boolean;
          created_at: string;
        }>(
          `SELECT id, auth_user_id, email, full_name, default_role, is_active, created_at
           FROM public.users
           WHERE auth_user_id = $1
           LIMIT 1`,
          [authUserId]
        );
        const userRow = userRes.rows[0];
        const userExists = Boolean(userRow);
        const userIsActive = userRow ? Boolean(userRow.is_active) : false;

        const membershipsRes = await client.query<{
          user_id: string;
          org_id: string;
          email: string;
          full_name: string;
          role: ProcurementRole;
          is_active: boolean;
          is_primary_org: boolean;
          created_at: string;
        }>(
          `SELECT
             om.user_id,
             om.org_id,
             u.email,
             u.full_name,
             om.role,
             u.is_active,
             om.is_primary_org,
             om.created_at
           FROM public.organisation_memberships om
           JOIN public.users u ON u.id = om.user_id
           WHERE u.auth_user_id = $1
           ORDER BY om.is_primary_org DESC, om.created_at ASC`,
          [authUserId]
        );

        const mappedMemberships: UserMembershipEntity[] = membershipsRes.rows.map(
          (r) => ({
            userId: r.user_id,
            orgId: r.org_id,
            email: r.email,
            fullName: r.full_name,
            role: r.role,
            isActive: Boolean(r.is_active),
            createdAt: String(r.created_at),
          })
        );

        const primaryMembership = mappedMemberships[0] ?? null;
        const matchingMembership = params.requestedOrgId
          ? mappedMemberships.find((m) => m.orgId === params.requestedOrgId) ?? null
          : primaryMembership;

        let orgExists = Boolean(matchingMembership);
        let orgHasMembers = Boolean(matchingMembership);
        if (params.requestedOrgId && !matchingMembership) {
          const countRes = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM public.organisation_memberships
             WHERE org_id = $1`,
            [params.requestedOrgId]
          );
          const memberCount = Number(countRes.rows[0]?.cnt ?? 0);
          orgHasMembers = memberCount > 0;
          orgExists = orgHasMembers;
        }

        return {
          userExists,
          userIsActive,
          orgExists,
          orgHasMembers,
          matchingMembership,
          primaryMembership,
        };
      }
    );
  }
}

// ============================================================================
// 2. PostgreSQL RFx Event & Child Relational Graph Repository
// ============================================================================

export class PostgresRfxEventRepository implements IRfxEventRepository {
  private readonly pool: IPostgresPool;
  private readonly appRole: string;

  constructor(pool: IPostgresPool, appRole: string = 'procureiq_app') {
    this.pool = pool;
    this.appRole = appRole;
  }

  public async createRfxEvent(
    ctx: RequestIsolationContext,
    rfx: RfxEventEntity
  ): Promise<RfxEventEntity> {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: rfx.orgId,
      resourceEnvironmentScope: rfx.environmentScope,
    });

    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const existing = await client.query<{ id: string }>(
          `SELECT id FROM public.rfx_events WHERE id = $1 LIMIT 1`,
          [rfx.id]
        );
        if (existing.rows.length > 0) {
          throw new ApiError(
            409,
            'RFX_ALREADY_EXISTS',
            `RFx event "${rfx.id}" already exists.`
          );
        }

        await client.query(
          `INSERT INTO public.rfx_events (
             id, org_id, environment_scope, code, title, status, base_currency,
             delivery_days, payment_days, incoterms, quote_validity_days,
             warranty_and_defect_liability, scope_summary,
             ocr_threshold_pct, gst_baseline_pct, block_historical_rates,
             created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11,
             $12, $13,
             $14, $15, $16,
             $17, $18
           )`,
          [
            rfx.id,
            rfx.orgId,
            rfx.environmentScope,
            rfx.code,
            rfx.title,
            rfx.status,
            rfx.baseCurrency,
            rfx.commercialTerms.deliveryDays,
            rfx.commercialTerms.paymentDays,
            rfx.commercialTerms.incoterms,
            rfx.commercialTerms.quoteValidityDays,
            rfx.commercialTerms.warrantyAndDefectLiability,
            JSON.stringify({
              scopeSummary: rfx.commercialTerms.scopeSummary,
              createdByActor: rfx.createdByActor,
              activeScenarioConfig: rfx.activeScenarioConfig,
              quoteCells: rfx.quoteCells,
            }),
            rfx.governanceSettings.ocrThresholdPct,
            rfx.governanceSettings.gstBaselinePct,
            rfx.governanceSettings.blockHistoricalRates,
            rfx.createdAt,
            rfx.updatedAt,
          ]
        );

        await this.syncRfxChildTablesInTx(client, rfx);
        return structuredClone(rfx);
      }
    );
  }

  public async updateRfxEvent(
    ctx: RequestIsolationContext,
    rfx: RfxEventEntity
  ): Promise<RfxEventEntity> {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: rfx.orgId,
      resourceEnvironmentScope: rfx.environmentScope,
    });

    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const existing = await client.query<{
          id: string;
          org_id: string;
          environment_scope: EnvironmentScope;
        }>(
          `SELECT id, org_id, environment_scope
           FROM public.rfx_events
           WHERE id = $1
           LIMIT 1`,
          [rfx.id]
        );
        const found = existing.rows[0];
        if (!found) {
          throw new ApiError(404, 'RFX_NOT_FOUND', `RFx event "${rfx.id}" not found.`);
        }
        assertIsolationBoundaryMatch({
          callerContext: ctx,
          resourceOrgId: found.org_id,
          resourceEnvironmentScope: found.environment_scope,
        });

        const updatedAt = new Date().toISOString();
        const updatedRfx: RfxEventEntity = structuredClone({
          ...rfx,
          updatedAt,
        });

        await client.query(
          `UPDATE public.rfx_events
           SET title = $3,
               status = $4,
               base_currency = $5,
               delivery_days = $6,
               payment_days = $7,
               incoterms = $8,
               quote_validity_days = $9,
               warranty_and_defect_liability = $10,
               scope_summary = $11,
               ocr_threshold_pct = $12,
               gst_baseline_pct = $13,
               block_historical_rates = $14,
               updated_at = $15
           WHERE id = $1 AND org_id = $2`,
          [
            updatedRfx.id,
            updatedRfx.orgId,
            updatedRfx.title,
            updatedRfx.status,
            updatedRfx.baseCurrency,
            updatedRfx.commercialTerms.deliveryDays,
            updatedRfx.commercialTerms.paymentDays,
            updatedRfx.commercialTerms.incoterms,
            updatedRfx.commercialTerms.quoteValidityDays,
            updatedRfx.commercialTerms.warrantyAndDefectLiability,
            JSON.stringify({
              scopeSummary: updatedRfx.commercialTerms.scopeSummary,
              createdByActor: updatedRfx.createdByActor,
              activeScenarioConfig: updatedRfx.activeScenarioConfig,
              quoteCells: updatedRfx.quoteCells,
            }),
            updatedRfx.governanceSettings.ocrThresholdPct,
            updatedRfx.governanceSettings.gstBaselinePct,
            updatedRfx.governanceSettings.blockHistoricalRates,
            updatedAt,
          ]
        );

        await this.syncRfxChildTablesInTx(client, updatedRfx);
        return updatedRfx;
      }
    );
  }

  private async syncRfxChildTablesInTx(
    client: IPostgresPoolClient,
    rfx: RfxEventEntity
  ): Promise<void> {
    // 1. Sync rfx_line_items
    for (let i = 0; i < rfx.lineItems.length; i++) {
      const li = rfx.lineItems[i]!;
      await client.query(
        `INSERT INTO public.rfx_line_items (
           id, org_id, rfx_id, item_number, sku_code, description, category,
           technical_spec, quantity, standard_uom, baseline_unit_price_inr,
           approval_status, ai_confidence_pct, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11,
           $12, $13, $14, $15
         )
         ON CONFLICT (id, org_id, rfx_id) DO UPDATE
           SET sku_code = EXCLUDED.sku_code,
               description = EXCLUDED.description,
               category = EXCLUDED.category,
               technical_spec = EXCLUDED.technical_spec,
               quantity = EXCLUDED.quantity,
               standard_uom = EXCLUDED.standard_uom,
               baseline_unit_price_inr = EXCLUDED.baseline_unit_price_inr,
               approval_status = EXCLUDED.approval_status,
               updated_at = EXCLUDED.updated_at`,
        [
          li.id,
          rfx.orgId,
          rfx.id,
          i + 1,
          li.code,
          li.description,
          li.category,
          li.technicalSpec,
          li.quantity,
          li.standardUom,
          li.baselineUnitPriceInr,
          li.approvalStatus,
          100.0,
          rfx.createdAt,
          rfx.updatedAt,
        ]
      );
    }

    // 2. Sync questionnaire_questions
    for (const q of rfx.questions) {
      await client.query(
        `INSERT INTO public.questionnaire_questions (
           id, org_id, rfx_id, section, question_text, mandatory_criterion,
           weight_pct, verification_method, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id, org_id, rfx_id) DO UPDATE
           SET question_text = EXCLUDED.question_text,
               mandatory_criterion = EXCLUDED.mandatory_criterion,
               weight_pct = EXCLUDED.weight_pct`,
        [
          q.id,
          rfx.orgId,
          rfx.id,
          q.category,
          q.questionText,
          q.mandatoryCriterion,
          q.weightPct,
          q.minimumRequirementDescription || 'Document Verification',
          rfx.createdAt,
        ]
      );
    }

    // 3. Sync suppliers, rfx_suppliers, and supplier_qualifications
    for (const sup of rfx.suppliers) {
      await client.query(
        `INSERT INTO public.suppliers (
           id, org_id, code, legal_name, short_name, location,
           contact_person, contact_email, default_currency, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id, org_id) DO UPDATE
           SET legal_name = EXCLUDED.legal_name,
               short_name = EXCLUDED.short_name,
               location = EXCLUDED.location,
               contact_person = EXCLUDED.contact_person,
               contact_email = EXCLUDED.contact_email,
               default_currency = EXCLUDED.default_currency,
               updated_at = EXCLUDED.updated_at`,
        [
          sup.id,
          rfx.orgId,
          sup.code || sup.id,
          sup.name,
          sup.shortName,
          sup.location,
          sup.contactPerson,
          sup.contactEmail,
          sup.currencyQuoted || 'INR',
          rfx.createdAt,
          rfx.updatedAt,
        ]
      );

      await client.query(
        `INSERT INTO public.rfx_suppliers (
           org_id, rfx_id, supplier_id, processing_status, validation_status,
           questionnaire_status, extraction_confidence_pct, delivery_lead_time_days,
           payment_terms_quoted, freight_policy, freight_extra_pct,
           footnote_discount_pct, gst_policy, clarification_requested,
           clarification_note, invited_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8,
           $9, $10, $11,
           $12, $13, $14,
           $15, $16, $17
         )
         ON CONFLICT (org_id, rfx_id, supplier_id) DO UPDATE
           SET processing_status = EXCLUDED.processing_status,
               validation_status = EXCLUDED.validation_status,
               questionnaire_status = EXCLUDED.questionnaire_status,
               extraction_confidence_pct = EXCLUDED.extraction_confidence_pct,
               delivery_lead_time_days = EXCLUDED.delivery_lead_time_days,
               payment_terms_quoted = EXCLUDED.payment_terms_quoted,
               freight_policy = EXCLUDED.freight_policy,
               freight_extra_pct = EXCLUDED.freight_extra_pct,
               footnote_discount_pct = EXCLUDED.footnote_discount_pct,
               gst_policy = EXCLUDED.gst_policy,
               clarification_requested = EXCLUDED.clarification_requested,
               clarification_note = EXCLUDED.clarification_note,
               updated_at = EXCLUDED.updated_at`,
        [
          rfx.orgId,
          rfx.id,
          sup.id,
          sup.processingStatus,
          sup.validationStatus,
          sup.questionnaireStatus,
          sup.extractionConfidencePct,
          sup.deliveryLeadTimeDays,
          sup.paymentTermsQuoted,
          sup.freightPolicy,
          sup.freightExtraPct,
          sup.footnoteDiscountPct,
          sup.gstPolicy,
          Boolean(sup.clarificationRequested),
          sup.clarificationNote ?? null,
          rfx.createdAt,
          rfx.updatedAt,
        ]
      );

      const qual = calculateVendorQualification(
        sup.id,
        rfx.questions,
        rfx.questionnaireResponses
      );
      await client.query(
        `INSERT INTO public.supplier_qualifications (
           org_id, rfx_id, supplier_id, passed_all_mandatory, weighted_score,
           failed_mandatory_count, disqualification_summary, evaluated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (org_id, rfx_id, supplier_id) DO UPDATE
           SET passed_all_mandatory = EXCLUDED.passed_all_mandatory,
               weighted_score = EXCLUDED.weighted_score,
               failed_mandatory_count = EXCLUDED.failed_mandatory_count,
               disqualification_summary = EXCLUDED.disqualification_summary,
               evaluated_at = EXCLUDED.evaluated_at`,
        [
          rfx.orgId,
          rfx.id,
          sup.id,
          qual.passedAllMandatory,
          qual.weightedScore,
          qual.failedMandatoryQuestions.length,
          qual.failedMandatoryQuestions.length > 0
            ? qual.failedMandatoryQuestions.join('; ')
            : null,
          rfx.updatedAt,
        ]
      );
    }

    // 4. Sync vendor_questionnaire_responses
    for (const resp of rfx.questionnaireResponses) {
      await client.query(
        `INSERT INTO public.vendor_questionnaire_responses (
           org_id, rfx_id, question_id, supplier_id, answer_text, score,
           passed_mandatory_check, evidence_document, buyer_verified,
           failure_reason, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (org_id, rfx_id, question_id, supplier_id) DO UPDATE
           SET answer_text = EXCLUDED.answer_text,
               score = EXCLUDED.score,
               passed_mandatory_check = EXCLUDED.passed_mandatory_check,
               evidence_document = EXCLUDED.evidence_document,
               buyer_verified = EXCLUDED.buyer_verified,
               failure_reason = EXCLUDED.failure_reason,
               updated_at = EXCLUDED.updated_at`,
        [
          rfx.orgId,
          rfx.id,
          resp.questionId,
          resp.vendorId,
          resp.answerText,
          resp.scoreOutOf100,
          resp.passedMandatoryCheck,
          resp.evidenceDocument,
          resp.buyerVerified,
          resp.failureReason ?? null,
          rfx.updatedAt,
        ]
      );
    }

    // 5. Sync unit_conversion_rules
    for (const rule of rfx.conversionRules) {
      const primaryItemId =
        rule.affectedItemIds[0] || rfx.lineItems[0]?.id || 'PKG-HYD-001';
      const numericFactor =
        Number.parseFloat(
          String(rule.conversionFactorOrRate).replace(/[^0-9.-]/g, '')
        ) || 1;
      await client.query(
        `INSERT INTO public.unit_conversion_rules (
           id, org_id, rfx_id, supplier_id, item_id, raw_uom, standard_uom,
           formula_description, multiplicative_factor, source_evidence,
           confidence_pct, buyer_verified
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (id, org_id, rfx_id) DO UPDATE
           SET multiplicative_factor = EXCLUDED.multiplicative_factor,
               buyer_verified = EXCLUDED.buyer_verified`,
        [
          rule.id,
          rfx.orgId,
          rfx.id,
          rule.vendorId,
          primaryItemId,
          rule.originalUnitOrCurrency,
          rule.standardUnitOrCurrency,
          rule.conversionFormula,
          numericFactor,
          rule.assumptionText,
          100,
          rule.verificationStatus === 'Buyer Verified',
        ]
      );
    }

    // 6. Sync extraction_exceptions
    for (const exc of rfx.exceptions) {
      await client.query(
        `INSERT INTO public.extraction_exceptions (
           id, org_id, rfx_id, supplier_id, item_id, severity, exception_type,
           title, description, extracted_value_display, source_reference,
           source_snippet, confidence_pct, recommended_action, status
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11,
           $12, $13, $14, $15
         )
         ON CONFLICT (id, org_id, rfx_id) DO UPDATE
           SET status = EXCLUDED.status,
               description = EXCLUDED.description`,
        [
          exc.id,
          rfx.orgId,
          rfx.id,
          exc.vendorId,
          exc.itemId,
          exc.severity,
          exc.type,
          exc.title,
          exc.description,
          exc.extractedValueDisplay,
          exc.sourceReference,
          exc.sourceSnippet,
          exc.confidencePct,
          exc.recommendedAction,
          exc.status,
        ]
      );
    }
  }

  public async getRfxEvent(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<RfxEventEntity | null> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          environment_scope: EnvironmentScope;
          code: string;
          title: string;
          status: RfxEventEntity['status'];
          base_currency: string;
          delivery_days: number;
          payment_days: number;
          incoterms: string;
          quote_validity_days: number;
          warranty_and_defect_liability: string;
          scope_summary: string;
          ocr_threshold_pct: number;
          gst_baseline_pct: number;
          block_historical_rates: boolean;
          created_at: string;
          updated_at: string;
        }>(
          `SELECT
             id, org_id, environment_scope, code, title, status, base_currency,
             delivery_days, payment_days, incoterms, quote_validity_days,
             warranty_and_defect_liability, scope_summary,
             ocr_threshold_pct, gst_baseline_pct, block_historical_rates,
             created_at, updated_at
           FROM public.rfx_events
           WHERE id = $1
           LIMIT 1`,
          [rfxId]
        );
        const row = res.rows[0];
        if (!row) return null;

        assertIsolationBoundaryMatch({
          callerContext: ctx,
          resourceOrgId: row.org_id,
          resourceEnvironmentScope: row.environment_scope,
        });

        return this.hydrateRfxEntityInTx(client, row);
      }
    );
  }

  public async listRfxEvents(
    ctx: RequestIsolationContext
  ): Promise<RfxEventEntity[]> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          environment_scope: EnvironmentScope;
          code: string;
          title: string;
          status: RfxEventEntity['status'];
          base_currency: string;
          delivery_days: number;
          payment_days: number;
          incoterms: string;
          quote_validity_days: number;
          warranty_and_defect_liability: string;
          scope_summary: string;
          ocr_threshold_pct: number;
          gst_baseline_pct: number;
          block_historical_rates: boolean;
          created_at: string;
          updated_at: string;
        }>(
          `SELECT
             id, org_id, environment_scope, code, title, status, base_currency,
             delivery_days, payment_days, incoterms, quote_validity_days,
             warranty_and_defect_liability, scope_summary,
             ocr_threshold_pct, gst_baseline_pct, block_historical_rates,
             created_at, updated_at
           FROM public.rfx_events
           WHERE org_id = $1 AND environment_scope = $2
           ORDER BY created_at DESC`,
          [ctx.orgId, ctx.environmentScope]
        );

        const entities: RfxEventEntity[] = [];
        for (const row of res.rows) {
          entities.push(await this.hydrateRfxEntityInTx(client, row));
        }
        return entities;
      }
    );
  }

  private async hydrateRfxEntityInTx(
    client: IPostgresPoolClient,
    row: {
      id: string;
      org_id: string;
      environment_scope: EnvironmentScope;
      code: string;
      title: string;
      status: RfxEventEntity['status'];
      base_currency: string;
      delivery_days: number;
      payment_days: number;
      incoterms: string;
      quote_validity_days: number;
      warranty_and_defect_liability: string;
      scope_summary: string;
      ocr_threshold_pct: number;
      gst_baseline_pct: number;
      block_historical_rates: boolean;
      created_at: string;
      updated_at: string;
    }
  ): Promise<RfxEventEntity> {
    let parsedMeta: {
      scopeSummary?: string;
      createdByActor?: string;
      activeScenarioConfig?: ScenarioConfig;
      quoteCells?: VendorQuoteCell[];
    } = {};
    try {
      const candidate = JSON.parse(row.scope_summary);
      if (candidate && typeof candidate === 'object') {
        parsedMeta = candidate;
      }
    } catch {
      parsedMeta = { scopeSummary: row.scope_summary };
    }

    const lineItemsRes = await client.query<{
      id: string;
      sku_code: string;
      description: string;
      category: string;
      technical_spec: string;
      quantity: number;
      standard_uom: string;
      baseline_unit_price_inr: number;
      approval_status: string;
    }>(
      `SELECT id, sku_code, description, category, technical_spec, quantity,
              standard_uom, baseline_unit_price_inr, approval_status
       FROM public.rfx_line_items
       WHERE org_id = $1 AND rfx_id = $2
       ORDER BY item_number ASC`,
      [row.org_id, row.id]
    );

    const lineItems = lineItemsRes.rows.map((li) => {
      const baseline = Number(li.baseline_unit_price_inr);
      return {
        id: li.id,
        code: li.sku_code,
        description: li.description,
        category: li.category,
        technicalSpec: li.technical_spec,
        burstingStrengthCS: 'Standard Industrial Spec',
        gsmAndFlute: 'Standard Industrial Grade',
        dimensionsMm: 'Standard Spec',
        quantity: Number(li.quantity),
        standardUom: li.standard_uom,
        targetDeliveryDays: 14,
        qualityRequirement: 'ISO 9001:2015 Certified',
        expectedPriceMinInr: Number((baseline * 0.85).toFixed(2)),
        expectedPriceMaxInr: Number((baseline * 1.1).toFixed(2)),
        baselineUnitPriceInr: baseline,
        approvalStatus: (li.approval_status || 'buyer_approved') as
          | 'ai_generated'
          | 'buyer_approved'
          | 'buyer_edited',
      };
    });

    const suppliersRes = await client.query<{
      supplier_id: string;
      legal_name: string;
      short_name: string;
      location: string;
      contact_person: string;
      contact_email: string;
      default_currency: string;
      processing_status: string;
      validation_status: string;
      questionnaire_status: string;
      extraction_confidence_pct: number;
      delivery_lead_time_days: number;
      payment_terms_quoted: string;
      freight_policy: string;
      freight_extra_pct: number;
      footnote_discount_pct: number;
      gst_policy: string;
      clarification_requested: boolean;
      clarification_note: string | null;
      invited_at: string;
    }>(
      `SELECT
         rs.supplier_id,
         s.legal_name,
         s.short_name,
         s.location,
         s.contact_person,
         s.contact_email,
         s.default_currency,
         rs.processing_status,
         rs.validation_status,
         rs.questionnaire_status,
         rs.extraction_confidence_pct,
         rs.delivery_lead_time_days,
         rs.payment_terms_quoted,
         rs.freight_policy,
         rs.freight_extra_pct,
         rs.footnote_discount_pct,
         rs.gst_policy,
         rs.clarification_requested,
         rs.clarification_note,
         rs.invited_at
       FROM public.rfx_suppliers rs
       JOIN public.suppliers s ON s.id = rs.supplier_id AND s.org_id = rs.org_id
       WHERE rs.org_id = $1 AND rs.rfx_id = $2
       ORDER BY rs.invited_at ASC`,
      [row.org_id, row.id]
    );

    const quoteCells: VendorQuoteCell[] = Array.isArray(parsedMeta.quoteCells)
      ? parsedMeta.quoteCells
      : [];

    const suppliers = suppliersRes.rows.map((s, idx) => {
      const quotedCount = quoteCells.filter(
        (c) => c.vendorId === s.supplier_id && c.quoted
      ).length;
      return {
        id: s.supplier_id,
        code: `Vendor ${String.fromCharCode(65 + idx)}`,
        name: s.legal_name,
        shortName: s.short_name,
        location: s.location,
        contactPerson: s.contact_person,
        contactEmail: s.contact_email,
        documentFormat: 'Excel (.xlsx)' as const,
        documentFileName: `${s.short_name.replace(/[^a-zA-Z0-9_-]/g, '_')}_Quotation.xlsx`,
        documentSize: '0 KB',
        documentScenarioSummary: 'Persisted supplier submission record',
        submissionTimestamp: String(s.invited_at),
        itemsQuotedCount: quotedCount,
        totalItemsCount: lineItems.length,
        processingStatus: (s.processing_status || 'verified') as
          | 'unextracted'
          | 'processing'
          | 'extracted_NeedsReview'
          | 'verified'
          | 'rejected',
        extractionConfidencePct: Number(s.extraction_confidence_pct),
        validationStatus: (s.validation_status || 'Verified') as
          | 'Pending Extraction'
          | 'Verified'
          | 'Exceptions Found'
          | 'Clarification Requested'
          | 'Disqualified on Quality',
        questionnaireStatus: (s.questionnaire_status || 'Completed') as
          | 'Completed'
          | 'Completed (Failed Mandatory)'
          | 'Partial',
        deliveryLeadTimeDays: Number(s.delivery_lead_time_days),
        paymentTermsQuoted: s.payment_terms_quoted,
        freightPolicy: s.freight_policy as
          | 'Included (DDP Hyderabad)'
          | 'Extra (+3.5% Ex-Works)'
          | 'Extra (+4.0% Freight)',
        freightExtraPct: Number(s.freight_extra_pct),
        footnoteDiscountPct: Number(s.footnote_discount_pct),
        gstPolicy: s.gst_policy as
          | '18% GST Extra (Standard)'
          | 'Inclusive of 18% GST',
        currencyQuoted: (s.default_currency?.trim() === 'USD' ? 'USD' : 'INR') as
          | 'INR'
          | 'USD',
        clarificationRequested: Boolean(s.clarification_requested),
        clarificationNote: s.clarification_note ?? undefined,
      };
    });

    const questionsRes = await client.query<{
      id: string;
      section: string;
      question_text: string;
      mandatory_criterion: boolean;
      weight_pct: number;
      verification_method: string;
    }>(
      `SELECT id, section, question_text, mandatory_criterion, weight_pct, verification_method
       FROM public.questionnaire_questions
       WHERE org_id = $1 AND rfx_id = $2
       ORDER BY id ASC`,
      [row.org_id, row.id]
    );
    const questions = questionsRes.rows.map((q, idx) => ({
      id: q.id,
      number: idx + 1,
      category: q.section as
        | 'Quality & Certifications'
        | 'Capacity & Operations'
        | 'Commercial & Compliance'
        | 'Sustainability & Delivery',
      questionText: q.question_text,
      mandatoryCriterion: Boolean(q.mandatory_criterion),
      weightPct: Number(q.weight_pct),
      minimumRequirementDescription: q.verification_method,
    }));

    const responsesRes = await client.query<{
      question_id: string;
      supplier_id: string;
      answer_text: string;
      score: number;
      passed_mandatory_check: boolean;
      evidence_document: string;
      buyer_verified: boolean;
      failure_reason: string | null;
    }>(
      `SELECT question_id, supplier_id, answer_text, score,
              passed_mandatory_check, evidence_document, buyer_verified, failure_reason
       FROM public.vendor_questionnaire_responses
       WHERE org_id = $1 AND rfx_id = $2`,
      [row.org_id, row.id]
    );
    const questionnaireResponses = responsesRes.rows.map((r) => ({
      questionId: r.question_id,
      vendorId: r.supplier_id,
      answerText: r.answer_text,
      scoreOutOf100: Number(r.score),
      passedMandatoryCheck: Boolean(r.passed_mandatory_check),
      evidenceDocument: r.evidence_document,
      buyerVerified: Boolean(r.buyer_verified),
      failureReason: r.failure_reason ?? undefined,
    }));

    const rulesRes = await client.query<{
      id: string;
      supplier_id: string;
      item_id: string;
      raw_uom: string;
      standard_uom: string;
      formula_description: string;
      multiplicative_factor: number;
      source_evidence: string;
      confidence_pct: number;
      buyer_verified: boolean;
    }>(
      `SELECT id, supplier_id, item_id, raw_uom, standard_uom, formula_description,
              multiplicative_factor, source_evidence, confidence_pct, buyer_verified
       FROM public.unit_conversion_rules
       WHERE org_id = $1 AND rfx_id = $2`,
      [row.org_id, row.id]
    );
    const conversionRules = rulesRes.rows.map((r) => ({
      id: r.id,
      vendorId: r.supplier_id,
      affectedItemIds: [r.item_id],
      category: 'Unit of Measure (UOM)' as const,
      originalValueDisplay: r.raw_uom,
      originalUnitOrCurrency: r.raw_uom,
      standardisedValueDisplay: r.standard_uom,
      standardUnitOrCurrency: r.standard_uom,
      conversionFormula: r.formula_description,
      conversionFactorOrRate: String(r.multiplicative_factor),
      assumptionText: r.source_evidence,
      verificationStatus: (r.buyer_verified
        ? 'Buyer Verified'
        : 'AI Suggested (Pending Verification)') as
        | 'Buyer Verified'
        | 'AI Suggested (Pending Verification)'
        | 'Blocked (Ambiguous)',
      blocksComparisonUntilVerified: !r.buyer_verified,
    }));

    const excRes = await client.query<{
      id: string;
      supplier_id: string;
      item_id: string;
      severity: 'Critical' | 'Warning' | 'Info';
      exception_type: string;
      title: string;
      description: string;
      extracted_value_display: string;
      source_reference: string;
      source_snippet: string;
      confidence_pct: number;
      recommended_action: string;
      status: string;
    }>(
      `SELECT id, supplier_id, item_id, severity, exception_type, title,
              description, extracted_value_display, source_reference,
              source_snippet, confidence_pct, recommended_action, status
       FROM public.extraction_exceptions
       WHERE org_id = $1 AND rfx_id = $2`,
      [row.org_id, row.id]
    );
    const exceptions = excRes.rows.map((e) => ({
      id: e.id,
      vendorId: e.supplier_id,
      itemId: e.item_id,
      severity: e.severity,
      type: e.exception_type as
        | 'low_confidence'
        | 'missing_item'
        | 'ambiguous_price'
        | 'unknown_unit'
        | 'historical_reference'
        | 'conflicting_values'
        | 'footnote_discount',
      title: e.title,
      description: e.description,
      extractedValueDisplay: e.extracted_value_display,
      sourceReference: e.source_reference,
      sourceSnippet: e.source_snippet,
      confidencePct: Number(e.confidence_pct),
      recommendedAction: e.recommended_action,
      status: (e.status === 'Resolved'
        ? 'Resolved (Buyer Verified)'
        : e.status) as
        | 'Open'
        | 'Resolved (Buyer Verified)'
        | 'Clarification Requested'
        | 'Blocked from Comparison',
    }));

    const defaultScenarioConfig: ScenarioConfig = parsedMeta.activeScenarioConfig || {
      id: `SCEN-${row.id}-DEFAULT`,
      name: 'Cheapest Quality-Qualified Split',
      strategy: 'cheapest_eligible_split',
      includedVendorIds: suppliers.map((s) => s.id),
      enforceMandatoryQualityGate: true,
      includeUnverifiedAssumptions: false,
      usdToInrRate: 83.5,
      applyGlobalFootnoteDiscount: true,
      standardFreightOverridePct: null,
      maxLeadTimeDaysFilter: 21,
    };

    return {
      id: row.id,
      orgId: row.org_id,
      environmentScope: row.environment_scope,
      code: row.code,
      title: row.title,
      status: row.status,
      baseCurrency: (row.base_currency?.trim() === 'USD' ? 'USD' : 'INR') as
        | 'INR'
        | 'USD',
      commercialTerms: {
        rfqTitle: row.title,
        deliveryDays: Number(row.delivery_days),
        paymentDays: Number(row.payment_days),
        incoterms: row.incoterms,
        quoteValidityDays: Number(row.quote_validity_days),
        warrantyAndDefectLiability: row.warranty_and_defect_liability,
        scopeSummary:
          parsedMeta.scopeSummary || `Enterprise RFx event for ${row.title}.`,
      },
      governanceSettings: {
        ocrThresholdPct: Number(row.ocr_threshold_pct),
        gstBaselinePct: Number(row.gst_baseline_pct),
        blockHistoricalRates: Boolean(row.block_historical_rates),
      },
      lineItems,
      suppliers,
      questions,
      questionnaireResponses,
      quoteCells,
      conversionRules,
      exceptions,
      activeScenarioConfig: defaultScenarioConfig,
      createdByActor: parsedMeta.createdByActor || 'Verified Actor',
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}

// ============================================================================
// 3. PostgreSQL Document Vault & Immutable Version Repository
// ============================================================================

export class PostgresDocumentVaultRepository implements IDocumentVaultRepository {
  private readonly pool: IPostgresPool;
  private readonly appRole: string;
  private readonly objectStore: IPrivateBinaryObjectStore;

  constructor(
    pool: IPostgresPool,
    appRole: string = 'procureiq_app',
    objectStore?: IPrivateBinaryObjectStore,
    disallowInMemoryObjectStore: boolean = false
  ) {
    this.pool = pool;
    this.appRole = appRole;
    const resolvedStore = objectStore ?? new InMemoryPrivateBinaryObjectStore();
    if (
      disallowInMemoryObjectStore &&
      resolvedStore.implementationName === 'InMemoryPrivateBinaryObjectStore'
    ) {
      throw new ApiError(
        503,
        'PRODUCTION_IN_MEMORY_STORAGE_FORBIDDEN',
        'Production runtime cannot use InMemoryPrivateBinaryObjectStore for supplier documents. Configure NHOST_STORAGE_URL + NHOST_ADMIN_SECRET (or SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY) for private bucket "supplier-documents-vault".'
      );
    }
    this.objectStore = resolvedStore;
  }

  public getObjectStore(): IPrivateBinaryObjectStore {
    return this.objectStore;
  }

  public getActiveObjectStoreImplementation():
    | 'NhostPrivateBinaryObjectStore'
    | 'SupabasePrivateBinaryObjectStore'
    | 'InMemoryPrivateBinaryObjectStore' {
    return this.objectStore.implementationName;
  }

  public async saveDocumentAndVersion(
    ctx: RequestIsolationContext,
    doc: SupplierDocumentEntity,
    version: SupplierDocumentVersionEntity,
    rawBytes: Uint8Array
  ): Promise<void> {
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

    await executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const existingVer = await client.query<{ id: string }>(
          `SELECT id
           FROM public.supplier_document_versions
           WHERE id = $1
              OR (org_id = $2 AND document_id = $3 AND version_number = $4)
           LIMIT 1`,
          [version.id, version.orgId, version.documentId, version.versionNumber]
        );
        if (existingVer.rows.length > 0) {
          this.attemptIllegalVersionMutationOrDelete(version.id);
        }

        await client.query(
          `INSERT INTO public.supplier_documents (
             id, org_id, rfx_id, supplier_id, environment_scope,
             canonical_file_name, document_format, latest_version_number,
             is_synthetic, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (id) DO UPDATE
             SET canonical_file_name = EXCLUDED.canonical_file_name,
                 document_format = EXCLUDED.document_format,
                 latest_version_number = EXCLUDED.latest_version_number,
                 updated_at = EXCLUDED.updated_at`,
          [
            doc.id,
            doc.orgId,
            doc.rfxId,
            doc.supplierId,
            doc.environmentScope,
            doc.canonicalFileName,
            doc.documentFormat,
            doc.latestVersionNumber,
            doc.isSynthetic,
            doc.createdAt,
            doc.updatedAt,
          ]
        );

        await client.query(
          `INSERT INTO public.supplier_document_versions (
             id, org_id, document_id, rfx_id, supplier_id, version_number,
             file_name, mime_type, byte_length, sha256_content_hash,
             storage_bucket, storage_object_key, uploaded_by_actor, uploaded_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10,
             $11, $12, $13, $14
           )`,
          [
            version.id,
            version.orgId,
            version.documentId,
            version.rfxId,
            version.supplierId,
            version.versionNumber,
            version.fileName,
            version.mimeType,
            version.byteLength,
            version.sha256ContentHash,
            version.storageBucket,
            version.storageObjectKey,
            version.uploadedByActor,
            version.uploadedAt,
          ]
        );

        await this.objectStore.putObject(
          ctx,
          version.storageObjectKey,
          rawBytes,
          version.sha256ContentHash
        );
      }
    );
  }

  public async getDocument(
    ctx: RequestIsolationContext,
    documentId: string
  ): Promise<SupplierDocumentEntity | null> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          rfx_id: string;
          supplier_id: string;
          environment_scope: EnvironmentScope;
          canonical_file_name: string;
          document_format: string;
          latest_version_number: number;
          is_synthetic: boolean;
          created_at: string;
          updated_at: string;
        }>(
          `SELECT
             id, org_id, rfx_id, supplier_id, environment_scope,
             canonical_file_name, document_format, latest_version_number,
             is_synthetic, created_at, updated_at
           FROM public.supplier_documents
           WHERE id = $1
           LIMIT 1`,
          [documentId]
        );
        const row = res.rows[0];
        if (!row) return null;
        assertIsolationBoundaryMatch({
          callerContext: ctx,
          resourceOrgId: row.org_id,
          resourceEnvironmentScope: row.environment_scope,
        });
        return {
          id: row.id,
          orgId: row.org_id,
          rfxId: row.rfx_id,
          supplierId: row.supplier_id,
          environmentScope: row.environment_scope,
          canonicalFileName: row.canonical_file_name,
          documentFormat: row.document_format,
          latestVersionNumber: Number(row.latest_version_number),
          isSynthetic: Boolean(row.is_synthetic),
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
        };
      }
    );
  }

  public async listDocumentsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<SupplierDocumentEntity[]> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          rfx_id: string;
          supplier_id: string;
          environment_scope: EnvironmentScope;
          canonical_file_name: string;
          document_format: string;
          latest_version_number: number;
          is_synthetic: boolean;
          created_at: string;
          updated_at: string;
        }>(
          `SELECT
             id, org_id, rfx_id, supplier_id, environment_scope,
             canonical_file_name, document_format, latest_version_number,
             is_synthetic, created_at, updated_at
           FROM public.supplier_documents
           WHERE org_id = $1 AND environment_scope = $2 AND rfx_id = $3
           ORDER BY created_at ASC`,
          [ctx.orgId, ctx.environmentScope, rfxId]
        );
        return res.rows.map((row) => ({
          id: row.id,
          orgId: row.org_id,
          rfxId: row.rfx_id,
          supplierId: row.supplier_id,
          environmentScope: row.environment_scope,
          canonicalFileName: row.canonical_file_name,
          documentFormat: row.document_format,
          latestVersionNumber: Number(row.latest_version_number),
          isSynthetic: Boolean(row.is_synthetic),
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
        }));
      }
    );
  }

  public async listVersionsForDocument(
    ctx: RequestIsolationContext,
    documentId: string
  ): Promise<SupplierDocumentVersionEntity[]> {
    const doc = await this.getDocument(ctx, documentId);
    if (!doc) return [];
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          document_id: string;
          rfx_id: string;
          supplier_id: string;
          version_number: number;
          file_name: string;
          mime_type: string;
          byte_length: number;
          sha256_content_hash: string;
          storage_bucket: string;
          storage_object_key: string;
          uploaded_by_actor: string;
          uploaded_at: string;
        }>(
          `SELECT
             id, org_id, document_id, rfx_id, supplier_id, version_number,
             file_name, mime_type, byte_length, sha256_content_hash,
             storage_bucket, storage_object_key, uploaded_by_actor, uploaded_at
           FROM public.supplier_document_versions
           WHERE org_id = $1 AND document_id = $2
           ORDER BY version_number ASC`,
          [ctx.orgId, documentId]
        );
        return res.rows.map((r) => ({
          id: r.id,
          orgId: r.org_id,
          documentId: r.document_id,
          rfxId: r.rfx_id,
          supplierId: r.supplier_id,
          versionNumber: Number(r.version_number),
          fileName: r.file_name,
          mimeType: r.mime_type,
          byteLength: Number(r.byte_length),
          sha256ContentHash: r.sha256_content_hash,
          storageBucket: 'supplier-documents-vault',
          storageObjectKey: r.storage_object_key,
          uploadedByActor: r.uploaded_by_actor,
          uploadedAt: String(r.uploaded_at),
        }));
      }
    );
  }

  public async getPrivateVersionBytes(
    ctx: RequestIsolationContext,
    documentVersionId: string
  ): Promise<Uint8Array | null> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          document_id: string;
          storage_object_key: string;
          sha256_content_hash: string;
          environment_scope: EnvironmentScope;
        }>(
          `SELECT
             v.id,
             v.org_id,
             v.document_id,
             v.storage_object_key,
             v.sha256_content_hash,
             d.environment_scope
           FROM public.supplier_document_versions v
           JOIN public.supplier_documents d
             ON d.id = v.document_id AND d.org_id = v.org_id
           WHERE v.id = $1
           LIMIT 1`,
          [documentVersionId]
        );
        const row = res.rows[0];
        if (!row) return null;
        assertIsolationBoundaryMatch({
          callerContext: ctx,
          resourceOrgId: row.org_id,
          resourceEnvironmentScope: row.environment_scope,
        });
        return this.objectStore.getObject(
          ctx,
          row.storage_object_key,
          row.sha256_content_hash
        );
      }
    );
  }

  public attemptIllegalVersionMutationOrDelete(versionId: string): never {
    throw new ApiError(
      403,
      'DOCUMENT_VERSION_IMMUTABLE',
      `supplier_document_versions is an append-only immutable version ledger; UPDATE and DELETE on version "${versionId}" are prohibited by database trigger prevent_document_version_mutation().`
    );
  }
}

// ============================================================================
// 4. PostgreSQL Extraction Jobs, Extracted Quotations & Document Chunks Repo
// ============================================================================

export class PostgresExtractionAndQuotationRepository
  implements IExtractionAndQuotationRepository
{
  private readonly pool: IPostgresPool;
  private readonly appRole: string;

  constructor(pool: IPostgresPool, appRole: string = 'procureiq_app') {
    this.pool = pool;
    this.appRole = appRole;
  }

  public async saveExtractionJob(
    ctx: RequestIsolationContext,
    job: DocumentExtractionJobEntity
  ): Promise<DocumentExtractionJobEntity> {
    if (ctx.orgId !== job.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        'Cannot save extraction job across organisations.'
      );
    }
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        await client.query(
          `INSERT INTO public.document_extraction_jobs (
             id, org_id, rfx_id, supplier_id, document_id, document_version_id,
             status, parser_used, average_ocr_confidence_pct, parsed_rows_count,
             chunks_indexed_count, exceptions_generated_count, error_message,
             started_at, completed_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10,
             $11, $12, $13,
             $14, $15
           )
           ON CONFLICT (id) DO UPDATE
             SET status = EXCLUDED.status,
                 average_ocr_confidence_pct = EXCLUDED.average_ocr_confidence_pct,
                 parsed_rows_count = EXCLUDED.parsed_rows_count,
                 chunks_indexed_count = EXCLUDED.chunks_indexed_count,
                 exceptions_generated_count = EXCLUDED.exceptions_generated_count,
                 error_message = EXCLUDED.error_message,
                 completed_at = EXCLUDED.completed_at`,
          [
            job.id,
            job.orgId,
            job.rfxId,
            job.supplierId,
            job.documentId,
            job.documentVersionId,
            job.status,
            job.parserUsed,
            job.averageOcrConfidencePct,
            job.parsedRowsCount,
            job.chunksIndexedCount,
            job.exceptionsGeneratedCount,
            job.errorMessage ?? null,
            job.startedAt,
            job.completedAt,
          ]
        );
        return structuredClone(job);
      }
    );
  }

  public async getExtractionJob(
    ctx: RequestIsolationContext,
    rfxId: string,
    jobId: string
  ): Promise<DocumentExtractionJobEntity | null> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          rfx_id: string;
          supplier_id: string;
          document_id: string;
          document_version_id: string;
          status: DocumentExtractionJobEntity['status'];
          parser_used: string;
          average_ocr_confidence_pct: number;
          parsed_rows_count: number;
          chunks_indexed_count: number;
          exceptions_generated_count: number;
          error_message: string | null;
          started_at: string;
          completed_at: string | null;
        }>(
          `SELECT
             id, org_id, rfx_id, supplier_id, document_id, document_version_id,
             status, parser_used, average_ocr_confidence_pct, parsed_rows_count,
             chunks_indexed_count, exceptions_generated_count, error_message,
             started_at, completed_at
           FROM public.document_extraction_jobs
           WHERE id = $1 AND rfx_id = $2
           LIMIT 1`,
          [jobId, rfxId]
        );
        const row = res.rows[0];
        if (!row) return null;
        if (row.org_id !== ctx.orgId) {
          throw new ApiError(
            403,
            'CROSS_ORGANISATION_ACCESS_DENIED',
            `RLS Policy Violation: Caller in org "${ctx.orgId}" cannot access extraction job "${jobId}".`
          );
        }
        return {
          id: row.id,
          orgId: row.org_id,
          rfxId: row.rfx_id,
          supplierId: row.supplier_id,
          documentId: row.document_id,
          documentVersionId: row.document_version_id,
          status: row.status,
          parserUsed: row.parser_used,
          averageOcrConfidencePct: Number(row.average_ocr_confidence_pct),
          parsedRowsCount: Number(row.parsed_rows_count),
          chunksIndexedCount: Number(row.chunks_indexed_count),
          exceptionsGeneratedCount: Number(row.exceptions_generated_count),
          errorMessage: row.error_message ?? undefined,
          startedAt: String(row.started_at),
          completedAt: row.completed_at ? String(row.completed_at) : null,
        };
      }
    );
  }

  public async listExtractionJobsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<DocumentExtractionJobEntity[]> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          rfx_id: string;
          supplier_id: string;
          document_id: string;
          document_version_id: string;
          status: DocumentExtractionJobEntity['status'];
          parser_used: string;
          average_ocr_confidence_pct: number;
          parsed_rows_count: number;
          chunks_indexed_count: number;
          exceptions_generated_count: number;
          error_message: string | null;
          started_at: string;
          completed_at: string | null;
        }>(
          `SELECT
             id, org_id, rfx_id, supplier_id, document_id, document_version_id,
             status, parser_used, average_ocr_confidence_pct, parsed_rows_count,
             chunks_indexed_count, exceptions_generated_count, error_message,
             started_at, completed_at
           FROM public.document_extraction_jobs
           WHERE org_id = $1 AND rfx_id = $2
           ORDER BY started_at ASC`,
          [ctx.orgId, rfxId]
        );
        return res.rows.map((row) => ({
          id: row.id,
          orgId: row.org_id,
          rfxId: row.rfx_id,
          supplierId: row.supplier_id,
          documentId: row.document_id,
          documentVersionId: row.document_version_id,
          status: row.status,
          parserUsed: row.parser_used,
          averageOcrConfidencePct: Number(row.average_ocr_confidence_pct),
          parsedRowsCount: Number(row.parsed_rows_count),
          chunksIndexedCount: Number(row.chunks_indexed_count),
          exceptionsGeneratedCount: Number(row.exceptions_generated_count),
          errorMessage: row.error_message ?? undefined,
          startedAt: String(row.started_at),
          completedAt: row.completed_at ? String(row.completed_at) : null,
        }));
      }
    );
  }

  public async saveExtractedQuotation(
    ctx: RequestIsolationContext,
    quotation: ExtractedQuotationEntity
  ): Promise<ExtractedQuotationEntity> {
    if (ctx.orgId !== quotation.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        'Cannot save extracted quotation across organisations.'
      );
    }
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        await client.query(
          `UPDATE public.extracted_quotations
           SET is_active_revision = FALSE
           WHERE org_id = $1 AND rfx_id = $2 AND supplier_id = $3 AND is_active_revision = TRUE`,
          [quotation.orgId, quotation.rfxId, quotation.supplierId]
        );

        await client.query(
          `INSERT INTO public.extracted_quotations (
             id, org_id, rfx_id, supplier_id, document_version_id,
             extraction_job_id, currency_quoted, items_quoted_count,
             average_confidence_pct, is_active_revision, extracted_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (id) DO UPDATE
             SET is_active_revision = EXCLUDED.is_active_revision,
                 items_quoted_count = EXCLUDED.items_quoted_count,
                 average_confidence_pct = EXCLUDED.average_confidence_pct`,
          [
            quotation.id,
            quotation.orgId,
            quotation.rfxId,
            quotation.supplierId,
            quotation.documentVersionId,
            quotation.extractionJobId,
            quotation.currencyQuoted,
            quotation.itemsQuotedCount,
            quotation.averageConfidencePct,
            quotation.isActiveRevision,
            quotation.extractedAt,
          ]
        );

        for (const cell of quotation.lineItemCells) {
          await client.query(
            `INSERT INTO public.quotation_line_items (
               org_id, rfx_id, quotation_id, item_id, supplier_id,
               quoted, raw_quoted_price, raw_currency, raw_uom,
               conversion_factor_to_standard, conversion_rule_id,
               discount_applied_pct, freight_adjustment_pct,
               gst_normalisation_adjustment_pct, normalised_unit_price_inr,
               provisional_unit_price_inr, original_normalised_unit_price_inr,
               manual_override_applied, confidence_pct, source_reference,
               source_snippet, validation_status, buyer_verified,
               is_comparable, conflict_secondary_value_inr, exception_note,
               updated_at
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               $10, $11,
               $12, $13,
               $14, $15,
               $16, $17,
               $18, $19, $20,
               $21, $22, $23,
               $24, $25, $26,
               $27
             )
             ON CONFLICT (org_id, quotation_id, item_id) DO UPDATE
               SET quoted = EXCLUDED.quoted,
                   raw_quoted_price = EXCLUDED.raw_quoted_price,
                   normalised_unit_price_inr = EXCLUDED.normalised_unit_price_inr,
                   provisional_unit_price_inr = EXCLUDED.provisional_unit_price_inr,
                   validation_status = EXCLUDED.validation_status,
                   buyer_verified = EXCLUDED.buyer_verified,
                   is_comparable = EXCLUDED.is_comparable,
                   updated_at = EXCLUDED.updated_at`,
            [
              quotation.orgId,
              quotation.rfxId,
              quotation.id,
              cell.itemId,
              cell.vendorId,
              cell.quoted,
              cell.rawQuotedPrice,
              cell.rawCurrency,
              cell.rawUom,
              cell.conversionFactorToStandard,
              cell.conversionRuleId ?? null,
              cell.discountAppliedPct,
              cell.freightAdjustmentPct,
              cell.gstNormalisationAdjustmentPct,
              cell.normalisedUnitPriceInr,
              cell.provisionalUnitPriceInr ?? null,
              cell.originalNormalisedUnitPriceInr ?? null,
              Boolean(cell.manualOverrideApplied),
              cell.confidencePct,
              cell.sourceReference,
              cell.sourceSnippet,
              cell.validationStatus,
              cell.buyerVerified,
              cell.isComparable,
              cell.conflictSecondaryValueInr ?? null,
              cell.exceptionNote ?? null,
              quotation.extractedAt,
            ]
          );
        }

        return structuredClone(quotation);
      }
    );
  }

  public async listExtractedQuotationsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<ExtractedQuotationEntity[]> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const qRes = await client.query<{
          id: string;
          org_id: string;
          rfx_id: string;
          supplier_id: string;
          document_version_id: string;
          extraction_job_id: string;
          currency_quoted: string;
          items_quoted_count: number;
          average_confidence_pct: number;
          is_active_revision: boolean;
          extracted_at: string;
        }>(
          `SELECT
             id, org_id, rfx_id, supplier_id, document_version_id,
             extraction_job_id, currency_quoted, items_quoted_count,
             average_confidence_pct, is_active_revision, extracted_at
           FROM public.extracted_quotations
           WHERE org_id = $1 AND rfx_id = $2
           ORDER BY extracted_at ASC`,
          [ctx.orgId, rfxId]
        );

        const cellRes = await client.query<{
          quotation_id: string;
          item_id: string;
          supplier_id: string;
          quoted: boolean;
          raw_quoted_price: number | null;
          raw_currency: string;
          raw_uom: string;
          conversion_factor_to_standard: number;
          conversion_rule_id: string | null;
          discount_applied_pct: number;
          freight_adjustment_pct: number;
          gst_normalisation_adjustment_pct: number;
          normalised_unit_price_inr: number | null;
          provisional_unit_price_inr: number | null;
          original_normalised_unit_price_inr: number | null;
          manual_override_applied: boolean;
          confidence_pct: number;
          source_reference: string;
          source_snippet: string;
          validation_status: VendorQuoteCell['validationStatus'];
          buyer_verified: boolean;
          is_comparable: boolean;
          conflict_secondary_value_inr: number | null;
          exception_note: string | null;
        }>(
          `SELECT
             quotation_id, item_id, supplier_id, quoted, raw_quoted_price,
             raw_currency, raw_uom, conversion_factor_to_standard,
             conversion_rule_id, discount_applied_pct, freight_adjustment_pct,
             gst_normalisation_adjustment_pct, normalised_unit_price_inr,
             provisional_unit_price_inr, original_normalised_unit_price_inr,
             manual_override_applied, confidence_pct, source_reference,
             source_snippet, validation_status, buyer_verified, is_comparable,
             conflict_secondary_value_inr, exception_note
           FROM public.quotation_line_items
           WHERE org_id = $1 AND rfx_id = $2`,
          [ctx.orgId, rfxId]
        );

        return qRes.rows.map((q) => {
          const cells = cellRes.rows
            .filter((c) => c.quotation_id === q.id)
            .map((c) => ({
              itemId: c.item_id,
              vendorId: c.supplier_id,
              quoted: Boolean(c.quoted),
              rawQuotedPrice:
                c.raw_quoted_price !== null ? Number(c.raw_quoted_price) : null,
              rawCurrency: (c.raw_currency?.trim() === 'USD' ? 'USD' : 'INR') as
                | 'INR'
                | 'USD',
              rawUom: c.raw_uom,
              conversionFactorToStandard: Number(c.conversion_factor_to_standard),
              conversionRuleId: c.conversion_rule_id ?? undefined,
              discountAppliedPct: Number(c.discount_applied_pct),
              freightAdjustmentPct: Number(c.freight_adjustment_pct),
              gstNormalisationAdjustmentPct: Number(
                c.gst_normalisation_adjustment_pct
              ),
              normalisedUnitPriceInr:
                c.normalised_unit_price_inr !== null
                  ? Number(c.normalised_unit_price_inr)
                  : null,
              provisionalUnitPriceInr:
                c.provisional_unit_price_inr !== null
                  ? Number(c.provisional_unit_price_inr)
                  : null,
              originalNormalisedUnitPriceInr:
                c.original_normalised_unit_price_inr !== null
                  ? Number(c.original_normalised_unit_price_inr)
                  : undefined,
              manualOverrideApplied: Boolean(c.manual_override_applied),
              confidencePct: Number(c.confidence_pct),
              sourceReference: c.source_reference,
              sourceSnippet: c.source_snippet,
              validationStatus: c.validation_status,
              buyerVerified: Boolean(c.buyer_verified),
              isComparable: Boolean(c.is_comparable),
              conflictSecondaryValueInr:
                c.conflict_secondary_value_inr !== null
                  ? Number(c.conflict_secondary_value_inr)
                  : undefined,
              exceptionNote: c.exception_note ?? undefined,
            }));

          return {
            id: q.id,
            orgId: q.org_id,
            rfxId: q.rfx_id,
            supplierId: q.supplier_id,
            documentVersionId: q.document_version_id,
            extractionJobId: q.extraction_job_id,
            currencyQuoted: (q.currency_quoted?.trim() === 'USD'
              ? 'USD'
              : 'INR') as 'INR' | 'USD',
            itemsQuotedCount: Number(q.items_quoted_count),
            averageConfidencePct: Number(q.average_confidence_pct),
            isActiveRevision: Boolean(q.is_active_revision),
            lineItemCells: cells,
            extractedAt: String(q.extracted_at),
          };
        });
      }
    );
  }

  public async saveChunksForRfx(
    ctx: RequestIsolationContext,
    rfxId: string,
    chunks: DocumentChunkRecord[]
  ): Promise<void> {
    if (chunks.length === 0) return;
    await executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const verRes = await client.query<{ id: string }>(
          `SELECT id
           FROM public.supplier_document_versions
           WHERE org_id = $1 AND rfx_id = $2
           ORDER BY uploaded_at DESC
           LIMIT 1`,
          [ctx.orgId, rfxId]
        );
        const latestVersionId = verRes.rows[0]?.id;
        if (!latestVersionId) return;

        for (let idx = 0; idx < chunks.length; idx++) {
          const chk = chunks[idx]!;
          await client.query(
            `INSERT INTO public.document_chunks (
               id, org_id, environment_scope, rfx_id, supplier_id,
               document_version_id, chunk_index, section_type,
               source_reference, text_content, token_count,
               ocr_confidence_pct, is_adversarial_flagged,
               adversarial_pattern_matched, embedding_provider_type,
               embedding_model_id, is_test_approximation_embedding
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8,
               $9, $10, $11,
               $12, $13,
               $14, $15,
               $16, $17
             )
             ON CONFLICT (id, org_id) DO NOTHING`,
            [
              chk.chunkId,
              ctx.orgId,
              ctx.environmentScope,
              rfxId,
              chk.vendorId,
              latestVersionId,
              idx + 1,
              chk.sectionType,
              chk.sourceReference,
              chk.textContent,
              chk.tokenCount,
              chk.confidencePct,
              chk.isAdversarialFlagged,
              chk.adversarialPatternMatched ?? null,
              'deterministic_local_test_approximation',
              'deterministic-ngram-64d-v1',
              true,
            ]
          );
        }
      }
    );
  }
}

// ============================================================================
// 5. PostgreSQL Scenario Simulations & Sequential 3-Stage Award Approvals Repo
// ============================================================================

export class PostgresScenarioAndAwardRepository
  implements IScenarioAndAwardRepository
{
  private readonly pool: IPostgresPool;
  private readonly appRole: string;

  constructor(pool: IPostgresPool, appRole: string = 'procureiq_app') {
    this.pool = pool;
    this.appRole = appRole;
  }

  public async saveScenarioSimulation(
    ctx: RequestIsolationContext,
    simulation: ScenarioSimulationEntity
  ): Promise<ScenarioSimulationEntity> {
    if (ctx.orgId !== simulation.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        'Cannot save scenario simulation across organisations.'
      );
    }

    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        await client.query(
          `INSERT INTO public.scenario_simulations (
             id, org_id, rfx_id, name, strategy, single_target_supplier_id,
             included_supplier_ids, enforce_mandatory_quality_gate,
             include_unverified_assumptions, usd_to_inr_rate,
             apply_global_footnote_discount, standard_freight_override_pct,
             max_lead_time_days_filter, total_procurement_cost_inr,
             total_baseline_cost_inr, total_savings_inr, savings_pct,
             awarded_line_items_count, unallocated_line_items_count,
             eligible_vendors_count, decision_fingerprint,
             created_by_role, created_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7::jsonb, $8,
             $9, $10,
             $11, $12,
             $13, $14,
             $15, $16, $17,
             $18, $19,
             $20, $21,
             $22, $23
           )
           ON CONFLICT (id, org_id) DO UPDATE
             SET total_procurement_cost_inr = EXCLUDED.total_procurement_cost_inr,
                 total_savings_inr = EXCLUDED.total_savings_inr,
                 decision_fingerprint = EXCLUDED.decision_fingerprint`,
          [
            simulation.id,
            simulation.orgId,
            simulation.rfxId,
            simulation.name,
            simulation.config.strategy,
            simulation.config.singleTargetVendorId ?? null,
            JSON.stringify({
              includedVendorIds: simulation.config.includedVendorIds,
              createdByActor: simulation.createdByActor,
              resultSnapshot: simulation.result,
            }),
            simulation.config.enforceMandatoryQualityGate,
            simulation.config.includeUnverifiedAssumptions,
            simulation.config.usdToInrRate,
            simulation.config.applyGlobalFootnoteDiscount,
            simulation.config.standardFreightOverridePct,
            simulation.config.maxLeadTimeDaysFilter,
            simulation.result.totalProcurementCostInr,
            simulation.result.totalBaselineCostInr,
            simulation.result.totalSavingsInr,
            simulation.result.savingsPct,
            simulation.result.awardedLineItemsCount,
            simulation.result.unallocatedLineItemsCount,
            simulation.result.eligibleVendorsCount,
            simulation.decisionFingerprint,
            simulation.createdByRole,
            simulation.createdAt,
          ]
        );

        for (const alloc of simulation.result.itemAllocations) {
          await client.query(
            `INSERT INTO public.scenario_allocations (
               org_id, scenario_id, rfx_id, item_id, awarded_supplier_id,
               unit_price_inr, extended_cost_inr, baseline_extended_cost_inr,
               savings_inr, allocation_reason
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (org_id, scenario_id, item_id) DO UPDATE
               SET awarded_supplier_id = EXCLUDED.awarded_supplier_id,
                   unit_price_inr = EXCLUDED.unit_price_inr,
                   extended_cost_inr = EXCLUDED.extended_cost_inr,
                   savings_inr = EXCLUDED.savings_inr,
                   allocation_reason = EXCLUDED.allocation_reason`,
            [
              simulation.orgId,
              simulation.id,
              simulation.rfxId,
              alloc.itemId,
              alloc.awardedVendorId,
              alloc.unitPriceInr,
              alloc.totalLineCostInr ?? 0,
              alloc.baselineLineCostInr,
              alloc.savingsInr,
              alloc.allocationReason,
            ]
          );
        }

        return structuredClone(simulation);
      }
    );
  }

  public async listScenarioSimulationsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<ScenarioSimulationEntity[]> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          rfx_id: string;
          name: string;
          strategy: ScenarioConfig['strategy'];
          single_target_supplier_id: string | null;
          included_supplier_ids: unknown;
          enforce_mandatory_quality_gate: boolean;
          include_unverified_assumptions: boolean;
          usd_to_inr_rate: number;
          apply_global_footnote_discount: boolean;
          standard_freight_override_pct: number | null;
          max_lead_time_days_filter: number;
          total_procurement_cost_inr: number;
          total_baseline_cost_inr: number;
          total_savings_inr: number;
          savings_pct: number;
          awarded_line_items_count: number;
          unallocated_line_items_count: number;
          eligible_vendors_count: number;
          decision_fingerprint: string;
          created_by_role: ProcurementRole;
          created_at: string;
        }>(
          `SELECT
             id, org_id, rfx_id, name, strategy, single_target_supplier_id,
             included_supplier_ids, enforce_mandatory_quality_gate,
             include_unverified_assumptions, usd_to_inr_rate,
             apply_global_footnote_discount, standard_freight_override_pct,
             max_lead_time_days_filter, total_procurement_cost_inr,
             total_baseline_cost_inr, total_savings_inr, savings_pct,
             awarded_line_items_count, unallocated_line_items_count,
             eligible_vendors_count, decision_fingerprint,
             created_by_role, created_at
           FROM public.scenario_simulations
           WHERE org_id = $1 AND rfx_id = $2
           ORDER BY created_at DESC`,
          [ctx.orgId, rfxId]
        );

        return res.rows.map((r) => {
          const meta =
            r.included_supplier_ids && typeof r.included_supplier_ids === 'object'
              ? (r.included_supplier_ids as {
                  includedVendorIds?: string[];
                  createdByActor?: string;
                  resultSnapshot?: ScenarioResult;
                })
              : {};
          const config: ScenarioConfig = {
            id: r.id,
            name: r.name,
            strategy: r.strategy,
            singleTargetVendorId: r.single_target_supplier_id ?? undefined,
            includedVendorIds: Array.isArray(meta.includedVendorIds)
              ? meta.includedVendorIds
              : [],
            enforceMandatoryQualityGate: Boolean(
              r.enforce_mandatory_quality_gate
            ),
            includeUnverifiedAssumptions: Boolean(
              r.include_unverified_assumptions
            ),
            usdToInrRate: Number(r.usd_to_inr_rate),
            applyGlobalFootnoteDiscount: Boolean(
              r.apply_global_footnote_discount
            ),
            standardFreightOverridePct:
              r.standard_freight_override_pct !== null
                ? Number(r.standard_freight_override_pct)
                : null,
            maxLeadTimeDaysFilter: Number(r.max_lead_time_days_filter),
          };
          const result: ScenarioResult = meta.resultSnapshot || {
            config,
            totalProcurementCostInr: Number(r.total_procurement_cost_inr),
            totalBaselineCostInr: Number(r.total_baseline_cost_inr),
            totalSavingsInr: Number(r.total_savings_inr),
            savingsPct: Number(r.savings_pct),
            awardedLineItemsCount: Number(r.awarded_line_items_count),
            unallocatedLineItemsCount: Number(r.unallocated_line_items_count),
            eligibleVendorsCount: Number(r.eligible_vendors_count),
            maxDeliveryDays: 14,
            avgDeliveryDays: 12,
            qualityComplianceStatus: '100% Compliant',
            unresolvedExceptionsIncludedCount: 0,
            vendorSummaries: [],
            itemAllocations: [],
          };
          return {
            id: r.id,
            orgId: r.org_id,
            rfxId: r.rfx_id,
            name: r.name,
            config,
            result,
            decisionFingerprint: r.decision_fingerprint,
            createdByRole: r.created_by_role,
            createdByActor: meta.createdByActor || 'Verified Actor',
            createdAt: String(r.created_at),
          };
        });
      }
    );
  }

  public async saveAwardRecommendation(
    ctx: RequestIsolationContext,
    recommendation: AwardRecommendationEntity
  ): Promise<AwardRecommendationEntity> {
    if (ctx.orgId !== recommendation.orgId) {
      throw new ApiError(
        403,
        'CROSS_ORGANISATION_ACCESS_DENIED',
        'Cannot save award recommendation across organisations.'
      );
    }

    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        // Ensure referenced scenario simulation row exists for foreign key fk_award_rec_scenario
        await client.query(
          `INSERT INTO public.scenario_simulations (
             id, org_id, rfx_id, name, strategy, single_target_supplier_id,
             included_supplier_ids, enforce_mandatory_quality_gate,
             include_unverified_assumptions, usd_to_inr_rate,
             apply_global_footnote_discount, standard_freight_override_pct,
             max_lead_time_days_filter, total_procurement_cost_inr,
             total_baseline_cost_inr, total_savings_inr, savings_pct,
             awarded_line_items_count, unallocated_line_items_count,
             eligible_vendors_count, decision_fingerprint,
             created_by_role, created_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7::jsonb, $8,
             $9, $10,
             $11, $12,
             $13, $14,
             $15, $16, $17,
             $18, $19,
             $20, $21,
             $22, $23
           )
           ON CONFLICT (id, org_id) DO UPDATE
             SET included_supplier_ids = EXCLUDED.included_supplier_ids,
                 total_procurement_cost_inr = EXCLUDED.total_procurement_cost_inr,
                 decision_fingerprint = EXCLUDED.decision_fingerprint`,
          [
            recommendation.scenarioId,
            recommendation.orgId,
            recommendation.rfxId,
            recommendation.scenarioConfig.name,
            recommendation.scenarioConfig.strategy,
            recommendation.scenarioConfig.singleTargetVendorId ?? null,
            JSON.stringify({
              includedVendorIds: recommendation.scenarioConfig.includedVendorIds,
              scenarioConfigSnapshot: recommendation.scenarioConfig,
              resultSnapshot: recommendation.scenarioResult,
            }),
            recommendation.scenarioConfig.enforceMandatoryQualityGate,
            recommendation.scenarioConfig.includeUnverifiedAssumptions,
            recommendation.scenarioConfig.usdToInrRate,
            recommendation.scenarioConfig.applyGlobalFootnoteDiscount,
            recommendation.scenarioConfig.standardFreightOverridePct,
            recommendation.scenarioConfig.maxLeadTimeDaysFilter,
            recommendation.scenarioResult.totalProcurementCostInr,
            recommendation.scenarioResult.totalBaselineCostInr,
            recommendation.scenarioResult.totalSavingsInr,
            recommendation.scenarioResult.savingsPct,
            recommendation.scenarioResult.awardedLineItemsCount,
            recommendation.scenarioResult.unallocatedLineItemsCount,
            recommendation.scenarioResult.eligibleVendorsCount,
            recommendation.decisionFingerprint,
            ctx.actorRole,
            recommendation.createdAt,
          ]
        );

        await client.query(
          `INSERT INTO public.award_recommendations (
             id, org_id, rfx_id, scenario_id, decision_fingerprint,
             fingerprint_algorithm_version, total_awarded_cost_inr,
             total_savings_inr, awarded_line_items_count,
             included_suppliers_count, status, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7,
             $8, $9,
             $10, $11, $12, $13
           )
           ON CONFLICT (id, org_id) DO UPDATE
             SET scenario_id = EXCLUDED.scenario_id,
                 decision_fingerprint = EXCLUDED.decision_fingerprint,
                 total_awarded_cost_inr = EXCLUDED.total_awarded_cost_inr,
                 total_savings_inr = EXCLUDED.total_savings_inr,
                 awarded_line_items_count = EXCLUDED.awarded_line_items_count,
                 included_suppliers_count = EXCLUDED.included_suppliers_count,
                 status = EXCLUDED.status,
                 updated_at = EXCLUDED.updated_at`,
          [
            recommendation.id,
            recommendation.orgId,
            recommendation.rfxId,
            recommendation.scenarioId,
            recommendation.decisionFingerprint,
            recommendation.fingerprintAlgorithmVersion,
            recommendation.scenarioResult.totalProcurementCostInr,
            recommendation.scenarioResult.totalSavingsInr,
            Math.max(1, recommendation.scenarioResult.awardedLineItemsCount),
            Math.max(1, recommendation.scenarioConfig.includedVendorIds.length),
            recommendation.status,
            recommendation.createdAt,
            recommendation.updatedAt,
          ]
        );

        for (let i = 0; i < recommendation.approvalStages.length; i++) {
          const st = recommendation.approvalStages[i]!;
          await client.query(
            `INSERT INTO public.award_approval_stages (
               org_id, award_recommendation_id, rfx_id, stage_id, stage_order,
               required_role, role_title, status, approved_by_actor,
               approved_at, approved_fingerprint, stale_reason, comment
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               $10, $11, $12, $13
             )
             ON CONFLICT (org_id, award_recommendation_id, stage_id) DO UPDATE
               SET status = EXCLUDED.status,
                   approved_by_actor = EXCLUDED.approved_by_actor,
                   approved_at = EXCLUDED.approved_at,
                   approved_fingerprint = EXCLUDED.approved_fingerprint,
                   stale_reason = EXCLUDED.stale_reason,
                   comment = EXCLUDED.comment`,
            [
              recommendation.orgId,
              recommendation.id,
              recommendation.rfxId,
              st.stageId,
              st.stageOrder || i + 1,
              st.requiredRole,
              st.roleTitle,
              st.status,
              st.approvedBy ?? null,
              st.approvedAt ?? null,
              st.approvedFingerprint ?? null,
              st.staleReason ?? null,
              st.comment ?? null,
            ]
          );
        }

        return structuredClone(recommendation);
      }
    );
  }

  public async getAwardRecommendationForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<AwardRecommendationEntity | null> {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const recRes = await client.query<{
          id: string;
          org_id: string;
          rfx_id: string;
          scenario_id: string;
          decision_fingerprint: string;
          fingerprint_algorithm_version: string;
          total_awarded_cost_inr: number;
          total_savings_inr: number;
          awarded_line_items_count: number;
          included_suppliers_count: number;
          status: AwardRecommendationEntity['status'];
          created_at: string;
          updated_at: string;
        }>(
          `SELECT
             id, org_id, rfx_id, scenario_id, decision_fingerprint,
             fingerprint_algorithm_version, total_awarded_cost_inr,
             total_savings_inr, awarded_line_items_count,
             included_suppliers_count, status, created_at, updated_at
           FROM public.award_recommendations
           WHERE org_id = $1 AND rfx_id = $2
           LIMIT 1`,
          [ctx.orgId, rfxId]
        );
        const rec = recRes.rows[0];
        if (!rec) return null;

        const scenRes = await client.query<{
          included_supplier_ids: unknown;
        }>(
          `SELECT included_supplier_ids
           FROM public.scenario_simulations
           WHERE org_id = $1 AND id = $2
           LIMIT 1`,
          [ctx.orgId, rec.scenario_id]
        );
        const scenMeta =
          scenRes.rows[0]?.included_supplier_ids &&
          typeof scenRes.rows[0].included_supplier_ids === 'object'
            ? (scenRes.rows[0].included_supplier_ids as {
                scenarioConfigSnapshot?: ScenarioConfig;
                resultSnapshot?: ScenarioResult;
              })
            : {};

        const stagesRes = await client.query<{
          stage_id: ApprovalSignoffStage['stageId'];
          stage_order: number;
          required_role: ApprovalSignoffStage['requiredRole'];
          role_title: string;
          status: ApprovalSignoffStage['status'];
          approved_by_actor: string | null;
          approved_at: string | null;
          approved_fingerprint: string | null;
          stale_reason: string | null;
          comment: string | null;
        }>(
          `SELECT
             stage_id, stage_order, required_role, role_title, status,
             approved_by_actor, approved_at, approved_fingerprint,
             stale_reason, comment
           FROM public.award_approval_stages
           WHERE org_id = $1 AND award_recommendation_id = $2
           ORDER BY stage_order ASC`,
          [ctx.orgId, rec.id]
        );

        const approvalStages: ApprovalSignoffStage[] = stagesRes.rows.map(
          (st) => ({
            stageId: st.stage_id,
            stageOrder: (Number(st.stage_order) || 1) as 1 | 2 | 3,
            requiredRole: (st.required_role === 'procurement_head' ||
            st.required_role === 'finance_controller'
              ? st.required_role
              : 'category_buyer') as ApprovalSignoffStage['requiredRole'],
            roleTitle: st.role_title,
            defaultApproverName:
              st.required_role === 'procurement_head'
                ? 'Vikramaditya Rao (VP Procurement)'
                : st.required_role === 'finance_controller'
                ? 'Meera Krishnan (Group Finance Controller)'
                : 'Ananya Sharma (Sr. Category Buyer)',
            status: st.status,
            approvedBy: st.approved_by_actor ?? undefined,
            approvedAt: st.approved_at ? String(st.approved_at) : undefined,
            approvedFingerprint: st.approved_fingerprint ?? undefined,
            staleReason: st.stale_reason ?? undefined,
            comment: st.comment ?? undefined,
          })
        );

        const defaultConfig: ScenarioConfig = scenMeta.scenarioConfigSnapshot || {
          id: rec.scenario_id,
          name: 'Awarded Scenario',
          strategy: 'cheapest_eligible_split',
          includedVendorIds: [],
          enforceMandatoryQualityGate: true,
          includeUnverifiedAssumptions: false,
          usdToInrRate: 83.5,
          applyGlobalFootnoteDiscount: true,
          standardFreightOverridePct: null,
          maxLeadTimeDaysFilter: 21,
        };
        const defaultResult: ScenarioResult = scenMeta.resultSnapshot || {
          config: defaultConfig,
          totalProcurementCostInr: Number(rec.total_awarded_cost_inr),
          totalBaselineCostInr:
            Number(rec.total_awarded_cost_inr) + Number(rec.total_savings_inr),
          totalSavingsInr: Number(rec.total_savings_inr),
          savingsPct: 0,
          awardedLineItemsCount: Number(rec.awarded_line_items_count),
          unallocatedLineItemsCount: 0,
          eligibleVendorsCount: Number(rec.included_suppliers_count),
          maxDeliveryDays: 14,
          avgDeliveryDays: 12,
          qualityComplianceStatus: '100% Compliant',
          unresolvedExceptionsIncludedCount: 0,
          vendorSummaries: [],
          itemAllocations: [],
        };

        return {
          id: rec.id,
          orgId: rec.org_id,
          rfxId: rec.rfx_id,
          scenarioId: rec.scenario_id,
          scenarioConfig: defaultConfig,
          scenarioResult: defaultResult,
          decisionFingerprint: rec.decision_fingerprint,
          fingerprintAlgorithmVersion: 'v2-sha256',
          status: rec.status,
          approvalStages,
          createdAt: String(rec.created_at),
          updatedAt: String(rec.updated_at),
        };
      }
    );
  }
}

// ============================================================================
// 6. PostgreSQL Append-Only Audit Ledger Repository
// ============================================================================

export class PostgresAppendOnlyAuditRepository
  implements IAppendOnlyAuditRepository
{
  private readonly pool: IPostgresPool;
  private readonly appRole: string;

  constructor(pool: IPostgresPool, appRole: string = 'procureiq_app') {
    this.pool = pool;
    this.appRole = appRole;
  }

  public async appendEvent(
    ctx: RequestIsolationContext,
    event: AuditLogEntry & {
      orgId: string;
      environmentScope: EnvironmentScope;
      rfxId?: string;
    }
  ): Promise<
    AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope; rfxId?: string }
  > {
    assertIsolationBoundaryMatch({
      callerContext: ctx,
      resourceOrgId: event.orgId,
      resourceEnvironmentScope: event.environmentScope,
    });

    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        await client.query(
          `INSERT INTO public.audit_events (
             id, org_id, environment_scope, rfx_id, actor_identity,
             role_context, category, action_title, target_entity,
             previous_value, new_value, reason_or_comment,
             is_compensating_event, created_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             $10, $11, $12,
             $13, $14
           )`,
          [
            event.id,
            event.orgId,
            event.environmentScope,
            event.rfxId ?? null,
            event.actorIdentity,
            event.roleContext,
            event.category,
            event.actionTitle,
            event.targetEntity,
            event.previousValue,
            event.newValue,
            event.reasonOrComment ?? null,
            Boolean(event.isCompensatingEvent),
            event.timestamp,
          ]
        );
        return structuredClone(event);
      }
    );
  }

  public async listEventsForRfx(
    ctx: RequestIsolationContext,
    rfxId: string
  ): Promise<
    Array<AuditLogEntry & { orgId: string; environmentScope: EnvironmentScope; rfxId?: string }>
  > {
    return executeTenantScopedTransaction(
      this.pool,
      ctx,
      { appRole: this.appRole },
      async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          environment_scope: EnvironmentScope;
          rfx_id: string | null;
          actor_identity: string;
          role_context: ProcurementRole;
          category: AuditLogEntry['category'];
          action_title: string;
          target_entity: string;
          previous_value: string;
          new_value: string;
          reason_or_comment: string | null;
          is_compensating_event: boolean;
          created_at: string;
        }>(
          `SELECT
             id, org_id, environment_scope, rfx_id, actor_identity,
             role_context, category, action_title, target_entity,
             previous_value, new_value, reason_or_comment,
             is_compensating_event, created_at
           FROM public.audit_events
           WHERE org_id = $1
             AND environment_scope = $2
             AND ($3::text IS NULL OR rfx_id = $3)
           ORDER BY created_at DESC`,
          [ctx.orgId, ctx.environmentScope, rfxId || null]
        );

        return res.rows.map((r) => ({
          id: r.id,
          timestamp: String(r.created_at),
          actorIdentity: r.actor_identity,
          roleContext: r.role_context,
          category: r.category,
          actionTitle: r.action_title,
          targetEntity: r.target_entity,
          previousValue: r.previous_value,
          newValue: r.new_value,
          reasonOrComment: r.reason_or_comment ?? undefined,
          isCompensatingEvent: Boolean(r.is_compensating_event),
          storageType: 'persistent_server',
          orgId: r.org_id,
          environmentScope: r.environment_scope,
          rfxId: r.rfx_id ?? undefined,
        }));
      }
    );
  }

  public attemptIllegalMutationOrDelete(eventId: string): never {
    throw new ApiError(
      403,
      'AUDIT_LEDGER_IMMUTABLE',
      `audit_events is an append-only immutable ledger; UPDATE and DELETE on event "${eventId}" are prohibited by database trigger prevent_audit_event_mutation().`
    );
  }
}

// ============================================================================
// 7. Complete PostgreSQL Phase F.2 Repository Registry
// ============================================================================

export class PostgresPhaseF2RepositoryRegistry
  implements IPhaseF2RepositoryRegistry
{
  public readonly organisations: PostgresOrganisationRepository;
  public readonly rfxEvents: PostgresRfxEventRepository;
  public readonly documentVault: PostgresDocumentVaultRepository;
  public readonly extractions: PostgresExtractionAndQuotationRepository;
  public readonly scenariosAndAwards: PostgresScenarioAndAwardRepository;
  public readonly auditLedger: PostgresAppendOnlyAuditRepository;
  private readonly pool: IPostgresPool;
  private readonly appRole: string;

  constructor(pool: IPostgresPool, options: PostgresRepositoryOptions = {}) {
    this.pool = pool;
    this.appRole = options.appRole || 'procureiq_app';
    this.organisations = new PostgresOrganisationRepository(
      this.pool,
      this.appRole
    );
    this.rfxEvents = new PostgresRfxEventRepository(this.pool, this.appRole);
    this.documentVault = new PostgresDocumentVaultRepository(
      this.pool,
      this.appRole,
      options.objectStore,
      Boolean(options.disallowInMemoryObjectStore)
    );
    this.extractions = new PostgresExtractionAndQuotationRepository(
      this.pool,
      this.appRole
    );
    this.scenariosAndAwards = new PostgresScenarioAndAwardRepository(
      this.pool,
      this.appRole
    );
    this.auditLedger = new PostgresAppendOnlyAuditRepository(
      this.pool,
      this.appRole
    );
  }

  public getPool(): IPostgresPool {
    return this.pool;
  }

  public getAppRole(): string {
    return this.appRole;
  }

  public getActiveObjectStoreImplementation():
    | 'NhostPrivateBinaryObjectStore'
    | 'SupabasePrivateBinaryObjectStore'
    | 'InMemoryPrivateBinaryObjectStore' {
    return this.documentVault.getActiveObjectStoreImplementation();
  }
}

export function createPostgresPhaseF2RepositoryRegistry(
  pool: IPostgresPool,
  options: PostgresRepositoryOptions = {}
): PostgresPhaseF2RepositoryRegistry {
  return new PostgresPhaseF2RepositoryRegistry(pool, options);
}
