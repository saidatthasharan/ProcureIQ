# MySource — Release 1 Plan

## Objective
Deliver the first cohesive end-to-end MyMark procurement platform release without discarding existing ProcureIQ capabilities or weakening the established security boundary.

## Release 1 scope
- Preserve existing overview, RFx workspace, supplier responses, document intelligence, bid comparison, deterministic scenario simulator, award recommendations, reporting, sandbox and AI Intelligence Lab.
- Establish MySource as a standalone procurement application with its own requisition intake, supplier master and future PO/receipt/invoice-control lifecycle; integrations are optional.
- Rebrand the product consistently as MySource while retaining `ProcureIQ` as the repository / API compatibility identifier.
- Add Integration Control Center showing connection inventory, status, required scopes, environments, field mapping and activity history.
- Add persistent requisition intake and sequential approvals: tenant/environment-scoped schema, validated create/list/detail/submit APIs, procurement-head then finance-controller approval and an interactive local sandbox workspace.
- Convert fully approved requisitions into RFx events through the existing procurement engine, preserving line-level quantities, units, INR estimates and source requisition provenance. Deterministic RFx IDs and durable conversion state make retries safe; supplier invitations are not sent.
- Add read-only MyResoPlan Purchase Receipt and Purchase Invoice references plus deterministic three-way match calculation; invoice posting and payments remain disabled.
- Add canonical connector contract and provider adapter registry.
- Add Netlify function wrapper and SPA/API routing.
- Add CI/CD quality checks and environment/security documentation.
- Maintain a fully interactive demo mode with synthetic records and no outbound side effects.

## Connector order
1. MyResoPlan (ERP reference + PO handoff adapter)
2. MyCuRe (supplier relationship / company / contact references)
3. SAP S/4HANA, Oracle Fusion, Dynamics 365 Finance, NetSuite, Coupa
4. QuickBooks Online, Xero
5. HubSpot, Salesforce, Google Workspace, Microsoft 365, Slack, Teams
6. Stripe billing/subscription only (never supplier payment execution)

## Non-goals for first release
- No automatic real supplier invitations or outbound email.
- No automatic PO creation / posting to an ERP.
- No automatic bill payment / bank transfer.
- No storing vendor API secrets in browser/local storage or committed config.
- No connecting to any other MyMark product database directly.
- No treating AI extraction or recommendations as approvals.

## Acceptance criteria
- Existing test suites remain intact.
- `npm run lint`, `npm test` and `npm run build` are green in CI.
- Demo journey is executable without credentials.
- Live API calls are blocked until verified provider connection and explicit enablement.
- All writes are auditable, idempotent and tenant-scoped.
- Netlify SPA and function routing can be deployed from Git-connected repository.
