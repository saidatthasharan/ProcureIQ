import { GoogleGenAI, Type } from '@google/genai';
import {
  CommercialTerms,
  ExtractionException,
  GovernanceSettings,
  LineItem,
  QuestionnaireQuestion,
  ScenarioConfig,
  Vendor,
  VendorQuestionnaireResponse,
  VendorQuoteCell,
} from '../../types/procurement.ts';
import {
  DocumentChunkRecord,
  EmbeddingProviderType,
  RagGroundedQueryResponse,
  RagRetrievalMode,
  RagRetrievalResponse,
} from '../../types/ragLab.ts';
import { EnvironmentScope } from '../../types/sandbox.ts';
import {
  executeDeterministicGroundedRagQuery,
  executeHybridRagRetrieval,
} from '../../services/ragEngine.ts';

const GEMINI_SYNTHESIS_MODEL = 'gemini-4-hydrogen';
const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-2';

export function isServerGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim().length > 10 && key !== 'YOUR_GEMINI_API_KEY');
}

function createServerGeminiClient(): GoogleGenAI | null {
  if (!isServerGeminiConfigured()) return null;
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY!,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

/**
 * Computes a semantic embedding vector on the server using `gemini-embedding-2`
 * when `GEMINI_API_KEY` is configured, or falls back transparently to
 * `deterministic_local_test_approximation` (`isTestApproximation: true`).
 */
export async function computeServerQueryEmbedding(queryText: string): Promise<{
  vector?: number[];
  providerType: EmbeddingProviderType;
  modelId: string;
  isTestApproximation: boolean;
}> {
  const ai = createServerGeminiClient();
  if (!ai) {
    return {
      providerType: 'deterministic_local_test_approximation',
      modelId: 'deterministic-ngram-64d-v1',
      isTestApproximation: true,
    };
  }

  try {
    const response = await ai.models.embedContent({
      model: GEMINI_EMBEDDING_MODEL,
      contents: queryText,
    });
    const values = response.embeddings?.[0]?.values;
    if (values && values.length > 0) {
      return {
        vector: values,
        providerType: 'gemini_server_embedding',
        modelId: GEMINI_EMBEDDING_MODEL,
        isTestApproximation: false,
      };
    }
  } catch {
    // Fallback cleanly if network or key is unavailable in test environment
  }

  return {
    providerType: 'deterministic_local_test_approximation',
    modelId: 'deterministic-ngram-64d-v1',
    isTestApproximation: true,
  };
}

/**
 * Executes Stage 2-4 Hybrid Retrieval on the server, enriching with `gemini-embedding-2`
 * metadata when configured.
 */
export async function executeServerHybridRetrieval(params: {
  queryText: string;
  corpusChunks: DocumentChunkRecord[];
  orgId: string;
  environmentScope: EnvironmentScope;
  retrievalMode?: RagRetrievalMode;
  topK?: number;
  includeQuarantinedAdversarial?: boolean;
}): Promise<RagRetrievalResponse> {
  const embMeta = await computeServerQueryEmbedding(params.queryText);

  return executeHybridRagRetrieval({
    ...params,
    // Only use neural query vector if corpus chunks also carry matching dimension vectors
    queryEmbeddingVector:
      embMeta.vector &&
      params.corpusChunks[0]?.embeddingVector?.length === embMeta.vector.length
        ? embMeta.vector
        : undefined,
    embeddingProviderType: embMeta.providerType,
    embeddingModelId: embMeta.modelId,
  });
}

/**
 * Executes Stage 5 Grounded Procurement Q&A on the server.
 * - Always runs deterministic retrieval, adversarial guardrail checks, abstention gates,
 *   and deterministic calculation tracing first.
 * - When `GEMINI_API_KEY` is configured and the query is not blocked/abstained, invokes
 *   `gemini-4-hydrogen` with structured JSON output to refine the grounded narrative
 *   while strictly preserving deterministic numbers and verified citations.
 */
export async function executeServerGroundedRagQuery(params: {
  queryText: string;
  retrievalMode?: RagRetrievalMode;
  topK?: number;
  orgId: string;
  environmentScope: EnvironmentScope;
  corpusChunks: DocumentChunkRecord[];
  lineItems: LineItem[];
  vendors: Vendor[];
  quoteCells: VendorQuoteCell[];
  exceptions: ExtractionException[];
  questions: QuestionnaireQuestion[];
  responses: VendorQuestionnaireResponse[];
  commercialTerms: CommercialTerms;
  governanceSettings?: GovernanceSettings;
  scenarioConfig: ScenarioConfig;
}): Promise<RagGroundedQueryResponse> {
  const retrieval = await executeServerHybridRetrieval({
    queryText: params.queryText,
    corpusChunks: params.corpusChunks,
    orgId: params.orgId,
    environmentScope: params.environmentScope,
    retrievalMode: params.retrievalMode,
    topK: params.topK,
  });

  const baseResponse = executeDeterministicGroundedRagQuery({
    ...params,
    retrievalOverride: retrieval,
  });

  // Never invoke LLM if query was blocked as adversarial or triggered strict abstention
  if (baseResponse.adversarialAttemptBlocked || baseResponse.abstained) {
    return baseResponse;
  }

  const ai = createServerGeminiClient();
  if (!ai) {
    return baseResponse;
  }

  try {
    const prompt = [
      `USER PROCUREMENT QUERY: ${params.queryText}`,
      ``,
      `DETERMINISTIC ENGINE SNAPSHOT (AUTHORITATIVE — DO NOT ALTER NUMBERS):`,
      baseResponse.promptInspectorPayload.deterministicEngineSnapshotSummary,
      ...baseResponse.deterministicCalculationTrace,
      ``,
      `RETRIEVED VERIFIED EVIDENCE CHUNKS:`,
      baseResponse.promptInspectorPayload.assembledContextWindow,
    ].join('\n');

    const llmResp = await ai.models.generateContent({
      model: GEMINI_SYNTHESIS_MODEL,
      contents: prompt,
      config: {
        systemInstruction: baseResponse.promptInspectorPayload.systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            headlineAnswer: { type: Type.STRING },
            aiInterpretation: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['headlineAnswer', 'aiInterpretation'],
        },
      },
    });

    if (llmResp.text) {
      const parsed = JSON.parse(llmResp.text) as {
        headlineAnswer?: string;
        aiInterpretation?: string[];
      };
      if (parsed.headlineAnswer) {
        return {
          ...baseResponse,
          synthesisProvider: 'gemini_server_model',
          synthesisModelId: GEMINI_SYNTHESIS_MODEL,
          headlineAnswer: parsed.headlineAnswer,
          aiInterpretation:
            parsed.aiInterpretation && parsed.aiInterpretation.length > 0
              ? parsed.aiInterpretation
              : baseResponse.aiInterpretation,
        };
      }
    }
  } catch {
    // Transparently return deterministic grounded synthesis if Gemini call fails
  }

  return baseResponse;
}
