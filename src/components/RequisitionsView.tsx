import React, { useEffect, useState } from 'react';
import { ClipboardList, Plus, RefreshCw, Send, X, CheckCircle2, FlaskConical, AlertCircle } from 'lucide-react';
import { EnvironmentScope } from '../types/sandbox';

type RequisitionLine = {
  id?: string; lineNumber?: number; itemCode: string; description: string; category: string;
  quantity: number; uom: string; estimatedUnitPrice: number; currency: string;
};
type RequisitionFormLine = { description: string; quantity: string; uom: string; unitPrice: string };
type Requisition = {
  id: string; code: string; title: string; description: string; businessUnit: string;
  costCentre: string; currency: string; requestedBy: string; needByDate: string;
  justification: string; status: string; estimatedTotal: number; createdAt: string;
  submittedAt?: string | null; rfxConversionStatus?: 'not_started' | 'converting' | 'completed' | 'failed'; rfxEventId?: string | null; rfxConvertedAt?: string | null; lines: RequisitionLine[];
  approvals?: Array<{ id: string; stageOrder: number; requiredRole: string; status: string; approverIdentity?: string | null; decidedAt?: string | null; comment?: string | null }>;
};

const DEMO_REQUISITIONS: Requisition[] = [
  {
    id: 'DEMO-REQ-001', code: 'REQ-DEMO-001', title: 'Packaging materials — Q1 replenishment',
    description: 'Quarterly replenishment for Hyderabad production.', businessUnit: 'Operations',
    costCentre: 'HYD-OPS-01', currency: 'INR', requestedBy: 'Ananya Sharma',
    needByDate: '2027-02-15', justification: 'Maintain production continuity and approved safety stock.',
    status: 'draft', estimatedTotal: 142500, approvals: [],
    createdAt: '2027-01-01T09:00:00.000Z',
    lines: [
      { id: 'DEMO-L1', lineNumber: 1, itemCode: 'PKG-001', description: '5-ply corrugated cartons', category: 'Packaging', quantity: 1500, uom: 'Box', estimatedUnitPrice: 72, currency: 'INR' },
      { id: 'DEMO-L2', lineNumber: 2, itemCode: 'PKG-002', description: 'Protective inserts', category: 'Packaging', quantity: 3000, uom: 'Piece', estimatedUnitPrice: 11.5, currency: 'INR' },
    ],
  },
];

const money = (amount: number, currency: string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);

export function RequisitionsView({ environmentScope, onNotify }: { environmentScope: EnvironmentScope; onNotify: (message: string, type?: 'success' | 'info' | 'warning') => void }) {
  const isSandbox = environmentScope !== 'operational';
  const [rows, setRows] = useState<Requisition[]>(isSandbox ? DEMO_REQUISITIONS : []);
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [selected, setSelected] = useState<Requisition | null>(null);
  const [title, setTitle] = useState('');
  const [businessUnit, setBusinessUnit] = useState('');
  const [costCentre, setCostCentre] = useState('');
  const [requestedBy, setRequestedBy] = useState('');
  const [needByDate, setNeedByDate] = useState('');
  const [justification, setJustification] = useState('');
  const [lineItems, setLineItems] = useState<RequisitionFormLine[]>([{ description: '', quantity: '1', uom: 'Each', unitPrice: '0' }]);
  const updateLine = (index: number, field: keyof RequisitionFormLine, value: string) => setLineItems(current => current.map((line, i) => i === index ? { ...line, [field]: value } : line));

  const load = async () => {
    if (isSandbox) { setRows(DEMO_REQUISITIONS); return; }
    setLoading(true);
    try {
      const response = await fetch('/api/requisitions?limit=50&offset=0', {
        credentials: 'include',
        headers: { 'x-procureiq-env': 'operational' },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Unable to load requisitions.');
      setRows(Array.isArray(payload.requisitions) ? payload.requisitions : []);
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Unable to load requisitions.', 'warning');
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(); }, [environmentScope]);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    const lines = lineItems.map(line => ({
      description: line.description.trim(), quantity: Number(line.quantity), uom: line.uom.trim(),
      estimatedUnitPrice: Number(line.unitPrice), currency: 'INR',
    }));
    if (!title.trim() || !businessUnit.trim() || !costCentre.trim() || !requestedBy.trim() || !needByDate || !justification.trim() ||
        lines.length < 1 || lines.length > 200 ||
        lines.some(line => !line.description || !line.uom || !Number.isFinite(line.quantity) || line.quantity <= 0 ||
          !Number.isFinite(line.estimatedUnitPrice) || line.estimatedUnitPrice < 0)) {
      onNotify('Complete all required fields and enter valid descriptions, quantities, units and estimated prices for every line.', 'warning'); return;
    }
    const body = { title, businessUnit, costCentre, requestedBy, needByDate, justification, currency: 'INR', lines };
    if (isSandbox) {
      const demo: Requisition = {
        id: `DEMO-REQ-${Date.now()}`, code: `REQ-DEMO-${String(rows.length + 1).padStart(3, '0')}`,
        title, description: '', businessUnit, costCentre, currency: 'INR', requestedBy, needByDate,
        justification, status: 'draft', estimatedTotal: lines.reduce((sum, line) => sum + line.quantity * line.estimatedUnitPrice, 0),
        createdAt: new Date().toISOString(), lines: lines.map((line, index) => ({ ...line, itemCode: '', category: '', id: `DEMO-LINE-${Date.now()}-${index + 1}`, lineNumber: index + 1 })),
      };
      setRows((current) => [demo, ...current]); setSelected(demo);
      onNotify('Demo requisition created locally. No production data or external system was contacted.', 'success');
    } else {
      try {
        const response = await fetch('/api/requisitions', {
          method: 'POST', credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-procureiq-env': 'operational' },
          body: JSON.stringify(body),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Unable to create requisition.');
        setRows((current) => [payload.requisition, ...current]); setSelected(payload.requisition);
        onNotify('Requisition saved to the MySource database.', 'success');
      } catch (error) {
        onNotify(error instanceof Error ? error.message : 'Unable to create requisition.', 'warning'); return;
      }
    }
    setShowForm(false); setTitle(''); setBusinessUnit(''); setCostCentre(''); setRequestedBy('');
    setNeedByDate(''); setJustification(''); setLineItems([{ description: '', quantity: '1', uom: 'Each', unitPrice: '0' }]);
  };

  const decideApproval = async (row: Requisition, decision: 'approve' | 'reject') => {
    if (isSandbox) {
      const next = (row.approvals || []).find(stage => stage.status === 'pending');
      if (!next) return;
      const approvals = (row.approvals || []).map(stage => stage.id === next.id ? { ...stage, status: decision === 'approve' ? 'approved' : 'rejected', approverIdentity: 'Demo approver', decidedAt: new Date().toISOString(), comment: 'Sandbox decision' } : stage);
      const status = decision === 'reject' ? 'rejected' : approvals.every(stage => stage.status === 'approved') ? 'approved' : 'in_review';
      const updated = { ...row, approvals, status };
      setRows(current => current.map(item => item.id === row.id ? updated : item)); setSelected(updated);
      onNotify('Approval decision simulated locally. No production approval was recorded.', 'success'); return;
    }
    try {
      const response = await fetch(`/api/requisitions/${encodeURIComponent(row.id)}/approvals`, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-procureiq-env': 'operational' },
        body: JSON.stringify({ decision }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Unable to record approval decision.');
      setRows(current => current.map(item => item.id === row.id ? payload.requisition : item));
      setSelected(payload.requisition);
      onNotify(decision === 'approve' ? 'Approval decision recorded.' : 'Requisition rejected and workflow stopped.', 'success');
    } catch (error) { onNotify(error instanceof Error ? error.message : 'Unable to record approval decision.', 'warning'); }
  };

  const convertToRfx = async (row: Requisition) => {
    if (row.status !== 'approved') {
      onNotify('Only fully approved requisitions can be converted to an RFx event.', 'warning'); return;
    }
    if (isSandbox) {
      const rfxEventId = `DEMO-RFX-${row.id}`;
      const updated = { ...row, status: 'converted_to_rfx', rfxConversionStatus: 'completed' as const, rfxEventId, rfxConvertedAt: new Date().toISOString() };
      setRows(current => current.map(item => item.id === row.id ? updated : item)); setSelected(updated);
      onNotify(`Sandbox RFx ${rfxEventId} created locally with ${row.lines.length} line items. No suppliers were contacted.`, 'success'); return;
    }
    try {
      const response = await fetch(`/api/requisitions/${encodeURIComponent(row.id)}/convert-to-rfx`, {
        method: 'POST', credentials: 'include', headers: { 'x-procureiq-env': 'operational' },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Unable to convert requisition to RFx.');
      setRows(current => current.map(item => item.id === row.id ? payload.requisition : item));
      setSelected(payload.requisition);
      onNotify(`RFx ${payload.rfx.id} created from ${row.code}. Supplier invitations were not sent.`, 'success');
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Unable to convert requisition to RFx.', 'warning');
    }
  };

  const submit = async (row: Requisition) => {
    if (isSandbox) {
      const updated = { ...row, status: 'in_review', approvals: [{ id: `${row.id}-AP1`, stageOrder: 1, requiredRole: 'procurement_head', status: 'pending' }, { id: `${row.id}-AP2`, stageOrder: 2, requiredRole: 'finance_controller', status: 'pending' }] };
      setRows((current) => current.map((item) => item.id === row.id ? updated : item));
      setSelected(updated);
      onNotify('Demo requisition entered a simulated two-stage approval workflow. No production approval or ERP transaction was triggered.', 'success'); return;
    }
    try {
      const response = await fetch(`/api/requisitions/${encodeURIComponent(row.id)}/submit`, {
        method: 'POST', credentials: 'include', headers: { 'x-procureiq-env': 'operational' },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || payload?.message || 'Unable to submit requisition.');
      setRows((current) => current.map((item) => item.id === row.id ? payload.requisition : item));
      setSelected(payload.requisition);
      onNotify('Requisition submitted for approval review. It has not been approved.', 'success');
    } catch (error) { onNotify(error instanceof Error ? error.message : 'Unable to submit requisition.', 'warning'); }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#6161F5]"><ClipboardList className="w-3.5 h-3.5" /> Procurement intake</div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#18181B]">Requisitions</h1>
          <p className="mt-1 text-sm text-slate-500">Capture business demand before sourcing, evaluation and downstream purchasing.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium ${isSandbox ? 'bg-violet-50 text-violet-700' : 'bg-emerald-50 text-emerald-700'}`}>
            {isSandbox ? <FlaskConical className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            {isSandbox ? 'Sandbox simulation' : 'Operational records'}
          </span>
          <button onClick={() => void load()} className="rounded-md border border-slate-200 p-2 text-slate-600 hover:bg-slate-50" title="Refresh"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
          <button onClick={() => setShowForm(true)} className="inline-flex items-center gap-2 rounded-md bg-[#6161F5] px-3 py-2 text-sm font-medium text-white hover:bg-[#5050df]"><Plus className="h-4 w-4" /> New requisition</button>
        </div>
      </div>

      {isSandbox && <div className="flex gap-2 rounded-lg border border-violet-200 bg-violet-50 p-3 text-xs text-violet-900"><FlaskConical className="h-4 w-4 shrink-0" /><span>Interactive demo data is stored in this browser session only. It does not call the requisition API or any connector.</span></div>}
      {!isSandbox && rows.length === 0 && !loading && <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><AlertCircle className="h-4 w-4 shrink-0" /><span>No requisitions returned. Confirm your authenticated organisation membership and that migration 0003 has been applied to the MySource database.</span></div>}

      <div className="grid grid-cols-1 xl:grid-cols-[1.25fr_0.75fr] gap-5">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3"><div className="text-sm font-semibold text-slate-800">Requisition register</div><div className="text-xs text-slate-500">{rows.length} records</div></div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Requisition</th><th className="px-4 py-3">Requester / BU</th><th className="px-4 py-3">Need by</th><th className="px-4 py-3">Estimate</th><th className="px-4 py-3">Status</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => <tr key={row.id} onClick={() => setSelected(row)} className={`cursor-pointer hover:bg-slate-50 ${selected?.id === row.id ? 'bg-indigo-50/50' : ''}`}>
                  <td className="px-4 py-3"><div className="font-semibold text-slate-800">{row.title}</div><div className="mt-1 text-[10px] text-slate-400">{row.code}</div></td>
                  <td className="px-4 py-3"><div className="text-slate-700">{row.requestedBy}</div><div className="mt-1 text-[10px] text-slate-400">{row.businessUnit}</div></td>
                  <td className="px-4 py-3 text-slate-600">{row.needByDate}</td>
                  <td className="px-4 py-3 font-medium text-slate-700">{money(row.estimatedTotal, row.currency)}</td>
                  <td className="px-4 py-3"><span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-medium capitalize text-slate-600">{row.status.replace(/_/g, ' ')}</span></td>
                </tr>)}
                {rows.length === 0 && <tr><td colSpan={5} className="px-4 py-12 text-center text-slate-400">{loading ? 'Loading requisitions…' : 'No requisitions yet. Create the first request.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          {selected ? <>
            <div className="flex items-start justify-between gap-3"><div><div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Requisition detail</div><h2 className="mt-1 text-base font-semibold text-slate-900">{selected.title}</h2><p className="mt-1 text-xs text-slate-500">{selected.code}</p></div><span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] capitalize text-slate-600">{selected.status.replace(/_/g, ' ')}</span></div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-xs"><div><div className="text-slate-400">Business unit</div><div className="mt-1 font-medium text-slate-700">{selected.businessUnit}</div></div><div><div className="text-slate-400">Cost centre</div><div className="mt-1 font-medium text-slate-700">{selected.costCentre}</div></div><div><div className="text-slate-400">Requester</div><div className="mt-1 font-medium text-slate-700">{selected.requestedBy}</div></div><div><div className="text-slate-400">Need by</div><div className="mt-1 font-medium text-slate-700">{selected.needByDate}</div></div></div>
            <div className="mt-5 border-t border-slate-100 pt-4"><div className="text-xs font-semibold text-slate-800">Requested lines</div><div className="mt-2 space-y-2">{selected.lines.map((line, index) => <div key={line.id || index} className="rounded-lg bg-slate-50 p-3 text-xs"><div className="font-medium text-slate-800">{line.description}</div><div className="mt-1 text-slate-500">{line.quantity} {line.uom} × {money(line.estimatedUnitPrice, line.currency)}</div></div>)}</div></div>
            {selected.approvals && selected.approvals.length > 0 && <div className="mt-4 border-t border-slate-100 pt-4"><div className="text-xs font-semibold text-slate-800">Approval workflow</div><div className="mt-2 space-y-2">{selected.approvals.map(stage => <div key={stage.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs"><div><div className="font-medium capitalize text-slate-700">{stage.requiredRole.replace(/_/g, ' ')}</div>{stage.approverIdentity && <div className="mt-0.5 text-[10px] text-slate-400">Decided by {stage.approverIdentity}</div>}</div><span className="rounded-full bg-white px-2 py-1 text-[10px] capitalize text-slate-600">{stage.status}</span></div>)}</div></div>}
            {selected.rfxEventId && <div className="mt-3 rounded-lg border border-indigo-100 bg-indigo-50/50 p-3 text-xs"><div className="font-semibold text-indigo-900">Linked RFx event</div><div className="mt-1 font-mono text-indigo-700">{selected.rfxEventId}</div><div className="mt-1 text-indigo-600">Conversion status: {selected.rfxConversionStatus || 'completed'}</div></div>}
            <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-4"><div><div className="text-[10px] text-slate-400">Estimated total</div><div className="mt-1 text-lg font-semibold text-slate-900">{money(selected.estimatedTotal, selected.currency)}</div></div><div className="flex gap-2">{selected.status === 'draft' && <button onClick={() => void submit(selected)} className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white"><Send className="h-3.5 w-3.5" /> Submit</button>}{selected.status === 'in_review' && selected.approvals?.some(stage => stage.status === 'pending') && <><button onClick={() => void decideApproval(selected, 'reject')} className="rounded-md border border-rose-200 px-3 py-2 text-xs font-medium text-rose-700">Reject</button><button onClick={() => void decideApproval(selected, 'approve')} className="rounded-md bg-emerald-700 px-3 py-2 text-xs font-medium text-white">Approve current stage</button></>}{selected.status === 'approved' && <button onClick={() => void convertToRfx(selected)} className="rounded-md bg-[#6161F5] px-3 py-2 text-xs font-semibold text-white">Convert to RFx</button>}</div></div>
          </> : <div className="flex min-h-[300px] flex-col items-center justify-center text-center"><ClipboardList className="h-8 w-8 text-slate-300" /><div className="mt-3 text-sm font-medium text-slate-700">Select a requisition</div><p className="mt-1 max-w-xs text-xs text-slate-400">Review request details, line items and lifecycle status here.</p></div>}
        </div>
      </div>

      {showForm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"><form onSubmit={create} className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-2xl">
        <div className="flex items-center justify-between"><div><h2 className="text-lg font-semibold text-slate-900">Create requisition</h2><p className="mt-1 text-xs text-slate-500">Capture the demand and its commercial estimate.</p></div><button type="button" onClick={() => setShowForm(false)} className="rounded-md p-2 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button></div>
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-600 sm:col-span-2">Title *<input required value={title} onChange={e => setTitle(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" placeholder="e.g. Packaging materials replenishment" /></label>
          <label className="text-xs text-slate-600">Business unit *<input required value={businessUnit} onChange={e => setBusinessUnit(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
          <label className="text-xs text-slate-600">Cost centre *<input required value={costCentre} onChange={e => setCostCentre(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
          <label className="text-xs text-slate-600">Requested by *<input required value={requestedBy} onChange={e => setRequestedBy(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
          <label className="text-xs text-slate-600">Need-by date *<input required type="date" value={needByDate} onChange={e => setNeedByDate(e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
          <label className="text-xs text-slate-600 sm:col-span-2">Justification *<textarea required value={justification} onChange={e => setJustification(e.target.value)} rows={2} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
          <div className="sm:col-span-2 border-t border-slate-100 pt-3">
            <div className="flex items-center justify-between"><div className="text-xs font-semibold text-slate-800">Requisition line items ({lineItems.length})</div><button type="button" disabled={lineItems.length >= 200} onClick={() => setLineItems(current => [...current, { description: '', quantity: '1', uom: 'Each', unitPrice: '0' }])} className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40">+ Add line</button></div>
            <div className="mt-3 space-y-3">{lineItems.map((line, index) => <div key={index} className="rounded-lg border border-slate-200 p-3">
              <div className="mb-2 flex items-center justify-between"><div className="text-[11px] font-semibold text-slate-500">Line {index + 1}</div>{lineItems.length > 1 && <button type="button" onClick={() => setLineItems(current => current.filter((_, i) => i !== index))} className="text-[11px] text-rose-600">Remove line</button>}</div>
              <div className="grid grid-cols-2 gap-3"><label className="col-span-2 text-xs text-slate-600">Description *<input required value={line.description} onChange={e => updateLine(index, 'description', e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
              <label className="text-xs text-slate-600">Quantity *<input required type="number" min="0.0001" step="any" value={line.quantity} onChange={e => updateLine(index, 'quantity', e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
              <label className="text-xs text-slate-600">Unit of measure *<input required value={line.uom} onChange={e => updateLine(index, 'uom', e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label>
              <label className="col-span-2 text-xs text-slate-600">Estimated unit price (INR) *<input required type="number" min="0" step="any" value={line.unitPrice} onChange={e => updateLine(index, 'unitPrice', e.target.value)} className="mt-1 w-full rounded-md border border-slate-200 px-3 py-2 text-sm" /></label></div>
            </div>)}</div>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setShowForm(false)} className="rounded-md border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600">Cancel</button><button type="submit" className="rounded-md bg-[#6161F5] px-4 py-2 text-xs font-semibold text-white">Save requisition</button></div>
      </form></div>}
    </div>
  );
}
