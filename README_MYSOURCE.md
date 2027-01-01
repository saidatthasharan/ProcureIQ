# MySource by MyMark

MySource is MyMark's standalone procurement and sourcing application **and** its procurement integration hub. It is independently sellable: customers can run requisitions, supplier management, RFx, document intelligence, bid comparison, award governance and procurement reporting without buying MyCuRe or MyResoPlan. Optional connectors extend the product; they are not prerequisites for core procurement workflows.

The existing ProcureIQ implementation is preserved as the product foundation. The repository uses React 19, TypeScript, Vite, Tailwind CSS v4 and Express, with PostgreSQL/Nhost/Supabase-compatible persistence adapters. Netlify is the selected web deployment platform.

## Operating modes

- **Standalone:** MySource owns the procurement workflow and internal supplier, requisition, sourcing, award, receipt and invoice-control records.
- **Connected:** MySource remains the procurement system of engagement and exchanges approved records with MyCuRe, MyResoPlan and supported third-party systems through provider-specific server-side adapters.
- **Sandbox/demo:** synthetic, isolated data and deterministic simulations. No external provider calls, supplier emails, live PO submission, invoice posting or payments.

## Core product areas

- Supplier directory and qualification
- Requisition intake and approval
- RFQ/RFP/RFI and supplier response portal
- Document intelligence and evidence review
- Quote normalisation and bid comparison
- Scenario simulation and award recommendations
- Sequential approvals and audit history
- Purchase-order handoff and lifecycle visibility
- Goods receipt, invoice intake and three-way matching
- Supplier performance and spend analytics
- Integration Control Center

## Architecture and delivery

See:
- [Standalone Product Architecture](docs/MYSOURCE_STANDALONE_PRODUCT.md)
- [Implementation Backlog](docs/MYSOURCE_DELIVERY_BACKLOG.md)
- [Connector Blueprint](docs/MYSOURCE_CONNECTOR_BLUEPRINT.md)
- [Release Plan](docs/MYSOURCE_RELEASE_PLAN.md)

## Run locally

```bash
bun install
cp .env.example .env
bun run dev
```

## Verify

```bash
bun run lint
bun test
bun run build
```

## Deployment

Netlify publishes `dist` and routes `/api/*` to `netlify/functions/api.ts`. Production requires a dedicated MySource database, verified authentication keys, persistent private storage, durable audit/outbox and tenant-isolation evidence. Do not deploy production with placeholder credentials or in-memory fallback.

## Security and product boundaries

- Never commit provider credentials or expose secrets through `VITE_` variables.
- MyCuRe and MyResoPlan are optional connectors with independent identity and data boundaries; no direct shared-database coupling.
- MySource must never call ERPNext directly; use the proprietary MyResoPlan adapter.
- LLM output cannot approve procurement, waive controls or perform commercial calculations.
- No real PO submission, invoice posting, supplier payment or external notification without explicit authorization and verified provider capability.
- A simulated connector result must never be presented as a live provider handshake.
