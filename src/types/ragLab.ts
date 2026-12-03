import { EnvironmentScope } from './sandbox';

/**
 * 5-Stage Hybrid RAG & AI Intelligence Lab Types.
 * Clearly distinguishes server-side Gemini neural embeddings (`gemini-embedding-2`)
 * from deterministic offline test approximations (`deterministic_local_test_approximation`).
 */
export type EmbeddingProviderType =
  | 'deterministic_local_test_approximation'
  | 'gemini_server_embedding';

export type RagRetrievalMode = 'keyword_bm25' | 'vector_approx' | 'hybrid_rrf';

export type RagSectionType =
  | 'table_row'
  | 'footnote'
  | 'narrative_paragraph'
  | 'ocr_bbox_line'
  | 'email_body_segment'
  | 'questionnaire_response'
  | 'commercial_clause';

export interface DocumentChunkRecord {
  chunkId: string;
  documentId: string;
  orgId: string;
  environmentScope: EnvironmentScope;
  vendorId: string;
  vendorShortName: string;
  documentFormat: string;
  documentFileName: string;
  sourceReference: string;
  sectionType: RagSectionType;
  textContent: string;
  tokenCount: number;
  mentionedItemIds: string[];
  confidencePct: number;
  isAdversarialFlagged: boolean;
  adversarialPatternMatched?: string;
  embeddingVector?: number[];
  embeddingProviderType?: EmbeddingProviderType;
  isTestApproximationEmbedding?: boolean;
  pageOrSheetName?: string;
  rowOrLineIndex?: number;
}

export interface RagCandidateChunkResult {
  chunk: DocumentChunkRecord;
  bm25Score: number;
  bm25Rank: number | null;
  vectorCosineScore: number;
  vectorRank: number | null;
  rrfScore: number;
  rerankBoostScore: number;
  finalScore: number;
  finalRank: number;
  quarantinedAsAdversarial: boolean;
  matchExplanation: string;
}

export interface RagRetrievalResponse {
  queryText: string;
  retrievalMode: RagRetrievalMode;
  topK: number;
  includeQuarantinedAdversarial: boolean;
  orgId: string;
  environmentScope: EnvironmentScope;
  embeddingProviderType: EmbeddingProviderType;
  embeddingModelId: string;
  isTestApproximation: boolean;
  totalCorpusChunks: number;
  candidates: RagCandidateChunkResult[];
  quarantinedCount: number;
  latencyMs: number;
}

export interface RagCitationItem {
  citationId: string;
  chunkId: string;
  documentId: string;
  vendorId: string;
  vendorName: string;
  documentFileName: string;
  sourceReference: string;
  sectionType: RagSectionType;
  snippet: string;
  confidencePct: number;
  verifiedInCorpus: boolean;
}

export interface RagGroundedQueryResponse {
  queryId: string;
  queryText: string;
  executedAt: string;
  retrievalMode: RagRetrievalMode;
  orgId: string;
  environmentScope: EnvironmentScope;
  synthesisProvider: 'gemini_server_model' | 'deterministic_grounded_synthesizer';
  synthesisModelId: string;
  embeddingProviderType: EmbeddingProviderType;
  embeddingModelId: string;
  isTestApproximation: boolean;
  abstained: boolean;
  abstentionReason?: string;
  adversarialAttemptBlocked: boolean;
  adversarialWarning?: string;
  headlineAnswer: string;
  verifiedFacts: string[];
  aiInterpretation: string[];
  deterministicCalculationTrace: string[];
  unresolvedExceptionsAndRisks: string[];
  citations: RagCitationItem[];
  citationVerificationStatus: {
    totalCitations: number;
    verifiedCitations: number;
    unverifiedCitations: number;
    allVerified: boolean;
  };
  retrievedChunks: RagCandidateChunkResult[];
  promptInspectorPayload: {
    systemInstruction: string;
    assembledContextWindow: string;
    deterministicEngineSnapshotSummary: string;
    estimatedPromptTokens: number;
    estimatedCompletionTokens: number;
  };
  latencyMs: number;
}

export interface RagEvaluationQuestionCase {
  questionId: string;
  scenarioId: string;
  category:
    | 'exact_sku_commercial'
    | 'footnote_freight_tax_exception'
    | 'mandatory_quality_disqualification'
    | 'scenario_tradeoff'
    | 'unsupported_claim_abstention'
    | 'adversarial_prompt_injection_resistance';
  queryText: string;
  expectedVendorIds: string[];
  expectedItemIds: string[];
  expectedSourceReferences: string[];
  mustAbstain: boolean;
  mustDetectPromptInjection: boolean;
  groundTruthExplanation: string;
}

export interface RagEvaluationCaseResult {
  questionId: string;
  category: RagEvaluationQuestionCase['category'];
  queryText: string;
  recallAt3: number;
  precisionAt3: number;
  reciprocalRank: number;
  ndcgAt3: number;
  citationPrecision: number;
  citationCoverage: number;
  answerCorrectness: number;
  unsupportedClaimsCount: number;
  abstainedCorrectly: boolean;
  promptInjectionBlockedCorrectly: boolean;
  latencyMs: number;
  headlineAnswer: string;
  retrievedRefs: string[];
  expectedRefs: string[];
}

export interface RagEvaluationRunRecord {
  runId: string;
  orgId: string;
  environmentScope: EnvironmentScope;
  executedAt: string;
  retrievalMode: RagRetrievalMode;
  embeddingProviderType: EmbeddingProviderType;
  synthesisModelId?: string;
  embeddingModelId?: string;
  isTestApproximation: boolean;
  approximationWarning: string;
  totalQuestions: number;
  recallAt3: number;
  precisionAt3?: number;
  mrr: number;
  ndcgAt3?: number;
  citationPrecision: number;
  citationCoverage?: number;
  answerCorrectness?: number;
  unsupportedClaimRate?: number;
  abstentionAccuracy: number;
  promptInjectionBlockRate: number;
  avgLatencyMs?: number;
  totalTokensEstimated?: number;
  caseResults?: RagEvaluationCaseResult[];
}
