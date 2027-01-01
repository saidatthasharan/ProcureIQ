# MySource Release Readiness

## Known baseline
The repository's December 2026 engineering status reports the procurement engine, sandbox, hybrid RAG, PostgreSQL repository registry, Nhost/Supabase private storage adapters, JWT verification and automated test baseline as implemented. That report also records one opt-in live Nhost test skipped without runtime credentials.

## Current deployment gate
A Netlify configuration and function wrapper are included. The GitHub repository connection to a Netlify site, domain binding, secret provisioning and a successful Netlify production deploy have not been verified by this release branch. Do not claim deployment until Netlify reports a successful deploy and `/api/health` confirms the production database/auth/storage state.

## Required before production activation
- Provision / verify dedicated MySource Nhost project or dedicated Supabase project. Never reuse other MyMark application projects.
- Set secrets in Netlify, not GitHub source.
- Validate Netlify function bundle with a runtime deploy preview; check cold-start, function body limit, upload size, binary response and timeout behavior.
- Verify JWT membership lookup, forced RLS, non-superuser app role and tenant cross-read/write denial with live test data.
- Execute live Nhost/Supabase integration tests against the intended project.
- Verify a complete sandbox journey on the deployed URL.
- Obtain a connector security review and enable only vendor test tenants.
- Keep production connector writes disabled until separate explicit sign-off.

## Rollback
Disable the Netlify production deploy or repoint to the previous successful deploy; never use a destructive database rollback. Database changes must be forward-only migrations and must preserve audit/doc immutability.
