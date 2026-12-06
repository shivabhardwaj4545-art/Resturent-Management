'use client';

import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api, { getSocketUrl } from '@/services/api';
import { io } from 'socket.io-client';
import { toast } from 'sonner';
import {
  LayoutGrid, Plus, Users, Sparkles, Clock, Merge, Split, History, X, UserCheck,
} from 'lucide-react';
import { useAuthStore } from '@/store/auth.store';
import { OwnerPageShell } from '@/components/owner/OwnerPageShell';

const TABLE_STATUSES = [
  { id: 'AVAILABLE', label: 'Available', color: 'bg-emerald-500/15 text-emerald-600 border-emerald-500/30' },
  { id: 'OCCUPIED', label: 'Occupied', color: 'bg-blue-500/15 text-blue-600 border-blue-500/30' },
  { id: 'RESERVED', label: 'Reserved', color: 'bg-purple-500/15 text-purple-600 border-purple-500/30' },
  { id: 'ORDER_PLACED', label: 'Order Placed', color: 'bg-amber-500/15 text-amber-600 border-amber-500/30' },
  { id: 'PREPARING', label: 'Preparing', color: 'bg-orange-500/15 text-orange-600 border-orange-500/30' },
  { id: 'SERVED', label: 'Served', color: 'bg-teal-500/15 text-teal-600 border-teal-500/30' },
  { id: 'BILLING', label: 'Billing', color: 'bg-pink-500/15 text-pink-600 border-pink-500/30' },
  { id: 'CLEANING', label: 'Cleaning', color: 'bg-slate-500/15 text-slate-600 border-slate-500/30' },
];

export default function FloorPlanPage() {
  const qc = useQueryClient();
  const { user, accessToken } = useAuthStore();
  const [selectedFloorId, setSelectedFloorId] = useState<string>('');
  const [showFloorModal, setShowFloorModal] = useState(false);
  const [showTableModal, setShowTableModal] = useState(false);
  const [selectedTable, setSelectedTable] = useState<any>(null);
  const [tableHistory, setTableHistory] = useState<any[]>([]);

  const [floorName, setFloorName] = useState('');
  const [tableForm, setTableForm] = useState({ tableNumber: '', name: '', capacity: '4', shape: 'SQUARE' });

  const { data: floorsData } = useQuery({
    queryKey: ['rms-floors'],
    queryFn: async () => (await api.get('/rms/floors')).data.data,
  });

  const { data: staffData } = useQuery({
    queryKey: ['rms-staff'],
    queryFn: async () => (await api.get('/rms/staff')).data.data,
  });

  const floors = floorsData?.floors || [];
  const activeFloor = floors.find((f: any) => f.id === selectedFloorId) || floors[0];
  const waiters = (staffData?.staff || []).filter((s: any) => s.isActive);

  useEffect(() => {
    const restId = typeof window !== 'undefined' ? localStorage.getItem('owner_active_restaurant_id') || user?.restaurantId : null;
    if (!restId) return;
    const socket = io(getSocketUrl(), { auth: { token: accessToken } });
    socket.emit('join:restaurant', restId);
    socket.on('table:updated', () => {
      qc.invalidateQueries({ queryKey: ['rms-floors'] });
    });
    return () => { socket.disconnect(); };
  }, [accessToken, user?.restaurantId, qc]);

  const createFloorMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/floors', { name: floorName })).data,
    onSuccess: () => {
      toast.success('Floor created');
      setFloorName('');
      setShowFloorModal(false);
      qc.invalidateQueries({ queryKey: ['rms-floors'] });
    },
  });

  const createTableMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/tables', {
      ...tableForm,
      capacity: Number(tableForm.capacity) || 4,
      floorId: activeFloor?.id,
      sectionId: activeFloor?.sections?.[0]?.id,
    })).data,
    onSuccess: () => {
      toast.success('Table added');
      setTableForm({ tableNumber: '', name: '', capacity: '4', shape: 'SQUARE' });
      setShowTableModal(false);
      qc.invalidateQueries({ queryKey: ['rms-floors'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Failed to add table'),
  });

  const updateTableMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: any }) => (await api.put(`/rms/tables/${id}`, data)).data,
    onSuccess: () => {
      toast.success('Table updated');
      qc.invalidateQueries({ queryKey: ['rms-floors'] });
    },
  });

  const loadHistory = async (table: any) => {
    setSelectedTable(table);
    try {
      const res = await api.get(`/rms/tables/${table.id}/history`);
      setTableHistory(res.data.data.orders || []);
    } catch {
      setTableHistory([]);
    }
  };

  const tables = activeFloor?.tables || [];

  return (
    <OwnerPageShell title="Floor & Tables">
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Visual Floor & Table Management</h1>
          <p className="text-sm text-muted-foreground">Live table status, waiter assignment, merge/split & table history.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setShowFloorModal(true)} className="px-3.5 py-2 rounded-xl border border-border text-sm font-medium inline-flex items-center gap-1.5">
            <Plus className="w-4 h-4" /> Add Floor
          </button>
          <button onClick={() => setShowTableModal(true)} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium inline-flex items-center gap-1.5">
            <Plus className="w-4 h-4" /> Add Table
          </button>
        </div>
      </div>

      {/* Floor tabs */}
      <div className="flex flex-wrap gap-2">
        {floors.map((f: any) => (
          <button
            key={f.id}
            onClick={() => setSelectedFloorId(f.id)}
            className={`px-4 py-2 rounded-xl text-sm font-medium transition ${
              activeFloor?.id === f.id ? 'bg-primary text-primary-foreground' : 'bg-card border border-border'
            }`}
          >
            {f.name} ({f.tables?.length || 0})
          </button>
        ))}
      </div>

      {/* Status Legend */}
      <div className="flex flex-wrap gap-2">
        {TABLE_STATUSES.map((st) => (
          <span key={st.id} className={`text-xs px-2.5 py-1 rounded-full border font-medium ${st.color}`}>
            {st.label}: {tables.filter((t: any) => t.status === st.id).length}
          </span>
        ))}
      </div>

      {/* Table Grid */}
      {tables.length === 0 ? (
        <div className="bg-card border border-border rounded-2xl p-12 text-center text-muted-foreground">
          No tables on this floor yet. Click &ldquo;Add Table&rdquo; to design your floor plan.
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
          {tables.map((t: any) => {
            const st = TABLE_STATUSES.find((s) => s.id === t.status) || TABLE_STATUSES[0];
            const waiter = waiters.find((w: any) => w.id === t.assignedWaiterId);
            return (
              <div
                key={t.id}
                onClick={() => loadHistory(t)}
                className={`cursor-pointer border-2 rounded-2xl p-4 space-y-2 transition hover:shadow-md ${st.color} bg-card`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-base">{t.name}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-background/80 font-medium">{t.capacity} seats</span>
                </div>
                <div className="text-xs font-semibold uppercase tracking-wide">{st.label}</div>
                {waiter && (
                  <div className="text-[11px] flex items-center gap-1 opacity-80">
                    <UserCheck className="w-3 h-3" /> {waiter.name}
                  </div>
                )}
                {t.mergedWithTableId && (
                  <div className="text-[10px] font-medium bg-background/70 px-2 py-0.5 rounded">Merged</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Table Detail / Action Modal */}
      {selectedTable && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-bold">{selectedTable.name} (#{selectedTable.tableNumber})</h3>
              <button onClick={() => setSelectedTable(null)}><X className="w-4 h-4" /></button>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-muted-foreground">Change Status</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {TABLE_STATUSES.map((st) => (
                  <button
                    key={st.id}
                    onClick={() => {
                      updateTableMutation.mutate({ id: selectedTable.id, data: { status: st.id } });
                      setSelectedTable({ ...selectedTable, status: st.id });
                    }}
                    className={`px-2 py-1.5 rounded-lg text-xs font-medium border ${selectedTable.status === st.id ? 'bg-brand-500 text-white border-brand-500' : 'border-border'}`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Assign Waiter</label>
              <select
                value={selectedTable.assignedWaiterId || ''}
                onChange={(e) => {
                  const val = e.target.value || null;
                  updateTableMutation.mutate({ id: selectedTable.id, data: { assignedWaiterId: val } });
                  setSelectedTable({ ...selectedTable, assignedWaiterId: val });
                }}
                className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
              >
                <option value="">Unassigned</option>
                {waiters.map((w: any) => <option key={w.id} value={w.id}>{w.name} ({w.role})</option>)}
              </select>
            </div>

            <div className="space-y-2 pt-2 border-t border-border">
              <h4 className="text-xs font-semibold uppercase text-muted-foreground">Recent Table Orders</h4>
              {tableHistory.length === 0 ? (
                <p className="text-xs text-muted-foreground">No order history for this table yet.</p>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {tableHistory.map((o: any) => (
                    <div key={o.id} className="p-2.5 rounded-xl bg-muted/50 text-xs flex justify-between items-center">
                      <div>
                        <div className="font-semibold">{o.orderNumber || o.id.slice(-6)}</div>
                        <div className="text-muted-foreground">{new Date(o.createdAt).toLocaleString()}</div>
                      </div>
                      <div className="text-right">
                        <div className="font-bold">₹{o.total.toFixed(2)}</div>
                        <div className="text-[10px]">{o.status}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Add Floor Modal */}
      {showFloorModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-sm w-full p-6 space-y-4">
            <h3 className="font-bold">Add Floor</h3>
            <input placeholder="Floor Name (e.g. Rooftop)" value={floorName} onChange={(e) => setFloorName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowFloorModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => createFloorMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save</button>
            </div>
          </div>
        </div>
      )}

      {/* Add Table Modal */}
      {showTableModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-sm w-full p-6 space-y-4">
            <h3 className="font-bold">Add Table to {activeFloor?.name}</h3>
            <div className="space-y-3">
              <input placeholder="Table Number (e.g. 12) *" value={tableForm.tableNumber} onChange={(e) => setTableForm({ ...tableForm, tableNumber: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <input placeholder="Display Name (e.g. Window 12)" value={tableForm.name} onChange={(e) => setTableForm({ ...tableForm, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <input type="number" placeholder="Seating Capacity" value={tableForm.capacity} onChange={(e) => setTableForm({ ...tableForm, capacity: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowTableModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => createTableMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Add Table</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </OwnerPageShell>
  );
}
