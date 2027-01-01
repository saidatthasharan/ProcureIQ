import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getConnectorReadiness, getConnectorReadinessById, MYSOURCE_CONNECTORS } from './connectorRegistry.ts';

describe('MySource connector control-plane registry', () => {
  it('registers the native MyMark connectors and enterprise provider catalogue', () => {
    assert.ok(MYSOURCE_CONNECTORS.some((item) => item.id === 'myresoplan'));
    assert.ok(MYSOURCE_CONNECTORS.some((item) => item.id === 'mycure'));
    assert.ok(MYSOURCE_CONNECTORS.some((item) => item.id === 'sap_s4hana'));
    assert.ok(MYSOURCE_CONNECTORS.some((item) => item.id === 'coupa'));
  });

  it('never marks a connector active merely because it is listed', () => {
    const readiness = getConnectorReadiness({});
    assert.equal(readiness.length, MYSOURCE_CONNECTORS.length);
    assert.ok(readiness.every((item) => item.activationState === 'not_configured'));
    assert.ok(readiness.every((item) => item.liveWritesSupported === false));
  });

  it('reports only missing variable names and never returns secret values', () => {
    const readiness = getConnectorReadiness({
      MYSOURCE_MYRESOPLAN_BASE_URL: 'https://erp.example.test',
      MYSOURCE_MYRESOPLAN_CLIENT_ID: 'client-id',
      MYSOURCE_MYRESOPLAN_CLIENT_SECRET: 'do-not-return-this-secret',
      MYSOURCE_MYRESOPLAN_TENANT_MAP_JSON: '{"org-a":"tenant-a"}',
    });
    const native = readiness.find((item) => item.id === 'myresoplan');
    assert.equal(native?.configured, true);
    assert.equal(native?.activationState, 'credentials_present_pending_validation');
    assert.equal(JSON.stringify(native).includes('do-not-return-this-secret'), false);
  });

  it('returns undefined for unknown connector identifiers', () => {
    assert.equal(getConnectorReadinessById('unknown-provider', {}), undefined);
  });

  it('does not treat placeholder values as configured credentials', () => {
    const connector = getConnectorReadinessById('mycure', {
      MYSOURCE_MYCURE_BASE_URL: 'YOUR_BASE_URL',
      MYSOURCE_MYCURE_CLIENT_ID: 'REPLACE_ME',
      MYSOURCE_MYCURE_CLIENT_SECRET: '',
    });
    assert.equal(connector?.configured, false);
    assert.equal(connector?.missingEnvironment.length, 4);
  });
});
