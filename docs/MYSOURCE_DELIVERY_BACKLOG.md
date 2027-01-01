# MySource Delivery Backlog — Standalone Core and Connected Procurement

This backlog converts the MySource standalone-product decision into implementation slices. It is intentionally separated from provider-specific connector delivery: MySource must be commercially useful without external systems.

## Epic A — Product foundation and tenancy

| ID | Capability | Deliverable | Exit criteria |
|---|---|---|---|
| MS-001 | Tenant and membership | Persistent organisation, membership, invite and role model | Tenant isolation verified for every repository and route |
| MS-002 | Authentication | Production identity verification, session lifecycle and MFA-compatible policy | No trust in client-supplied org/role headers |
| MS-003 | Supplier master | Supplier profile, contacts, sites, categories, qualification and import | CRUD audited and tenant-scoped |
| MS-004 | Procurement catalogue | Item/service specifications, categories, UOM and sourcing attributes | Versioned specs; external item ID is a reference only |
| MS-005 | Commercial settings | Currency, fiscal calendar, tax defaults, business units and cost centres | Tenant-configurable, validated and audited |

## Epic B — Requisition to RFx

| ID | Capability | Deliverable | Exit criteria |
|---|---|---|---|
| MS-010 | Requisition intake | **Foundation implemented:** persistent draft creation, list/detail and draft-to-submitted API; interactive sandbox/operational workspace; tenant/environment-scoped migration | Initial validation, API slice and multi-line UI present; attachment support remains follow-on work |
| MS-011 | Requisition approvals | **Initial workflow implemented:** sequential procurement-head then finance-controller stages, server-side role enforcement, requester self-approval block, reject/complete transitions, tenant/environment RLS and audit trail | Live DB migration and role-matrix/invalidation verification remain required; policy configurability is follow-on work |
| MS-012 | Approved requisition to RFx conversion | Deterministic RFx identity, provenance, line mapping and retry-safe conversion reservation | API and mapping tests; duplicate retry and role/approval gate tests; supplier invitations remain disabled | Initial conversion API and UI controls implemented; live DB migration and live RFx persistence verification remain required |
| MS-012 | RFx creation | Convert approved requisition to RFQ/RFP/RFI | Source requisition and line provenance retained |
| MS-013 | Supplier selection | Supplier shortlist, eligibility and invitation queue | No external invitation without explicit connector enablement |
| MS-014 | Supplier portal | Secure external supplier identity and response submission | Tenant/event-bound access, upload validation and immutable versions |
| MS-015 | Clarifications | Buyer/supplier Q&A with deadline and audit | Event-scoped access and tamper-evident history |

## Epic C — Evaluation to award

| ID | Capability | Deliverable | Exit criteria |
|---|---|---|---|
| MS-020 | Document ingestion | PDF/XLSX/DOCX/CSV/image upload and extraction jobs | Malware/size/type checks, private storage and evidence references |
| MS-021 | Quote normalisation | Currency, UOM, freight, tax and discount rules | Deterministic arithmetic and buyer verification |
| MS-022 | Bid evaluation | Technical/commercial scorecards and comparison | Mandatory gates and explainable score calculation |
| MS-023 | Award governance | Scenario, recommendation, approval chain and fingerprint | Material changes invalidate approvals |
| MS-024 | Standalone PO | Internal PO record and printable/exportable PO | No implication of ERP posting or external submission |
| MS-025 | Connected PO | Stage draft through MyResoPlan adapter | Idempotency, explicit approval, dry-run and reconciliation |

## Epic D — Receipt, invoice and supplier performance

| ID | Capability | Deliverable | Exit criteria |
|---|---|---|---|
| MS-030 | Goods receipt | Full/partial receipt, accepted/rejected quantities and evidence | Match to PO lines; duplicate receipt protection |
| MS-031 | Invoice intake | Invoice capture, attachment and structured line extraction | Supplier/PO identity validation and review queue |
| MS-032 | Three-way match | Compare PO, receipt and invoice | Explainable tolerance/variance outcomes; blocked items cannot be marked matched |
| MS-033 | Exception management | Assign, resolve, escalate and comment on exceptions | Every resolution is authorised and audited |
| MS-034 | Supplier scorecards | Delivery, quality, commercial and response KPIs | Metric definitions, provenance and date windows explicit |
| MS-035 | Spend analytics | Spend by category, supplier, unit, BU and period | Reconciles to underlying MySource records |

## Epic E — MyMark and external connector delivery

| ID | Capability | Deliverable | Exit criteria |
|---|---|---|---|
| INT-001 | MyCuRe supplier read | Verified service handshake and supplier/contact sync | Test tenant, scopes, tenant map and reconciliation evidence |
| INT-002 | MyResoPlan reference read | Supplier/item/PO read integration | Contract tests and ERP sandbox evidence |
| INT-003 | Requisition handoff | Adapter-supported requisition endpoint and MySource outbox | Adapter PR merged, idempotency and tenant tests |
| INT-004 | PO lifecycle | Draft creation and status reconciliation | Explicit approval; no submit action |
| INT-005 | Receipt sync | Adapter receipt API and MySource reconciliation | ERP test tenant, duplicate/replay and partial receipt tests |
| INT-006 | Invoice sync | Adapter invoice read/intake contract | No posting/payment; variance and identity tests |
| INT-007 | Third-party adapters | SAP, Oracle, D365, NetSuite, Coupa, QBO, Xero | Provider-specific official API and sandbox contract tests |
| INT-008 | Collaboration adapters | Email/calendar/chat/file integrations | Least privilege and no implicit approval authority |

## Epic F — Commercial SaaS readiness

| ID | Capability | Deliverable | Exit criteria |
|---|---|---|---|
| SAAS-001 | Onboarding | Tenant creation, owner setup and guided checklist | No cross-tenant default/demo leakage |
| SAAS-002 | Entitlements | Server-enforced plan/seat/usage checks | API denies over-entitlement even if UI is bypassed |
| SAAS-003 | Billing | Subscription, invoice and webhook lifecycle | Signature/replay/idempotency and grace-period tests |
| SAAS-004 | Customer admin | Users, roles, policies, connector and data settings | Audited privileged actions |
| SAAS-005 | Data lifecycle | Export, retention, deletion and offboarding | Verified tenant-scoped export/deletion |
| SAAS-006 | Operations | Backup/restore, monitoring, incident and support runbooks | Recovery and support access tests |
| SAAS-007 | Release hardening | Security, privacy, load and resilience review | Signed release evidence and rollback plan |

## Implementation order

1. Complete MS-001 to MS-005 before treating MySource as a multi-customer SaaS.
2. Build MS-010 to MS-015, then MS-020 to MS-025, preserving existing RFx, document intelligence and award engine.
3. Build MS-030 to MS-035.
4. Complete INT-001 and INT-002 against real isolated test tenants; proceed to INT-003 to INT-006 only when adapter APIs exist.
5. Complete SAAS-001 to SAAS-007 before accepting paid production customers.

## Engineering guardrails

- Keep the existing React 19 / TypeScript / Vite / Tailwind v4 / Express stack and Netlify deployment direction.
- Reuse the existing deterministic procurement engine and canonical adapter boundary; do not rewrite the app or fork a connector-only edition.
- Introduce database migrations and repositories in small, reviewable slices.
- Tests must include tenant substitution, role escalation, replay/idempotency, stale approval, malformed uploads and sandbox outbound-call blocking.
- Do not add placeholder routes that return fake provider success.
- Each PR must include tests, docs, migration/rollback notes and a capability status update.
