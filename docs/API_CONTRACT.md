# ProcureIQ — Enterprise Backend API Contract

All API endpoints are served under `/api` and return structured JSON with explicit tenant isolation headers and a `persistence` honesty envelope.

## 1. Common Headers & Persistence Envelope

### Request Headers (Simulation Mode vs. Production Mode)
In local development and AI Studio preview (`identityResolutionMode: "local_development_simulation"`), clients may pass:
- `x-procureiq-org-id`: Tenant identifier (e.g., `ORG-PROCUREIQ-DEMO` or `ORG-ENT-ALPHA`)
- `x-procureiq-env`: Environment boundary (`operational` or `sandbox`)
- `x-procureiq-actor`: Actor display name (e.g., `Vikramaditya Rao`)
- `x-procureiq-role`: Role (`category_buyer` | `procurement_head` | `finance_approver` | `auditor`)

### Standard Persistence Envelope
Every Phase F.2 API response includes:
```json
{
  "persistence": {
    "storageMode": "ephemeral_in_memory_simulation",
    "persistentDatabaseConnected": false,
    "schemaMigrationsReady": true,
    "notice": "Running against tenant-isolated in-memory Phase F.2 repositories. Apply /supabase/migrations/0001 and 0002 to a live Supabase project to enable durable PostgreSQL storage."
  }
}
```

### Standard Error Envelope
```json
{
  "error": {
    "code": "VALIDATION_ERROR | CROSS_ORGANISATION_ACCESS_DENIED | ENVIRONMENT_BOUNDARY_VIOLATION | FORBIDDEN_ROLE | AUDIT_LEDGER_IMMUTABLE | NOT_FOUND",
    "message": "Human-readable explanation of the failure",
    "timestamp": "2026-12-03T02:00:00.000Z"
  }
}
```

---

## 2. System, Health & Migration Verification Endpoints

### `GET /api/health`
Returns server health, secret validation status, and verified database persistence state.
- **200 OK:**
  - `database.status`: `"NOT_CONFIGURED" | "UNVERIFIED_URL_ONLY" | "CONFIGURED_UNREACHABLE" | "CONNECTED"`
  - `database.persistentStorageActive`: `boolean` (only `true` when `organisations` table is verified)
  - `database.schemaVerified`: `boolean`
  - `database.readWriteVerified`: `boolean`
  - `database.activeStorageEngine`: `"in_memory_ephemeral" | "supabase_postgres"`

### `GET /api/schema/migrations`
Programmatically inspects and validates `/supabase/migrations/0001_phase_f2_core_procurement_schema.sql` and `0002_phase_f2_rls_and_storage_policies.sql`.
- **200 OK:** Returns `migrationReport` confirming `valid: true`, `migrationsCount: 2`, `totalTablesDefined: 23`, `totalRlsTablesProtected: 23`, `appendOnlyAuditTriggerPresent: true`, and `privateStorageBucketConfigured: true`.

---

## 3. Phase F.2 Operational Procurement Endpoints

### 3.1 Organisation & User Context
- **`GET /api/context`**
  - **200 OK:** Returns `organisation`, `user`, `membership` (including `canMutateRfx`, `canApproveStage1`, `canApproveStage2`, `canApproveStage3`, `isReadOnlyAuditor`), `isolationContext`, and `persistence`.

### 3.2 RFx Creation & Retrieval
- **`GET /api/rfx`**
  - **200 OK:** Lists all RFx events for the caller's `(orgId, environmentScope)`. Starts empty in operational mode (`count: 0`).
- **`POST /api/rfx`**
  - **Auth:** Requires `category_buyer` or `procurement_head` (`403 FORBIDDEN_ROLE` for `auditor`).
  - **Request Body:**
    ```json
    {
      "id": "RFX-HYD-2026-101",
      "rfxCode": "RFQ-HYD-2026-101",
      "title": "Hyderabad Packaging Corrugated Cartons Q4",
      "domainId": "corrugated_packaging",
      "baseCurrency": "INR",
      "usdToInrRate": 84.0,
      "lineItems": [
        {
          "id": "ITEM-001",
          "code": "PKG-HYD-001",
          "description": "5-Ply Master Shipper Carton",
          "annualVolume": 100000,
          "rfqUnit": "Piece",
          "canonicalUnit": "Piece",
          "historicalUnitPriceInr": 72.0
        }
      ]
    }
    ```
  - **201 Created:** Returns `{ rfxEvent, lineItems, auditEvent, persistence }`.
- **`GET /api/rfx/:rfxId`**
  - **200 OK:** Returns complete RFx aggregate (`rfxEvent`, `lineItems`, `suppliers`, `documents`, `extractionJobs`, `quotations`, `exceptions`, `scenarios`, `awardRecommendation`, `approvalStages`, `auditHistory`).
  - **403 Forbidden:** `CROSS_ORGANISATION_ACCESS_DENIED` or `ENVIRONMENT_BOUNDARY_VIOLATION` if tenant or environment does not match.
- **`POST /api/rfx/:rfxId/line-items`**
  - **201 Created:** Appends or updates line items on the RFx event.

### 3.3 Supplier Registration & Qualification
- **`GET /api/rfx/:rfxId/suppliers`**
  - **200 OK:** Lists invited suppliers and their qualification/compliance gate records.
- **`POST /api/rfx/:rfxId/suppliers`**
  - **Request Body:**
    ```json
    {
      "supplierId": "V-SUP-1",
      "supplierCode": "SUP-APEX",
      "legalName": "Apex Corrugated India Pvt Ltd",
      "gstinOrTaxId": "36AABCA1234F1Z5",
      "plantLocation": "Hyderabad",
      "isoCertified": true,
      "leadTimeDays": 10,
      "otifPercentage": 97.4,
      "passedMandatoryQualityGates": true,
      "paymentTerms": "Net 45 Days",
      "incoterms": "DAP Hyderabad"
    }
    ```
  - **201 Created:** Registers supplier, stores qualification gates, links supplier to the RFx, and writes an audit event.

### 3.4 Vendor Document Upload, Immutable Versioning & Real Extraction
- **`GET /api/rfx/:rfxId/documents`**
  - **200 OK:** Returns all supplier documents with their complete immutable `versions` array (`versionNumber`, `sha256ContentHash`, `byteSize`, `storageObjectPath`).
- **`POST /api/rfx/:rfxId/documents`**
  - **Request Body:** Accepts either `base64Content` (genuine `.xlsx`, `.docx`, `.pdf`, `.png`, `.csv`, or `.eml` bytes) or structured `quotedItems` (which builds a canonical CSV buffer), plus `supplierId` and `fileName`.
  - **Validation:** Rejects empty payloads with `400 VALIDATION_ERROR`.
  - **Execution:**
    1. Computes SHA-256 content hash and magic bytes.
    2. Creates a new immutable `supplier_document_versions` row (`versionNumber = latest + 1`) without overwriting prior versions.
    3. Executes `parseAndIngestSupplierDocument()` and records a `document_extraction_jobs` row.
    4. Creates a new `extracted_quotations` revision (`revisionNumber = prior + 1`), marks prior revisions as `isActiveRevision: false`, and automatically reconciles any signed award approvals against the new SHA-256 decision fingerprint (marking signed approvals `'stale'` if commercial inputs changed).
  - **201 Created:** Returns `{ document, documentVersion, extractionJob, quotation, exceptions, auditEvent, persistence }`.

### 3.5 Extraction Job Status & Extracted Quotations
- **`GET /api/rfx/:rfxId/extractions`** & **`GET /api/rfx/:rfxId/extractions/:jobId`**
  - **200 OK:** Returns extraction job telemetry (`status`, `parsedItemsCount`, `exceptionsDetectedCount`, `adversarialPayloadsBlocked`, `averageOcrConfidence`).
- **`GET /api/rfx/:rfxId/quotations`**
  - **200 OK:** Returns all extracted quotation revisions and line-item pricing (`?activeOnly=true` filters to active revisions).

### 3.6 Deterministic Bid Comparison & Scenario Evaluation
- **`GET /api/rfx/:rfxId/bid-comparison`**
  - **200 OK:** Runs the deterministic procurement engine across all active supplier quotations and returns `itemComparisonMatrix`, `baselineScenarioEvaluation`, and versioned `decisionFingerprint` (`FP-V2-SHA256-<64-hex>`).
- **`POST /api/rfx/:rfxId/scenarios/evaluate`**
  - **Request Body:** `{ name, strategy, singleTargetSupplierId?, enforceMandatoryQualityGate, maxLeadTimeDays, minimumOtifPercent, includedSupplierIds? }`
  - **201 Created:** Evaluates and persists the scenario simulation, line-item allocations, and SHA-256 decision fingerprint.

### 3.7 Award Recommendation & Sequential 3-Stage Sign-Off
- **`GET /api/rfx/:rfxId/award-recommendation`**
  - **200 OK:** Automatically reconciles approval stages against the latest SHA-256 decision fingerprint and returns `{ awardRecommendation, approvalStages, currentDecisionFingerprint, invalidatedStageIds }`.
- **`POST /api/rfx/:rfxId/award-recommendation`**
  - **Actions:**
    - `{"action": "promote_scenario", "scenarioId": "SCN-...", "comment": "..."}`: Promotes a validated scenario to the active award recommendation and initializes `STAGE_1_BUYER`, `STAGE_2_HEAD`, and `STAGE_3_FINANCE`.
    - `{"action": "sign_stage", "targetStageId": "STAGE_1_BUYER", "comment": "..."}`: Enforces sequential sign-off and fingerprint match.

### 3.8 Append-Only Audit History
- **`GET /api/rfx/:rfxId/audit-history`**
  - **200 OK:** Lists immutable audit events in reverse chronological order.
- **`DELETE /api/rfx/:rfxId/audit-history/:eventId`**
  - **403 Forbidden (`AUDIT_LEDGER_IMMUTABLE`):** Direct deletion of audit events is permanently blocked.
