import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { loadAndValidateEnv } from '../config/env.ts';
import { SupabasePostgresAdapter } from '../database/supabaseAdapter.ts';
import { createApiApp } from '../app.ts';
import { SafeHealthResponse } from '../services/healthService.ts';
import {
  INITIAL_LINE_ITEMS,
  INITIAL_VENDORS,
  INITIAL_QUOTE_CELLS,
  INITIAL_CONVERSION_RULES,
  QUESTIONNAIRE_QUESTIONS,
  INITIAL_QUESTIONNAIRE_RESPONSES,
} from '../../data/seedData.ts';
import {
  calculateVendorQualification,
  getEffectiveCellPriceInr,
  evaluateScenario,
} from '../../services/procurementEngine.ts';

describe('Phase F.1 — Environment Configuration & Validation', () => {
  it('treats placeholder or empty values as unconfigured and emits clear warnings', () => {
    const config = loadAndValidateEnv({
      NODE_ENV: 'test',
      PORT: '3000',
      GEMINI_API_KEY: 'MY_GEMINI_API_KEY',
      SUPABASE_URL: 'YOUR_SUPABASE_URL',
      SUPABASE_ANON_KEY: 'YOUR_SUPABASE_ANON_KEY',
    });

    assert.equal(config.nodeEnv, 'test');
    assert.equal(config.port, 3000);
    assert.equal(config.gemini.configured, false);
    assert.equal(config.gemini.apiKey, null);
    assert.equal(config.supabase.configured, false);
    assert.equal(config.supabase.url, null);
    assert.ok(
      config.validationIssues.some(
        (i) => i.variable.includes('SUPABASE_URL') && i.severity === 'warning'
      )
    );
  });

  it('flags VITE_ prefixed server secrets as validation errors', () => {
    const config = loadAndValidateEnv({
      NODE_ENV: 'test',
      VITE_GEMINI_API_KEY: 'leaked-secret',
    });

    assert.ok(
      config.validationIssues.some(
        (i) => i.variable === 'VITE_*' && i.severity === 'error'
      )
    );
  });

  it('flags invalid SUPABASE_URL or PORT values as validation errors', () => {
    const config = loadAndValidateEnv({
      NODE_ENV: 'test',
      PORT: '99999',
      SUPABASE_URL: 'not-a-valid-url',
    });

    assert.equal(config.port, 3000);
    assert.ok(config.validationIssues.some((i) => i.variable === 'PORT' && i.severity === 'error'));
    assert.ok(
      config.validationIssues.some((i) => i.variable === 'SUPABASE_URL' && i.severity === 'error')
    );
  });
});

describe('Phase F.1 — Supabase Database Adapter Abstraction', () => {
  it('explicitly reports NOT_CONFIGURED when Supabase credentials are absent', async () => {
    const env = loadAndValidateEnv({
      NODE_ENV: 'test',
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: '',
    });
    const adapter = new SupabasePostgresAdapter(env);

    assert.equal(adapter.isConfigured(), false);
    assert.equal(adapter.getConnectionMode(), 'unconfigured');

    const health = await adapter.checkHealth();
    assert.equal(health.configured, false);
    assert.equal(health.persistentStorageActive, false);
    assert.equal(health.status, 'NOT_CONFIGURED');
    assert.ok(health.message.includes('Persistent storage is not configured'));
  });
});

describe('Phase F.1 — Express API Endpoints, Validation & Error Handling', () => {
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    const env = loadAndValidateEnv({
      NODE_ENV: 'test',
      GEMINI_API_KEY: 'test-server-only-gemini-key-DO-NOT-LEAK',
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: '',
    });
    const { app } = createApiApp({ env });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('GET /api/health returns 200 with safe health telemetry and never leaks API keys', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);

    const rawText = await response.text();
    assert.equal(
      rawText.includes('test-server-only-gemini-key-DO-NOT-LEAK'),
      false,
      'Health response must never expose secret API keys'
    );

    const body = JSON.parse(rawText) as SafeHealthResponse;
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'procureiq-api');
    assert.equal(body.persistence.configured, false);
    assert.equal(body.persistence.persistentStorageActive, false);
    assert.equal(body.persistence.status, 'NOT_CONFIGURED');
    assert.equal(body.integrations.geminiApiConfigured, true);
  });

  it('GET /api/health rejects unsupported query parameters with 400 BAD_REQUEST', async () => {
    const response = await fetch(`${baseUrl}/api/health?unexpectedParam=1`);
    assert.equal(response.status, 400);

    const body = (await response.json()) as {
      error: { code: string; details: Array<{ field: string }> };
    };
    assert.equal(body.error.code, 'BAD_REQUEST');
    assert.equal(body.error.details[0]?.field, 'query.unexpectedParam');
  });

  it('Unknown /api/* endpoint returns structured 404 NOT_FOUND response', async () => {
    const response = await fetch(`${baseUrl}/api/non-existent-route`);
    assert.equal(response.status, 404);

    const body = (await response.json()) as { error: { code: string; path: string } };
    assert.equal(body.error.code, 'NOT_FOUND');
    assert.equal(body.error.path, '/api/non-existent-route');
  });
});

describe('Phase F.1 — Existing Deterministic Procurement Calculation Engine Preservation', () => {
  it('preserves 30 line items, 5 vendors, and deterministic qualification & scenario evaluation', () => {
    assert.equal(INITIAL_LINE_ITEMS.length, 30);
    assert.equal(INITIAL_VENDORS.length, 5);
    assert.equal(INITIAL_CONVERSION_RULES.length, 8);

    const apexQual = calculateVendorQualification(
      'V-APEX',
      QUESTIONNAIRE_QUESTIONS,
      INITIAL_QUESTIONNAIRE_RESPONSES
    );
    assert.equal(apexQual.passedAllMandatory, true);
    assert.ok(apexQual.weightedScore > 80);

    const southernQual = calculateVendorQualification(
      'V-SOUTHERN',
      QUESTIONNAIRE_QUESTIONS,
      INITIAL_QUESTIONNAIRE_RESPONSES
    );
    assert.equal(southernQual.passedAllMandatory, false);

    const extractedVendors = INITIAL_VENDORS.map((v) => ({
      ...v,
      processingStatus: 'extracted_NeedsReview' as const,
    }));

    const firstCell = INITIAL_QUOTE_CELLS.find((c) => c.vendorId === 'V-APEX' && c.quoted)!;
    const cellEval = getEffectiveCellPriceInr(firstCell, extractedVendors[0]!);
    assert.equal(cellEval.isComparable, true);
    assert.ok((cellEval.priceInr ?? 0) > 0);

    const evaluation = evaluateScenario(
      {
        id: 'SCEN-TEST-01',
        name: 'Dual Vendor Resilient Split Test',
        strategy: 'dual_vendor_resilient_split',
        includedVendorIds: extractedVendors.map((v) => v.id),
        enforceMandatoryQualityGate: true,
        includeUnverifiedAssumptions: false,
        usdToInrRate: 83.5,
        applyGlobalFootnoteDiscount: true,
        standardFreightOverridePct: null,
        maxLeadTimeDaysFilter: 21,
      },
      INITIAL_LINE_ITEMS,
      extractedVendors,
      INITIAL_QUOTE_CELLS,
      QUESTIONNAIRE_QUESTIONS,
      INITIAL_QUESTIONNAIRE_RESPONSES,
      []
    );

    assert.equal(evaluation.itemAllocations.length, 30);
    assert.ok(evaluation.totalProcurementCostInr > 0);
  });
});
