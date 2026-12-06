'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { toast } from 'sonner';
import { CalendarClock, Truck, Plus, CheckCircle2, XCircle, UserCheck } from 'lucide-react';
import { OwnerPageShell } from '@/components/owner/OwnerPageShell';

export default function ReservationsAndOnlinePage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'reservations' | 'online'>('reservations');
  const [showResModal, setShowResModal] = useState(false);
  const [resForm, setResForm] = useState({
    customerName: '', customerPhone: '', guestCount: '2', reservationDate: new Date().toISOString().slice(0, 10), reservationTime: '19:30', tableId: '', notes: '',
  });

  const { data: resData } = useQuery({
    queryKey: ['rms-reservations'],
    queryFn: async () => (await api.get('/rms/reservations')).data.data,
  });

  const { data: tablesData } = useQuery({
    queryKey: ['rms-tables'],
    queryFn: async () => (await api.get('/rms/tables')).data.data,
  });

  const { data: onlineData } = useQuery({
    queryKey: ['rms-online-orders'],
    queryFn: async () => (await api.get('/rms/online-orders')).data.data,
    enabled: tab === 'online',
  });

  const createResMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/reservations', resForm)).data,
    onSuccess: () => {
      toast.success('Reservation confirmed!');
      setShowResModal(false);
      qc.invalidateQueries({ queryKey: ['rms-reservations'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Conflict or invalid reservation'),
  });

  const statusResMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) =>
      (await api.patch(`/rms/reservations/${id}/status`, { status })).data,
    onSuccess: () => {
      toast.success('Reservation updated');
      qc.invalidateQueries({ queryKey: ['rms-reservations'] });
    },
  });

  const onlineActionMutation = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: string }) =>
      (await api.patch(`/rms/online-orders/${id}/action`, { action })).data,
    onSuccess: () => {
      toast.success('Order updated');
      qc.invalidateQueries({ queryKey: ['rms-online-orders'] });
    },
  });

  const reservations = resData?.reservations || [];
  const tables = tablesData?.tables || [];
  const onlineOrders = onlineData?.orders || [];

  return (
    <OwnerPageShell title="Reservations & Online">
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Reservations & Online Orders</h1>
          <p className="text-sm text-muted-foreground">Conflict-checked table bookings, online delivery dispatch & aggregator intake.</p>
        </div>
        {tab === 'reservations' && (
          <button onClick={() => setShowResModal(true)} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium inline-flex items-center gap-1.5">
            <Plus className="w-4 h-4" /> New Reservation
          </button>
        )}
      </div>

      <div className="flex gap-2 border-b border-border pb-2">
        <button onClick={() => setTab('reservations')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'reservations' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          <CalendarClock className="w-4 h-4" /> Table Reservations
        </button>
        <button onClick={() => setTab('online')} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'online' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
          <Truck className="w-4 h-4" /> Online & Delivery Orders
        </button>
      </div>

      {tab === 'reservations' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">Guest</th>
                <th className="p-3 font-medium">Date & Time</th>
                <th className="p-3 font-medium">Party / Table</th>
                <th className="p-3 font-medium">Status</th>
                <th className="p-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {reservations.map((r: any) => (
                <tr key={r.id}>
                  <td className="p-3">
                    <div className="font-medium">{r.customerName}</div>
                    <div className="text-xs text-muted-foreground">{r.customerPhone}</div>
                  </td>
                  <td className="p-3 text-xs">{new Date(r.reservationDate).toLocaleDateString()} at {r.reservationTime}</td>
                  <td className="p-3 text-xs">{r.guestCount} guests • {r.table?.name || 'Unassigned'}</td>
                  <td className="p-3 text-xs font-semibold">{r.status}</td>
                  <td className="p-3 text-right space-x-1.5">
                    {r.status === 'CONFIRMED' && (
                      <button onClick={() => statusResMutation.mutate({ id: r.id, status: 'SEATED' })} className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs">Seat</button>
                    )}
                    {['CONFIRMED', 'PENDING'].includes(r.status) && (
                      <>
                        <button onClick={() => statusResMutation.mutate({ id: r.id, status: 'NO_SHOW' })} className="px-2.5 py-1 rounded-lg border border-border text-xs">No-Show</button>
                        <button onClick={() => statusResMutation.mutate({ id: r.id, status: 'CANCELLED' })} className="px-2.5 py-1 rounded-lg text-destructive text-xs">Cancel</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {reservations.length === 0 && (
                <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No reservations yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'online' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">Order</th>
                <th className="p-3 font-medium">Channel / Type</th>
                <th className="p-3 font-medium">Customer</th>
                <th className="p-3 font-medium">Total</th>
                <th className="p-3 font-medium">Status</th>
                <th className="p-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {onlineOrders.map((o: any) => (
                <tr key={o.id}>
                  <td className="p-3 font-mono text-xs">{o.orderNumber || o.id.slice(-8)}</td>
                  <td className="p-3 text-xs">{o.channel} • {o.orderType}</td>
                  <td className="p-3 text-xs">{o.guestName || 'Online Guest'}</td>
                  <td className="p-3 font-semibold">₹{o.total.toFixed(2)}</td>
                  <td className="p-3 text-xs">{o.status}</td>
                  <td className="p-3 text-right space-x-1.5">
                    {o.status === 'PENDING' && (
                      <>
                        <button onClick={() => onlineActionMutation.mutate({ id: o.id, action: 'ACCEPT' })} className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs">Accept</button>
                        <button onClick={() => onlineActionMutation.mutate({ id: o.id, action: 'REJECT' })} className="px-2.5 py-1 rounded-lg bg-destructive text-white text-xs">Reject</button>
                      </>
                    )}
                    {o.status === 'READY' && (
                      <button onClick={() => onlineActionMutation.mutate({ id: o.id, action: 'DISPATCH' })} className="px-2.5 py-1 rounded-lg bg-brand-500 text-white text-xs">Dispatch</button>
                    )}
                    {o.status === 'ON_THE_WAY' && (
                      <button onClick={() => onlineActionMutation.mutate({ id: o.id, action: 'DELIVERED' })} className="px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-xs">Mark Delivered</button>
                    )}
                  </td>
                </tr>
              ))}
              {onlineOrders.length === 0 && (
                <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No online or delivery orders yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {showResModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">New Table Reservation</h3>
            <input placeholder="Guest Name *" value={resForm.customerName} onChange={(e) => setResForm({ ...resForm, customerName: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Phone *" value={resForm.customerPhone} onChange={(e) => setResForm({ ...resForm, customerPhone: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="grid grid-cols-3 gap-2">
              <input type="date" value={resForm.reservationDate} onChange={(e) => setResForm({ ...resForm, reservationDate: e.target.value })} className="px-2 py-2 rounded-xl border border-input bg-background text-xs" />
              <input type="time" value={resForm.reservationTime} onChange={(e) => setResForm({ ...resForm, reservationTime: e.target.value })} className="px-2 py-2 rounded-xl border border-input bg-background text-xs" />
              <input type="number" placeholder="Guests" value={resForm.guestCount} onChange={(e) => setResForm({ ...resForm, guestCount: e.target.value })} className="px-2 py-2 rounded-xl border border-input bg-background text-xs" />
            </div>
            <select value={resForm.tableId} onChange={(e) => setResForm({ ...resForm, tableId: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              <option value="">Any Available Table</option>
              {tables.map((t: any) => <option key={t.id} value={t.id}>{t.name} ({t.capacity} seats)</option>)}
            </select>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowResModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => createResMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Confirm Booking</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </OwnerPageShell>
  );
}
