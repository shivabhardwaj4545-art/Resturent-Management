'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '@/services/api';
import { toast } from 'sonner';
import {
  Package, AlertTriangle, BookOpen, Truck, ClipboardList, Plus, ArrowDownUp, CheckCircle2, X,
} from 'lucide-react';
import { ThemeToggle } from '@/components/ThemeToggle';
import { OwnerPageShell } from '@/components/owner/OwnerPageShell';

export default function InventoryAndProcurementPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'stock' | 'recipes' | 'suppliers' | 'purchases' | 'movements'>('stock');
  const [showMatModal, setShowMatModal] = useState(false);
  const [showAdjModal, setShowAdjModal] = useState<any>(null);
  const [showRecipeModal, setShowRecipeModal] = useState(false);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [showPoModal, setShowPoModal] = useState(false);

  const [matForm, setMatForm] = useState({ name: '', category: 'GENERAL', unit: 'kg', currentStock: '0', minStock: '5', reorderLevel: '10', costPerUnit: '0', storageLocation: '' });
  const [adjForm, setAdjForm] = useState({ type: 'WASTAGE', quantity: '', reason: '' });
  const [recipeForm, setRecipeForm] = useState({ menuItemId: '', ingredients: [{ rawMaterialId: '', quantity: '', unit: 'g' }] });
  const [supForm, setSupForm] = useState({ name: '', contactPerson: '', phone: '', email: '', gstin: '' });
  const [poForm, setPoForm] = useState({ supplierId: '', items: [{ rawMaterialId: '', orderedQty: '', unitPrice: '' }] });

  const { data: matData } = useQuery({
    queryKey: ['rms-materials'],
    queryFn: async () => (await api.get('/rms/inventory/materials')).data.data,
  });

  const { data: movementsData } = useQuery({
    queryKey: ['rms-movements'],
    queryFn: async () => (await api.get('/rms/inventory/movements')).data.data,
    enabled: tab === 'movements',
  });

  const { data: recipesData } = useQuery({
    queryKey: ['rms-recipes'],
    queryFn: async () => (await api.get('/rms/recipes')).data.data,
    enabled: tab === 'recipes',
  });

  const { data: menuData } = useQuery({
    queryKey: ['pos-menu-items'],
    queryFn: async () => (await api.get('/owner/menu/items')).data.data,
    enabled: tab === 'recipes',
  });

  const { data: suppliersData } = useQuery({
    queryKey: ['rms-suppliers'],
    queryFn: async () => (await api.get('/rms/suppliers')).data.data,
  });

  const { data: poData } = useQuery({
    queryKey: ['rms-purchase-orders'],
    queryFn: async () => (await api.get('/rms/purchase-orders')).data.data,
    enabled: tab === 'purchases',
  });

  const createMatMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/inventory/materials', matForm)).data,
    onSuccess: () => {
      toast.success('Raw material added');
      setShowMatModal(false);
      qc.invalidateQueries({ queryKey: ['rms-materials'] });
    },
  });

  const adjustMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/inventory/adjust', {
      rawMaterialId: showAdjModal.id,
      type: adjForm.type,
      quantity: Number(adjForm.quantity),
      reason: adjForm.reason,
    })).data,
    onSuccess: () => {
      toast.success('Stock adjusted');
      setShowAdjModal(null);
      qc.invalidateQueries({ queryKey: ['rms-materials'] });
    },
  });

  const saveRecipeMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/recipes', {
      menuItemId: recipeForm.menuItemId,
      ingredients: recipeForm.ingredients.map((i) => ({ ...i, quantity: Number(i.quantity) })),
    })).data,
    onSuccess: () => {
      toast.success('Recipe & food cost saved');
      setShowRecipeModal(false);
      qc.invalidateQueries({ queryKey: ['rms-recipes'] });
    },
  });

  const createSupplierMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/suppliers', supForm)).data,
    onSuccess: () => {
      toast.success('Supplier added');
      setShowSupplierModal(false);
      qc.invalidateQueries({ queryKey: ['rms-suppliers'] });
    },
  });

  const createPoMutation = useMutation({
    mutationFn: async () => (await api.post('/rms/purchase-orders', poForm)).data,
    onSuccess: () => {
      toast.success('Purchase Order created');
      setShowPoModal(false);
      qc.invalidateQueries({ queryKey: ['rms-purchase-orders'] });
    },
  });

  const receivePoMutation = useMutation({
    mutationFn: async (id: string) => (await api.post(`/rms/purchase-orders/${id}/receive`, {})).data,
    onSuccess: () => {
      toast.success('Stock received & inventory updated!');
      qc.invalidateQueries({ queryKey: ['rms-purchase-orders'] });
      qc.invalidateQueries({ queryKey: ['rms-materials'] });
    },
  });

  const materials = matData?.materials || [];
  const suppliers = suppliersData?.suppliers || [];
  const recipes = recipesData?.recipes || [];
  const menuItems = menuData?.items || menuData?.menuItems || [];

  return (
    <OwnerPageShell title="Inventory & Recipes">
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Inventory, Recipes & Procurement</h1>
          <p className="text-sm text-muted-foreground">Raw materials, stock movements, food cost recipes, suppliers & purchase orders.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <ThemeToggle size="sm" />
          <div className="px-3 py-2 rounded-xl bg-card border border-border">Value: <strong>₹{(matData?.totalInventoryValue || 0).toFixed(2)}</strong></div>
          <div className="px-3 py-2 rounded-xl bg-amber-500/10 text-amber-600 border border-amber-500/30">Low Stock: <strong>{matData?.lowStockCount || 0}</strong></div>
          <div className="px-3 py-2 rounded-xl bg-destructive/10 text-destructive border border-destructive/30">Out of Stock: <strong>{matData?.outOfStockCount || 0}</strong></div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'stock', label: 'Raw Materials', icon: Package },
            { id: 'recipes', label: 'Recipes & Costing', icon: BookOpen },
            { id: 'suppliers', label: 'Suppliers', icon: Truck },
            { id: 'purchases', label: 'Purchase Orders', icon: ClipboardList },
            { id: 'movements', label: 'Stock Ledger', icon: ArrowDownUp },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id as any)}
                className={`px-3.5 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 ${
                  tab === t.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'
                }`}
              >
                <Icon className="w-4 h-4" /> {t.label}
              </button>
            );
          })}
        </div>
        {tab === 'stock' && (
          <button onClick={() => setShowMatModal(true)} className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-medium inline-flex items-center gap-1">
            <Plus className="w-4 h-4" /> Add Material
          </button>
        )}
        {tab === 'recipes' && (
          <button onClick={() => setShowRecipeModal(true)} className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-medium inline-flex items-center gap-1">
            <Plus className="w-4 h-4" /> Create Recipe
          </button>
        )}
        {tab === 'suppliers' && (
          <button onClick={() => setShowSupplierModal(true)} className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-medium inline-flex items-center gap-1">
            <Plus className="w-4 h-4" /> Add Supplier
          </button>
        )}
        {tab === 'purchases' && (
          <button onClick={() => setShowPoModal(true)} className="px-3.5 py-2 rounded-xl bg-brand-500 text-white text-xs font-medium inline-flex items-center gap-1">
            <Plus className="w-4 h-4" /> Create PO
          </button>
        )}
      </div>

      {/* STOCK TAB */}
      {tab === 'stock' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">Material</th>
                <th className="p-3 font-medium">Category</th>
                <th className="p-3 font-medium">Stock</th>
                <th className="p-3 font-medium">Reorder Level</th>
                <th className="p-3 font-medium">Cost/Unit</th>
                <th className="p-3 font-medium text-right">Adjust</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {materials.map((m: any) => {
                const isLow = m.currentStock <= m.reorderLevel;
                return (
                  <tr key={m.id}>
                    <td className="p-3 font-medium">{m.name}</td>
                    <td className="p-3 text-xs text-muted-foreground">{m.category}</td>
                    <td className="p-3">
                      <span className={`font-semibold ${m.currentStock <= 0 ? 'text-destructive' : isLow ? 'text-amber-600' : 'text-emerald-600'}`}>
                        {m.currentStock} {m.unit}
                      </span>
                    </td>
                    <td className="p-3 text-xs">{m.reorderLevel} {m.unit}</td>
                    <td className="p-3">₹{m.costPerUnit}</td>
                    <td className="p-3 text-right">
                      <button
                        onClick={() => { setShowAdjModal(m); setAdjForm({ type: 'WASTAGE', quantity: '', reason: '' }); }}
                        className="px-2.5 py-1 rounded-lg border border-border text-xs hover:bg-muted"
                      >
                        Adjust / Waste
                      </button>
                    </td>
                  </tr>
                );
              })}
              {materials.length === 0 && (
                <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No raw materials added yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* RECIPES TAB */}
      {tab === 'recipes' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {recipes.map((r: any) => {
            const selling = r.menuItem?.price || 0;
            const profit = selling - r.totalCost;
            const foodCostPct = selling > 0 ? Math.round((r.totalCost / selling) * 100) : 0;
            return (
              <div key={r.id} className="bg-card border border-border rounded-2xl p-4 space-y-3">
                <div className="flex justify-between items-start">
                  <div>
                    <h3 className="font-bold">{r.menuItem?.name}</h3>
                    <p className="text-xs text-muted-foreground">Selling: ₹{selling} • Cost: ₹{r.totalCost.toFixed(2)}</p>
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${foodCostPct > 40 ? 'bg-amber-500/10 text-amber-600' : 'bg-emerald-500/10 text-emerald-600'}`}>
                    {foodCostPct}% Cost
                  </span>
                </div>
                <div className="text-xs font-medium text-emerald-600">Gross Profit: ₹{profit.toFixed(2)}</div>
                <div className="border-t border-border pt-2 space-y-1 text-xs">
                  {r.ingredients.map((ing: any) => (
                    <div key={ing.id} className="flex justify-between">
                      <span>{ing.rawMaterial?.name}</span>
                      <span className="text-muted-foreground">{ing.quantity} {ing.unit}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {recipes.length === 0 && (
            <div className="col-span-full bg-card border border-border rounded-2xl p-10 text-center text-muted-foreground">No recipes configured yet.</div>
          )}
        </div>
      )}

      {/* SUPPLIERS TAB */}
      {tab === 'suppliers' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">Supplier</th>
                <th className="p-3 font-medium">Contact</th>
                <th className="p-3 font-medium">GSTIN</th>
                <th className="p-3 font-medium">Outstanding Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {suppliers.map((s: any) => (
                <tr key={s.id}>
                  <td className="p-3 font-medium">{s.name}</td>
                  <td className="p-3 text-xs text-muted-foreground">{s.contactPerson} • {s.phone}</td>
                  <td className="p-3 font-mono text-xs">{s.gstin || '—'}</td>
                  <td className="p-3 font-semibold text-amber-600">₹{s.outstandingBalance.toFixed(2)}</td>
                </tr>
              ))}
              {suppliers.length === 0 && (
                <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">No suppliers added yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* PURCHASE ORDERS TAB */}
      {tab === 'purchases' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">PO #</th>
                <th className="p-3 font-medium">Supplier</th>
                <th className="p-3 font-medium">Total</th>
                <th className="p-3 font-medium">Status</th>
                <th className="p-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(poData?.purchaseOrders || []).map((po: any) => (
                <tr key={po.id}>
                  <td className="p-3 font-mono text-xs font-semibold">{po.poNumber}</td>
                  <td className="p-3">{po.supplier?.name}</td>
                  <td className="p-3 font-semibold">₹{po.totalAmount.toFixed(2)}</td>
                  <td className="p-3 text-xs">{po.status}</td>
                  <td className="p-3 text-right">
                    {po.status !== 'RECEIVED' && (
                      <button
                        onClick={() => receivePoMutation.mutate(po.id)}
                        className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-xs font-medium inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Receive Stock
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {(!poData?.purchaseOrders || poData.purchaseOrders.length === 0) && (
                <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No purchase orders yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* MOVEMENTS TAB */}
      {tab === 'movements' && (
        <div className="bg-card border border-border rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border text-left">
              <tr>
                <th className="p-3 font-medium">Time</th>
                <th className="p-3 font-medium">Material</th>
                <th className="p-3 font-medium">Type</th>
                <th className="p-3 font-medium">Qty</th>
                <th className="p-3 font-medium">New Stock</th>
                <th className="p-3 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(movementsData?.movements || []).map((mv: any) => (
                <tr key={mv.id}>
                  <td className="p-3 text-xs text-muted-foreground">{new Date(mv.createdAt).toLocaleString()}</td>
                  <td className="p-3 font-medium">{mv.rawMaterial?.name}</td>
                  <td className="p-3 text-xs">{mv.type}</td>
                  <td className={`p-3 font-semibold ${mv.quantity >= 0 ? 'text-emerald-600' : 'text-destructive'}`}>
                    {mv.quantity >= 0 ? `+${mv.quantity}` : mv.quantity} {mv.rawMaterial?.unit}
                  </td>
                  <td className="p-3 text-xs">{mv.newStock} {mv.rawMaterial?.unit}</td>
                  <td className="p-3 text-xs text-muted-foreground">{mv.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ADD MATERIAL MODAL */}
      {showMatModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Add Raw Material</h3>
            <input placeholder="Name (e.g. Mozzarella Cheese) *" value={matForm.name} onChange={(e) => setMatForm({ ...matForm, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="grid grid-cols-2 gap-2">
              <input placeholder="Category" value={matForm.category} onChange={(e) => setMatForm({ ...matForm, category: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <select value={matForm.unit} onChange={(e) => setMatForm({ ...matForm, unit: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm">
                <option value="kg">kg</option><option value="g">g</option><option value="l">l</option><option value="ml">ml</option><option value="pcs">pcs</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input type="number" placeholder="Stock" value={matForm.currentStock} onChange={(e) => setMatForm({ ...matForm, currentStock: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <input type="number" placeholder="Reorder" value={matForm.reorderLevel} onChange={(e) => setMatForm({ ...matForm, reorderLevel: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
              <input type="number" placeholder="Cost/Unit ₹" value={matForm.costPerUnit} onChange={(e) => setMatForm({ ...matForm, costPerUnit: e.target.value })} className="px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setShowMatModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => createMatMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save</button>
            </div>
          </div>
        </div>
      )}

      {/* ADJUST STOCK MODAL */}
      {showAdjModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-sm w-full p-6 space-y-3">
            <h3 className="font-bold">Adjust Stock: {showAdjModal.name}</h3>
            <select value={adjForm.type} onChange={(e) => setAdjForm({ ...adjForm, type: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              <option value="WASTAGE">Wastage (-)</option>
              <option value="DAMAGED">Damaged (-)</option>
              <option value="ADJUSTMENT">Manual Adjustment (+/-)</option>
              <option value="TRANSFER_OUT">Transfer Out (-)</option>
            </select>
            <input type="number" placeholder={`Quantity (${showAdjModal.unit})`} value={adjForm.quantity} onChange={(e) => setAdjForm({ ...adjForm, quantity: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Reason" value={adjForm.reason} onChange={(e) => setAdjForm({ ...adjForm, reason: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowAdjModal(null)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => adjustMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Apply</button>
            </div>
          </div>
        </div>
      )}

      {/* RECIPE MODAL */}
      {showRecipeModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Create / Update Recipe</h3>
            <select value={recipeForm.menuItemId} onChange={(e) => setRecipeForm({ ...recipeForm, menuItemId: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              <option value="">Select Menu Item</option>
              {menuItems.map((m: any) => <option key={m.id} value={m.id}>{m.name} (₹{m.price})</option>)}
            </select>
            {recipeForm.ingredients.map((ing, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <select value={ing.rawMaterialId} onChange={(e) => {
                  const copy = [...recipeForm.ingredients];
                  copy[idx].rawMaterialId = e.target.value;
                  setRecipeForm({ ...recipeForm, ingredients: copy });
                }} className="col-span-7 px-2 py-2 rounded-xl border border-input bg-background text-xs">
                  <option value="">Material</option>
                  {materials.map((m: any) => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}
                </select>
                <input type="number" placeholder="Qty" value={ing.quantity} onChange={(e) => {
                  const copy = [...recipeForm.ingredients];
                  copy[idx].quantity = e.target.value;
                  setRecipeForm({ ...recipeForm, ingredients: copy });
                }} className="col-span-5 px-2 py-2 rounded-xl border border-input bg-background text-xs" />
              </div>
            ))}
            <button onClick={() => setRecipeForm({ ...recipeForm, ingredients: [...recipeForm.ingredients, { rawMaterialId: '', quantity: '', unit: 'g' }] })} className="text-xs text-brand-500">+ Add Ingredient</button>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowRecipeModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => saveRecipeMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save Recipe</button>
            </div>
          </div>
        </div>
      )}

      {/* SUPPLIER MODAL */}
      {showSupplierModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Add Supplier</h3>
            <input placeholder="Supplier Name *" value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Contact Person" value={supForm.contactPerson} onChange={(e) => setSupForm({ ...supForm, contactPerson: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="Phone" value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <input placeholder="GSTIN" value={supForm.gstin} onChange={(e) => setSupForm({ ...supForm, gstin: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowSupplierModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => createSupplierMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Save</button>
            </div>
          </div>
        </div>
      )}

      {/* PO MODAL */}
      {showPoModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-3">
            <h3 className="font-bold">Create Purchase Order</h3>
            <select value={poForm.supplierId} onChange={(e) => setPoForm({ ...poForm, supplierId: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm">
              <option value="">Select Supplier</option>
              {suppliers.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            {poForm.items.map((it, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <select value={it.rawMaterialId} onChange={(e) => {
                  const copy = [...poForm.items];
                  copy[idx].rawMaterialId = e.target.value;
                  setPoForm({ ...poForm, items: copy });
                }} className="col-span-6 px-2 py-2 rounded-xl border border-input bg-background text-xs">
                  <option value="">Material</option>
                  {materials.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <input type="number" placeholder="Qty" value={it.orderedQty} onChange={(e) => {
                  const copy = [...poForm.items];
                  copy[idx].orderedQty = e.target.value;
                  setPoForm({ ...poForm, items: copy });
                }} className="col-span-3 px-2 py-2 rounded-xl border border-input bg-background text-xs" />
                <input type="number" placeholder="Rate ₹" value={it.unitPrice} onChange={(e) => {
                  const copy = [...poForm.items];
                  copy[idx].unitPrice = e.target.value;
                  setPoForm({ ...poForm, items: copy });
                }} className="col-span-3 px-2 py-2 rounded-xl border border-input bg-background text-xs" />
              </div>
            ))}
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowPoModal(false)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button onClick={() => createPoMutation.mutate()} className="px-4 py-2 rounded-xl bg-brand-500 text-white text-sm">Create PO</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </OwnerPageShell>
  );
}
