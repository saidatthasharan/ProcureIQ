# MySource — Enterprise Connector Blueprint

**Product:** MySource (formerly ProcureIQ)  
**Parent ecosystem:** MyMark  
**Status:** Architecture baseline and implementation contract  
**Date:** 2027-01-01

## Product boundary

MySource is the MyMark procurement intelligence application. It remains an independently deployed application, API, database, tenant boundary, and release train. It must not share a database schema, service-role credential, storage bucket, or authentication secret with MyResoPlan ERP or MyCuRe CRM.

## Core workflow

1. Requisition / procurement intake and budget context.
2. RFx package creation, line-item specification and governed supplier invitation.
3. Supplier portal, response capture, clarification and immutable document versions.
4. Multi-format extraction (PDF, XLSX, DOCX, CSV, EML, PNG/JPG) with evidence references, confidence scoring and exception queue.
5. Deterministic normalization (UOM, FX, freight, GST, discounts) and mandatory quality / compliance gating.
6. Comparable bid matrix, scenario optimization and split/single source recommendations.
7. Segregated approvals, decision fingerprint and immutable audit events.
8. Contract / PO handoff through a durable, idempotent integration outbox.
9. Supplier performance, spend analysis, savings evidence and procurement reporting.

The existing engine owns financial arithmetic, vendor eligibility, award allocation and decision fingerprinting. LLM output is assistive only: it may extract, classify, summarise and cite evidence; it cannot calculate commercial totals, waive controls, approve awards, or trigger a live PO.

## Integration pattern

Every connector implements an anti-corruption adapter over a canonical MySource model. Connector secrets stay server-side. Each write is staged as a durable outbox event with an idempotency key and approval reference. The adapter tracks `pending`, `sent`, `acknowledged`, `retryable_error`, `permanent_error`, or `disabled`. Retries are bounded and observable. Webhooks are authenticated, timestamp-checked, replay-protected and tenant-bound.

### Priority A — ERP / finance / procurement

- MyResoPlan (ERPNext/Frappe through the existing MyResoPlan adapter boundary): suppliers, item masters, cost centres, budgets, purchase orders, receipts, invoices and vendor ledger references.
- SAP S/4HANA: Business Partner, Material, Purchase Requisition, RFQ, Purchase Order, Supplier Invoice APIs; OAuth2/client certificate where configured.
- Oracle Fusion Cloud Procurement: suppliers, requisitions, negotiations, purchase orders, supplier qualification and invoices.
- Microsoft Dynamics 365 Finance & Supply Chain: vendors, products, purchase requisitions, purchase orders, receipts, invoices; OAuth2 / Entra ID.
- NetSuite: vendors, items, purchase orders and bills via SuiteTalk REST; token-based authentication / OAuth2.
- Coupa: suppliers, requisitions, sourcing events, POs and invoices via supported APIs; OAuth2 / API key where tenant permits.
- QuickBooks Online and Xero: downstream accounting export / PO, bill and supplier references; OAuth2.
- Stripe: subscription billing only (not supplier sourcing or purchase-order authority).

### Priority B — CRM / collaboration / productivity

- MyCuRe, HubSpot, Salesforce, Dynamics CRM: account, contact and supplier relationship references only; avoid treating CRM as procurement system of record.
- Google Workspace / Microsoft 365: email invitations, calendar milestones, file exchange and notifications. Supplier-originated email must be verified before it changes a sourcing record.
- Slack / Microsoft Teams: alerts and approval reminders, not approval authority unless the MySource approval service verifies the signed decision.

### Priority C — data and identity

- Nhost (existing dedicated ProcureIQ project) or a separately provisioned MySource Supabase project for PostgreSQL, auth and private document storage.
- S3-compatible private object storage for immutable supplier files.
- Gemini provider via server-side API only for extraction / embedding and grounded synthesis.
- SSO / OIDC / SAML provider with server-side JWT verification and database-backed membership/RBAC.

## Canonical records & ownership

Canonical objects include Organisation, Membership, Supplier, Requisition, RFxEvent, RFxLineItem, SupplierInvitation, SupplierSubmission, SupplierDocument, DocumentVersion, ExtractionJob, ExtractedQuote, NormalizedQuote, Exception, EvaluationCriteria, ScenarioSimulation, AwardRecommendation, ApprovalStage, IntegrationConnection, IntegrationEvent, ContractReference, PurchaseOrderReference, ReceiptReference, InvoiceReference and AuditEvent.

External IDs are stored with `(tenant_id, provider, object_type, external_id)` uniqueness. The connector must never overwrite internal identifiers or silently merge cross-tenant entities.

## Connector lifecycle

`not_configured -> configured -> test_pending -> verified | failed -> enabled | disabled`

A successful connectivity test proves only API reachability and scoped permission introspection; it does not mean production sync is enabled. Production writes require a named tenant, least-privilege scope, field mapping review, dry-run preview, an approver, an idempotency key and an explicit enablement action.

## Demo contract

Sandbox records are synthetic, persistent only within the sandbox store, labelled as demo, and physically/logically separated from operational scope. Connector demos return deterministic fixtures and an activity log labelled `SIMULATED`. No third-party API is contacted and no email, supplier invitation, PO, invoice, payment or notification is sent.

## Netlify deployment contract

- Static React/Vite SPA is published from `dist`.
- Existing Express API is wrapped in `netlify/functions/api.ts`; `/api/*` is rewritten to that function.
- All provider secrets are configured as Netlify environment variables; never use `VITE_` prefixes for server secrets.
- Database-backed production authentication and persistent PostgreSQL are mandatory. The app must not silently use in-memory persistence in production.
- Deploy previews are treated as non-production and use isolated sandbox credentials/data only.
- Netlify Functions execution limits, body size and binary document handling must be verified with live file tests before go-live.

## Production release gates

1. Run CI (test, typecheck, build) on every PR.
2. Verify Netlify function deployment and `/api/health` runtime telemetry.
3. Connect the dedicated MySource Nhost project (`ywwvkivogfhgkwnzprie`, ap-south-1) or provision a dedicated Supabase project; do not use unrelated MyMark databases.
4. Execute authenticated tenant-isolation, RLS, storage integrity and live provider tests.
5. Validate each connector against a dedicated vendor sandbox account and record scopes and test evidence.
6. Run a complete synthetic sourcing journey and verify award fingerprint, sequential approvals and outbox idempotency.
7. Security review, legal/vendor API review, operational runbook and explicit go-live approval.

## Implemented connector runtime primitives (Phase 1)

The feature branch now contains:
- A typed connector registry for the initial MyMark, ERP, procurement, finance, CRM and collaboration provider catalogue.
- A tenant-context-scoped connector readiness API and sandbox-only local simulation endpoint.
- An OAuth 2.0 client-credentials helper with HTTPS-only token endpoints, bounded token lifetime, in-memory token caching, explicit cache clearing and redacted errors.
- A shared HTTPS connector transport that rejects redirects, confines requests to the configured provider origin/base path, rejects obvious local hosts, applies request timeouts and never logs or returns bearer credentials.
- Unit coverage for registry readiness, placeholder detection, token caching, error redaction and URL/path confinement.

These are reusable runtime primitives, not completed vendor integrations. No provider-specific token endpoint, resource endpoint, schema mapping, webhook signature validation, tenant consent or external sandbox handshake has been asserted as working. Provider adapters must be implemented and contract-tested individually against their official API specifications and customer/vendor sandbox tenants. Until then, the only available connector test remains a local simulation and outbound writes remain disabled.

## MyResoPlan adapter integration (read-only first slice)

MySource now has a provider-specific client for the MyResoPlan ERP adapter:
- Reads item and supplier catalogues through `GET /erp/v1/items` and `GET /erp/v1/suppliers`; it does not call ERPNext directly.
- Includes a draft Purchase Order handoff through `POST /erp/v1/purchase-orders`, protected by an explicit server-side feature flag that defaults to disabled. The adapter creates a draft only and never submits it.
- Adds tenant-scoped Purchase Order detail, Purchase Receipt list/detail and Purchase Invoice list/detail reads. Receipt lines preserve rejected quantities and PO-line lineage; invoice lines preserve PO and receipt references for three-way matching.
- Signs a short-lived HS256 service JWT using the adapter's documented client ID, audience, tenant ID, scope and JTI contract.
- Resolves the ERP tenant from a server-side JSON mapping keyed by the authenticated MySource organisation ID. A request cannot supply or override the ERP tenant. Duplicate assignment of one ERP tenant to multiple MySource organisations is rejected.
- Exposes `GET /api/integrations/myresoplan/items` for operational reads only. Sandbox and AI Lab calls are blocked before network access and continue to use synthetic demo data.
- Service tokens use least-privilege `items:read`, `suppliers:read`, `purchase-orders:read`, `purchase-orders:write`, `purchase-receipts:read` and `purchase-invoices:read` scopes and a two-minute lifetime. Provider errors are normalized without forwarding upstream response bodies.

**Capability boundary:** supplier, Purchase Order, Purchase Receipt and Purchase Invoice read endpoints plus draft-PO creation are implemented on a separate MyResoPlan feature branch and are not yet merged or provisioned on any tenant. MySource requisition intake is being built as a standalone workflow. ERP requisition handoff, receipt write-back, invoice posting and payments remain disabled. The MyResoPlan repository records its POC as not production-ready; no production connection is claimed here.

## MyCuRe dependency

MyCuRe's MySource-facing supplier service API is implemented in [MyMark CRM PR #9](https://github.com/saidatthasharan/MyMark_CRM/pull/9). It exposes tenant-mapped, read-only supplier organisation and active contact records through a short-lived HS256 service identity with the exact `suppliers:read` scope. MyCuRe workspace administrators classify supplier accounts through an audited permission-gated endpoint. MySource calls the CRM only through its server-side client; it never calls the CRM database or Firebase client SDK. The PR is still unmerged, and a live handshake requires dedicated service credentials, an operator-approved tenant mapping and an enabled MyCuRe workspace integration.

## MyCuRe supplier directory connector (implemented service slice)

MySource now has a read-only MyCuRe client and API routes:
- `GET /api/integrations/mycure/suppliers?search=&limit=&offset=`
- `GET /api/integrations/mycure/suppliers/:supplierId`

MyCuRe exposes the matching service API at:
- `GET /api/integrations/mysource/v1/suppliers?search=&limit=&offset=`
- `GET /api/integrations/mysource/v1/suppliers/:id`

MyCuRe supplier classification is an explicit, audited workspace-admin action. An account is included only after an admin sets its relationship type to `supplier` using `PATCH /api/v1/accounts/:id/relationship-type`. The integration reads only supplier accounts and their active contact directory. It cannot create, update or delete CRM data.

The service uses a dedicated HS256 service identity, audience `mymark-mycure-api`, exact `suppliers:read` scope, maximum 120-second token lifetime and operator-managed one-to-one mapping from MySource organisation ID to MyCuRe numeric tenant ID. Sandbox and AI Lab paths are blocked before outbound calls.

**Not yet live:** the MyCuRe service branch has not been merged or deployed, no MyCuRe service credentials or tenant mapping have been configured, and no live handshake has been performed. The UI therefore reports credential-required rather than connected. The service API is a first integration slice, not a complete bidirectional CRM synchronisation system.


## Deterministic three-way matching

MySource now includes a deterministic three-way matching engine and an operational API that retrieves PO, receipt and invoice evidence through the MyResoPlan adapter. It compares ordered quantity, accepted receipt quantity, invoice quantity, PO rate, invoice rate and invoice amount using explicit tolerances. Missing receipt evidence or ambiguous line lineage blocks a match. It never posts invoices or triggers payment.
