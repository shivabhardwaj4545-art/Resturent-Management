'use client';

import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api, { getSocketUrl } from '@/services/api';
import { io } from 'socket.io-client';
import { toast } from 'sonner';
import { ChefHat, Clock, CheckCircle2, Flame, AlertTriangle, Printer, Volume2, Lock } from 'lucide-react';
import { useAuthStore } from '@/store/auth.store';
import { playKitchenOrderSound } from '@/utils/audio';
import { ThemeToggle } from '@/components/ThemeToggle';
import { printKitchenOrderTicket } from '@/utils/kotPrint';

export default function StationKdsPage() {
  const qc = useQueryClient();
  const { user, accessToken } = useAuthStore();
  const [stationFilter, setStationFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const { data: restaurantData } = useQuery({
    queryKey: ['kds-restaurant-access'],
    queryFn: async () => (await api.get('/owner/restaurant')).data.data?.restaurant,
  });

  const isKdsDisabled = Array.isArray(restaurantData?.disabledTabs) && restaurantData.disabledTabs.includes('kds');

  const { data: stationsData } = useQuery({
    queryKey: ['rms-kitchen-stations'],
    queryFn: async () => (await api.get('/rms/kitchen-stations')).data.data,
    enabled: !isKdsDisabled,
  });

  const { data: kotsData } = useQuery({
    queryKey: ['rms-kots', stationFilter],
    queryFn: async () => (await api.get(`/rms/kots?stationCode=${stationFilter}`)).data.data,
    refetchInterval: 15000,
    enabled: !isKdsDisabled,
  });

  const { data: perfData } = useQuery({
    queryKey: ['rms-kot-performance'],
    queryFn: async () => (await api.get('/rms/kots/performance')).data.data,
    enabled: !isKdsDisabled,
  });

  useEffect(() => {
    const restId = typeof window !== 'undefined' ? localStorage.getItem('owner_active_restaurant_id') || user?.restaurantId : null;
    if (!restId) return;
    const socket = io(getSocketUrl(), { auth: { token: accessToken } });
    socket.emit('join:restaurant', restId);
    socket.on('kot:created', () => {
      try { playKitchenOrderSound(); } catch {}
      qc.invalidateQueries({ queryKey: ['rms-kots'] });
      qc.invalidateQueries({ queryKey: ['rms-kot-performance'] });
    });
    socket.on('kot:updated', () => {
      qc.invalidateQueries({ queryKey: ['rms-kots'] });
      qc.invalidateQueries({ queryKey: ['rms-kot-performance'] });
    });
    return () => { socket.disconnect(); };
  }, [accessToken, user?.restaurantId, qc]);

  const statusMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) =>
      (await api.patch(`/rms/kots/${id}/status`, { status })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rms-kots'] });
      qc.invalidateQueries({ queryKey: ['rms-kot-performance'] });
    },
  });

  const itemStatusMutation = useMutation({
    mutationFn: async ({ itemId, status }: { itemId: string; status: string }) =>
      (await api.patch(`/rms/kots/items/${itemId}/status`, { status })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rms-kots'] }),
  });

  const stations = stationsData?.stations || [];
  const allKots = kotsData?.kots || [];
  const kots = allKots.filter((k: any) => {
    if (statusFilter === 'ACTIVE') return ['PENDING', 'PREPARING', 'READY'].includes(k.status);
    return k.status === statusFilter;
  });

  const printKot = (kot: any) => {
    printKitchenOrderTicket({
      order: {
        id: kot.orderId || kot.id,
        tableNumber: kot.tableNumber,
        guestName: kot.order?.guestName || 'Guest',
        createdAt: kot.createdAt,
        kotNumber: kot.kotNumber,
        specialInstructions: kot.notes,
        items: (kot.items || []).map((i: any) => ({
          id: i.id,
          quantity: i.quantity,
          name: i.itemName,
          menuItem: { name: i.itemName },
          variant: i.variantName ? { name: i.variantName } : null,
          addOns: i.modifiers,
          notes: i.specialInstructions,
        })),
      },
      restaurantName: restaurantData?.name || 'RESTAURANT',
      paperWidth: '80mm',
    });
  };

  if (isKdsDisabled) {
    return (
      <div className="min-h-screen w-full bg-background flex flex-col items-center justify-center p-6 text-center space-y-4">
        <div className="w-16 h-16 rounded-3xl bg-amber-500/10 border border-amber-500/20 text-amber-500 flex items-center justify-center">
          <Lock className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold">Kitchen KDS is Disabled</h2>
        <p className="text-sm text-muted-foreground max-w-md">
          Kitchen Display System (KDS) access has been disabled for this restaurant by platform administration.
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-background p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ChefHat className="w-6 h-6 text-brand-500" /> Kitchen Display & KOT System
          </h1>
          <p className="text-xs text-muted-foreground">Real-time station-routed kitchen tickets, prep timers & overdue alerts.</p>
        </div>
        {perfData && (
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <ThemeToggle size="sm" />
            <div className="px-3 py-2 rounded-xl bg-card border border-border">Pending: <strong>{perfData.pendingCount}</strong></div>
            <div className="px-3 py-2 rounded-xl bg-card border border-border">Preparing: <strong>{perfData.preparingCount}</strong></div>
            <div className="px-3 py-2 rounded-xl bg-card border border-border">Avg Prep: <strong>{perfData.avgPrepMins} min</strong></div>
            <div className="px-3 py-2 rounded-xl bg-destructive/10 text-destructive border border-destructive/30">Overdue: <strong>{perfData.overdueCount}</strong></div>
          </div>
        )}
      </div>

      {/* Station Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setStationFilter('ALL')}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium ${stationFilter === 'ALL' ? 'bg-brand-500 text-white' : 'bg-card border border-border'}`}
          >All Stations</button>
          {stations.map((s: any) => (
            <button
              key={s.code}
              onClick={() => setStationFilter(s.code)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium ${stationFilter === s.code ? 'bg-brand-500 text-white' : 'bg-card border border-border'}`}
            >{s.name}</button>
          ))}
        </div>

        <div className="flex gap-1.5">
          {['ACTIVE', 'SERVED', 'CANCELLED'].map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium ${statusFilter === st ? 'bg-primary text-primary-foreground' : 'bg-card border border-border'}`}
            >{st}</button>
          ))}
        </div>
      </div>

      {/* KOT Cards */}
      {kots.length === 0 ? (
        <div className="bg-card border border-border rounded-2xl p-12 text-center text-muted-foreground">
          No KOT tickets in this view.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {kots.map((kot: any) => {
            const elapsedMins = Math.floor((nowMs - new Date(kot.createdAt).getTime()) / 60000);
            const isOverdue = ['PENDING', 'PREPARING'].includes(kot.status) && elapsedMins >= 20;
            return (
              <div
                key={kot.id}
                className={`bg-card border-2 rounded-2xl p-4 flex flex-col justify-between space-y-3 ${
                  isOverdue ? 'border-destructive' : kot.status === 'READY' ? 'border-emerald-500' : 'border-border'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="font-bold text-sm">{kot.kotNumber}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {kot.stationCode} • {kot.orderType} {kot.tableNumber ? `• T${kot.tableNumber}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold inline-flex items-center gap-1 ${
                        isOverdue ? 'bg-destructive/15 text-destructive' : 'bg-muted'
                      }`}>
                        <Clock className="w-3 h-3" /> {elapsedMins}m
                      </span>
                      <button onClick={() => printKot(kot)} className="p-1 rounded hover:bg-muted"><Printer className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>

                  <div className="divide-y divide-border border-y border-border py-1">
                    {(kot.items || []).map((item: any) => (
                      <div key={item.id} className="py-1.5 flex items-start justify-between gap-2 text-xs">
                        <div>
                          <span className="font-bold">{item.quantity}×</span>{' '}
                          <span className={item.status === 'READY' ? 'line-through text-muted-foreground' : 'font-medium'}>
                            {item.itemName} {item.variantName ? `(${item.variantName})` : ''}
                          </span>
                          {item.specialInstructions && (
                            <div className="text-[10px] text-amber-600">Note: {item.specialInstructions}</div>
                          )}
                        </div>
                        <input
                          type="checkbox"
                          checked={item.status === 'READY'}
                          onChange={(e) => itemStatusMutation.mutate({ itemId: item.id, status: e.target.checked ? 'READY' : 'PREPARING' })}
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex gap-2">
                  {kot.status === 'PENDING' && (
                    <button
                      onClick={() => statusMutation.mutate({ id: kot.id, status: 'PREPARING' })}
                      className="flex-1 py-2 rounded-xl bg-amber-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1"
                    >
                      <Flame className="w-3.5 h-3.5" /> Start Preparing
                    </button>
                  )}
                  {kot.status === 'PREPARING' && (
                    <button
                      onClick={() => statusMutation.mutate({ id: kot.id, status: 'READY' })}
                      className="flex-1 py-2 rounded-xl bg-emerald-600 text-white text-xs font-medium inline-flex items-center justify-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Mark Ready
                    </button>
                  )}
                  {kot.status === 'READY' && (
                    <button
                      onClick={() => statusMutation.mutate({ id: kot.id, status: 'SERVED' })}
                      className="flex-1 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-medium"
                    >
                      Mark Served
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
