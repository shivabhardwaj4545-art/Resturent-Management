'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { toast } from 'sonner';
import { Wallet, Receipt, FileSpreadsheet, Plus, Download, Lock, Unlock } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { ThemeToggle } from '@/components/ThemeToggle';
import { OwnerPageShell } from '@/components/owner/OwnerPageShell';

const EXPENSE_CATEGORIES = ['RENT', 'ELECTRICITY', 'WATER', 'SALARY', 'MAINTENANCE', 'MARKETING', 'PACKAGING', 'TRANSPORTATION', 'MISCELLANEOUS'];
const REPORT_TYPES = [
  'DAILY_SALES', 'WEEKLY_SALES', 'MONTHLY_SALES', 'YEARLY_SALES', 'ITEM_WISE_SALES',
  'CATEGORY_WISE_SALES', 'GST_REPORT', 'DISCOUNT_REPORT', 'CANCELLED_ORDERS', 'REFUND_REPORT',
  'INVENTORY_REPORT', 'STOCK_MOVEMENT', 'WASTAGE_REPORT', 'FOOD_COST_REPORT', 'PURCHASE_REPORT',
  'SUPPLIER_REPORT', 'EXPENSE_REPORT', 'CUSTOMER_REPORT', 'ONLINE_ORDERS', 'PROFITABILITY',
];

export default function FinanceAndReportsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'overview' | 'expenses' | 'cash' | 'reports'>('overview');
  const [reportType, setReportType] = useState('DAILY_SALES');
  const [showExpModal, setShowExpModal] = useState(false);
  const [expForm, setExpForm] = useState({ category: 'RENT', amount: '', paymentMethod: 'CASH', description: '' });
  const [openingBal, setOpeningBal] = useState('0');
  const [closingBal, setClosingBal] = useState('');

  const { data: metricsData } = useQuery({
    queryKey: ['rms-dashboard-metrics'],
    queryFn: async () => (await api.get('/rms/dashboard-metrics')).data.data,
  });

  const { data: expData } = useQuery({
    queryKey: ['rms-expenses'],
    queryFn: async () => (await api.get('/rms/expenses')).data.data,
    enabled: tab === 'expenses',
  });

  const { data: shiftsData } = useQuery({
    queryKey: ['rms-cash-shifts'],
    queryFn: async () => (await api.get('/rms/cash-register/shifts')).data.data,
    enabled: tab === 'cash',
  });

  const { data: reportData } = useQuery({
    queryKey: ['rms-report', reportType],
    queryFn: async () => (await api.get(`/rms/reports?type=${reportType}`)).data.data,
    enabled: tab === 'reports',
  });

  const addExpMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/expenses', expForm)).data,
    onSuccess: () => {
      toast.success('Expense recorded');
      setShowExpModal(false);
      setExpForm({ category: 'RENT', amount: '', paymentMethod: 'CASH', description: '' });
      qc.invalidateQueries({ queryKey: ['rms-expenses'] });
      qc.invalidateQueries({ queryKey: ['rms-dashboard-metrics'] });
    },
  });

  const openShiftMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/cash-register/open', { openingBalance: Number(openingBal) || 0 })).data,
    onSuccess: () => {
      toast.success('Cash register shift opened');
      qc.invalidateQueries({ queryKey: ['rms-cash-shifts'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Could not open shift'),
  });

  const closeShiftMutation = useMutation({
    mutationFn: async (id: string) => (await api.post(`/rms/cash-register/${id}/close`, { closingBalance: Number(closingBal) || 0 })).data,
    onSuccess: () => {
      toast.success('Cash register shift closed & reconciled');
      qc.invalidateQueries({ queryKey: ['rms-cash-shifts'] });
    },
  });

  const exportCsv = () => {
    const rows = reportData?.rows || [];
    if (rows.length === 0) return toast.error('No rows to export');
    const headers = Object.keys(rows[0]);
    const csv = [headers.join(','), ...rows.map((r: any) => headers.map((h) => JSON.stringify(r[h] ?? '')).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reportType.toLowerCase()}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const s = metricsData?.summary || {};
  const openShift = (shiftsData?.shifts || []).find((sh: any) => sh.status === 'OPEN');

  return (
    <OwnerPageShell title="Finance & Reports">
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Financials, Expenses & Reports</h1>
          <p className="text-sm text-muted-foreground">Live P&L, cash register shifts, GST summaries & exportable business reports.</p>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle size="sm" />
          {tab === 'expenses' && (
            <button onClick={() => setShowExpModal(true)} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium inline-flex items-center gap-1.5">
              <Plus className="w-4 h-4" /> Add Expense
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-border pb-2">
        {[
          { id: 'overview', label: 'Financial Overview', icon: Wallet },
          { id: 'expenses', label: 'Expenses', icon: Receipt },
          { id: 'cash', label: 'Cash Register', icon: Lock },
          { id: 'reports', label: 'Reports & Export', icon: FileSpreadsheet },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} onClick={() => setTab(t.id as any)} className={`px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${tab === t.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
              <Icon className="w-4 h-4" /> {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-card border border-border rounded-2xl p-4"><div className="text-xs text-muted-foreground">Net Sales (Today)</div><div className="text-2xl font-bold mt-1">₹{(s.netSales || 0).toFixed(2)}</div></div>
            <div className="bg-card border border-border rounded-2xl p-4"><div className="text-xs text-muted-foreground">GST Collected</div><div className="text-2xl font-bold mt-1">₹{(s.totalGst || 0).toFixed(2)}</div></div>
            <div className="bg-card border border-border rounded-2xl p-4"><div className="text-xs text-muted-foreground">Expenses</div><div className="text-2xl font-bold text-amber-600 mt-1">₹{(s.totalExpenses || 0).toFixed(2)}</div></div>
            <div className="bg-card border border-border rounded-2xl p-4"><div className="text-xs text-muted-foreground">Est. Profit</div><div className="text-2xl font-bold text-emerald-600 mt-1">₹{(s.estimatedProfit || 0).toFixed(2)}</div></div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-card border border-border rounded-2xl p-5 space-y-3">
              <h3 className="font-semibold text-sm">Payment Method Breakdown</h3>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={metricsData?.paymentBreakdown || []}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                    <XAxis dataKey="method" fontSize={12} />
                    <YAxis fontSize={12} />
                    <Tooltip />
                    <Bar dataKey="amount" fill="#f97316" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-card border border-border rounded-2xl p-5 space-y-3">
              <h3 className="font-semibold text-sm">Best-Selling Items</h3>
              <div className="divide-y divide-border text-xs">
                {(metricsData?.bestSellingItems || []).map((item: any, idx: number) => (
                  <div key={idx} className="py-2 flex justify-between">
                    <span className="font-medium">{item.name} ({item.qty} sold)</span>
                    <span className="font-semibold">₹{item.revenue.toFixed(2)}</span>
                  </div>
                ))}
                {(!metricsData?.bestSellingItems || metricsData.bestSellingItems.length === 0) && (
                  <p className="py-8 text-center text-muted-foreground">No sales data in selected period.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'expenses' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr><th className="p-3">Date</th><th className="p-3">Category</th><th className="p-3">Method</th><th className="p-3">Description</th><th className="p-3 text-right">Amount</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(expData?.expenses || []).map((e: any) => (
                <tr key={e.id}>
                  <td className="p-3 text-xs">{new Date(e.expenseDate).toLocaleDateString()}</td>
                  <td className="p-3 font-medium text-xs">{e.category}</td>
                  <td className="p-3 text-xs">{e.paymentMethod}</td>
                  <td className="p-3 text-xs text-muted-foreground">{e.description || '—'}</td>
                  <td className="p-3 text-right font-semibold">₹{e.amount.toFixed(2)}</td>
                </tr>
              ))}
              {(!expData?.expenses || expData.expenses.length === 0) && (
                <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No expenses recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'cash' && (
        <div className="space-y-4">
          <div className="bg-card border border-border rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
            {openShift ? (
              <>
                <div className="text-sm">
                  <div className="font-bold text-emerald-600 flex items-center gap-1.5"><Unlock className="w-4 h-4" /> Shift Open ({openShift.cashierName})</div>
                  <div className="text-xs text-muted-foreground mt-1">
                    Opening: ₹{openShift.openingBalance} • Cash Sales: ₹{openShift.cashSales} • Expenses: ₹{openShift.expensesPaid}
                  </div>
                </div>
                <div className="flex gap-2">
                  <input type="number" placeholder="Actual Closing Cash ₹" value={closingBal} onChange={(e) => setClosingBal(e.target.value)} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
                  <button onClick={() => closeShiftMutation.mutate(openShift.id)} className="px-4 py-2 rounded-xl bg-destructive text-white text-sm font-medium">Close Shift</button>
                </div>
              </>
            ) : (
              <>
                <div className="text-sm font-medium">No active cash register shift</div>
                <div className="flex gap-2">
                  <input type="number" placeholder="Opening Cash ₹" value={openingBal} onChange={(e) => setOpeningBal(e.target.value)} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
                  <button onClick={() => openShiftMutation.mutate()} className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-medium">Open Shift</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'reports' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="px-3 py-2 rounded-xl border border-input bg-card text-sm font-medium">
              {REPORT_TYPES.map((rt) => <option key={rt} value={rt}>{rt.replace(/_/g, ' ')}</option>)}
            </select>
            <button onClick={exportCsv} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium inline-flex items-center gap-1.5">
              <Download className="w-4 h-4" /> Export CSV
            </button>
          </div>
          <div className="bg-card border border-border rounded-2xl overflow-x-auto">
            {(reportData?.rows || []).length === 0 ? (
              <div className="p-10 text-center text-muted-foreground">No records found for {reportType.replace(/_/g, ' ')}.</div>
            ) : (
              <table className="w-full text-xs">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>{Object.keys(reportData.rows[0]).map((h) => <th key={h} className="p-3 font-medium">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {reportData.rows.map((r: any, i: number) => (
                    <tr key={i}>{Object.values(r).map((v: any, j: number) => <td key={j} className="p-3">{String(v)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {showExpModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Record Expense</h3>
            <select value={expForm.category} onChange={(e) => setExpForm({ ...expForm, category: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input type="number" placeholder="Amount (₹) *" value={expForm.amount} onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <select value={expForm.paymentMethod} onChange={(e) => setExpForm({ ...expForm, paymentMethod: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              <option value="CASH">Cash</option><option value="UPI">UPI</option><option value="BANK_TRANSFER">Bank Transfer</option><option value="CARD">Card</option>
            </select>
            <input placeholder="Description" value={expForm.description} onChange={(e) => setExpForm({ ...expForm, description: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowExpModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => addExpMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </OwnerPageShell>
  );
}
