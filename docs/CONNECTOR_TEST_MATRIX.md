# MySource Connector Test Matrix

| Connector | Read test | Write test | OAuth / credential test | Idempotency | Tenant isolation | Demo behavior |
|---|---|---|---|---|---|---|
| MyResoPlan | Supplier/item/cost centre lookup | Draft PO handoff | Adapter auth / service principal | External reference uniqueness | Org-scoped mapping | Synthetic PO queued |
| MyCuRe | Company/contact relationship lookup | Supplier relationship reference | Signed service credential | Contact external ID | Org-scoped mapping | Fixture company |
| SAP S/4HANA | Supplier/material/budget | PR/PO draft | OAuth2 / mTLS | External operation ID | Company code + tenant | Fixture suppliers |
| Oracle Fusion | Supplier/requisition | PO draft | OAuth2 | Request idempotency key | Business unit | Fixture sourcing |
| Dynamics 365 | Vendor/product/budget | Purchase order draft | Entra OAuth2 | Integration event ID | Legal entity | Fixture vendors |
| NetSuite | Vendor/item | Purchase order draft | OAuth2 / TBA | External ID | Subsidiary | Fixture objects |
| Coupa | Supplier/requisition | PO draft | API auth | Integration event ID | Entity / procurement BU | Fixture objects |
| QuickBooks | Vendor/account | Bill / PO export | OAuth2 | Document reference | Company realm | Fixture ledger |
| Xero | Contact/account | Bill / PO export | OAuth2 | Invoice reference | Tenant ID | Fixture ledger |
| HubSpot | Company/contact | Relationship link | OAuth2 | External object ID | Portal ID | Fixture accounts |
| Salesforce | Account/contact | Relationship link | OAuth2 | External object ID | Org ID | Fixture accounts |
| Google Workspace | Directory/calendar metadata | Draft notification only | OAuth2 | Message correlation | Workspace | No send |
| Microsoft 365 | Directory/calendar metadata | Draft notification only | OAuth2 | Message correlation | Tenant ID | No send |
| Slack / Teams | Workspace/channel metadata | Alert draft | OAuth2 / bot scope | Event ID | Workspace/team | Fixture objects |

Every live write remains disabled until provider test, permission review, dry-run comparison and named administrator approval are complete.
