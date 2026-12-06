'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { toast } from 'sonner';
import {
  Users, Building2, Clock, ShieldCheck, Plus, Trash2, Edit2, CheckCircle2, XCircle, History, LogIn, LogOut as LogOutIcon,
} from 'lucide-react';
import { OwnerPageShell } from '@/components/owner/OwnerPageShell';

const ROLES = [
  'MANAGER',
  'CASHIER',
  'WAITER',
  'KITCHEN_MANAGER',
  'KITCHEN',
  'INVENTORY_MANAGER',
  'ACCOUNTANT',
  'DELIVERY_STAFF',
  'FRONT_DESK',
  'HOUSEKEEPING',
];

export default function StaffAndOutletsPage() {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<'staff' | 'outlets' | 'attendance' | 'audit'>('staff');
  const [showStaffModal, setShowStaffModal] = useState(false);
  const [showOutletModal, setShowOutletModal] = useState(false);
  const [editingStaff, setEditingStaff] = useState<any>(null);

  const [staffForm, setStaffForm] = useState({
    name: '', email: '', phone: '', role: 'WAITER', outletId: '', pinCode: '', salary: '', password: '',
  });
  const [outletForm, setOutletForm] = useState({
    name: '', code: '', address: '', city: '', state: '', pincode: '', phone: '', gstin: '',
  });

  const { data: staffData, isLoading: loadingStaff } = useQuery({
    queryKey: ['rms-staff'],
    queryFn: async () => (await api.get('/rms/staff')).data.data,
  });

  const { data: outletsData, isLoading: loadingOutlets } = useQuery({
    queryKey: ['rms-outlets'],
    queryFn: async () => (await api.get('/rms/outlets')).data.data,
  });

  const { data: attendanceData } = useQuery({
    queryKey: ['rms-attendance'],
    queryFn: async () => (await api.get('/rms/attendance')).data.data,
    enabled: activeTab === 'attendance',
  });

  const { data: auditData } = useQuery({
    queryKey: ['rms-audit-logs'],
    queryFn: async () => (await api.get('/rms/audit-logs')).data.data,
    enabled: activeTab === 'audit',
  });

  const saveStaffMutation = useMutation({
    mutationFn: async (payload: any) => {
      if (editingStaff) {
        return (await api.put(`/rms/staff/${editingStaff.id}`, payload)).data;
      }
      return (await api.post('/rms/staff', payload)).data;
    },
    onSuccess: () => {
      toast.success(editingStaff ? 'Staff updated' : 'Staff member added');
      qc.invalidateQueries({ queryKey: ['rms-staff'] });
      setShowStaffModal(false);
      setEditingStaff(null);
      setStaffForm({ name: '', email: '', phone: '', role: 'WAITER', outletId: '', pinCode: '', salary: '', password: '' });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Failed to save staff'),
  });

  const toggleStaffMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) =>
      (await api.put(`/rms/staff/${id}`, { isActive })).data,
    onSuccess: () => {
      toast.success('Staff status updated');
      qc.invalidateQueries({ queryKey: ['rms-staff'] });
    },
  });

  const deleteStaffMutation = useMutation({
    mutationFn: async (id: string) => (await api.delete(`/rms/staff/${id}`)).data,
    onSuccess: () => {
      toast.success('Staff member removed');
      qc.invalidateQueries({ queryKey: ['rms-staff'] });
    },
  });

  const attendanceMutation = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: 'CLOCK_IN' | 'CLOCK_OUT' }) =>
      (await api.post(`/rms/staff/${id}/attendance`, { action })).data,
    onSuccess: () => {
      toast.success('Attendance recorded');
      qc.invalidateQueries({ queryKey: ['rms-attendance'] });
    },
  });

  const createOutletMutation = useMutation({
    mutationFn: async (payload: any) => (await api.post('/rms/outlets', payload)).data,
    onSuccess: () => {
      toast.success('Outlet created');
      qc.invalidateQueries({ queryKey: ['rms-outlets'] });
      setShowOutletModal(false);
      setOutletForm({ name: '', code: '', address: '', city: '', state: '', pincode: '', phone: '', gstin: '' });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Failed to create outlet'),
  });

  const staffList = staffData?.staff || [];
  const outlets = outletsData?.outlets || [];

  return (
    <OwnerPageShell title="Staff & Outlets">
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Staff, Roles & Outlets</h1>
          <p className="text-sm text-muted-foreground">
            Manage employees, role-based access control, attendance, and multi-outlet branches.
          </p>
        </div>
        <div className="flex gap-2">
          {activeTab === 'staff' && (
            <button
              onClick={() => {
                setEditingStaff(null);
                setStaffForm({ name: '', email: '', phone: '', role: 'WAITER', outletId: outlets[0]?.id || '', pinCode: '', salary: '', password: '' });
                setShowStaffModal(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-medium transition"
            >
              <Plus className="w-4 h-4" /> Add Staff
            </button>
          )}
          {activeTab === 'outlets' && (
            <button
              onClick={() => setShowOutletModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-medium transition"
            >
              <Plus className="w-4 h-4" /> Add Outlet
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-2">
        {[
          { id: 'staff', label: 'Staff & Roles', icon: Users },
          { id: 'outlets', label: 'Outlets / Branches', icon: Building2 },
          { id: 'attendance', label: 'Attendance', icon: Clock },
          { id: 'audit', label: 'Audit Logs', icon: History },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition ${
                active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* STAFF TAB */}
      {activeTab === 'staff' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          {loadingStaff ? (
            <div className="p-8 text-center text-muted-foreground">Loading staff...</div>
          ) : staffList.length === 0 ? (
            <div className="p-10 text-center text-muted-foreground">
              No staff members added yet. Click &ldquo;Add Staff&rdquo; to assign Cashiers, Waiters, Managers, and Kitchen staff.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>
                    <th className="p-3 font-medium">Name & Contact</th>
                    <th className="p-3 font-medium">Role</th>
                    <th className="p-3 font-medium">Outlet</th>
                    <th className="p-3 font-medium">PIN</th>
                    <th className="p-3 font-medium">Status</th>
                    <th className="p-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {staffList.map((s: any) => {
                    const outlet = outlets.find((o: any) => o.id === s.outletId);
                    return (
                      <tr key={s.id} className="hover:bg-muted/30">
                        <td className="p-3">
                          <div className="font-medium">{s.name}</div>
                          <div className="text-xs text-muted-foreground">{s.email} {s.phone ? `• ${s.phone}` : ''}</div>
                        </td>
                        <td className="p-3">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-brand-500/10 text-brand-600 dark:text-brand-400">
                            <ShieldCheck className="w-3 h-3" /> {s.role}
                          </span>
                        </td>
                        <td className="p-3 text-muted-foreground">{outlet?.name || 'All / Main'}</td>
                        <td className="p-3 font-mono text-xs">{s.pinCode || '—'}</td>
                        <td className="p-3">
                          <button
                            onClick={() => toggleStaffMutation.mutate({ id: s.id, isActive: !s.isActive })}
                            className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full ${
                              s.isActive ? 'bg-emerald-500/10 text-emerald-600' : 'bg-destructive/10 text-destructive'
                            }`}
                          >
                            {s.isActive ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                            {s.isActive ? 'Active' : 'Inactive'}
                          </button>
                        </td>
                        <td className="p-3 text-right space-x-2">
                          <button
                            onClick={() => attendanceMutation.mutate({ id: s.id, action: 'CLOCK_IN' })}
                            title="Clock In"
                            className="p-1.5 rounded-lg hover:bg-muted text-emerald-600"
                          >
                            <LogIn className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => attendanceMutation.mutate({ id: s.id, action: 'CLOCK_OUT' })}
                            title="Clock Out"
                            className="p-1.5 rounded-lg hover:bg-muted text-amber-600"
                          >
                            <LogOutIcon className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => {
                              setEditingStaff(s);
                              setStaffForm({
                                name: s.name, email: s.email, phone: s.phone || '', role: s.role,
                                outletId: s.outletId || '', pinCode: s.pinCode || '', salary: s.salary ? String(s.salary) : '', password: '',
                              });
                              setShowStaffModal(true);
                            }}
                            className="p-1.5 rounded-lg hover:bg-muted"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => deleteStaffMutation.mutate(s.id)}
                            className="p-1.5 rounded-lg hover:bg-destructive/10 text-destructive"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* OUTLETS TAB */}
      {activeTab === 'outlets' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {loadingOutlets ? (
            <div className="col-span-full p-8 text-center text-muted-foreground">Loading outlets...</div>
          ) : (
            outlets.map((o: any) => (
              <div key={o.id} className="bg-card border border-border rounded-2xl p-5 space-y-3">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold">{o.name}</h3>
                      {o.isMain && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-semibold">MAIN</span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground font-mono">Code: {o.code}</p>
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${o.isActive ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'}`}>
                    {o.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground space-y-1">
                  {o.address && <p>{o.address}{o.city ? `, ${o.city}` : ''}</p>}
                  {o.phone && <p>Phone: {o.phone}</p>}
                  {o.gstin && <p className="font-mono">GSTIN: {o.gstin}</p>}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* ATTENDANCE TAB */}
      {activeTab === 'attendance' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">Staff</th>
                <th className="p-3 font-medium">Date</th>
                <th className="p-3 font-medium">Clock In</th>
                <th className="p-3 font-medium">Clock Out</th>
                <th className="p-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(attendanceData?.attendance || []).map((a: any) => (
                <tr key={a.id}>
                  <td className="p-3 font-medium">{a.staffMember?.name} <span className="text-xs text-muted-foreground">({a.staffMember?.role})</span></td>
                  <td className="p-3">{new Date(a.date).toLocaleDateString()}</td>
                  <td className="p-3">{a.clockIn ? new Date(a.clockIn).toLocaleTimeString() : '—'}</td>
                  <td className="p-3">{a.clockOut ? new Date(a.clockOut).toLocaleTimeString() : '—'}</td>
                  <td className="p-3">{a.status}</td>
                </tr>
              ))}
              {(!attendanceData?.attendance || attendanceData.attendance.length === 0) && (
                <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No attendance records yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* AUDIT TAB */}
      {activeTab === 'audit' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">Time</th>
                <th className="p-3 font-medium">Actor</th>
                <th className="p-3 font-medium">Action</th>
                <th className="p-3 font-medium">Target</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(auditData?.logs || []).map((l: any) => (
                <tr key={l.id}>
                  <td className="p-3 text-xs text-muted-foreground">{new Date(l.createdAt).toLocaleString()}</td>
                  <td className="p-3">{l.actorName} <span className="text-xs text-muted-foreground">({l.actorRole})</span></td>
                  <td className="p-3 font-mono text-xs">{l.action}</td>
                  <td className="p-3 text-xs">{l.targetType} {l.targetId ? `#${l.targetId.slice(-6)}` : ''}</td>
                </tr>
              ))}
              {(!auditData?.logs || auditData.logs.length === 0) && (
                <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">No audit logs yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ADD/EDIT STAFF MODAL */}
      {showStaffModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-4">
            <h2 className="text-lg font-bold">{editingStaff ? 'Edit Staff Member' : 'Add Staff Member'}</h2>
            <div className="space-y-3">
              <input
                placeholder="Full Name *"
                value={staffForm.name}
                onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
              />
              <input
                placeholder="Email *"
                type="email"
                disabled={!!editingStaff}
                value={staffForm.email}
                onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm disabled:opacity-50"
              />
              <input
                placeholder="Phone"
                value={staffForm.phone}
                onChange={(e) => setStaffForm({ ...staffForm, phone: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
              />
              <select
                value={staffForm.role}
                onChange={(e) => setStaffForm({ ...staffForm, role: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
              >
                {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              <select
                value={staffForm.outletId}
                onChange={(e) => setStaffForm({ ...staffForm, outletId: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
              >
                <option value="">All Outlets / Default</option>
                {outlets.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input
                  placeholder="POS PIN (4-6 digits)"
                  value={staffForm.pinCode}
                  onChange={(e) => setStaffForm({ ...staffForm, pinCode: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
                />
                <input
                  placeholder="Monthly Salary (₹)"
                  type="number"
                  value={staffForm.salary}
                  onChange={(e) => setStaffForm({ ...staffForm, salary: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
                />
              </div>
              {!editingStaff && (
                <input
                  placeholder="Login Password (min 6 chars, optional)"
                  type="password"
                  value={staffForm.password}
                  onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm"
                />
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowStaffModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button
                disabled={saveStaffMutation.isPending}
                onClick={() => saveStaffMutation.mutate({
                  ...staffForm,
                  outletId: staffForm.outletId || null,
                  salary: staffForm.salary ? Number(staffForm.salary) : null,
                  password: staffForm.password || undefined,
                })}
                className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium"
              >
                {saveStaffMutation.isPending ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD OUTLET MODAL */}
      {showOutletModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-4">
            <h2 className="text-lg font-bold">Add New Outlet / Branch</h2>
            <div className="space-y-3">
              <input placeholder="Outlet Name *" value={outletForm.name} onChange={(e) => setOutletForm({ ...outletForm, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <input placeholder="Branch Code (e.g. BR02)" value={outletForm.code} onChange={(e) => setOutletForm({ ...outletForm, code: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <input placeholder="Address" value={outletForm.address} onChange={(e) => setOutletForm({ ...outletForm, address: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <div className="grid grid-cols-2 gap-2">
                <input placeholder="City" value={outletForm.city} onChange={(e) => setOutletForm({ ...outletForm, city: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
                <input placeholder="Phone" value={outletForm.phone} onChange={(e) => setOutletForm({ ...outletForm, phone: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              </div>
              <input placeholder="GSTIN (Optional)" value={outletForm.gstin} onChange={(e) => setOutletForm({ ...outletForm, gstin: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowOutletModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button
                disabled={createOutletMutation.isPending}
                onClick={() => createOutletMutation.mutate(outletForm)}
                className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm font-medium"
              >
                {createOutletMutation.isPending ? 'Creating...' : 'Create Outlet'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </OwnerPageShell>
  );
}
