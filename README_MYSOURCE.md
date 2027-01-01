# MySource by MyMark

MySource is MyMark's enterprise procurement intelligence platform. The application supports the sourcing lifecycle from requisition and RFx through supplier response, document intelligence, bid evaluation, award governance and ERP handoff.

The existing ProcureIQ implementation is preserved as the underlying product foundation. The repository continues to use React 19, TypeScript, Vite, Tailwind CSS v4 and Express, with PostgreSQL/Nhost/Supabase-compatible persistence adapters.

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

Netlify publishes `dist` and routes `/api/*` to `netlify/functions/api.ts`. Production requires the dedicated MySource database, verified authentication keys and persistent private storage. Do not deploy production with placeholder credentials or in-memory fallback.

## Important
- Never commit provider credentials.
- Never expose secret values through `VITE_` variables.
- Demo mode uses synthetic records and must never contact external providers.
- LLM output cannot approve procurement or perform commercial calculations.
- MyResoPlan / MyCuRe integrations use canonical adapters; no shared DB coupling.
