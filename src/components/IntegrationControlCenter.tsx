import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowDownLeft, ArrowUpRight, BadgeCheck, BookOpen, Boxes, Check,
  ChevronDown, CircleHelp, Cloud, Code2, Database, ExternalLink, FileCode2,
  Globe, KeyRound, Layers3, Link2, LockKeyhole, Play, Plug, RefreshCw,
  RotateCcw, Search, Shield, ShieldCheck, Sparkles, Timer, Workflow, X,
} from 'lucide-react';

type Connector = {
  id: string;
  name: string;
  category: 'MyMark' | 'ERP & Procurement' | 'Finance' | 'CRM' | 'Collaboration' | 'Platform';
  purpose: string;
  status: 'planned' | 'adapter-ready' | 'credential-required' | 'blocked-by-admin';
  auth: string;
  scopes: string[];
  direction: 'Inbound' | 'Outbound' | 'Bidirectional';
  priority: 'P0' | 'P1' | 'P2';
};

const CONNECTORS: Connector[] = [
  {id:'myresoplan',name:'MyResoPlan',category:'MyMark',purpose:'Supplier/item references, draft purchase-order handoff, goods receipt and supplier invoice reconciliation.',status:'adapter-ready',auth:'Private adapter / service identity',scopes:['suppliers:read','items:read','purchase-orders:read','purchase-orders:write','purchase-receipts:read','purchase-invoices:read'],direction:'Bidirectional',priority:'P0'},
  {id:'mycure',name:'MyCuRe',category:'MyMark',purpose:'Supplier organisation and contact directory from MyCuRe CRM.',status:'credential-required',auth:'Private HS256 service identity',scopes:['suppliers:read'],direction:'Inbound',priority:'P0'},
  {id:'sap_s4hana',name:'SAP S/4HANA',category:'ERP & Procurement',purpose:'Business partners, materials, requisitions, RFQs, purchase orders and invoices.',status:'planned',auth:'OAuth 2.0 / mTLS',scopes:['BusinessPartner','Material','PurchaseRequisition','PurchaseOrder'],direction:'Bidirectional',priority:'P1'},
  {id:'oracle_fusion',name:'Oracle Fusion Cloud',category:'ERP & Procurement',purpose:'Suppliers, procurement requisitions, sourcing negotiations and purchase orders.',status:'planned',auth:'OAuth 2.0',scopes:['Supplier','Requisition','Negotiation','PurchaseOrder'],direction:'Bidirectional',priority:'P1'},
  {id:'dynamics_365',name:'Dynamics 365 Finance',category:'ERP & Procurement',purpose:'Vendors, products, budgets, purchase orders, receipts and invoices.',status:'planned',auth:'Microsoft Entra OAuth 2.0',scopes:['Vendor','Product','PurchaseOrder','Invoice'],direction:'Bidirectional',priority:'P1'},
  {id:'netsuite',name:'Oracle NetSuite',category:'ERP & Procurement',purpose:'Vendor, item, purchase order and bill references.',status:'planned',auth:'OAuth 2.0 / Token-based auth',scopes:['Vendor','Item','PurchaseOrder','Bill'],direction:'Bidirectional',priority:'P1'},
  {id:'coupa',name:'Coupa',category:'ERP & Procurement',purpose:'Supplier, sourcing, requisition, PO and invoice lifecycle.',status:'planned',auth:'OAuth 2.0 / tenant API auth',scopes:['Suppliers','Sourcing','Requisitions','PurchaseOrders'],direction:'Bidirectional',priority:'P1'},
  {id:'quickbooks',name:'QuickBooks Online',category:'Finance',purpose:'Accounting-side supplier, PO and bill export references.',status:'planned',auth:'OAuth 2.0',scopes:['Vendor','PurchaseOrder','Bill','Account'],direction:'Outbound',priority:'P1'},
  {id:'xero',name:'Xero',category:'Finance',purpose:'Supplier contact and accounting document references.',status:'planned',auth:'OAuth 2.0',scopes:['Contacts','PurchaseOrders','Invoices'],direction:'Outbound',priority:'P1'},
  {id:'hubspot',name:'HubSpot',category:'CRM',purpose:'Supplier relationship links and company/contact references.',status:'credential-required',auth:'OAuth 2.0',scopes:['crm.objects.companies.read','crm.objects.contacts.read'],direction:'Bidirectional',priority:'P2'},
  {id:'salesforce',name:'Salesforce',category:'CRM',purpose:'Supplier account/contact relationship context.',status:'blocked-by-admin',auth:'OAuth 2.0',scopes:['api','refresh_token'],direction:'Bidirectional',priority:'P2'},
  {id:'google_workspace',name:'Google Workspace',category:'Collaboration',purpose:'Draft supplier communication and calendar milestone references.',status:'planned',auth:'OAuth 2.0',scopes:['gmail.readonly','calendar.events.readonly'],direction:'Inbound',priority:'P2'},
  {id:'microsoft_365',name:'Microsoft 365',category:'Collaboration',purpose:'Email, calendar, files and collaboration context.',status:'planned',auth:'Microsoft Entra OAuth 2.0',scopes:['Mail.Read','Calendars.Read','Files.Read'],direction:'Bidirectional',priority:'P2'},
  {id:'slack',name:'Slack',category:'Collaboration',purpose:'Approval reminders and operational alerts (not approval authority).',status:'planned',auth:'OAuth 2.0 / bot scopes',scopes:['chat:write','channels:read'],direction:'Outbound',priority:'P2'},
  {id:'teams',name:'Microsoft Teams',category:'Collaboration',purpose:'Approval reminders and sourcing event alerts.',status:'planned',auth:'Microsoft Entra OAuth 2.0',scopes:['ChannelMessage.Send','Team.ReadBasic.All'],direction:'Outbound',priority:'P2'},
  {id:'nhost',name:'Nhost (MySource backend)',category:'Platform',purpose:'Dedicated PostgreSQL, Auth, private supplier document storage and API.',status:'credential-required',auth:'Nhost JWT + PostgreSQL app role',scopes:['database:procureiq_app','auth:verify','storage:private'],direction:'Bidirectional',priority:'P0'},
  {id:'gemini',name:'Gemini AI services',category:'Platform',purpose:'Server-side document extraction, embeddings and grounded synthesis.',status:'credential-required',auth:'Server-side API key',scopes:['generateContent','embedContent'],direction:'Outbound',priority:'P0'},
  {id:'s3',name:'Amazon S3',category:'Platform',purpose:'Optional private immutable document object vault.',status:'planned',auth:'IAM role / scoped credentials',scopes:['s3:GetObject','s3:PutObject'],direction:'Bidirectional',priority:'P1'},
];

const initialLog = [
  {id:'evt-1007',time:'09:03:12',provider:'MyResoPlan',event:'Supplier master lookup',detail:'Returned 12 synthetic suppliers',mode:'SIMULATED'},
  {id:'evt-1006',time:'08:58:34',provider:'SAP S/4HANA',event:'Purchase-order dry run',detail:'Draft PO MY-PO-2027-014 prepared; not submitted',mode:'SIMULATED'},
  {id:'evt-1005',time:'08:41:09',provider:'Gemini AI services',event:'Document extraction preview',detail:'3 sample quotation documents processed',mode:'SIMULATED'},
];

type MyResoPlanPurchaseOrder = {
  id: string; supplierId: string; status: string; docStatus: 'draft'|'submitted'|'cancelled';
  scheduleDate: string; grandTotal: number;
  lines: Array<{itemCode:string;qty:number;rate:number;amount:number;warehouse?:string}>;
};
type MyResoPlanReceipt = {
  id: string; supplierId: string; purchaseOrderId: string | null; status: string;
  docStatus: 'draft'|'submitted'|'cancelled'; postingDate: string; currency: string; grandTotal: number;
  lines: Array<{itemCode:string;quantity:number;rejectedQuantity:number;warehouse?:string;purchaseOrderId?:string|null;purchaseOrderLineId?:string|null}>;
};
type MyResoPlanInvoice = {
  id: string; supplierId: string; supplierInvoiceNumber: string | null; supplierInvoiceDate: string | null;
  postingDate: string; dueDate: string; status: string; docStatus: 'draft'|'submitted'|'cancelled';
  currency: string; grandTotal: number; outstandingAmount: number;
  lines: Array<{itemCode:string;quantity:number;rate:number;amount:number;purchaseOrderId?:string|null;purchaseReceiptId?:string|null;purchaseOrderLineId?:string|null}>;
};
type MyCuReSupplier = {
  id: string;
  name: string;
  industry: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  country: string | null;
  status: string;
  updatedAt: string;
};
type MyCuReSupplierDetail = MyCuReSupplier & {
  contacts: Array<{
    id: string; firstName: string; lastName: string; email: string | null;
    phone: string | null; jobTitle: string | null; department: string | null; isPrimary: boolean;
  }>;
};

const statusText: Record<Connector['status'],string> = {
  'planned':'Planned',
  'adapter-ready':'Adapter boundary ready',
  'credential-required':'Credentials required',
  'blocked-by-admin':'Unavailable in this account',
};

function StatusPill({status}:{status:Connector['status']}) {
  const palette = status === 'adapter-ready'
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : status === 'credential-required'
    ? 'bg-amber-50 text-amber-800 border-amber-200'
    : status === 'blocked-by-admin'
    ? 'bg-rose-50 text-rose-700 border-rose-200'
    : 'bg-slate-100 text-slate-600 border-slate-200';
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${palette}`}>{statusText[status]}</span>;
}

export const IntegrationControlCenter: React.FC<{
  onNotify: (message:string, type?:'success'|'info'|'warning')=>void;
  onRecordDemoAction: ()=>void;
}> = ({onNotify,onRecordDemoAction}) => {
  const [category,setCategory] = useState('All');
  const [search,setSearch] = useState('');
  const [selected,setSelected] = useState('myresoplan');
  const [mode,setMode] = useState<'sandbox'|'operational'>('sandbox');
  const [log,setLog] = useState(initialLog);
  const [showDetails,setShowDetails] = useState(false);
  const [lastTest,setLastTest] = useState<string|null>(null);
  const [running,setRunning] = useState(false);
  const [myCuReSuppliers,setMyCuReSuppliers] = useState<MyCuReSupplier[]>([]);
  const [myCuReSupplierDetail,setMyCuReSupplierDetail] = useState<MyCuReSupplierDetail|null>(null);
  const [myCuReLoading,setMyCuReLoading] = useState(false);
  const [myCuReError,setMyCuReError] = useState<string|null>(null);
  const [myCuReSelectedId,setMyCuReSelectedId] = useState<string|null>(null);
  const [myCuReRefresh,setMyCuReRefresh] = useState(0);
  const [purchaseOrderId,setPurchaseOrderId] = useState('');
  const [purchaseOrder,setPurchaseOrder] = useState<MyResoPlanPurchaseOrder|null>(null);
  const [purchaseOrderLoading,setPurchaseOrderLoading] = useState(false);
  const [purchaseOrderError,setPurchaseOrderError] = useState<string|null>(null);
  const [receipts,setReceipts] = useState<Array<Omit<MyResoPlanReceipt,'lines'>>>([]);
  const [receiptDetail,setReceiptDetail] = useState<MyResoPlanReceipt|null>(null);
  const [receiptLoading,setReceiptLoading] = useState(false);
  const [receiptError,setReceiptError] = useState<string|null>(null);
  const [invoices,setInvoices] = useState<Array<Omit<MyResoPlanInvoice,'lines'>>>([]);
  const [invoiceDetail,setInvoiceDetail] = useState<MyResoPlanInvoice|null>(null);
  const [invoiceLoading,setInvoiceLoading] = useState(false);
  const [invoiceError,setInvoiceError] = useState<string|null>(null);
  const [matchResult,setMatchResult] = useState<any>(null);
  const [matchLoading,setMatchLoading] = useState(false);
  const [matchError,setMatchError] = useState<string|null>(null);

  const lookupPurchaseOrder = async ()=>{
    const id=purchaseOrderId.trim();
    if(!id){setPurchaseOrderError('Enter a MyResoPlan purchase-order ID.');return;}
    setPurchaseOrderLoading(true);setPurchaseOrderError(null);setPurchaseOrder(null);
    try{
      const response=await fetch(`/api/integrations/myresoplan/purchase-orders/${encodeURIComponent(id)}`,{
        method:'GET',headers:{accept:'application/json','x-procureiq-env':'operational'},credentials:'same-origin'
      });
      const payload=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Purchase-order lookup failed. Verify the adapter credentials and tenant mapping.');
      if(!payload?.purchaseOrder) throw new Error('MyResoPlan returned an invalid purchase-order response.');
      setPurchaseOrder(payload.purchaseOrder as MyResoPlanPurchaseOrder);
    }catch(error){
      setPurchaseOrderError(error instanceof Error?error.message:'Could not retrieve purchase order.');
    }finally{setPurchaseOrderLoading(false);}
  };

  const loadReceipts = async ()=>{
    setReceiptLoading(true);setReceiptError(null);
    try{
      const response=await fetch('/api/integrations/myresoplan/purchase-receipts?limit=20&offset=0',{headers:{accept:'application/json','x-procureiq-env':'operational'},credentials:'same-origin'});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message||'Purchase receipt list is unavailable.');
      setReceipts(Array.isArray(payload.data)?payload.data:[]);
    }catch(error){setReceiptError(error instanceof Error?error.message:'Could not load receipts.');}
    finally{setReceiptLoading(false);}
  };
  const loadReceiptDetail = async (id:string)=>{
    setReceiptLoading(true);setReceiptError(null);
    try{
      const response=await fetch(`/api/integrations/myresoplan/purchase-receipts/${encodeURIComponent(id)}`,{headers:{accept:'application/json','x-procureiq-env':'operational'},credentials:'same-origin'});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message||'Purchase receipt detail is unavailable.');
      setReceiptDetail(payload.receipt as MyResoPlanReceipt);
    }catch(error){setReceiptError(error instanceof Error?error.message:'Could not load receipt detail.');}
    finally{setReceiptLoading(false);}
  };
  const loadInvoices = async ()=>{
    setInvoiceLoading(true);setInvoiceError(null);
    try{
      const response=await fetch('/api/integrations/myresoplan/purchase-invoices?limit=20&offset=0',{headers:{accept:'application/json','x-procureiq-env':'operational'},credentials:'same-origin'});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message||'Supplier invoice list is unavailable.');
      setInvoices(Array.isArray(payload.data)?payload.data:[]);
    }catch(error){setInvoiceError(error instanceof Error?error.message:'Could not load invoices.');}
    finally{setInvoiceLoading(false);}
  };
  const loadInvoiceDetail = async (id:string)=>{
    setInvoiceLoading(true);setInvoiceError(null);
    try{
      const response=await fetch(`/api/integrations/myresoplan/purchase-invoices/${encodeURIComponent(id)}`,{headers:{accept:'application/json','x-procureiq-env':'operational'},credentials:'same-origin'});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message||'Supplier invoice detail is unavailable.');
      setInvoiceDetail(payload.invoice as MyResoPlanInvoice);
    }catch(error){setInvoiceError(error instanceof Error?error.message:'Could not load invoice detail.');}
    finally{setInvoiceLoading(false);}
  };
  const runInvoiceMatch = async ()=>{
    const purchaseOrderId=invoiceDetail?.lines.find(line=>line.purchaseOrderId)?.purchaseOrderId;
    if(!invoiceDetail||!purchaseOrderId){setMatchError('This invoice does not contain a Purchase Order reference.');return;}
    setMatchLoading(true);setMatchError(null);setMatchResult(null);
    try{
      const response=await fetch('/api/integrations/myresoplan/three-way-match',{
        method:'POST',headers:{accept:'application/json','content-type':'application/json','x-procureiq-env':'operational'},
        credentials:'same-origin',body:JSON.stringify({purchaseOrderId,invoiceId:invoiceDetail.id})
      });
      const payload=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message||'Three-way match could not be completed.');
      setMatchResult(payload.result);
    }catch(error){setMatchError(error instanceof Error?error.message:'Three-way match failed.');}
    finally{setMatchLoading(false);}
  };


  useEffect(()=>{
    if(mode!=='operational'||selected!=='mycure') return;
    const controller = new AbortController();
    setMyCuReLoading(true);
    setMyCuReError(null);
    setMyCuReSupplierDetail(null);
    fetch('/api/integrations/mycure/suppliers?limit=50&offset=0',{
      method:'GET',
      headers:{accept:'application/json','x-procureiq-env':'operational'},
      credentials:'same-origin',
      signal:controller.signal,
    }).then(async response=>{
      const payload = await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Supplier directory is unavailable. Check MyCuRe credentials and workspace mapping.');
      return payload as {suppliers?:MyCuReSupplier[]};
    }).then(payload=>{
      setMyCuReSuppliers(Array.isArray(payload.suppliers)?payload.suppliers:[]);
      setMyCuReSelectedId(null);
    }).catch(error=>{
      if(!controller.signal.aborted) setMyCuReError(error instanceof Error?error.message:'Could not load MyCuRe suppliers.');
    }).finally(()=>{
      if(!controller.signal.aborted) setMyCuReLoading(false);
    });
    return ()=>controller.abort();
  },[mode,selected,myCuReRefresh]);

  const loadMyCuReSupplierDetail = async (supplierId:string)=>{
    setMyCuReSelectedId(supplierId);
    setMyCuReSupplierDetail(null);
    setMyCuReError(null);
    setMyCuReLoading(true);
    try{
      const response=await fetch(`/api/integrations/mycure/suppliers/${encodeURIComponent(supplierId)}`,{
        method:'GET',headers:{accept:'application/json','x-procureiq-env':'operational'},credentials:'same-origin'
      });
      const payload=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Could not load supplier contacts.');
      if(!payload?.supplier) throw new Error('MyCuRe returned an invalid supplier detail response.');
      setMyCuReSupplierDetail(payload.supplier as MyCuReSupplierDetail);
    }catch(error){
      setMyCuReError(error instanceof Error?error.message:'Could not load supplier contacts.');
    }finally{
      setMyCuReLoading(false);
    }
  };

  const visible = useMemo(()=>CONNECTORS.filter(c=>
    (category==='All'||c.category===category) &&
    (c.name.toLowerCase().includes(search.toLowerCase())||c.purpose.toLowerCase().includes(search.toLowerCase()))
  ),[category,search]);
  const current = CONNECTORS.find(c=>c.id===selected) || CONNECTORS[0];

  const simulate = (kind:'test'|'sync'|'handoff')=>{
    if(mode!=='sandbox'){
      onNotify('Live connector actions are locked until credentials, permissions and a production approval have been verified.','warning');
      return;
    }
    setRunning(true);
    window.setTimeout(()=>{
      const now = new Date();
      const event = {
        id:`evt-${Date.now()}`,
        time:now.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',second:'2-digit'}),
        provider:current.name,
        event:kind==='test'?'Connector sandbox test':kind==='sync'?'Sample data sync':'Draft purchase-order handoff',
        detail:kind==='test'?'Demo endpoint and permission manifest responded successfully. No external API was called.':kind==='sync'?'Imported 4 synthetic supplier references and 7 item references.':'Prepared draft PO MS-PO-2027-0014 for review. No ERP record was created.',
        mode:'SIMULATED'
      };
      setLog(prev=>[event,...prev].slice(0,20));
      setLastTest(`${current.name}: ${kind==='test'?'Test completed':kind==='sync'?'Demo sync complete':'Draft handoff prepared'}`);
      setRunning(false);
      onRecordDemoAction();
      onNotify(event.detail,'success');
    },650);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#18181B]">Connector registry</h2>
          <p className="text-xs text-slate-500 mt-0.5">Provider catalogue, adapter readiness and controlled test environment.</p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
          <button onClick={()=>setMode('sandbox')} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${mode==='sandbox'?'bg-[#18181B] text-white':'text-slate-600 hover:bg-slate-50'}`}>Demo sandbox</button>
          <button onClick={()=>setMode('operational')} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${mode==='operational'?'bg-[#18181B] text-white':'text-slate-600 hover:bg-slate-50'}`}>Operational</button>
        </div>
      </div>
      {mode==='sandbox' ? (
        <div className="flex items-start gap-3 rounded-lg border border-indigo-200 bg-indigo-50/70 p-3 text-xs text-indigo-950">
          <Sparkles className="w-4 h-4 mt-0.5 shrink-0"/>
          <div><span className="font-semibold">Sandbox simulation active.</span> Buttons below operate on deterministic fixtures only. No real OAuth token, provider API, invitation, purchase order, email or payment is used.</div>
        </div>
      ):(
        <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
          <LockKeyhole className="w-4 h-4 mt-0.5 shrink-0"/>
          <div><span className="font-semibold">Operational controls are read-only.</span> Live writes are disabled pending a dedicated tenant connection, secret provisioning, scope approval, field mapping review and production sign-off.</div>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-7 overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 p-3 space-y-3">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400"/>
              <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Find an integration…" className="w-full rounded-md border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs outline-none focus:border-[#6161F5]"/>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {['All','MyMark','ERP & Procurement','Finance','CRM','Collaboration','Platform'].map(c=><button key={c} onClick={()=>setCategory(c)} className={`rounded-md px-2.5 py-1.5 text-[10px] font-semibold ${category===c?'bg-[#18181B] text-white':'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>{c}</button>)}
            </div>
          </div>
          <div className="divide-y divide-slate-100">
            {visible.map(c=>(
              <button key={c.id} onClick={()=>{setSelected(c.id);setShowDetails(false)}} className={`w-full p-3 text-left hover:bg-slate-50 ${selected===c.id?'bg-indigo-50/60':''}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-slate-200 bg-white text-slate-600"><Plug className="h-4 w-4"/></div>
                    <div className="min-w-0"><div className="truncate text-xs font-semibold text-[#18181B]">{c.name}</div><div className="text-[10px] text-slate-500">{c.category} · {c.priority}</div></div>
                  </div>
                  <StatusPill status={c.status}/>
                </div>
              </button>
            ))}
            {visible.length===0&&<div className="p-8 text-center text-xs text-slate-400">No connector matches your search.</div>}
          </div>
        </section>
        <section className="lg:col-span-5 space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div><div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{current.category} · {current.priority}</div><h3 className="mt-1 text-lg font-semibold text-[#18181B]">{current.name}</h3></div>
              <StatusPill status={current.status}/>
            </div>
            <p className="text-xs leading-5 text-slate-600">{current.purpose}</p>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-md bg-slate-50 p-2.5"><div className="text-[10px] text-slate-500">Data direction</div><div className="mt-1 text-xs font-semibold text-slate-800">{current.direction}</div></div>
              <div className="rounded-md bg-slate-50 p-2.5"><div className="text-[10px] text-slate-500">Authentication</div><div className="mt-1 text-xs font-semibold text-slate-800">{current.auth}</div></div>
            </div>
            <div><div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Permission manifest</div><div className="flex flex-wrap gap-1.5">{current.scopes.map(scope=><code key={scope} className="rounded bg-slate-100 px-2 py-1 text-[10px] text-slate-700">{scope}</code>)}</div></div>
            <div className="rounded-md border border-slate-200 p-3">
              <div className="flex items-center justify-between"><span className="text-xs font-semibold text-slate-800">Connection lifecycle</span><span className="text-[10px] text-slate-500">No credentials stored in browser</span></div>
              <div className="mt-3 flex items-center justify-between text-[10px] text-slate-400">
                <span className="flex items-center gap-1"><Check className="h-3 w-3 text-emerald-600"/>Catalogued</span><span className="h-px flex-1 bg-slate-200 mx-2"/><span>Configured</span><span className="h-px flex-1 bg-slate-200 mx-2"/><span>Verified</span><span className="h-px flex-1 bg-slate-200 mx-2"/><span>Enabled</span>
              </div>
            </div>
            {lastTest&&<div className="rounded-md bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800"><BadgeCheck className="mr-1 inline h-3.5 w-3.5"/>{lastTest}</div>}
            <div className="grid grid-cols-3 gap-2">
              <button disabled={running} onClick={()=>simulate('test')} className="rounded-md border border-slate-200 bg-white px-2 py-2 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><Activity className="mx-auto mb-1 h-4 w-4"/>Test</button>
              <button disabled={running} onClick={()=>simulate('sync')} className="rounded-md border border-slate-200 bg-white px-2 py-2 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><RefreshCw className="mx-auto mb-1 h-4 w-4"/>Sync demo</button>
              <button disabled={running} onClick={()=>simulate('handoff')} className="rounded-md bg-[#6161F5] px-2 py-2 text-[10px] font-semibold text-white hover:bg-[#4F4FE0] disabled:opacity-50"><ArrowUpRight className="mx-auto mb-1 h-4 w-4"/>Draft handoff</button>
            </div>
            {mode==='operational'&&current.id==='myresoplan'&&(
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
                <div><div className="text-xs font-semibold text-slate-800">Purchase-order status lookup</div><p className="text-[10px] text-slate-500">Read-only adapter request · purchase-orders:read</p></div>
                <div className="flex gap-2">
                  <input value={purchaseOrderId} onChange={event=>setPurchaseOrderId(event.target.value)} onKeyDown={event=>{if(event.key==='Enter') void lookupPurchaseOrder();}} placeholder="Enter ERP purchase-order ID" className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-[11px] outline-none focus:border-[#6161F5]"/>
                  <button disabled={purchaseOrderLoading} onClick={()=>void lookupPurchaseOrder()} className="rounded-md bg-[#6161F5] px-3 py-2 text-[10px] font-semibold text-white disabled:opacity-50">{purchaseOrderLoading?'Loading…':'Lookup'}</button>
                </div>
                {purchaseOrderError&&<div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">{purchaseOrderError}</div>}
                {purchaseOrder&&(
                  <div className="rounded-md border border-slate-200 bg-white p-3">
                    <div className="flex items-center justify-between gap-2"><span className="text-xs font-semibold text-slate-800">{purchaseOrder.id}</span><span className="rounded bg-slate-100 px-2 py-0.5 text-[9px] font-semibold uppercase text-slate-600">{purchaseOrder.docStatus}</span></div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[10px]"><div><span className="text-slate-400">Supplier</span><div className="font-medium text-slate-700">{purchaseOrder.supplierId}</div></div><div><span className="text-slate-400">Schedule date</span><div className="font-medium text-slate-700">{purchaseOrder.scheduleDate}</div></div><div><span className="text-slate-400">ERP status</span><div className="font-medium text-slate-700">{purchaseOrder.status}</div></div><div><span className="text-slate-400">Lines</span><div className="font-medium text-slate-700">{purchaseOrder.lines.length}</div></div></div>
                    <div className="mt-2 border-t border-slate-100 pt-2 text-[10px] text-slate-500">Total: {Number(purchaseOrder.grandTotal).toLocaleString('en-IN',{maximumFractionDigits:2})} · Read-only; no submit or update action.</div>
                  </div>
                )}
              </div>
            )}
            {mode==='operational'&&current.id==='myresoplan'&&(
              <div className="grid gap-3">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2"><div><div className="text-xs font-semibold text-slate-800">Goods receipts</div><p className="text-[10px] text-slate-500">Read-only ERP receipt register · purchase-receipts:read</p></div><button disabled={receiptLoading} onClick={()=>void loadReceipts()} className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[10px] font-semibold text-slate-600 disabled:opacity-50">Load receipts</button></div>
                  {receiptError&&<div className="text-[10px] text-amber-800">{receiptError}</div>}
                  {receipts.map(receipt=><button key={receipt.id} onClick={()=>void loadReceiptDetail(receipt.id)} className="flex w-full items-center justify-between rounded-md border border-slate-200 bg-white p-2 text-left text-[10px]"><span><b>{receipt.id}</b><span className="ml-2 text-slate-500">{receipt.supplierId} · {receipt.postingDate}</span></span><span className="text-slate-500">{receipt.docStatus}</span></button>)}
                  {receiptDetail&&<div className="rounded-md border border-slate-200 bg-white p-2 text-[10px]"><b>{receiptDetail.id}</b> · PO {receiptDetail.purchaseOrderId||'not linked'} · {receiptDetail.lines.length} lines<div className="mt-1 text-slate-500">{receiptDetail.lines.map(line=>`${line.itemCode}: ${line.quantity} received, ${line.rejectedQuantity} rejected`).join(' · ')}</div></div>}
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2"><div><div className="text-xs font-semibold text-slate-800">Supplier invoices</div><p className="text-[10px] text-slate-500">Read-only invoice intake references · purchase-invoices:read</p></div><button disabled={invoiceLoading} onClick={()=>void loadInvoices()} className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[10px] font-semibold text-slate-600 disabled:opacity-50">Load invoices</button></div>
                  {invoiceError&&<div className="text-[10px] text-amber-800">{invoiceError}</div>}
                  {invoices.map(invoice=><button key={invoice.id} onClick={()=>void loadInvoiceDetail(invoice.id)} className="flex w-full items-center justify-between rounded-md border border-slate-200 bg-white p-2 text-left text-[10px]"><span><b>{invoice.id}</b><span className="ml-2 text-slate-500">{invoice.supplierInvoiceNumber||invoice.supplierId}</span></span><span className="text-slate-500">{invoice.docStatus}</span></button>)}
                  {invoiceDetail&&<div className="rounded-md border border-slate-200 bg-white p-2 text-[10px]"><b>{invoiceDetail.id}</b> · PO {invoiceDetail.lines[0]?.purchaseOrderId||'not linked'} · Receipt {invoiceDetail.lines[0]?.purchaseReceiptId||'not linked'}<div className="mt-1 text-slate-500">Total {invoiceDetail.currency} {Number(invoiceDetail.grandTotal).toLocaleString('en-IN')} · Outstanding {Number(invoiceDetail.outstandingAmount).toLocaleString('en-IN')} · {invoiceDetail.lines.length} lines</div><button disabled={matchLoading} onClick={()=>void runInvoiceMatch()} className="mt-2 rounded-md bg-[#6161F5] px-2.5 py-1.5 text-[10px] font-semibold text-white disabled:opacity-50">{matchLoading?'Matching…':'Run three-way match'}</button></div>}
                  {matchError&&<div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[10px] text-amber-900">{matchError}</div>}
                  {matchResult&&<div className="rounded-md border border-slate-200 bg-white p-2 text-[10px]"><div className="flex items-center justify-between"><b>Match result</b><span className="font-semibold uppercase text-slate-700">{matchResult.status}</span></div><div className="mt-1 text-slate-500">{matchResult.matchedLines} matched · {matchResult.varianceLines} variance · {matchResult.blockedLines} blocked</div><div className="mt-1 text-slate-600">Invoice {matchResult.currency} {Number(matchResult.invoiceTotal).toLocaleString('en-IN')} · Expected {Number(matchResult.expectedTotal).toLocaleString('en-IN')} · Variance {Number(matchResult.amountVariance).toLocaleString('en-IN')}</div>{matchResult.lines.map((line:any,index:number)=><div key={index} className="mt-2 border-t border-slate-100 pt-2"><b>{line.itemCode}</b> · {line.status}<div className="text-slate-500">{line.issues.join(' ')||'PO, accepted receipt and invoice quantities/rates are within configured tolerances.'}</div></div>)}</div>}
                </div>
              </div>
            )}
            {mode==='operational'&&current.id==='mycure'&&(
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div><div className="text-xs font-semibold text-slate-800">MyCuRe supplier directory</div><p className="text-[10px] text-slate-500">Read-only live lookup · tenant-scoped service API</p></div>
                  <button disabled={myCuReLoading} onClick={()=>{setMyCuReSupplierDetail(null);setMyCuReSelectedId(null);setMyCuReRefresh(value=>value+1);}} className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[10px] font-semibold text-slate-600 disabled:opacity-50"><RefreshCw className={`mr-1 inline h-3 w-3 ${myCuReLoading?'animate-spin':''}`}/>Refresh</button>
                </div>
                {myCuReLoading&&<p className="text-[11px] text-slate-500">Loading supplier records…</p>}
                {myCuReError&&<div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">{myCuReError}</div>}
                {!myCuReLoading&&!myCuReError&&myCuReSuppliers.length===0&&<p className="text-[11px] text-slate-500">No suppliers returned. Confirm supplier classifications in MyCuRe and verify service configuration.</p>}
                {myCuReSuppliers.length>0&&(
                  <div className="max-h-52 space-y-1 overflow-y-auto">
                    {myCuReSuppliers.map(supplier=>(
                      <button key={supplier.id} onClick={()=>loadMyCuReSupplierDetail(supplier.id)} className={`w-full rounded-md border p-2 text-left ${myCuReSelectedId===supplier.id?'border-indigo-300 bg-indigo-50':'border-slate-200 bg-white hover:bg-slate-50'}`}>
                        <div className="flex items-center justify-between gap-2"><span className="truncate text-[11px] font-semibold text-slate-800">{supplier.name}</span><span className="text-[9px] text-slate-400">{supplier.status}</span></div>
                        <div className="mt-0.5 text-[10px] text-slate-500">{[supplier.city,supplier.country].filter(Boolean).join(', ')||supplier.industry||'Supplier record'}</div>
                      </button>
                    ))}
                  </div>
                )}
                {myCuReSupplierDetail&&(
                  <div className="rounded-md border border-slate-200 bg-white p-3">
                    <div className="text-xs font-semibold text-slate-800">{myCuReSupplierDetail.name}</div>
                    <div className="mt-1 text-[10px] text-slate-500">{myCuReSupplierDetail.email||'No email'} · {myCuReSupplierDetail.phone||'No phone'}</div>
                    <div className="mt-3 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Contacts ({myCuReSupplierDetail.contacts.length})</div>
                    {myCuReSupplierDetail.contacts.length===0?<p className="mt-1 text-[10px] text-slate-500">No active contacts found.</p>:myCuReSupplierDetail.contacts.map(contact=>(
                      <div key={contact.id} className="mt-2 border-t border-slate-100 pt-2">
                        <div className="text-[11px] font-medium text-slate-800">{contact.firstName} {contact.lastName}{contact.isPrimary?' · Primary':''}</div>
                        <div className="text-[10px] text-slate-500">{contact.jobTitle||contact.department||'Supplier contact'} · {contact.email||'No email'}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <button onClick={()=>setShowDetails(v=>!v)} className="flex w-full items-center justify-between border-t border-slate-100 pt-3 text-[11px] font-semibold text-slate-600">{showDetails?'Hide':'Show'} implementation contract <ChevronDown className={`h-4 w-4 transition-transform ${showDetails?'rotate-180':''}`}/></button>
            {showDetails&&<div className="space-y-2 text-[11px] leading-5 text-slate-600"><p>Connector adapter is isolated from domain logic. Provider IDs map to tenant-scoped canonical MySource records.</p><p>Writes are staged through an idempotent outbox with status, correlation ID and approval reference. Live transport stays disabled until this connector is configured and verified.</p><p>Required tests: authentication, least-privilege scopes, schema validation, rate-limit handling, retry safety, tenant isolation and webhook signature / replay protection.</p></div>}
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between"><h3 className="text-xs font-semibold text-[#18181B]">Integration activity</h3><span className="rounded bg-amber-50 px-2 py-0.5 text-[9px] font-bold text-amber-800">DEMO FEED</span></div>
            <div className="mt-3 space-y-3">
              {log.slice(0,4).map(e=><div key={e.id} className="flex gap-2 border-b border-slate-100 pb-2 last:border-0 last:pb-0"><div className="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-indigo-500"/><div className="min-w-0 flex-1"><div className="flex justify-between gap-2"><span className="truncate text-[11px] font-semibold text-slate-800">{e.provider} · {e.event}</span><span className="shrink-0 font-mono text-[9px] text-slate-400">{e.time}</span></div><p className="mt-0.5 text-[10px] text-slate-500">{e.detail}</p><span className="text-[9px] font-bold text-amber-700">{e.mode}</span></div></div>)}
            </div>
          </div>
        </section>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]"><ShieldCheck className="h-4 w-4 text-emerald-600"/>Activation checklist</div>
        <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-3">
          {[
            ['Dedicated tenant database','Use the isolated MySource Nhost project; never reuse HR / Urbana databases.'],
            ['Verified provider identity','Server-side OAuth / JWT, database-backed membership and least-privilege scopes.'],
            ['Write approval & outbox','Dry run, field mapping, approver identity, replay protection and idempotency.'],
          ].map(([title,detail])=><div key={title} className="rounded-md border border-slate-100 bg-slate-50 p-3"><div className="text-[11px] font-semibold text-slate-800">{title}</div><p className="mt-1 text-[10px] leading-4 text-slate-500">{detail}</p></div>)}
        </div>
      </div>
    </div>
  );
};
