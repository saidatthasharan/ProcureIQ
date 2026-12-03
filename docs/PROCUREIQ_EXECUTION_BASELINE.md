# PROCUREIQ — EXECUTION BASELINE REPORT

## 1. Workspace & Environment Verification

- **Google AI Studio Applet ID**: `47c15965-905e-44be-8276-cbed4ada1f46`
- **Dev Preview URL**: `https://ais-dev-m6z65mhyu5mfbqf7ilqu6e-1023257198414.asia-southeast1.run.app`
- **Active Branch / Git Metadata**: `main` (commit `e76eb1e614e369473501c8b3714d336381cf5a2f` prior to transformation)
- **Runtime Architecture**: Full-stack TypeScript (React 19 + Tailwind CSS v4 + Vite 6 + Express 4 mounted via `server.ts` on Port 3000)

---

## 2. Pre-Transformation Baseline Status

### Existing Release 1 & Release 2 Implementations Preserved
| Module / Capability | File Path | Pre-Transformation Status | Preservation Directive |
| :--- | :--- | :--- | :--- |
| Deterministic Procurement Calculation Engine | `src/services/procurementEngine.ts` | Implemented and verified | Preserved all deterministic UOM, GST, freight, FX, and scenario evaluation logic; upgraded decision fingerprint from FNV-1a 64-bit to versioned RFC-6234 SHA-256 (`FP-V2-SHA256-<64-char-hex>`). |
| Release 2 Sandbox & Ground-Truth Engine | `src/services/sandboxEngine.ts`, `src/data/sandboxScenarios.ts` | Implemented and verified | Preserved all 6 curated scenarios (`SBX-HYD-001` through `SBX-ADV-006`) and `verifySandboxGroundTruth()`; resolved Defect `D-03` on `SBX-CONFLICT-003`. |
| Six Logical Storage Boundaries (`B1`–`B6`) | `src/server/repositories/storageRepositories.ts` | Implemented and verified | Preserved in-memory repository boundaries and strict `(orgId, environmentScope)` isolation enforcement. |
| Tenant & Environment Isolation Middleware | `src/server/middleware/isolationContext.ts` | Implemented and verified | Preserved explicit `local_development_simulation` headers and boundary guards. |
| Express API Router | `src/server/routes/apiRouter.ts` | Implemented and verified | Preserved all existing `/api/health`, `/api/approvals/signoff`, `/api/sandbox/*`, and `/api/storage/boundaries` endpoints. |

### Pre-Transformation Test & Build Baseline
- **Existing Automated Tests**: `25 / 25` passing (`8` Phase F.1 tests + `11` Release 1 tests + `6` Release 2 tests).
- **TypeScript Check (`npm run lint`)**: `0` errors.
- **Production Build (`npm run build`)**: Succeeds cleanly.

---

## 3. Identified Cross-View & Architectural Defects Targeted for Elimination

| Defect ID | Description | Root Cause | Resolution Status |
| :--- | :--- | :--- | :--- |
| **UI-SCROLL-01** | Overview page and dense analytical views suffered from awkward page scrolling and clipped chart domains on multi-domain scenarios. | Root shell used `min-h-screen flex` without an isolated scroll container (`h-screen overflow-hidden` + `flex-1 overflow-y-auto`), and `OverviewView.tsx` hardcoded Recharts X-axis domain `[310, 390]`. | **Implemented and verified** |
| **D-01** | `BidComparisonView.tsx` omitted `scenarioConfig` when calling `getEffectiveCellPriceInr()`, causing USD->INR FX slider changes and footnote discount toggles to desynchronise between matrix and simulator. | Missing `scenarioConfig` prop in `BidComparisonView`. | **Implemented and verified** |
| **D-02** | `OverviewView.tsx` evaluated executive KPIs with hardcoded default parameters instead of live `scenarioConfig` and `governanceSettings`. | Missing `scenarioConfig` and `governanceSettings` props in `OverviewView`. | **Implemented and verified** |
| **D-03** | `SBX-CONFLICT-003` had 8 blocked cells in the calculation engine (`CHK-BLOCKED-05`) but only 5 `ExtractionException` cards in `DocumentIntelligenceView`. | Missing `EXC-006`, `EXC-007`, and `EXC-008` for EcoWrap historical reference cells (`PKG-HYD-009`, `010`, `018`). | **Implemented and verified** |
| **D-04** | `ReportsExportsView.tsx` and `handleExportMatrixCsv` hardcoded the 5 initial vendor columns, dropping Vendors 6..N in parametric scenarios. | Hardcoded vendor IDs in CSV and matrix table headers. | **Implemented and verified** |
| **D-05** | `handleResetActiveSandboxScenario` did not record an explicit `DEMO_RESET` audit event when resetting a sandbox scenario. | Missing `recordAuditEvent({ category: 'DEMO_RESET', ... })` call on sandbox reset. | **Implemented and verified** |
| **FP-SEC-01** | Award decision fingerprinting used 64-bit FNV-1a (`FP-<16-hex>`), which is non-cryptographic and unversioned. | Legacy hash implementation in `computeAwardDecisionFingerprint`. | **Implemented and verified** (Upgraded to versioned RFC-6234 SHA-256 `FP-V2-SHA256-<64-hex>` with automatic stale invalidation of legacy `v1` fingerprints). |
