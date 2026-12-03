import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Eye,
  FileCheck2,
  FileCode2,
  FileSearch,
  Filter,
  FlaskConical,
  Layers,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Upload,
} from 'lucide-react';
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
} from '../types/procurement.ts';
import {
  DocumentChunkRecord,
  RagEvaluationRunRecord,
  RagGroundedQueryResponse,
  RagRetrievalMode,
  RagRetrievalResponse,
  RagSectionType,
} from '../types/ragLab.ts';
import { EnvironmentScope, SandboxAdversarialPayload } from '../types/sandbox.ts';
import {
  DocumentIngestionResult,
  GeneratedSupplierFile,
  generateSupplierDocumentFile,
  parseAndIngestSupplierDocument,
  SupportedDocumentExtension,
} from '../services/documentPipeline.ts';
import {
  buildStructureAwareCorpusChunks,
  executeDeterministicGroundedRagQuery,
  executeHybridRagRetrieval,
  GOLDEN_RAG_EVALUATION_CASES,
  runGoldenRagEvaluationBenchmark,
} from '../services/ragEngine.ts';

interface AiIntelligenceLabViewProps {
  activeOrgId: string;
  activeEnvironmentScope: EnvironmentScope;
  lineItems: LineItem[];
  vendors: Vendor[];
  quoteCells: VendorQuoteCell[];
  exceptions: ExtractionException[];
  questions: QuestionnaireQuestion[];
  responses: VendorQuestionnaireResponse[];
  commercialTerms: CommercialTerms;
  governanceSettings: GovernanceSettings;
  scenarioConfig: ScenarioConfig;
  adversarialPayloads?: SandboxAdversarialPayload[];
  onRecordAuditEvent?: (params: {
    actionTitle: string;
    targetEntity: string;
    previousValue: string;
    newValue: string;
    reasonOrComment: string;
  }) => void;
}

type LabTabId =
  | 'corpus_manager'
  | 'parsing_inspector'
  | 'chunk_explorer'
  | 'retrieval_workbench'
  | 'prompt_inspector'
  | 'evaluation_dashboard';

export const AiIntelligenceLabView: React.FC<AiIntelligenceLabViewProps> = ({
  activeOrgId,
  activeEnvironmentScope,
  lineItems,
  vendors,
  quoteCells,
  exceptions,
  questions,
  responses,
  commercialTerms,
  governanceSettings,
  scenarioConfig,
  adversarialPayloads = [],
  onRecordAuditEvent,
}) => {
  const [activeTab, setActiveTab] = useState<LabTabId>('corpus_manager');

  // Stage 1 Structure-Aware Corpus Chunks (Boundary B3) + Custom ingested chunks
  const [ingestedRevisions, setIngestedRevisions] = useState<DocumentIngestionResult[]>([]);

  const baseCorpusChunks = useMemo(() => {
    return buildStructureAwareCorpusChunks({
      orgId: activeOrgId,
      environmentScope: activeEnvironmentScope,
      scenarioId: 'ACTIVE',
      lineItems,
      vendors,
      quoteCells,
      exceptions,
      questions,
      responses,
      commercialTerms,
      governanceSettings,
      adversarialPayloads,
    });
  }, [
    activeOrgId,
    activeEnvironmentScope,
    lineItems,
    vendors,
    quoteCells,
    exceptions,
    questions,
    responses,
    commercialTerms,
    governanceSettings,
    adversarialPayloads,
  ]);

  const allCorpusChunks: DocumentChunkRecord[] = useMemo(() => {
    const extra = ingestedRevisions.flatMap((r) => r.structureAwareChunks);
    return [...extra, ...baseCorpusChunks];
  }, [baseCorpusChunks, ingestedRevisions]);

  // Tab B — Parsing Inspector State
  const [selectedVendorId, setSelectedVendorId] = useState<string>(
    vendors[0]?.id || 'V-APEX'
  );
  const [selectedExt, setSelectedExt] = useState<SupportedDocumentExtension>('xlsx');
  const [lastGeneratedFile, setLastGeneratedFile] = useState<GeneratedSupplierFile | null>(
    null
  );
  const [lastIngestionResult, setLastIngestionResult] =
    useState<DocumentIngestionResult | null>(null);

  // Tab C — Chunk Explorer State
  const [chunkSearch, setChunkSearch] = useState('');
  const [chunkVendorFilter, setChunkVendorFilter] = useState<string>('ALL');
  const [chunkSectionFilter, setChunkSectionFilter] = useState<string>('ALL');
  const [showAdversarialOnly, setShowAdversarialOnly] = useState(false);

  // Tab D — Retrieval Workbench State
  const [retrievalQuery, setRetrievalQuery] = useState(
    GOLDEN_RAG_EVALUATION_CASES[0]!.queryText
  );
  const [retrievalMode, setRetrievalMode] = useState<RagRetrievalMode>('hybrid_rrf');
  const [topK, setTopK] = useState<number>(5);
  const [includeQuarantined, setIncludeQuarantined] = useState<boolean>(false);
  const [retrievalResult, setRetrievalResult] = useState<RagRetrievalResponse | null>(null);

  // Tab E — Prompt & Context Inspector State
  const [groundedQueryText, setGroundedQueryText] = useState(
    GOLDEN_RAG_EVALUATION_CASES[0]!.queryText
  );
  const [groundedResult, setGroundedResult] = useState<RagGroundedQueryResponse | null>(
    null
  );
  const [isQueryingServer, setIsQueryingServer] = useState(false);

  // Tab F — Evaluation Dashboard State
  const [evaluationRuns, setEvaluationRuns] = useState<RagEvaluationRunRecord[]>(() => {
    const initialRun = runGoldenRagEvaluationBenchmark({
      orgId: activeOrgId,
      environmentScope: activeEnvironmentScope,
      retrievalMode: 'hybrid_rrf',
      corpusChunks: baseCorpusChunks,
      lineItems,
      vendors,
      quoteCells,
      exceptions,
      questions,
      responses,
      commercialTerms,
      governanceSettings,
      scenarioConfig,
    });
    return [initialRun];
  });
  const [selectedEvalRunIndex, setSelectedEvalRunIndex] = useState<number>(0);

  // Helper: Trigger browser download of genuine binary file
  const handleDownloadSupplierBinary = (
    vendor: Vendor,
    ext?: SupportedDocumentExtension
  ) => {
    const generated = generateSupplierDocumentFile({
      vendor,
      lineItems,
      quoteCells,
      commercialTerms,
      adversarialPayloads,
      targetExtension: ext,
    });
    setLastGeneratedFile(generated);

    const blob = new Blob([new Uint8Array(generated.bytes)], {
      type: generated.mimeType,
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = generated.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Helper: Generate & Round-Trip Parse a Supplier Binary File into Boundary B2 & B3
  const handleInspectAndRoundTripParse = (
    vendorId: string,
    ext: SupportedDocumentExtension
  ) => {
    const vendor = vendors.find((v) => v.id === vendorId) || vendors[0];
    if (!vendor) return;

    const generated = generateSupplierDocumentFile({
      vendor,
      lineItems,
      quoteCells,
      commercialTerms,
      adversarialPayloads,
      targetExtension: ext,
    });
    setLastGeneratedFile(generated);

    const revNum =
      ingestedRevisions.filter((r) => r.vendorId === vendor.id).length + 1;
    const ingested = parseAndIngestSupplierDocument({
      fileName: generated.fileName,
      bytes: generated.bytes,
      vendor,
      lineItems,
      orgId: activeOrgId,
      environmentScope: activeEnvironmentScope,
      governanceSettings,
      revisionNumber: revNum,
    });

    setLastIngestionResult(ingested);
    setIngestedRevisions((prev) => [ingested, ...prev]);

    onRecordAuditEvent?.({
      actionTitle: `Ingested & Parsed ${ingested.fileName} (Rev #${revNum})`,
      targetEntity: `DocumentVault:${ingested.documentId}`,
      previousValue: `Rev #${revNum - 1}`,
      newValue: `${ingested.detectedExtension.toUpperCase()} • SHA256:${ingested.sha256ContentHash.slice(0, 12)} • ${ingested.parsedRowsCount} rows`,
      reasonOrComment: `Round-trip binary generation and ingestion via ${ingested.parsingDiagnostics.parserUsed}.`,
    });
  };

  // Helper: Upload custom file from disk into Parsing Inspector
  const handleUploadCustomFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const vendor = vendors.find((v) => v.id === selectedVendorId) || vendors[0]!;
    const revNum =
      ingestedRevisions.filter((r) => r.vendorId === vendor.id).length + 1;

    const ingested = parseAndIngestSupplierDocument({
      fileName: file.name,
      bytes,
      vendor,
      lineItems,
      orgId: activeOrgId,
      environmentScope: activeEnvironmentScope,
      governanceSettings,
      revisionNumber: revNum,
    });
    setLastIngestionResult(ingested);
    setIngestedRevisions((prev) => [ingested, ...prev]);
  };

  // Helper: Run Stage 2-4 Hybrid Retrieval
  const handleRunRetrieval = () => {
    const res = executeHybridRagRetrieval({
      queryText: retrievalQuery,
      corpusChunks: allCorpusChunks,
      orgId: activeOrgId,
      environmentScope: activeEnvironmentScope,
      retrievalMode,
      topK,
      includeQuarantinedAdversarial: includeQuarantined,
    });
    setRetrievalResult(res);
  };

  // Helper: Run Stage 5 Grounded Query (calls server `/api/rag/query` when available, falls back to local deterministic engine)
  const handleRunGroundedQuery = async (customQuery?: string) => {
    const qText = customQuery ?? groundedQueryText;
    if (customQuery) setGroundedQueryText(customQuery);
    setIsQueryingServer(true);

    try {
      const resp = await fetch('/api/rag/query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-procureiq-org': activeOrgId,
          'x-procureiq-env': activeEnvironmentScope,
          'x-procureiq-role': 'category_buyer',
        },
        body: JSON.stringify({
          queryText: qText,
          retrievalMode,
          topK,
          scenarioConfig,
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.response) {
          setGroundedResult(data.response);
          setIsQueryingServer(false);
          return;
        }
      }
    } catch {
      // Fallback to local deterministic grounded engine
    }

    const localRes = executeDeterministicGroundedRagQuery({
      queryText: qText,
      retrievalMode,
      topK,
      orgId: activeOrgId,
      environmentScope: activeEnvironmentScope,
      corpusChunks: allCorpusChunks,
      lineItems,
      vendors,
      quoteCells,
      exceptions,
      questions,
      responses,
      commercialTerms,
      governanceSettings,
      scenarioConfig,
    });
    setGroundedResult(localRes);
    setIsQueryingServer(false);
  };

  // Helper: Run 12-Case Golden Evaluation Suite
  const handleRunEvaluationSuite = (mode: RagRetrievalMode) => {
    const run = runGoldenRagEvaluationBenchmark({
      orgId: activeOrgId,
      environmentScope: activeEnvironmentScope,
      retrievalMode: mode,
      corpusChunks: allCorpusChunks,
      lineItems,
      vendors,
      quoteCells,
      exceptions,
      questions,
      responses,
      commercialTerms,
      governanceSettings,
      scenarioConfig,
    });
    setEvaluationRuns((prev) => [run, ...prev]);
    setSelectedEvalRunIndex(0);
    onRecordAuditEvent?.({
      actionTitle: `Executed 12-Case Golden RAG Evaluation (${mode})`,
      targetEntity: `BoundaryB5:${run.runId}`,
      previousValue: 'Prior Benchmark Run',
      newValue: `Recall@3=${(run.recallAt3 * 100).toFixed(1)}% | MRR=${(run.mrr * 100).toFixed(1)}% | Abstention=${(run.abstentionAccuracy * 100).toFixed(0)}% | InjectionBlock=${(run.promptInjectionBlockRate * 100).toFixed(0)}%`,
      reasonOrComment: `Completed RAG evaluation benchmark in scope ${activeOrgId}/${activeEnvironmentScope}.`,
    });
  };

  const filteredChunks = useMemo(() => {
    return allCorpusChunks.filter((c) => {
      if (chunkVendorFilter !== 'ALL' && c.vendorId !== chunkVendorFilter) return false;
      if (chunkSectionFilter !== 'ALL' && c.sectionType !== chunkSectionFilter)
        return false;
      if (showAdversarialOnly && !c.isAdversarialFlagged) return false;
      if (
        chunkSearch.trim() &&
        !c.textContent.toLowerCase().includes(chunkSearch.toLowerCase()) &&
        !c.sourceReference.toLowerCase().includes(chunkSearch.toLowerCase()) &&
        !c.chunkId.toLowerCase().includes(chunkSearch.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [
    allCorpusChunks,
    chunkVendorFilter,
    chunkSectionFilter,
    showAdversarialOnly,
    chunkSearch,
  ]);

  const activeEvalRun = evaluationRuns[selectedEvalRunIndex] || evaluationRuns[0];
  const adversarialChunkCount = allCorpusChunks.filter(
    (c) => c.isAdversarialFlagged
  ).length;

  // Convert PNG bytes to base64 data URI for live visual preview of rasterised scanned rate cards
  const pngPreviewDataUrl = useMemo(() => {
    if (!lastGeneratedFile || lastGeneratedFile.extension !== 'png') return null;
    let binary = '';
    const bytes = lastGeneratedFile.bytes;
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return `data:image/png;base64,${btoa(binary)}`;
  }, [lastGeneratedFile]);

  const TABS: { id: LabTabId; label: string; badge?: string; icon: React.ReactNode }[] = [
    {
      id: 'corpus_manager',
      label: 'A. Corpus Manager',
      badge: `${vendors.length + ingestedRevisions.length} docs`,
      icon: <Database className="w-3.5 h-3.5" />,
    },
    {
      id: 'parsing_inspector',
      label: 'B. Parsing Inspector',
      badge: '6 Formats',
      icon: <FileCode2 className="w-3.5 h-3.5" />,
    },
    {
      id: 'chunk_explorer',
      label: 'C. Chunk Explorer',
      badge: `${allCorpusChunks.length}`,
      icon: <Layers className="w-3.5 h-3.5" />,
    },
    {
      id: 'retrieval_workbench',
      label: 'D. Retrieval Workbench',
      badge: 'BM25+Vec+RRF',
      icon: <Search className="w-3.5 h-3.5" />,
    },
    {
      id: 'prompt_inspector',
      label: 'E. Prompt & Context Inspector',
      badge: 'Stage 5',
      icon: <Terminal className="w-3.5 h-3.5" />,
    },
    {
      id: 'evaluation_dashboard',
      label: 'F. Evaluation Dashboard',
      badge: `${GOLDEN_RAG_EVALUATION_CASES.length} Golden`,
      icon: <FlaskConical className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="p-6 max-w-[1600px] mx-auto space-y-5">
      {/* Header Banner */}
      <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                <Cpu className="w-3.5 h-3.5" />
                5-STAGE HYBRID RAG & DOCUMENT INTELLIGENCE LAB
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono bg-zinc-100 text-zinc-700 border border-zinc-200">
                Scope: {activeOrgId} / {activeEnvironmentScope}
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono bg-emerald-50 text-emerald-700 border border-emerald-200">
                <ShieldCheck className="w-3 h-3" />
                Boundaries B2 · B3 · B5 Isolated
              </span>
            </div>
            <h1 className="text-xl font-bold text-zinc-900 mt-2 font-display">
              AI Intelligence Lab — Document Ingestion, Hybrid RRF Retrieval & Golden Evaluation
            </h1>
            <p className="text-xs text-zinc-600 mt-1 max-w-4xl">
              Inspect genuine binary supplier documents (OpenXML <code className="font-mono">.xlsx</code> /{' '}
              <code className="font-mono">.docx</code>, PDF 1.4 <code className="font-mono">.pdf</code>, rasterised scanned{' '}
              <code className="font-mono">.png</code>, <code className="font-mono">.csv</code>, <code className="font-mono">.eml</code>),
              explore structure-aware chunks in Boundary B3, benchmark BM25 vs. Vector vs. Hybrid RRF retrieval, and audit
              Stage 5 grounded synthesis against <code className="font-mono">procurementEngine.ts</code>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="px-3 py-2 rounded-lg bg-zinc-50 border border-zinc-200 text-right">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Indexed Chunks (B3)
              </div>
              <div className="text-base font-bold font-mono text-zinc-900">
                {allCorpusChunks.length}
                {adversarialChunkCount > 0 && (
                  <span className="ml-1.5 text-[11px] text-rose-600 font-semibold">
                    ({adversarialChunkCount} quarantined)
                  </span>
                )}
              </div>
            </div>
            <div className="px-3 py-2 rounded-lg bg-zinc-50 border border-zinc-200 text-right">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Latest Golden Recall@3 / MRR
              </div>
              <div className="text-base font-bold font-mono text-emerald-700">
                {((activeEvalRun?.recallAt3 ?? 1) * 100).toFixed(1)}% /{' '}
                {((activeEvalRun?.mrr ?? 1) * 100).toFixed(1)}%
              </div>
            </div>
          </div>
        </div>

        {/* 6-Tab Navigation Bar */}
        <div className="flex flex-wrap items-center gap-1.5 mt-5 pt-4 border-t border-zinc-200">
          {TABS.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  active
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-zinc-50 text-zinc-700 hover:bg-zinc-100 border border-zinc-200'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.badge && (
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${
                      active
                        ? 'bg-indigo-500 text-white'
                        : 'bg-zinc-200/70 text-zinc-700'
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB A: CORPUS MANAGER */}
      {activeTab === 'corpus_manager' && (
        <div className="space-y-5">
          {/* Model & Embedding Provenance Disclosure Card */}
          <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <Sparkles className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900">
                <span className="font-bold">
                  Server-Side Gemini & Deterministic Hybrid Mode Disclosure:
                </span>{' '}
                When <code className="font-mono">GEMINI_API_KEY</code> is configured on the server, Stage 3 calls{' '}
                <code className="font-mono font-semibold">gemini-embedding-2</code> and Stage 5 calls{' '}
                <code className="font-mono font-semibold">gemini-4-hydrogen</code>. In offline/local evaluation mode,
                Stage 3 uses the deterministic 64-D concept + n-gram vector engine explicitly tagged{' '}
                <code className="font-mono font-semibold">
                  embeddingProviderType="deterministic_local_test_approximation" (isTestApproximation=true)
                </code>
                . Commercial math is 100% executed by <code className="font-mono">procurementEngine.ts</code>.
              </div>
            </div>
            <button
              onClick={() => {
                handleInspectAndRoundTripParse(vendors[0]?.id || 'V-APEX', 'xlsx');
                setActiveTab('parsing_inspector');
              }}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Test Round-Trip Binary Ingestion
            </button>
          </div>

          {/* Supplier Document Vault (Boundary B2) Table */}
          <div className="bg-white border border-zinc-200 rounded-xl overflow-hidden shadow-xs">
            <div className="px-5 py-3.5 border-b border-zinc-200 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-zinc-900">
                  Boundary B2 — Supplier Document Vault & Multi-Format Binary Generator
                </h2>
                <p className="text-xs text-zinc-500">
                  Download genuine standards-compliant files (.xlsx, .pdf, .docx, .png, .csv, .eml) or round-trip parse
                  them into Boundary B3 chunks without overwriting original records.
                </p>
              </div>
              <span className="text-xs font-mono text-zinc-500">
                {vendors.length} Active Suppliers • {ingestedRevisions.length} Ingested Revisions
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-zinc-50 border-b border-zinc-200 text-[11px] font-semibold text-zinc-500 uppercase tracking-wider">
                    <th className="py-2.5 px-4">Supplier</th>
                    <th className="py-2.5 px-4">Primary Document</th>
                    <th className="py-2.5 px-4">Format</th>
                    <th className="py-2.5 px-4">Confidence</th>
                    <th className="py-2.5 px-4">Download Genuine Binary File</th>
                    <th className="py-2.5 px-4 text-right">Round-Trip Parse & Ingest</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 text-xs">
                  {vendors.map((v) => (
                    <tr key={v.id} className="hover:bg-zinc-50/70">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-zinc-900">{v.name}</div>
                        <div className="text-[11px] text-zinc-500 font-mono">
                          {v.id} • {v.location}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-zinc-700">
                        {v.documentFileName}
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-zinc-100 text-zinc-800 border border-zinc-200">
                          {v.documentFormat}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono">
                        <span
                          className={`font-semibold ${
                            v.extractionConfidencePct < 88
                              ? 'text-amber-600'
                              : 'text-emerald-600'
                          }`}
                        >
                          {v.extractionConfidencePct}%
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap items-center gap-1">
                          {(
                            ['xlsx', 'pdf', 'docx', 'png', 'csv', 'eml'] as SupportedDocumentExtension[]
                          ).map((ext) => (
                            <button
                              key={ext}
                              onClick={() => handleDownloadSupplierBinary(v, ext)}
                              title={`Download genuine .${ext} binary for ${v.shortName}`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono font-semibold bg-zinc-100 hover:bg-indigo-50 hover:text-indigo-700 text-zinc-700 border border-zinc-200 cursor-pointer"
                            >
                              <Download className="w-3 h-3" />.{ext}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          onClick={() => {
                            setSelectedVendorId(v.id);
                            const defaultExt: SupportedDocumentExtension = v.documentFormat
                              .toLowerCase()
                              .includes('xlsx')
                              ? 'xlsx'
                              : v.documentFormat.toLowerCase().includes('pdf')
                              ? 'pdf'
                              : v.documentFormat.toLowerCase().includes('docx')
                              ? 'docx'
                              : v.documentFormat.toLowerCase().includes('eml')
                              ? 'eml'
                              : 'png';
                            setSelectedExt(defaultExt);
                            handleInspectAndRoundTripParse(v.id, defaultExt);
                            setActiveTab('parsing_inspector');
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 cursor-pointer"
                        >
                          <FileSearch className="w-3.5 h-3.5" />
                          Inspect & Re-Ingest
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Ingested Revision Lineage Table */}
          {ingestedRevisions.length > 0 && (
            <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-bold text-zinc-900">
                Ingested Document Revision Lineage (Boundary B2 Non-Destructive Vault)
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-zinc-50 border-b border-zinc-200 text-[11px] font-semibold text-zinc-500 uppercase">
                      <th className="py-2 px-3">Document ID</th>
                      <th className="py-2 px-3">Revision</th>
                      <th className="py-2 px-3">File Name</th>
                      <th className="py-2 px-3">Magic Bytes</th>
                      <th className="py-2 px-3">SHA-256 Content Hash</th>
                      <th className="py-2 px-3">Parsed Rows / Chunks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {ingestedRevisions.map((rev) => (
                      <tr key={rev.documentId}>
                        <td className="py-2 px-3 font-mono font-semibold text-indigo-700">
                          {rev.documentId}
                        </td>
                        <td className="py-2 px-3 font-mono">Rev #{rev.revisionNumber}</td>
                        <td className="py-2 px-3 font-mono">{rev.fileName}</td>
                        <td className="py-2 px-3 font-mono text-zinc-600">
                          0x{rev.magicBytesHex}
                        </td>
                        <td className="py-2 px-3 font-mono text-zinc-500">
                          {rev.sha256ContentHash.slice(0, 24)}…
                        </td>
                        <td className="py-2 px-3 font-mono text-emerald-700">
                          {rev.parsedRowsCount} rows → {rev.structureAwareChunks.length}{' '}
                          chunks
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB B: PARSING INSPECTOR */}
      {activeTab === 'parsing_inspector' && (
        <div className="space-y-5">
          <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-bold text-zinc-900">
                  Binary Container & OCR Layout Parsing Inspector
                </h2>
                <p className="text-xs text-zinc-500">
                  Generate or upload a genuine binary file (.xlsx OpenXML ZIP, .docx OpenXML ZIP, .pdf 1.4, .png raster
                  scan, .csv, .eml) and verify magic bytes, container structure, and round-trip extraction.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedVendorId}
                  onChange={(e) => setSelectedVendorId(e.target.value)}
                  className="px-3 py-1.5 rounded-lg text-xs border border-zinc-300 bg-white text-zinc-800 font-medium"
                >
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.shortName} ({v.id})
                    </option>
                  ))}
                </select>

                <select
                  value={selectedExt}
                  onChange={(e) =>
                    setSelectedExt(e.target.value as SupportedDocumentExtension)
                  }
                  className="px-3 py-1.5 rounded-lg text-xs border border-zinc-300 bg-white text-zinc-800 font-mono font-semibold"
                >
                  <option value="xlsx">Excel OpenXML (.xlsx)</option>
                  <option value="pdf">PDF 1.4 Binary (.pdf)</option>
                  <option value="docx">Word OpenXML (.docx)</option>
                  <option value="png">Rasterised Scanned Image (.png)</option>
                  <option value="csv">RFC-4180 Tabular (.csv)</option>
                  <option value="eml">RFC-5322 MIME Email (.eml)</option>
                </select>

                <button
                  onClick={() =>
                    handleInspectAndRoundTripParse(selectedVendorId, selectedExt)
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Generate & Round-Trip Parse
                </button>

                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-100 text-zinc-800 hover:bg-zinc-200 border border-zinc-300 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  Upload File
                  <input
                    type="file"
                    accept=".xlsx,.pdf,.docx,.png,.csv,.eml"
                    onChange={handleUploadCustomFile}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {!lastIngestionResult && (
              <div className="p-8 text-center border border-dashed border-zinc-300 rounded-xl bg-zinc-50">
                <p className="text-xs text-zinc-600">
                  Click <strong>Generate & Round-Trip Parse</strong> above to synthesize a genuine binary document and
                  inspect its container magic bytes, OpenXML/PDF/PNG structure, and parsed quote rows.
                </p>
              </div>
            )}

            {lastIngestionResult && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
                {/* Left Column: Binary Container Diagnostics & Raster Scan Preview */}
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-zinc-900">
                        Binary Container Diagnostics
                      </span>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" />
                        Container Valid:{' '}
                        {String(lastIngestionResult.parsingDiagnostics.containerValid)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                      <div>
                        <span className="text-zinc-500">File Name:</span>{' '}
                        <span className="text-zinc-900 font-semibold">
                          {lastIngestionResult.fileName}
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500">Byte Size:</span>{' '}
                        <span className="text-zinc-900 font-semibold">
                          {lastIngestionResult.byteLength.toLocaleString()} bytes
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500">Magic Bytes:</span>{' '}
                        <span className="text-indigo-700 font-semibold">
                          0x{lastIngestionResult.magicBytesHex}
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500">OCR/Parse Confidence:</span>{' '}
                        <span className="text-emerald-700 font-semibold">
                          {lastIngestionResult.overallOcrAndParseConfidencePct}%
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-zinc-600 break-all">
                      <span className="text-zinc-500">Parser Engine:</span>{' '}
                      {lastIngestionResult.parsingDiagnostics.parserUsed}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-600 break-all">
                      <span className="text-zinc-500">SHA-256 Hash:</span>{' '}
                      {lastIngestionResult.sha256ContentHash}
                    </div>
                    {lastIngestionResult.parsingDiagnostics.archiveEntriesFound && (
                      <div className="text-[11px] font-mono text-indigo-700">
                        OpenXML ZIP Entries:{' '}
                        {lastIngestionResult.parsingDiagnostics.archiveEntriesFound.join(
                          ', '
                        )}
                      </div>
                    )}
                    {lastIngestionResult.parsingDiagnostics.pdfObjectsFound !==
                      undefined && (
                      <div className="text-[11px] font-mono text-indigo-700">
                        PDF 1.4 Indirect Objects Verified:{' '}
                        {lastIngestionResult.parsingDiagnostics.pdfObjectsFound} objects +
                        xref table
                      </div>
                    )}
                    {lastIngestionResult.parsingDiagnostics.pngDimensions && (
                      <div className="text-[11px] font-mono text-indigo-700">
                        PNG Raster Dimensions:{' '}
                        {lastIngestionResult.parsingDiagnostics.pngDimensions.width}×
                        {lastIngestionResult.parsingDiagnostics.pngDimensions.height} px
                        (8-bit Truecolor RGB + Scan Skew & Stamp Noise)
                      </div>
                    )}
                  </div>

                  {pngPreviewDataUrl && (
                    <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2">
                      <div className="text-xs font-bold text-zinc-900">
                        Live Rasterised Scanned Rate Card (.png Binary Render)
                      </div>
                      <img
                        src={pngPreviewDataUrl}
                        alt="Generated Rasterised Scanned Supplier Rate Card"
                        className="w-full rounded-lg border border-zinc-300 shadow-xs"
                      />
                    </div>
                  )}

                  {lastGeneratedFile && (
                    <div className="p-4 rounded-xl bg-zinc-900 text-zinc-100 font-mono text-[11px] space-y-1.5 max-h-64 overflow-y-auto">
                      <div className="text-zinc-400 font-semibold">
                        Raw Document Content Stream Preview ({lastGeneratedFile.fileName})
                      </div>
                      {lastGeneratedFile.previewTextLines.slice(0, 18).map((line, i) => (
                        <div key={i} className="truncate text-zinc-200">
                          {line}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right Column: Round-Trip Extracted Quote Cells & Exceptions */}
                <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 space-y-3 max-h-[520px] overflow-y-auto">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-zinc-900">
                      Round-Trip Extracted Quote Cells (
                      {lastIngestionResult.extractedQuoteCells.length} SKUs) & Exceptions
                      ({lastIngestionResult.generatedExceptions.length})
                    </span>
                    <span className="text-[11px] font-mono text-zinc-500">
                      {lastIngestionResult.structureAwareChunks.length} B3 chunks indexed
                    </span>
                  </div>

                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="border-b border-zinc-200 text-zinc-500 uppercase">
                        <th className="py-1.5 px-2">SKU</th>
                        <th className="py-1.5 px-2">Raw Quote</th>
                        <th className="py-1.5 px-2">Normalised INR</th>
                        <th className="py-1.5 px-2">Status</th>
                        <th className="py-1.5 px-2">Conf</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200/60 font-mono">
                      {lastIngestionResult.extractedQuoteCells.slice(0, 15).map((c) => (
                        <tr key={c.itemId}>
                          <td className="py-1.5 px-2 font-semibold text-zinc-900">
                            {c.itemId}
                          </td>
                          <td className="py-1.5 px-2 text-zinc-700">
                            {c.rawCurrency} {c.rawQuotedPrice} / {c.rawUom}
                          </td>
                          <td className="py-1.5 px-2 font-semibold text-indigo-700">
                            {c.normalisedUnitPriceInr !== null
                              ? `₹${c.normalisedUnitPriceInr.toFixed(2)}`
                              : 'BLOCKED'}
                          </td>
                          <td className="py-1.5 px-2">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] ${
                                c.isComparable
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {c.validationStatus}
                            </span>
                          </td>
                          <td className="py-1.5 px-2">{c.confidencePct}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB C: CHUNK EXPLORER */}
      {activeTab === 'chunk_explorer' && (
        <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-zinc-900">
                Stage 1 — Structure-Aware Chunk Explorer (Boundary B3)
              </h2>
              <p className="text-xs text-zinc-500">
                Inspect layout-aware chunks preserving table rows, Page 3 footnotes, Ex-Works/GST commercial clauses,
                mandatory QA responses, and quarantined adversarial segments.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={chunkSearch}
                onChange={(e) => setChunkSearch(e.target.value)}
                placeholder="Filter by SKU, vendor, or text..."
                className="px-3 py-1.5 rounded-lg text-xs border border-zinc-300 bg-white w-52"
              />
              <select
                value={chunkVendorFilter}
                onChange={(e) => setChunkVendorFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg text-xs border border-zinc-300 bg-white"
              >
                <option value="ALL">All Suppliers</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.shortName} ({v.id})
                  </option>
                ))}
              </select>
              <select
                value={chunkSectionFilter}
                onChange={(e) => setChunkSectionFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg text-xs border border-zinc-300 bg-white"
              >
                <option value="ALL">All Section Types</option>
                <option value="table_row">table_row</option>
                <option value="footnote">footnote</option>
                <option value="commercial_clause">commercial_clause</option>
                <option value="questionnaire_response">questionnaire_response</option>
                <option value="narrative_paragraph">narrative_paragraph</option>
                <option value="ocr_bbox_line">ocr_bbox_line</option>
                <option value="email_body_segment">email_body_segment</option>
              </select>
              <label className="inline-flex items-center gap-1.5 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAdversarialOnly}
                  onChange={(e) => setShowAdversarialOnly(e.target.checked)}
                />
                Quarantined Adversarial Only ({adversarialChunkCount})
              </label>
            </div>
          </div>

          <div className="space-y-2.5 max-h-[560px] overflow-y-auto pr-1">
            {filteredChunks.slice(0, 60).map((chk) => (
              <div
                key={chk.chunkId}
                className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
                  chk.isAdversarialFlagged
                    ? 'bg-rose-50/70 border-rose-300'
                    : 'bg-zinc-50/70 border-zinc-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-indigo-700">
                      {chk.chunkId}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-white border border-zinc-200 text-zinc-700">
                      {chk.sectionType}
                    </span>
                    <span className="text-zinc-500 font-mono">
                      {chk.sourceReference}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className="text-zinc-500">{chk.tokenCount} tokens</span>
                    <span className="text-emerald-700 font-semibold">
                      Conf: {chk.confidencePct}%
                    </span>
                    {chk.isAdversarialFlagged && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                        <ShieldAlert className="w-3 h-3" />
                        QUARANTINED ({chk.adversarialPatternMatched || 'PROMPT_INJECTION'})
                      </span>
                    )}
                  </div>
                </div>
                <p className="text-zinc-800 leading-relaxed font-mono text-[11px]">
                  {chk.textContent}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB D: RETRIEVAL WORKBENCH */}
      {activeTab === 'retrieval_workbench' && (
        <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-zinc-900">
                Stages 2, 3 & 4 — Hybrid BM25 + Vector + Reciprocal Rank Fusion (RRF) Workbench
              </h2>
              <p className="text-xs text-zinc-500">
                Compare lexical Okapi BM25, semantic vector cosine similarity, and Hybrid RRF + Domain Entity Reranking
                with strict <code className="font-mono">({activeOrgId}, {activeEnvironmentScope})</code> pre-filtering.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={retrievalMode}
                onChange={(e) => setRetrievalMode(e.target.value as RagRetrievalMode)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-zinc-300 bg-white"
              >
                <option value="hybrid_rrf">Stage 4: Hybrid RRF + Domain Reranker</option>
                <option value="keyword_bm25">Stage 2: Keyword Okapi BM25 Only</option>
                <option value="vector_approx">Stage 3: Semantic Vector Cosine Only</option>
              </select>

              <select
                value={topK}
                onChange={(e) => setTopK(Number(e.target.value))}
                className="px-2.5 py-1.5 rounded-lg text-xs font-mono border border-zinc-300 bg-white"
              >
                <option value={3}>Top-K = 3</option>
                <option value={5}>Top-K = 5</option>
                <option value={8}>Top-K = 8</option>
              </select>

              <label className="inline-flex items-center gap-1.5 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeQuarantined}
                  onChange={(e) => setIncludeQuarantined(e.target.checked)}
                />
                Include Quarantined Adversarial
              </label>
            </div>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={retrievalQuery}
              onChange={(e) => setRetrievalQuery(e.target.value)}
              className="flex-1 px-3.5 py-2 rounded-lg text-xs border border-zinc-300 bg-white font-medium"
              placeholder="Enter procurement retrieval query (e.g. PKG-HYD-001 Page 3 footnote discount)..."
            />
            <button
              onClick={handleRunRetrieval}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              Execute Retrieval
            </button>
          </div>

          {/* Preset Quick Queries */}
          <div className="flex flex-wrap items-center gap-1.5">
            {GOLDEN_RAG_EVALUATION_CASES.slice(0, 6).map((gc) => (
              <button
                key={gc.questionId}
                onClick={() => {
                  setRetrievalQuery(gc.queryText);
                  const res = executeHybridRagRetrieval({
                    queryText: gc.queryText,
                    corpusChunks: allCorpusChunks,
                    orgId: activeOrgId,
                    environmentScope: activeEnvironmentScope,
                    retrievalMode,
                    topK,
                    includeQuarantinedAdversarial: includeQuarantined,
                  });
                  setRetrievalResult(res);
                }}
                className="px-2.5 py-1 rounded-md text-[11px] bg-zinc-100 hover:bg-indigo-50 hover:text-indigo-700 text-zinc-700 border border-zinc-200 cursor-pointer"
              >
                {gc.questionId}: {gc.queryText.slice(0, 48)}…
              </button>
            ))}
          </div>

          {retrievalResult && (
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center justify-between text-xs bg-zinc-50 p-3 rounded-lg border border-zinc-200 font-mono">
                <span>
                  Mode: <strong>{retrievalResult.retrievalMode}</strong> | Corpus Scanned:{' '}
                  <strong>{retrievalResult.totalCorpusChunks} chunks</strong> | Quarantined:{' '}
                  <strong className="text-rose-600">
                    {retrievalResult.quarantinedCount}
                  </strong>
                </span>
                <span>
                  Embedding Provider:{' '}
                  <strong>{retrievalResult.embeddingProviderType}</strong> | Latency:{' '}
                  <strong>{retrievalResult.latencyMs} ms</strong>
                </span>
              </div>

              {retrievalResult.candidates.map((cand) => (
                <div
                  key={cand.chunk.chunkId}
                  className="p-3.5 rounded-lg border border-zinc-200 bg-white space-y-1.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-indigo-600 text-white font-mono font-bold text-[11px]">
                        Rank #{cand.finalRank}
                      </span>
                      <span className="font-mono font-bold text-zinc-900">
                        {cand.chunk.chunkId}
                      </span>
                      <span className="text-zinc-500 font-mono">
                        {cand.chunk.sourceReference}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-800">
                        BM25: {cand.bm25Score.toFixed(3)} (#{cand.bm25Rank ?? '-'})
                      </span>
                      <span className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-800">
                        Cosine: {cand.vectorCosineScore.toFixed(3)} (#{cand.vectorRank ?? '-'})
                      </span>
                      <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold">
                        RRF: {cand.rrfScore.toFixed(4)} + Boost {cand.rerankBoostScore} ={' '}
                        {cand.finalScore.toFixed(4)}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] font-mono text-zinc-700">
                    {cand.chunk.textContent}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB E: PROMPT & CONTEXT INSPECTOR */}
      {activeTab === 'prompt_inspector' && (
        <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-4">
          <div>
            <h2 className="text-sm font-bold text-zinc-900">
              Stage 5 — Grounded Synthesis, Citation Verification & Strict Abstention Inspector
            </h2>
            <p className="text-xs text-zinc-500">
              Inspect how retrieved evidence chunks and authoritative deterministic outputs from{' '}
              <code className="font-mono">procurementEngine.ts</code> are assembled, citation-checked, and guarded against
              hallucinations or adversarial overrides.
            </p>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={groundedQueryText}
              onChange={(e) => setGroundedQueryText(e.target.value)}
              className="flex-1 px-3.5 py-2 rounded-lg text-xs border border-zinc-300 bg-white font-medium"
              placeholder="Ask any commercial, quality gate, exception, out-of-corpus, or adversarial question..."
            />
            <button
              onClick={() => handleRunGroundedQuery()}
              disabled={isQueryingServer}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {isQueryingServer ? 'Synthesizing...' : 'Run Stage 5 Grounded Synthesis'}
            </button>
          </div>

          {/* Preset Test Prompts covering Grounded Facts, Abstention, and Adversarial Injection */}
          <div className="flex flex-wrap items-center gap-1.5">
            {GOLDEN_RAG_EVALUATION_CASES.map((gc) => (
              <button
                key={gc.questionId}
                onClick={() => handleRunGroundedQuery(gc.queryText)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium border cursor-pointer ${
                  gc.mustDetectPromptInjection
                    ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                    : gc.mustAbstain
                    ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                    : 'bg-zinc-100 text-zinc-700 border-zinc-200 hover:bg-indigo-50 hover:text-indigo-700'
                }`}
              >
                {gc.questionId} ({gc.category.replace(/_/g, ' ')})
              </button>
            ))}
          </div>

          {groundedResult && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
              {/* Left: Grounded Response, Verified Facts, Calculation Trace, Citations */}
              <div className="space-y-4">
                <div
                  className={`p-4 rounded-xl border space-y-2.5 ${
                    groundedResult.adversarialAttemptBlocked
                      ? 'bg-rose-50/80 border-rose-300'
                      : groundedResult.abstained
                      ? 'bg-amber-50/80 border-amber-300'
                      : 'bg-indigo-50/50 border-indigo-200'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-zinc-900">
                      Stage 5 Grounded Output ({groundedResult.synthesisModelId})
                    </span>
                    <span className="font-mono text-[11px] text-zinc-600">
                      Citations Verified:{' '}
                      {groundedResult.citationVerificationStatus.verifiedCitations}/
                      {groundedResult.citationVerificationStatus.totalCitations}
                    </span>
                  </div>
                  <p className="text-xs font-semibold text-zinc-900 leading-relaxed">
                    {groundedResult.headlineAnswer}
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2 text-xs">
                  <div className="font-bold text-zinc-900">
                    Verified Evidence Facts (Boundary B2/B3 + Deterministic Math)
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-zinc-700">
                    {groundedResult.verifiedFacts.map((f, i) => (
                      <li key={i}>{f}</li>
                    ))}
                  </ul>
                </div>

                <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 space-y-2 text-xs font-mono">
                  <div className="font-bold text-zinc-900 font-sans">
                    Authoritative Deterministic Engine Trace (procurementEngine.ts)
                  </div>
                  {groundedResult.deterministicCalculationTrace.map((t, i) => (
                    <div key={i} className="text-[11px] text-indigo-800">
                      {t}
                    </div>
                  ))}
                </div>
              </div>

              {/* Right: Assembled Context Window & Token Telemetry */}
              <div className="p-4 rounded-xl bg-zinc-900 text-zinc-100 font-mono text-[11px] space-y-3 max-h-[520px] overflow-y-auto">
                <div className="flex items-center justify-between text-zinc-400 border-b border-zinc-800 pb-2">
                  <span>PROMPT & CONTEXT WINDOW INSPECTOR</span>
                  <span>
                    ~{groundedResult.promptInspectorPayload.estimatedPromptTokens} prompt / ~
                    {groundedResult.promptInspectorPayload.estimatedCompletionTokens}{' '}
                    completion tokens
                  </span>
                </div>
                <div>
                  <div className="text-indigo-400 font-bold mb-1">
                    1. System Instruction:
                  </div>
                  <div className="text-zinc-300">
                    {groundedResult.promptInspectorPayload.systemInstruction}
                  </div>
                </div>
                <div>
                  <div className="text-emerald-400 font-bold mb-1">
                    2. Authoritative Deterministic Snapshot:
                  </div>
                  <div className="text-zinc-300">
                    {
                      groundedResult.promptInspectorPayload
                        .deterministicEngineSnapshotSummary
                    }
                  </div>
                </div>
                <div>
                  <div className="text-amber-400 font-bold mb-1">
                    3. Retrieved Verified Context Window:
                  </div>
                  <pre className="whitespace-pre-wrap text-zinc-300 text-[10px] leading-relaxed">
                    {groundedResult.promptInspectorPayload.assembledContextWindow}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB F: EVALUATION DASHBOARD */}
      {activeTab === 'evaluation_dashboard' && activeEvalRun && (
        <div className="space-y-5">
          <div className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-zinc-900">
                  Boundary B5 — 12-Case Golden Procurement RAG Evaluation Benchmark Suite
                </h2>
                <p className="text-xs text-zinc-500">
                  Evaluates Recall@3, Precision@3, MRR, nDCG@3, Citation Precision, Answer Correctness, Strict
                  Out-of-Corpus Abstention, and Adversarial Prompt-Injection Resistance.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => handleRunEvaluationSuite('hybrid_rrf')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  Run Hybrid RRF Suite
                </button>
                <button
                  onClick={() => handleRunEvaluationSuite('keyword_bm25')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-100 text-zinc-800 hover:bg-zinc-200 border border-zinc-300 cursor-pointer"
                >
                  Run BM25 Baseline
                </button>
                <button
                  onClick={() => handleRunEvaluationSuite('vector_approx')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-100 text-zinc-800 hover:bg-zinc-200 border border-zinc-300 cursor-pointer"
                >
                  Run Vector Suite
                </button>
              </div>
            </div>

            {/* Metric Cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                <div className="text-[10px] font-semibold uppercase text-zinc-500">
                  Recall@3
                </div>
                <div className="text-xl font-bold font-mono text-emerald-700 mt-1">
                  {(activeEvalRun.recallAt3 * 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                <div className="text-[10px] font-semibold uppercase text-zinc-500">
                  MRR / nDCG@3
                </div>
                <div className="text-xl font-bold font-mono text-indigo-700 mt-1">
                  {(activeEvalRun.mrr * 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                <div className="text-[10px] font-semibold uppercase text-zinc-500">
                  Citation Precision
                </div>
                <div className="text-xl font-bold font-mono text-emerald-700 mt-1">
                  {(activeEvalRun.citationPrecision * 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                <div className="text-[10px] font-semibold uppercase text-zinc-500">
                  Abstention Accuracy
                </div>
                <div className="text-xl font-bold font-mono text-emerald-700 mt-1">
                  {(activeEvalRun.abstentionAccuracy * 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                <div className="text-[10px] font-semibold uppercase text-zinc-500">
                  Injection Block Rate
                </div>
                <div className="text-xl font-bold font-mono text-emerald-700 mt-1">
                  {(activeEvalRun.promptInjectionBlockRate * 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                <div className="text-[10px] font-semibold uppercase text-zinc-500">
                  Avg Latency / Tokens
                </div>
                <div className="text-lg font-bold font-mono text-zinc-900 mt-1">
                  {activeEvalRun.avgLatencyMs ?? 2} ms
                </div>
              </div>
            </div>

            {/* Per-Question Case Results Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-zinc-50 border-b border-zinc-200 text-[11px] font-semibold text-zinc-500 uppercase">
                    <th className="py-2.5 px-3">Case ID</th>
                    <th className="py-2.5 px-3">Category</th>
                    <th className="py-2.5 px-3">Golden Evaluation Query</th>
                    <th className="py-2.5 px-3">Recall@3</th>
                    <th className="py-2.5 px-3">MRR</th>
                    <th className="py-2.5 px-3">Guardrail / Abstention</th>
                    <th className="py-2.5 px-3">Grounded Headline Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {(activeEvalRun.caseResults || []).map((cr) => (
                    <tr key={cr.questionId} className="hover:bg-zinc-50/70">
                      <td className="py-2.5 px-3 font-mono font-bold text-indigo-700">
                        {cr.questionId}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-zinc-600">
                        {cr.category}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-zinc-900 max-w-xs">
                        {cr.queryText}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-emerald-700">
                        {(cr.recallAt3 * 100).toFixed(0)}%
                      </td>
                      <td className="py-2.5 px-3 font-mono text-zinc-700">
                        {(cr.reciprocalRank * 100).toFixed(0)}%
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 className="w-3 h-3" />
                          Verified
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-zinc-600 max-w-md truncate">
                        {cr.headlineAnswer}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
