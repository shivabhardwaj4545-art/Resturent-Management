'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { toast } from 'sonner';
import {
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  UploadCloud,
  Store,
  Webhook,
  Power,
  KeyRound,
} from 'lucide-react';

interface UrbanPiperStoreRow {
  id: string;
  refId: string;
  upStoreId: string | null;
  name: string;
  city: string;
  address: string;
  contactPhone: string;
  syncStatus: string;
  lastSyncError: string | null;
  platformData: Array<{ platform: 'zomato' | 'swiggy'; platformStoreId: string; url?: string }>;
  liveStatusPerPlatform: Record<
    string,
    { status?: boolean | string; editable?: boolean; message?: string | null; action?: string }
  >;
}

interface UrbanPiperEventRow {
  id: string;
  eventType: string;
  dedupeKey: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export function UrbanPiperPanel() {
  const qc = useQueryClient();
  const [bizId, setBizId] = useState('');
  const [apiUsername, setApiUsername] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [env, setEnv] = useState<'SANDBOX' | 'PRODUCTION'>('SANDBOX');
  const [publicBaseUrl, setPublicBaseUrl] = useState(
    typeof window !== 'undefined' ? window.location.origin.replace(':3001', ':4000') : '',
  );
  const [rotatedToken, setRotatedToken] = useState<string | null>(null);

  const [storeForm, setStoreForm] = useState({
    refId: '',
    name: '',
    city: '',
    address: '',
    contactPhone: '',
    zomatoStoreId: '',
    zomatoUrl: '',
    swiggyStoreId: '',
    swiggyUrl: '',
  });

  const { data } = useQuery({
    queryKey: ['urbanpiper-status'],
    queryFn: async () => (await api.get('/rms/urbanpiper/status')).data.data,
  });

  const saveAccount = useMutation({
    mutationFn: async () =>
      (await api.put('/rms/urbanpiper/account', { bizId, apiUsername, apiKey, env })).data,
    onSuccess: () => {
      toast.success('UrbanPiper credentials encrypted and saved');
      setApiKey('');
      qc.invalidateQueries({ queryKey: ['urbanpiper-status'] });
    },
    onError: (err: { response?: { data?: { error?: string } } }) =>
      toast.error(err?.response?.data?.error || 'Failed to save UrbanPiper account'),
  });

  const rotateToken = useMutation({
    mutationFn: async () => (await api.post('/rms/urbanpiper/rotate-token')).data,
    onSuccess: (res) => {
      setRotatedToken(res.data?.webhookToken || null);
      toast.success('Webhook token rotated. Re-register webhooks to apply.');
      qc.invalidateQueries({ queryKey: ['urbanpiper-status'] });
    },
  });

  const registerWebhooks = useMutation({
    mutationFn: async () =>
      (await api.post('/rms/urbanpiper/register-webhooks', { publicBaseUrl })).data,
    onSuccess: (res) => {
      const regCount = res.data?.registered?.length || 0;
      const failCount = res.data?.failed?.length || 0;
      toast.success(`Registered ${regCount} webhooks (${failCount} failed)`);
      qc.invalidateQueries({ queryKey: ['urbanpiper-status'] });
    },
    onError: (err: { response?: { data?: { error?: string } } }) =>
      toast.error(err?.response?.data?.error || 'Webhook registration failed'),
  });

  const saveStore = useMutation({
    mutationFn: async () => {
      const platformData: Array<{ platform: 'zomato' | 'swiggy'; platformStoreId: string; url: string }> = [];
      if (storeForm.zomatoStoreId.trim()) {
        platformData.push({
          platform: 'zomato',
          platformStoreId: storeForm.zomatoStoreId.trim(),
          url: storeForm.zomatoUrl.trim(),
        });
      }
      if (storeForm.swiggyStoreId.trim()) {
        platformData.push({
          platform: 'swiggy',
          platformStoreId: storeForm.swiggyStoreId.trim(),
          url: storeForm.swiggyUrl.trim(),
        });
      }
      return (
        await api.post('/rms/urbanpiper/stores', {
          refId: storeForm.refId.trim(),
          name: storeForm.name.trim(),
          city: storeForm.city.trim(),
          address: storeForm.address.trim(),
          contactPhone: storeForm.contactPhone.trim(),
          platformData,
        })
      ).data;
    },
    onSuccess: () => {
      toast.success('Store mapping saved');
      qc.invalidateQueries({ queryKey: ['urbanpiper-status'] });
    },
    onError: (err: { response?: { data?: { error?: string } } }) =>
      toast.error(err?.response?.data?.error || 'Failed to save store'),
  });

  const syncStores = useMutation({
    mutationFn: async () => (await api.post('/rms/urbanpiper/stores/sync', {})).data,
    onSuccess: () => {
      toast.success('Store sync submitted to UrbanPiper (awaiting store_creation callback)');
      qc.invalidateQueries({ queryKey: ['urbanpiper-status'] });
    },
    onError: (err: { response?: { data?: { error?: string } } }) =>
      toast.error(err?.response?.data?.error || 'Store sync failed'),
  });

  const toggleStorePlatform = useMutation({
    mutationFn: async (vars: { refId: string; platform: string; action: 'enable' | 'disable' | 'publish' }) =>
      (
        await api.post(`/rms/urbanpiper/stores/${encodeURIComponent(vars.refId)}/toggle`, {
          platforms: [vars.platform],
          action: vars.action,
          ...(vars.action === 'disable' ? { turnOnAtEpochMs: Date.now() + 60 * 60 * 1000 } : {}),
        })
      ).data,
    onSuccess: (_d, vars) => {
      toast.success(`${vars.platform.toUpperCase()} ${vars.action} sent`);
      qc.invalidateQueries({ queryKey: ['urbanpiper-status'] });
    },
    onError: (err: { response?: { data?: { error?: string } } }) =>
      toast.error(err?.response?.data?.error || 'Store toggle failed'),
  });

  const pushMenu = useMutation({
    mutationFn: async (storeRefId: string) =>
      (await api.post('/rms/urbanpiper/menu/push', { storeRefId, autoPublish: storeRefId !== '-1' })).data,
    onSuccess: (res) => {
      toast.success(`Menu push accepted (ref: ${res.data?.reference || 'queued'})`);
      qc.invalidateQueries({ queryKey: ['urbanpiper-status'] });
    },
    onError: (err: { response?: { data?: { error?: string; validationErrors?: string[] } } }) => {
      const errs = err?.response?.data?.validationErrors;
      toast.error(
        errs?.length
          ? `Validation failed: ${errs.slice(0, 2).join('; ')}`
          : err?.response?.data?.error || 'Menu push failed',
      );
    },
  });

  const account = data?.account;
  const stores: UrbanPiperStoreRow[] = data?.stores || [];
  const events: UrbanPiperEventRow[] = data?.events || [];
  const metrics = data?.metrics;

  return (
    <div className="space-y-6">
      {/* Metrics Strip */}
      {metrics && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="bg-card border border-border rounded-2xl p-4">
            <p className="text-xs text-muted-foreground">Events Received</p>
            <p className="text-xl font-bold">{metrics.eventsReceived}</p>
          </div>
          <div className="bg-card border border-border rounded-2xl p-4">
            <p className="text-xs text-muted-foreground">Events Processed</p>
            <p className="text-xl font-bold text-emerald-600">{metrics.eventsProcessed}</p>
          </div>
          <div className="bg-card border border-border rounded-2xl p-4">
            <p className="text-xs text-muted-foreground">Failed / Dead-Letter</p>
            <p className="text-xl font-bold text-destructive">{metrics.eventsFailed}</p>
          </div>
          <div className="bg-card border border-border rounded-2xl p-4">
            <p className="text-xs text-muted-foreground">Last Ack Latency</p>
            <p className="text-xl font-bold">{metrics.lastOrderAckLatencyMs} ms</p>
          </div>
        </div>
      )}

      {/* Account & Webhooks */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-card border border-border rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-bold flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-primary" /> UrbanPiper Partner Credentials
            </h3>
            {account ? (
              <span className="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 font-medium">
                <CheckCircle2 className="w-3 h-3" /> {account.env} • Biz {account.bizId}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full bg-muted text-muted-foreground">
                <AlertCircle className="w-3 h-3" /> Not Connected
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              placeholder="X-UPR-Biz-Id *"
              value={bizId}
              onChange={(e) => setBizId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
            />
            <input
              placeholder="API Username *"
              value={apiUsername}
              onChange={(e) => setApiUsername(e.target.value)}
              className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
            />
            <input
              type="password"
              placeholder="API Key * (AES-256-GCM encrypted)"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
            />
            <select
              value={env}
              onChange={(e) => setEnv(e.target.value as 'SANDBOX' | 'PRODUCTION')}
              className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
            >
              <option value="SANDBOX">SANDBOX (pos-int.urbanpiper.com)</option>
              <option value="PRODUCTION">PRODUCTION</option>
            </select>
          </div>
          <button
            onClick={() => saveAccount.mutate()}
            disabled={saveAccount.isPending || !bizId || !apiUsername || !apiKey}
            className="px-4 py-2 rounded-xl bg-brand-500 text-white text-xs font-semibold disabled:opacity-50"
          >
            Save Encrypted Credentials
          </button>
        </div>

        <div className="bg-card border border-border rounded-2xl p-5 space-y-3">
          <h3 className="font-bold flex items-center gap-2">
            <Webhook className="w-4 h-4 text-primary" /> Webhooks & Menu Push
          </h3>
          <p className="text-xs text-muted-foreground">
            Token Preview: <span className="font-mono">{account?.webhookTokenPreview || 'Not generated'}</span>
            {account?.webhookRegisteredAt && (
              <> • Registered {new Date(account.webhookRegisteredAt).toLocaleString()}</>
            )}
          </p>
          {rotatedToken && (
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs font-mono break-all">
              New x_api_token (copy now): {rotatedToken}
            </div>
          )}
          <input
            placeholder="Public Backend Base URL (https://...)"
            value={publicBaseUrl}
            onChange={(e) => setPublicBaseUrl(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => registerWebhooks.mutate()}
              disabled={!account || registerWebhooks.isPending}
              className="px-3 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Webhook className="w-3.5 h-3.5" /> Register All 12 Webhooks
            </button>
            <button
              onClick={() => rotateToken.mutate()}
              disabled={!account || rotateToken.isPending}
              className="px-3 py-2 rounded-xl border border-border text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Rotate Token
            </button>
            <button
              onClick={() => pushMenu.mutate(stores[0]?.refId || '-1')}
              disabled={!account || pushMenu.isPending}
              className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <UploadCloud className="w-3.5 h-3.5" /> Push Menu & Publish
            </button>
          </div>
        </div>
      </div>

      {/* Store & Zomato/Swiggy Outlet Mapping */}
      <div className="bg-card border border-border rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold flex items-center gap-2">
            <Store className="w-4 h-4 text-primary" /> Zomato / Swiggy Outlet Mapping
          </h3>
          <button
            onClick={() => syncStores.mutate()}
            disabled={!account || stores.length === 0 || syncStores.isPending}
            className="px-3 py-1.5 rounded-xl bg-brand-500 text-white text-xs font-semibold disabled:opacity-50"
          >
            Sync Stores to UrbanPiper
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input
            placeholder="Store Ref ID * (e.g. outlet_main)"
            value={storeForm.refId}
            onChange={(e) => setStoreForm({ ...storeForm, refId: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <input
            placeholder="Store Name *"
            value={storeForm.name}
            onChange={(e) => setStoreForm({ ...storeForm, name: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <input
            placeholder="City *"
            value={storeForm.city}
            onChange={(e) => setStoreForm({ ...storeForm, city: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <input
            placeholder="Full Address *"
            value={storeForm.address}
            onChange={(e) => setStoreForm({ ...storeForm, address: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm sm:col-span-2"
          />
          <input
            placeholder="Contact Phone *"
            value={storeForm.contactPhone}
            onChange={(e) => setStoreForm({ ...storeForm, contactPhone: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <input
            placeholder="Zomato Restaurant ID"
            value={storeForm.zomatoStoreId}
            onChange={(e) => setStoreForm({ ...storeForm, zomatoStoreId: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <input
            placeholder="Zomato Listing URL"
            value={storeForm.zomatoUrl}
            onChange={(e) => setStoreForm({ ...storeForm, zomatoUrl: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <input
            placeholder="Swiggy Store ID"
            value={storeForm.swiggyStoreId}
            onChange={(e) => setStoreForm({ ...storeForm, swiggyStoreId: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm"
          />
          <input
            placeholder="Swiggy Listing URL"
            value={storeForm.swiggyUrl}
            onChange={(e) => setStoreForm({ ...storeForm, swiggyUrl: e.target.value })}
            className="px-3 py-2 rounded-xl border border-input bg-background text-sm sm:col-span-2"
          />
          <button
            onClick={() => saveStore.mutate()}
            disabled={!account || saveStore.isPending}
            className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50"
          >
            Save Store Mapping
          </button>
        </div>

        {stores.length > 0 && (
          <div className="space-y-2 pt-2">
            {stores.map((st) => (
              <div key={st.id} className="border border-border rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-sm">
                    {st.name} <span className="font-mono text-xs text-muted-foreground">({st.refId})</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Sync: {st.syncStatus} {st.upStoreId ? `• UP ID: ${st.upStoreId}` : ''}
                    {st.lastSyncError ? ` • Error: ${st.lastSyncError}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(['zomato', 'swiggy'] as const).map((plat) => {
                    const live = st.liveStatusPerPlatform?.[plat];
                    const editable = live?.editable !== false;
                    return (
                      <div key={plat} className="flex items-center gap-1.5 bg-muted/40 px-2.5 py-1 rounded-lg text-xs">
                        <span className="uppercase font-bold">{plat}</span>
                        {!editable ? (
                          <span className="text-destructive font-medium">
                            Disabled by {plat} (contact aggregator)
                          </span>
                        ) : (
                          <>
                            <button
                              onClick={() => toggleStorePlatform.mutate({ refId: st.refId, platform: plat, action: 'enable' })}
                              className="px-2 py-0.5 rounded bg-emerald-600 text-white inline-flex items-center gap-1"
                            >
                              <Power className="w-3 h-3" /> ON
                            </button>
                            <button
                              onClick={() => toggleStorePlatform.mutate({ refId: st.refId, platform: plat, action: 'disable' })}
                              className="px-2 py-0.5 rounded bg-rose-600 text-white"
                            >
                              OFF (1h)
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Event Log */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-border font-bold text-sm">UrbanPiper Webhook Event Log</div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">Event</th>
                <th className="p-3">Status</th>
                <th className="p-3">Attempts</th>
                <th className="p-3">Error</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td className="p-3 text-muted-foreground">{new Date(ev.createdAt).toLocaleString()}</td>
                  <td className="p-3 font-mono font-medium">{ev.eventType}</td>
                  <td className="p-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        ev.status === 'PROCESSED'
                          ? 'bg-emerald-500/10 text-emerald-600'
                          : ev.status === 'FAILED'
                            ? 'bg-destructive/10 text-destructive'
                            : 'bg-amber-500/10 text-amber-600'
                      }`}
                    >
                      {ev.status}
                    </span>
                  </td>
                  <td className="p-3">{ev.attempts}</td>
                  <td className="p-3 text-destructive">{ev.lastError || '—'}</td>
                </tr>
              ))}
              {events.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-muted-foreground">
                    No UrbanPiper webhook events received yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
