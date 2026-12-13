'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { toast } from 'sonner';
import { Printer, Plug, Plus, CheckCircle2, AlertCircle, TestTube2 } from 'lucide-react';
import { ThemeToggle } from '@/components/ThemeToggle';
import { OwnerPageShell } from '@/components/owner/OwnerPageShell';
import { UrbanPiperPanel } from '@/components/owner/UrbanPiperPanel';

export default function HardwareAndIntegrationsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'urbanpiper' | 'integrations' | 'printers' | 'logs'>('urbanpiper');
  const [showPrinterModal, setShowPrinterModal] = useState(false);
  const [editingProv, setEditingProv] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [printerForm, setPrinterForm] = useState({ name: '', type: 'THERMAL_RECEIPT', paperSize: '80mm', connectionType: 'BROWSER_PRINT', ipAddress: '', stationCode: 'MAIN_KITCHEN' });

  const { data: intData } = useQuery({
    queryKey: ['rms-integrations'],
    queryFn: async () => (await api.get('/rms/integrations')).data.data,
  });

  const { data: printerData } = useQuery({
    queryKey: ['rms-printers'],
    queryFn: async () => (await api.get('/rms/printers')).data.data,
    enabled: tab === 'printers',
  });

  const saveIntMutation = useMutation({
    mutationFn: async () => (await api.put(`/rms/integrations/${editingProv}`, {
      isEnabled: true,
      credentials: { apiKey: apiKeyInput },
      webhookSecret: webhookSecretInput || undefined,
    })).data,
    onSuccess: () => {
      toast.success('Credentials saved (run Test Connection to verify)');
      setEditingProv(null);
      setApiKeyInput('');
      setWebhookSecretInput('');
      qc.invalidateQueries({ queryKey: ['rms-integrations'] });
    },
  });

  const testIntMutation = useMutation({
    mutationFn: async (provider: string) => (await api.post(`/rms/integrations/${provider}/test`)).data,
    onSuccess: (_d, provider) => {
      toast.success(`${provider} connection verified!`);
      qc.invalidateQueries({ queryKey: ['rms-integrations'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Connection test failed'),
  });

  const simulateOrderMutation = useMutation({
    mutationFn: async (provider: string) => (await api.post(`/rms/integrations/${provider}/simulate-order`, {})).data,
    onSuccess: (_d, provider) => {
      toast.success(`Simulated ${provider} order sent! Check Live Orders.`);
      qc.invalidateQueries({ queryKey: ['rms-integrations'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Failed to simulate order'),
  });

  const createPrinterMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/printers', printerForm)).data,
    onSuccess: () => {
      toast.success('Printer configured');
      setShowPrinterModal(false);
      qc.invalidateQueries({ queryKey: ['rms-printers'] });
    },
  });

  const testPrinterMutation = useMutation({
    mutationFn: async (id: string) => (await api.post(`/rms/printers/${id}/test`)).data,
    onSuccess: () => {
      toast.success('Test print signal sent');
      qc.invalidateQueries({ queryKey: ['rms-printers'] });
    },
  });

  return (
    <OwnerPageShell title="Printers & Integrations">
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Hardware & Third-Party Integrations</h1>
          <p className="text-sm text-muted-foreground">Thermal/KOT printers, Zomato/Swiggy adapters, payment gateways & messaging APIs.</p>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle size="sm" />
          {tab === 'printers' && (
            <button onClick={() => setShowPrinterModal(true)} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium inline-flex items-center gap-1.5">
              <Plus className="w-4 h-4" /> Add Printer
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-2 border-b border-border pb-2 flex-wrap">
        <button onClick={() => setTab('urbanpiper')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'urbanpiper' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          <Plug className="w-4 h-4" /> UrbanPiper (Zomato / Swiggy)
        </button>
        <button onClick={() => setTab('integrations')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'integrations' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          <Plug className="w-4 h-4" /> Third-Party APIs
        </button>
        <button onClick={() => setTab('printers')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'printers' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          <Printer className="w-4 h-4" /> Printers & Hardware
        </button>
        <button onClick={() => setTab('logs')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'logs' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          Integration Logs
        </button>
      </div>

      {tab === 'urbanpiper' && <UrbanPiperPanel />}

      {tab === 'integrations' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {(intData?.integrations || []).map((intg: any) => (
            <div key={intg.provider} className="bg-card border border-border rounded-2xl p-5 space-y-3">
              <div className="flex justify-between items-start">
                <div>
                  <h3 className="font-bold">{intg.provider.replace('_', ' ')}</h3>
                  <p className="text-xs text-muted-foreground">
                    {intg.credentialsMasked?.apiKey ? `Key: ${intg.credentialsMasked.apiKey}` : 'Not configured'}
                  </p>
                </div>
                <span className={`inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full font-medium ${intg.isConnected ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'}`}>
                  {intg.isConnected ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                  {intg.isConnected ? 'Connected' : 'Disconnected'}
                </span>
              </div>
              <div className="flex gap-2 pt-1">
                <button onClick={() => setEditingProv(intg.provider)} className="flex-1 py-1.5 rounded-xl border border-border text-xs font-medium">Configure</button>
                <button onClick={() => testIntMutation.mutate(intg.provider)} className="flex-1 py-1.5 rounded-xl bg-brand-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1">
                  <TestTube2 className="w-3.5 h-3.5" /> Test
                </button>
              </div>
              {intg.webhookPath && (
                <div className="pt-2 border-t border-border/60 space-y-2">
                  <p className="text-[10px] font-mono text-muted-foreground break-all">
                    Webhook: {intg.webhookPath}
                  </p>
                  <button
                    onClick={() => simulateOrderMutation.mutate(intg.provider)}
                    disabled={simulateOrderMutation.isPending}
                    className="w-full py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors disabled:opacity-60"
                  >
                    Simulate Live {intg.provider === 'ZOMATO' ? 'Zomato' : 'Swiggy'} Order
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === 'printers' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {(printerData?.printers || []).map((p: any) => (
            <div key={p.id} className="bg-card border border-border rounded-2xl p-5 space-y-3">
              <div className="flex justify-between items-start">
                <div>
                  <h3 className="font-bold">{p.name}</h3>
                  <p className="text-xs text-muted-foreground">{p.type} • {p.paperSize} • {p.connectionType}</p>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600">{p.status}</span>
              </div>
              <button onClick={() => testPrinterMutation.mutate(p.id)} className="w-full py-2 rounded-xl border border-border text-xs font-medium">Send Test Print</button>
            </div>
          ))}
          {(!printerData?.printers || printerData.printers.length === 0) && (
            <div className="col-span-full bg-card border border-border rounded-2xl p-10 text-center text-muted-foreground">No printers configured yet.</div>
          )}
        </div>
      )}

      {tab === 'logs' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr><th className="p-3">Time</th><th className="p-3">Provider</th><th className="p-3">Endpoint</th><th className="p-3">Status</th><th className="p-3">Message</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(intData?.logs || []).map((l: any) => (
                <tr key={l.id}>
                  <td className="p-3 text-muted-foreground">{new Date(l.createdAt).toLocaleString()}</td>
                  <td className="p-3 font-medium">{l.provider}</td>
                  <td className="p-3 font-mono">{l.endpoint}</td>
                  <td className="p-3">{l.statusCode || '—'}</td>
                  <td className="p-3 text-destructive">{l.errorMessage || 'OK'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editingProv && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Configure {editingProv}</h3>
            <input placeholder="API Key / Client ID *" value={apiKeyInput} onChange={(e) => setApiKeyInput(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Webhook Secret (Optional)" value={webhookSecretInput} onChange={(e) => setWebhookSecretInput(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setEditingProv(null)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => saveIntMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save Keys</button>
            </div>
          </div>
        </div>
      )}

      {showPrinterModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Add Printer</h3>
            <input placeholder="Printer Name *" value={printerForm.name} onChange={(e) => setPrinterForm({ ...printerForm, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="grid grid-cols-2 gap-2">
              <select value={printerForm.type} onChange={(e) => setPrinterForm({ ...printerForm, type: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm">
                <option value="THERMAL_RECEIPT">Thermal Receipt</option><option value="KITCHEN_KOT">Kitchen KOT</option><option value="BARCODE">Barcode</option>
              </select>
              <select value={printerForm.paperSize} onChange={(e) => setPrinterForm({ ...printerForm, paperSize: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm">
                <option value="80mm">80mm</option><option value="58mm">58mm</option><option value="A4">A4</option>
              </select>
            </div>
            <select value={printerForm.connectionType} onChange={(e) => setPrinterForm({ ...printerForm, connectionType: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              <option value="BROWSER_PRINT">Browser Print</option><option value="NETWORK_IP">Network IP (Local Agent)</option><option value="USB_AGENT">USB Local Agent</option>
            </select>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowPrinterModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => createPrinterMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save Printer</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </OwnerPageShell>
  );
}
