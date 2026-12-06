'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { toast } from 'sonner';
import { Users, Award, Tag, Plus, Search, Gift } from 'lucide-react';
import { OwnerPageShell } from '@/components/owner/OwnerPageShell';

export default function CrmAndLoyaltyPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'customers' | 'campaigns'>('customers');
  const [search, setSearch] = useState('');
  const [showCustModal, setShowCustModal] = useState(false);
  const [showCampModal, setShowCampModal] = useState(false);

  const [custForm, setCustForm] = useState({ name: '', phone: '', email: '', address: '', preferences: '', marketingConsent: false });
  const [campForm, setCampForm] = useState({ name: '', type: 'PERCENT', value: '10', minOrder: '0', startTime: '', endTime: '' });

  const { data: custData } = useQuery({
    queryKey: ['rms-customers', search],
    queryFn: async () => (await api.get(`/rms/customers?search=${encodeURIComponent(search)}`)).data.data,
  });

  const { data: campData } = useQuery({
    queryKey: ['rms-campaigns'],
    queryFn: async () => (await api.get('/rms/campaigns')).data.data,
    enabled: tab === 'campaigns',
  });

  const saveCustMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/customers', custForm)).data,
    onSuccess: () => {
      toast.success('Customer saved');
      setShowCustModal(false);
      setCustForm({ name: '', phone: '', email: '', address: '', preferences: '', marketingConsent: false });
      qc.invalidateQueries({ queryKey: ['rms-customers'] });
    },
  });

  const pointsMutation = useMutation({
    mutationFn: async ({ id, points }: { id: string; points: number }) =>
      (await api.post(`/rms/customers/${id}/points`, { points })).data,
    onSuccess: () => {
      toast.success('Loyalty points updated');
      qc.invalidateQueries({ queryKey: ['rms-customers'] });
    },
  });

  const saveCampMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/campaigns', campForm)).data,
    onSuccess: () => {
      toast.success('Promotional campaign created');
      setShowCampModal(false);
      qc.invalidateQueries({ queryKey: ['rms-campaigns'] });
    },
  });

  const toggleCampMutation = useMutation({
    mutationFn: async (id: string) => (await api.patch(`/rms/campaigns/${id}/toggle`)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rms-campaigns'] }),
  });

  const customers = custData?.customers || [];
  const campaigns = campData?.campaigns || [];

  return (
    <OwnerPageShell title="CRM & Loyalty">
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">CRM, Loyalty & Promotions</h1>
          <p className="text-sm text-muted-foreground">Customer profiles, loyalty tiers, points & promotional campaigns.</p>
        </div>
        {tab === 'customers' ? (
          <button onClick={() => setShowCustModal(true)} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium inline-flex items-center gap-1.5">
            <Plus className="w-4 h-4" /> Add Customer
          </button>
        ) : (
          <button onClick={() => setShowCampModal(true)} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium inline-flex items-center gap-1.5">
            <Plus className="w-4 h-4" /> New Campaign
          </button>
        )}
      </div>

      <div className="flex gap-2 border-b border-border pb-2">
        <button onClick={() => setTab('customers')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'customers' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          <Users className="w-4 h-4" /> Customers & Loyalty
        </button>
        <button onClick={() => setTab('campaigns')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'campaigns' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          <Gift className="w-4 h-4" /> Discount Campaigns
        </button>
      </div>

      {tab === 'customers' && (
        <div className="space-y-4">
          <div className="relative max-w-sm">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input placeholder="Search by name or phone..." value={search} onChange={(e) => setSearch(e.target.value)} className="w-full pl-9 pr-3 py-2 rounded-xl border border-input bg-card text-sm" />
          </div>

          <div className="bg-card border border-border rounded-2xl overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 border-b border-border text-left">
                <tr>
                  <th className="p-3 font-medium">Customer</th>
                  <th className="p-3 font-medium">Tier</th>
                  <th className="p-3 font-medium">Orders / LTV</th>
                  <th className="p-3 font-medium">Loyalty Points</th>
                  <th className="p-3 font-medium text-right">Points Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {customers.map((c: any) => (
                  <tr key={c.id}>
                    <td className="p-3">
                      <div className="font-medium">{c.name}</div>
                      <div className="text-xs text-muted-foreground">{c.phone} {c.email ? `• ${c.email}` : ''}</div>
                    </td>
                    <td className="p-3">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-500/10 text-amber-600">
                        <Award className="w-3 h-3" /> {c.tier}
                      </span>
                    </td>
                    <td className="p-3 text-xs">{c.totalOrders} orders • ₹{c.totalSpent.toFixed(0)}</td>
                    <td className="p-3 font-bold text-brand-500">{c.loyaltyPoints} pts</td>
                    <td className="p-3 text-right space-x-1.5">
                      <button onClick={() => pointsMutation.mutate({ id: c.id, points: 50 })} className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 text-xs font-medium">+50 pts</button>
                      <button onClick={() => pointsMutation.mutate({ id: c.id, points: -50 })} className="px-2.5 py-1 rounded-lg bg-muted text-xs font-medium">-50 pts</button>
                    </td>
                  </tr>
                ))}
                {customers.length === 0 && (
                  <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No customer profiles yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'campaigns' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {campaigns.map((cp: any) => (
            <div key={cp.id} className="bg-card border border-border rounded-2xl p-4 space-y-2">
              <div className="flex justify-between items-start">
                <div>
                  <h3 className="font-bold">{cp.name}</h3>
                  <p className="text-xs text-muted-foreground">{cp.type} • Value: {cp.type === 'PERCENT' ? `${cp.value}%` : `₹${cp.value}`}</p>
                </div>
                <button
                  onClick={() => toggleCampMutation.mutate(cp.id)}
                  className={`text-xs px-2.5 py-1 rounded-full font-medium ${cp.isActive ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'}`}
                >
                  {cp.isActive ? 'Active' : 'Paused'}
                </button>
              </div>
              {cp.startTime && cp.endTime && (
                <div className="text-xs text-amber-600">Happy Hour: {cp.startTime} – {cp.endTime}</div>
              )}
            </div>
          ))}
          {campaigns.length === 0 && (
            <div className="col-span-full bg-card border border-border rounded-2xl p-10 text-center text-muted-foreground">No promotional campaigns yet.</div>
          )}
        </div>
      )}

      {showCustModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Add / Update Customer</h3>
            <input placeholder="Name *" value={custForm.name} onChange={(e) => setCustForm({ ...custForm, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Phone *" value={custForm.phone} onChange={(e) => setCustForm({ ...custForm, phone: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Email" value={custForm.email} onChange={(e) => setCustForm({ ...custForm, email: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Preferences / Allergies" value={custForm.preferences} onChange={(e) => setCustForm({ ...custForm, preferences: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={custForm.marketingConsent} onChange={(e) => setCustForm({ ...custForm, marketingConsent: e.target.checked })} />
              Consent to promotional messages
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowCustModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => saveCustMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save</button>
            </div>
          </div>
        </div>
      )}

      {showCampModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Create Promotional Campaign</h3>
            <input placeholder="Campaign Name *" value={campForm.name} onChange={(e) => setCampForm({ ...campForm, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <select value={campForm.type} onChange={(e) => setCampForm({ ...campForm, type: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              <option value="PERCENT">Percentage Discount</option>
              <option value="FLAT">Flat Discount</option>
              <option value="HAPPY_HOUR">Happy Hour</option>
              <option value="BOGO">Buy One Get One</option>
              <option value="FIRST_ORDER">First Order Offer</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input type="number" placeholder="Value" value={campForm.value} onChange={(e) => setCampForm({ ...campForm, value: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <input type="number" placeholder="Min Order ₹" value={campForm.minOrder} onChange={(e) => setCampForm({ ...campForm, minOrder: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowCampModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => saveCampMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Create</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </OwnerPageShell>
  );
}
