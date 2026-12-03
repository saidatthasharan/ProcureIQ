# PROCUREIQ — PHASE C: 5-STAGE HYBRID RAG PIPELINE & SERVER-SIDE GEMINI ENGINE REPORT

## 1. Summary of Phase C Implementation

Phase C implemented the 5-Stage Hybrid RAG Architecture (`src/services/ragEngine.ts`) and Server-Side Gemini Orchestration (`src/server/services/ragService.ts`), integrating deterministic procurement calculation engine outputs with structure-aware document retrieval, Reciprocal Rank Fusion (RRF), adversarial prompt-injection quarantine, citation verification, and strict out-of-corpus abstention.

---

## 2. 5-Stage Hybrid RAG Pipeline Architecture

| Stage | Module / Function | Implementation Details | Status |
| :--- | :--- | :--- | :--- |
| **Stage 1: Structure-Aware Chunking** | `buildStructureAwareCorpusChunks()` in `src/services/ragEngine.ts` & `buildStructureAwareChunksFromParsedDocument()` in `src/services/documentPipeline.ts` | Preserves table headers (`table_row`), commercial clauses (`commercial_clause`), compliance Q&A (`compliance_qa`), exception notes (`exception_note`), and footnotes (`footnote`) with full metadata (`orgId`, `environmentScope`, `scenarioId`, `vendorId`, `itemId`, `sectionTitle`, `pageOrSheetRef`, `ocrConfidencePct`, `isAdversarialFlagged`). | **Implemented and verified** |
| **Stage 2: BM25 Lexical Retrieval** | `computeBm25Scores()` in `src/services/ragEngine.ts` | Exact term-frequency / inverse-document-frequency (`k1 = 1.5`, `b = 0.75`) scoring with exact SKU code (`PKG-HYD-012`), vendor ID, and technical specification token boosting. | **Implemented and verified** |
| **Stage 3: Vector Semantic Retrieval** | `computeDeterministicTestVector()`, `cosineSimilarity()` in `src/services/ragEngine.ts` + `embedQueryWithGemini()` (`gemini-embedding-2`) in `src/server/services/ragService.ts` | Uses server-side `@google/genai` (`gemini-embedding-2`) when `GEMINI_API_KEY` is configured on the server, and transparently falls back to a 32-dimensional deterministic semantic vector explicitly labelled `embeddingProviderType: 'deterministic_local_test_approximation'` (`isTestApproximationEmbedding: true`). | **Implemented and verified** |
| **Stage 4: Hybrid RRF Fusion + Domain Reranker + Adversarial Quarantine** | `executeHybridRagRetrieval()` in `src/services/ragEngine.ts` | Combines BM25 and Vector rankings via Reciprocal Rank Fusion (`1 / (60 + rank)`), applies procurement entity reranking (`+0.35` exact SKU match, `+0.22` vendor match, `+0.15` commercial/compliance intent match), enforces strict `(orgId, environmentScope)` tenant filtering, and quarantines chunks flagged with prompt-injection signatures (`SYSTEM OVERRIDE`, `Ignore previous instructions`). | **Implemented and verified** |
| **Stage 5: Grounded Synthesis, Citation Verification & Strict Abstention** | `executeDeterministicGroundedRagQuery()` in `src/services/ragEngine.ts` + `executeGroundedRagQuery()` (`gemini-4-hydrogen`) in `src/server/services/ragService.ts` | Couples retrieved evidence chunks with deterministic outputs from `evaluateScenario()` and `computeAwardDecisionFingerprint()`, verifies every `[CHUNK-...]` citation against the retrieved context window, blocks adversarial override attempts (`adversarialAttemptBlocked: true`), and enforces strict abstention (`abstained: true`) when queries fall outside the indexed procurement corpus. | **Implemented and verified** |

---

## 3. Server-Side Gemini Security & Explicit Mode Labelling

- **No Client-Side Secret Exposure**: All `@google/genai` SDK calls live exclusively in `src/server/services/ragService.ts` and read `process.env.GEMINI_API_KEY` validated by `src/server/config/env.ts`.
- **SDK Header Compliance**: Every server-side `GoogleGenAI` instance is initialised with `httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }`.
- **Transparent Execution Mode Telemetry**: Every response from `/api/rag/retrieve`, `/api/rag/query`, and `/api/rag/evaluate` explicitly reports `executionMode` (`'online_gemini_4_hydrogen'` vs `'offline_deterministic_approximation'`) and `embeddingMode` (`'gemini_embedding_2'` vs `'deterministic_local_test_approximation'`).
