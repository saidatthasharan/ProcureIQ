/**
 * MySource connector control-plane registry.
 * Metadata only: no credentials are returned and no outbound requests are made.
 */
export type ConnectorCategory = 'my_mark' | 'erp' | 'procurement' | 'finance' | 'crm' | 'collaboration';
export interface ConnectorDefinition {
  id: string; name: string; category: ConnectorCategory;
  auth: 'internal' | 'oauth2' | 'api_key' | 'oauth2_or_api_key';
  requiredEnvironment: string[]; capabilities: string[];
  liveWritesSupported: boolean; sandboxTestSupported: boolean;
}
export interface ConnectorReadiness {
  id: string; name: string; category: ConnectorCategory;
  auth: ConnectorDefinition['auth']; configured: boolean;
  missingEnvironment: string[]; capabilities: string[];
  liveWritesSupported: boolean; sandboxTestSupported: boolean;
  activationState: 'not_configured' | 'credentials_present_pending_validation';
}
export const MYSOURCE_CONNECTORS: ConnectorDefinition[] = [
  { id:'myresoplan', name:'MyResoPlan', category:'my_mark', auth:'internal', requiredEnvironment:['MYSOURCE_MYRESOPLAN_BASE_URL','MYSOURCE_MYRESOPLAN_CLIENT_ID','MYSOURCE_MYRESOPLAN_CLIENT_SECRET','MYSOURCE_MYRESOPLAN_TENANT_MAP_JSON'], capabilities:['catalog.items.read','supplier.read','purchase_order.draft (operator-gated)'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'mycure', name:'MyCuRe', category:'my_mark', auth:'internal', requiredEnvironment:['MYSOURCE_MYCURE_BASE_URL','MYSOURCE_MYCURE_CLIENT_ID','MYSOURCE_MYCURE_CLIENT_SECRET','MYSOURCE_MYCURE_TENANT_MAP_JSON'], capabilities:['supplier_contact.read','company.read','supplier_relationship.sync'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'sap_s4hana', name:'SAP S/4HANA', category:'erp', auth:'oauth2_or_api_key', requiredEnvironment:['MYSOURCE_SAP_BASE_URL','MYSOURCE_SAP_TOKEN_URL','MYSOURCE_SAP_CLIENT_ID','MYSOURCE_SAP_CLIENT_SECRET'], capabilities:['supplier.read','catalog.read','purchase_order.draft'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'oracle_fusion', name:'Oracle Fusion Cloud', category:'erp', auth:'oauth2', requiredEnvironment:['MYSOURCE_ORACLE_BASE_URL','MYSOURCE_ORACLE_TOKEN_URL','MYSOURCE_ORACLE_CLIENT_ID','MYSOURCE_ORACLE_CLIENT_SECRET'], capabilities:['supplier.read','catalog.read','purchase_order.draft'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'dynamics_365', name:'Dynamics 365 Finance', category:'erp', auth:'oauth2', requiredEnvironment:['MYSOURCE_D365_TENANT_ID','MYSOURCE_D365_TOKEN_URL','MYSOURCE_D365_CLIENT_ID','MYSOURCE_D365_CLIENT_SECRET','MYSOURCE_D365_BASE_URL'], capabilities:['supplier.read','catalog.read','purchase_order.draft'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'netsuite', name:'Oracle NetSuite', category:'erp', auth:'oauth2', requiredEnvironment:['MYSOURCE_NETSUITE_ACCOUNT_ID','MYSOURCE_NETSUITE_TOKEN_URL','MYSOURCE_NETSUITE_CLIENT_ID','MYSOURCE_NETSUITE_CLIENT_SECRET'], capabilities:['supplier.read','catalog.read','purchase_order.draft'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'coupa', name:'Coupa', category:'procurement', auth:'oauth2', requiredEnvironment:['MYSOURCE_COUPA_BASE_URL','MYSOURCE_COUPA_TOKEN_URL','MYSOURCE_COUPA_CLIENT_ID','MYSOURCE_COUPA_CLIENT_SECRET'], capabilities:['supplier.read','requisition.read','purchase_order.draft'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'quickbooks', name:'QuickBooks Online', category:'finance', auth:'oauth2', requiredEnvironment:['MYSOURCE_QBO_CLIENT_ID','MYSOURCE_QBO_TOKEN_URL','MYSOURCE_QBO_CLIENT_SECRET'], capabilities:['vendor.read','bill.draft'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'xero', name:'Xero', category:'finance', auth:'oauth2', requiredEnvironment:['MYSOURCE_XERO_CLIENT_ID','MYSOURCE_XERO_TOKEN_URL','MYSOURCE_XERO_CLIENT_SECRET'], capabilities:['contact.read','purchase_order.draft'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'salesforce', name:'Salesforce', category:'crm', auth:'oauth2', requiredEnvironment:['MYSOURCE_SALESFORCE_CLIENT_ID','MYSOURCE_SALESFORCE_TOKEN_URL','MYSOURCE_SALESFORCE_CLIENT_SECRET'], capabilities:['account.read','contact.read'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'hubspot', name:'HubSpot', category:'crm', auth:'oauth2', requiredEnvironment:['MYSOURCE_HUBSPOT_CLIENT_ID','MYSOURCE_HUBSPOT_TOKEN_URL','MYSOURCE_HUBSPOT_CLIENT_SECRET'], capabilities:['company.read','contact.read'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'microsoft_365', name:'Microsoft 365', category:'collaboration', auth:'oauth2', requiredEnvironment:['MYSOURCE_M365_TENANT_ID','MYSOURCE_M365_TOKEN_URL','MYSOURCE_M365_CLIENT_ID','MYSOURCE_M365_CLIENT_SECRET'], capabilities:['mail.send.disabled','files.read'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'google_workspace', name:'Google Workspace', category:'collaboration', auth:'oauth2', requiredEnvironment:['MYSOURCE_GOOGLE_CLIENT_ID','MYSOURCE_GOOGLE_TOKEN_URL','MYSOURCE_GOOGLE_CLIENT_SECRET'], capabilities:['mail.send.disabled','drive.read'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'slack', name:'Slack', category:'collaboration', auth:'oauth2', requiredEnvironment:['MYSOURCE_SLACK_CLIENT_ID','MYSOURCE_SLACK_TOKEN_URL','MYSOURCE_SLACK_CLIENT_SECRET'], capabilities:['notifications.simulated'], liveWritesSupported:false, sandboxTestSupported:true },
  { id:'teams', name:'Microsoft Teams', category:'collaboration', auth:'oauth2', requiredEnvironment:['MYSOURCE_TEAMS_CLIENT_ID','MYSOURCE_TEAMS_TOKEN_URL','MYSOURCE_TEAMS_CLIENT_SECRET'], capabilities:['notifications.simulated'], liveWritesSupported:false, sandboxTestSupported:true },
];
export function getConnectorReadiness(env: NodeJS.ProcessEnv = process.env): ConnectorReadiness[] {
  return MYSOURCE_CONNECTORS.map((connector) => {
    const missingEnvironment = connector.requiredEnvironment.filter((key) => {
      const value = env[key]?.trim();
      return !value || value.startsWith('YOUR_') || value.startsWith('REPLACE_');
    });
    return {
      id:connector.id, name:connector.name, category:connector.category, auth:connector.auth,
      configured:missingEnvironment.length===0, missingEnvironment,
      capabilities:[...connector.capabilities], liveWritesSupported:connector.liveWritesSupported,
      sandboxTestSupported:connector.sandboxTestSupported,
      activationState:missingEnvironment.length===0?'credentials_present_pending_validation':'not_configured',
    };
  });
}
export function getConnectorReadinessById(id: string, env: NodeJS.ProcessEnv = process.env) {
  return getConnectorReadiness(env).find((connector) => connector.id === id);
}
