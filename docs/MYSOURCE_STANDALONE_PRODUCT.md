# MySource — Standalone Product and Connected Procurement Platform

**Product owner:** MyMark  
**Product:** MySource  
**Repository:** ProcureIQ (legacy repository name retained)  
**Status:** Product architecture and delivery contract  
**Decision:** MySource is both a standalone, independently sellable procurement application and an integration hub for the MyMark ecosystem and third-party systems.

## 1. Product definition

MySource is not merely a connector or an integration screen. It is a complete procurement and sourcing product that customers can buy and operate without purchasing MyCuRe or MyResoPlan.

A customer may deploy MySource in one of two supported operating models:

1. **Standalone:** MySource owns procurement workflows and its own supplier, catalogue, requisition, RFx, response, evaluation, approval, contract-reference and audit records. ERP/CRM connections are optional.
2. **Connected:** MySource remains the procurement system of engagement while synchronising approved reference data and exchanging governed transactions with MyCuRe, MyResoPlan and supported external providers.

Both modes use the same MySource application, tenant boundary, canonical data model, procurement engine, security controls and audit trail. Integrations add capabilities; they must never be prerequisites for the core standalone workflow.

## 2. Product principles

- MySource owns procurement workflows, sourcing events, supplier submissions, quote normalisation, evaluation, award recommendations and procurement audit history.
- MyCuRe is an optional CRM relationship source for supplier organisations and contacts. MySource must remain usable without it.
- MyResoPlan is an optional ERP system of record for item/cost-centre references and downstream purchase-order, receipt and invoice records. MySource must remain usable without it.
- Third-party ERP, finance, CRM and collaboration providers are optional connectors, enabled per tenant.
- Every tenant has an independent MySource data boundary. No shared database schema, service-role credential, storage bucket or authentication secret with another MyMark product.
- All procurement calculations, qualification gates and approval decisions remain deterministic server/domain logic. AI is assistive and evidence-grounded only.
- Sandbox is a safe, interactive product demonstration using synthetic data. It never contacts external providers or performs real side effects.

## 3. Standalone application scope

The standalone product must support these journeys end-to-end without any connector configured:

### A. Organisation and supplier foundation
- Tenant onboarding, organisation profile, business units, sites, currencies and fiscal settings.
- User invitations, membership lifecycle and role-based permissions.
- Supplier directory, supplier contacts, categories, sites, tax identifiers, qualification status and internal notes.
- Supplier import/export with validation, duplicate review and audit events.
- Supplier portal identities and invitations must be separate from internal buyer identities.

### B. Procurement planning and intake
- Purchase requisition intake with requester, business unit, cost centre, budget reference, item/service lines, quantity, UOM, need-by date, attachments and justification.
- Configurable approval policy and sequential approval.
- Requisition states: draft, submitted, in_review, approved, rejected, withdrawn, converted_to_rfx, converted_to_po.
- Budget is a reference/commitment check until a verified finance integration is enabled; never claim live budget availability from local demo data.

### C. Sourcing and RFx
- Create RFQ/RFP/RFI events from approved requisitions or independently.
- Reusable templates, line-item specs, evaluation criteria, terms, supplier shortlist and invitations.
- Supplier response portal with secure upload, structured quote capture, clarifications, deadlines and immutable document versions.
- In-app supplier response capture is supported in standalone mode; email delivery is an optional connector.

### D. Document intelligence and bid evaluation
- Ingest supported PDF, XLSX, DOCX, CSV and image files.
- Extract candidate values with page/cell evidence, confidence and exception tracking.
- Buyer verification and deterministic normalisation for UOM, currency, freight, taxes and discounts.
- Comparable bid matrix, quality/compliance gates, weighted scoring, scenario simulation and single/split-source recommendation.
- Every AI-extracted value remains unverified until an authorised user confirms it.

### E. Award, approvals and downstream execution
- Approval chains are policy-driven, sequential, tenant-scoped and tied to a deterministic decision fingerprint.
- Any material change invalidates downstream approvals.
- Award decision, rationale, supporting evidence and audit trail are retained.
- Standalone mode can create an internal PO record and export it as a controlled document.
- Connected mode may stage an ERP draft PO through a verified adapter after explicit approval. No automatic submit/posting.

### F. Receiving, invoice control and supplier performance
- Record goods receipt against an approved PO, including partial receipt, accepted/rejected quantity, evidence and discrepancy reason.
- Capture supplier invoices and match supplier, PO, receipt, line, quantity, tax and amount.
- Three-way match produces explainable matched / variance / blocked outcomes; it does not pay invoices.
- Supplier scorecards use traceable delivery, quality, commercial and responsiveness evidence.
- Analytics cover spend, cycle time, savings, competition, supplier concentration, exceptions and contract coverage.

## 4. Canonical system boundaries

| Domain | MySource responsibility | Connected system responsibility |
|---|---|---|
| Supplier | Procurement supplier profile, qualification, sourcing history and performance | MyCuRe may supply CRM organisation/contact references |
| Catalogue | Procurement specifications, sourcing UOM and category taxonomy | MyResoPlan or ERP may supply item master references |
| Requisition | Intake, policy, workflow, approval and sourcing conversion | ERP may receive approved requisition if a provider adapter is enabled |
| RFx / quote | Full sourcing event, supplier responses, documents, comparison and evaluation | External email/files are optional channels only |
| Award | Recommendation, decision fingerprint, approval and award record | ERP receives an approved draft PO only through adapter |
| PO | Standalone internal PO record and controlled export; connected PO reference | ERP is authoritative for ERP-issued PO number and lifecycle |
| Receipt / invoice | Match workflow, discrepancy and evidence | ERP/finance remains authoritative for posted receipt/invoice/accounting status |
| Audit | MySource audit events for all actions and connector exchanges | External audit IDs are retained as references |

## 5. Connector model

All connectors are optional and use provider-specific adapters behind a canonical contract.

### MyMark connectors
- MyCuRe: supplier account and active contact reads; later approved sync actions only.
- MyResoPlan: supplier/item reference reads, PO draft handoff and PO status reads; later requisition, receipt and invoice capabilities only after adapter contracts and tests are complete.

### External connector catalogue
- ERP/procurement: SAP S/4HANA, Oracle Fusion Cloud, Dynamics 365 Finance & Supply Chain, NetSuite, Coupa.
- Accounting: QuickBooks Online, Xero.
- CRM: Salesforce, HubSpot, Dynamics 365 Sales.
- Collaboration/productivity: Google Workspace, Microsoft 365, Slack, Teams.
- Stripe is for MySource subscription billing only, never supplier payments.

Connector cards in the UI must distinguish **catalogue available**, **configuration required**, **sandbox verified**, **production verified**, **enabled**, **degraded** and **disabled**. A local simulated success must never be presented as a live provider connection.

## 6. SaaS commercialisation requirements

Standalone sale requires the following platform capabilities before production customer onboarding:

- Database-backed tenant, organisation, membership and role model.
- Secure identity lifecycle, verified email, MFA-compatible authentication and tenant membership checks.
- Tenant-scoped PostgreSQL repositories, migrations, row-level isolation tests and private object storage.
- Tenant-specific configuration, locale, currency, time zone, retention and data export/deletion workflows.
- Plan entitlements and feature limits enforced server-side (not just hidden in the UI).
- Subscription lifecycle integration (Stripe or another approved billing provider): trial, active, past_due, cancelled, invoices and webhook replay protection.
- Admin console for plan, seat, usage and connector entitlements.
- Audit export, backup/restore, incident response, support access controls and customer offboarding.
- Separate demo tenant/data lifecycle and explicit reset; demo must never share production credentials or records.

**Commercial packaging (initial proposal; pricing not fixed):**
- **Essentials:** supplier directory, requisitions, RFx, quote capture, bid comparison and standard reports.
- **Professional:** document intelligence, scenario simulation, approval workflows, supplier scorecards, audit exports and configurable templates.
- **Enterprise:** advanced policy, multi-business-unit controls, SSO, extended audit/retention, premium support and connector entitlements.
- **Integration add-ons:** MyCuRe, MyResoPlan and third-party connectors priced/entitled separately where appropriate.

Do not hard-code prices until product cost, target segment and packaging are validated. Enforce entitlements in the API.

## 7. Deployment and environments

- Netlify is the selected web deployment platform for MySource.
- The existing React 19, TypeScript, Vite, Tailwind CSS v4 and Express/Netlify Functions stack remains the baseline.
- Keep the current repository and app; do not fork a reduced “connector-only” product.
- Environments: local development, isolated sandbox/demo, staging, provider test tenants and production.
- Production must use a dedicated MySource database and private storage, persistent audit/outbox, verified identity and no in-memory fallback.
- Secrets are server-side only. Never place provider secrets in Vite-exposed variables or browser storage.
- Each deployment must expose health and readiness without leaking secret/config values.

## 8. Delivery sequence and acceptance gates

### Workstream 1 — MySource standalone core
1. Inspect and consolidate tenant identity, supplier, catalogue and procurement repositories.
2. Add persistent requisition and policy approval domain/API.
3. Add standalone PO records and lifecycle states.
4. Add receipt capture and evidence.
5. Add invoice ingestion and deterministic three-way match.
6. Add supplier scorecards and spend analytics.
7. Add end-to-end synthetic tenant tests and demo journeys.

### Workstream 2 — MyMark connected procurement
1. Verify merged MyCuRe supplier API on its actual deployed branch and test tenant.
2. Verify MyResoPlan adapter routes, scope enforcement and idempotency on a dedicated ERP test tenant.
3. Add MySource requisition handoff contract only after adapter support is verified.
4. Add approved PO draft creation and status reconciliation.
5. Add receipt and invoice sync after the corresponding adapter endpoints exist and pass tests.
6. Implement durable outbox, webhook verification, retries, reconciliation and audit visibility.

### Workstream 3 — Sellable SaaS platform
1. Complete tenant onboarding and user/membership administration.
2. Complete persistent auth, tenant isolation, private file storage and audit durability.
3. Add server-enforced entitlements and subscription lifecycle.
4. Add operational controls, support and customer offboarding.
5. Run independent security, privacy, resilience and release reviews.

### Release acceptance
- Core standalone sourcing journey works with all connectors disabled.
- Sandbox works without provider credentials and makes zero outbound calls.
- Cross-tenant read/write and storage isolation tests pass.
- All state-changing operations are authenticated, authorised, validated, idempotent where applicable and audited.
- Procurement arithmetic and award eligibility are deterministic and independently tested.
- Connector live status is based on an actual provider sandbox/production handshake, never local simulation.
- Netlify production deploy is only marked ready after database, identity, storage, secrets, domain and smoke checks are verified.

## 9. Explicitly prohibited shortcuts

- No direct MySource-to-ERPNext calls; MyResoPlan adapter is the only ERP boundary.
- No shared database or secret between MySource, MyCuRe and MyResoPlan.
- No fake live connectors or simulated provider acknowledgements represented as real.
- No LLM-generated totals, eligibility overrides, approvals or payment instructions.
- No automatic PO submission, invoice posting, payment or supplier email.
- No customer production data in demo/sandbox.
- No production launch claims before live tenant, security and operational evidence exists.
