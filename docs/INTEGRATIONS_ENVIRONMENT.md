# MySource Integration Environment

All values below are server-side environment variables and are not committed.

## Required for production
- NODE_ENV=production
- DATABASE_PROVIDER=nhost (or supabase for a dedicated MySource project)
- DATABASE_URL=<dedicated MySource Postgres connection string>
- POSTGRES_APP_ROLE=procureiq_app
- NHOST_JWT_SECRET / NHOST_JWT_PUBLIC_KEY_PEM or SUPABASE_JWT_* (provider-specific verified keys)
- APP_URL=https://<MySource domain>

## Optional AI
- GEMINI_API_KEY
- GEMINI_MODEL
- GEMINI_EMBEDDING_MODEL

## Optional document storage
- NHOST_STORAGE_URL + NHOST_ADMIN_SECRET, or supported Supabase private bucket configuration
- AWS_REGION + AWS_S3_BUCKET + server-side AWS credentials supplied by secure runtime environment

## Optional connector credentials (server-side only)
Provider adapters must be configured only by the secure environment. The exact variable naming must be agreed with the API adapter implementation and each provider's official OAuth/API requirements. Never add secrets to client `VITE_` environment variables or repository files.

## Environments
- Local / unit tests: explicit local simulation.
- Netlify deploy preview: sandbox only, isolated database/bucket, no production provider access.
- Netlify production: verified JWT + database membership + persistent Postgres; fail closed if missing.
- Live third-party connector accounts: separate vendor sandboxes and least-privilege scopes.

## MySource connector control plane

The connector registry is implemented in `src/server/integrations/connectorRegistry.ts`.
It currently registers MyResoPlan, MyCuRe, SAP S/4HANA, Oracle Fusion, Dynamics 365 Finance,
NetSuite, Coupa, QuickBooks Online, Xero, Salesforce, HubSpot, Microsoft 365,
Google Workspace, Slack and Teams.

- `GET /api/integrations/connectors` returns tenant-context-scoped connector readiness metadata.
- `POST /api/integrations/connectors/:connectorId/sandbox-test` runs a local contract simulation only in `sandbox` or `ai_lab` scope.
- Sandbox test responses explicitly report `outboundRequestMade: false` and `liveWritesEnabled: false`.
- The registry checks whether required environment variable names are present, but never returns credential values.
- `credentials_present_pending_validation` means only that values exist. It does NOT mean OAuth has succeeded or that the provider API is reachable.
- Live writes are disabled in the connector registry. No provider API call, PO submission, payment, email or external notification is performed by these endpoints.

Each connector's required `MYSOURCE_*` environment variable names are listed in `.env.netlify.example`.
Provider-specific OAuth flows, tenant mappings, token encryption/storage, webhook verification and contract tests must be completed before a provider can be called production-connected.

OAuth-based providers also require a provider-approved token endpoint URL (for example, the provider's tenant-specific OAuth endpoint). The registry treats missing token URL configuration as incomplete. Do not copy a generic endpoint from an example into production; use the exact endpoint documented for the customer's provider tenant and region.

### MyResoPlan adapter

For the read-only item catalogue connector, configure:
- `MYSOURCE_MYRESOPLAN_BASE_URL`: HTTPS URL of the MyMark ERPNext Adapter gateway, not an ERPNext site URL.
- `MYSOURCE_MYRESOPLAN_CLIENT_ID` and `MYSOURCE_MYRESOPLAN_CLIENT_SECRET`: the MySource caller identity and its HS256 service-token signing key registered in the adapter's client registry. Use a dedicated key for each environment.
- `MYSOURCE_MYRESOPLAN_TENANT_MAP_JSON`: operator-managed JSON object mapping authenticated MySource organisation IDs to unique MyResoPlan adapter tenant IDs. Never accept this mapping from a workspace user or request payload.
- `MYSOURCE_MYRESOPLAN_ADAPTER_AUDIENCE`: defaults to `mymark-erp-adapter`.

MySource uses `items:read` and `suppliers:read` for catalogue reads. The adapter branch adds `purchase-orders:write` for idempotent draft creation only; MySource gates this behind `MYSOURCE_MYRESOPLAN_DRAFT_PO_ENABLED=false` by default. The supplier and draft-PO endpoints are not yet merged or provisioned on a tenant. Receipt, supplier-invoice and invoice-reconciliation APIs remain unavailable and must not be assumed. Verify the adapter against a dedicated sandbox before enabling production access.

MySource exposes read-only supplier catalogue access through `GET /api/integrations/myresoplan/suppliers`. Draft PO handoff is exposed separately at `POST /api/integrations/myresoplan/purchase-orders/drafts`, requires an `Idempotency-Key`, and is blocked unless `MYSOURCE_MYRESOPLAN_DRAFT_PO_ENABLED=true`. The example configuration sets this flag to `false`. Do not enable it until the adapter branch is merged, deployed to an isolated test tenant, and a complete sandbox contract test is recorded.

### MyCuRe supplier directory

Configure these MySource server-side values:
- `MYSOURCE_MYCURE_BASE_URL`: HTTPS base URL of the MyCuRe API deployment.
- `MYSOURCE_MYCURE_CLIENT_ID` and `MYSOURCE_MYCURE_CLIENT_SECRET`: dedicated service identity and HS256 signing key registered in MyCuRe. Use a different key for staging and production.
- `MYSOURCE_MYCURE_TENANT_MAP_JSON`: JSON object mapping each MySource organisation ID to one unique numeric MyCuRe tenant ID. Example shape: `{"org-demo-001":42}`.

On the MyCuRe deployment, configure the matching `MYSOURCE_CLIENT_ID`, `MYSOURCE_CLIENT_SECRET` and `MYSOURCE_TENANT_MAP_JSON`. The MyCuRe map must resolve the same source organisation to the same CRM tenant ID. Supplier accounts must be explicitly classified by a MyCuRe workspace admin. No live CRM data is accessible until both sides have matching secrets and tenant maps and the service branch is deployed.
