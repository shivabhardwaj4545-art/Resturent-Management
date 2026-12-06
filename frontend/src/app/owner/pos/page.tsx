'use client';

import { useState, useMemo, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api, { getSocketUrl } from '@/services/api';
import { io } from 'socket.io-client';
import { useAuthStore } from '@/store/auth.store';
import { toast } from 'sonner';
import {
  Search, Plus, Minus, Trash2, PauseCircle, PlayCircle,
  Receipt, Split, Printer, Utensils, Truck, ShoppingBag,
  X, CheckCircle2, RotateCcw, User, Phone,
  UtensilsCrossed, QrCode,
} from 'lucide-react';
import { getImageUrl } from '@/lib/image';
import { ThemeToggle } from '@/components/ThemeToggle';
import { printKitchenOrderTicket } from '@/utils/kotPrint';
import { printCustomerBill } from '@/utils/billPrint';

const ORDER_TYPES = [
  { id: 'DINE_IN', label: 'DINE IN', icon: Utensils },
  { id: 'DELIVERY', label: 'DELIVERY', icon: Truck },
  { id: 'PICKUP', label: 'PICK UP', icon: ShoppingBag },
];

const QUICK_PAY_MODES = [
  { id: 'CASH', label: 'Cash' },
  { id: 'UPI', label: 'UPI' },
  { id: 'CREDIT_CARD', label: 'Card' },
  { id: 'DUE', label: 'Due' },
  { id: 'PART', label: 'Part' },
];

const DEFAULT_FOOD_IMAGE = 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400&auto=format&fit=crop&q=80';

const DISH_IMAGE_MAP: Array<[RegExp, string]> = [
  [/butter\s*chicken|chicken\s*curry/i, 'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=400&auto=format&fit=crop&q=80'],
  [/kebab|tikka(?!.*chaat)|tandoori/i, 'https://images.unsplash.com/photo-1599487488170-d11ec9c172f0?w=400&auto=format&fit=crop&q=80'],
  [/palak\s*paneer|paneer/i, 'https://images.unsplash.com/photo-1631452180519-c014fe946bc7?w=400&auto=format&fit=crop&q=80'],
  [/dal|makhani|lentil/i, 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?w=400&auto=format&fit=crop&q=80'],
  [/biryani|pulao|rice/i, 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=400&auto=format&fit=crop&q=80'],
  [/naan|roti|paratha|breadstick/i, 'https://images.unsplash.com/photo-1601050690597-df0568f70950?w=400&auto=format&fit=crop&q=80'],
  [/chaat|tikki|samosa|pakora/i, 'https://images.unsplash.com/photo-1606491956689-2ea866880c84?w=400&auto=format&fit=crop&q=80'],
  [/gulab\s*jamun|sweet|mithai/i, 'https://images.unsplash.com/photo-1666190092159-3171cf0fbb12?w=400&auto=format&fit=crop&q=80'],
  [/kulfi|falooda|ice\s*cream|dessert/i, 'https://images.unsplash.com/photo-1563805042-7684c019e1cb?w=400&auto=format&fit=crop&q=80'],
  [/lassi|mango|smoothie/i, 'https://images.unsplash.com/photo-1553530666-ba11a7da3888?w=400&auto=format&fit=crop&q=80'],
  [/chai|tea|coffee/i, 'https://images.unsplash.com/photo-1571934811356-5cc061b6821f?w=400&auto=format&fit=crop&q=80'],
  [/shake|chocolate/i, 'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=400&auto=format&fit=crop&q=80'],
  [/cola|soda|drink|mojito|juice/i, 'https://images.unsplash.com/photo-1513558161293-cdaf765ed2fd?w=400&auto=format&fit=crop&q=80'],
  [/pizza/i, 'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=400&auto=format&fit=crop&q=80'],
  [/burger/i, 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=400&auto=format&fit=crop&q=80'],
  [/fries|potato/i, 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=400&auto=format&fit=crop&q=80'],
  [/dosa|idli|south/i, 'https://images.unsplash.com/photo-1630383249896-424e482df921?w=400&auto=format&fit=crop&q=80'],
  [/soup/i, 'https://images.unsplash.com/photo-1547592166-23ac45744acd?w=400&auto=format&fit=crop&q=80'],
];

function getPosItemImage(item: { name?: string; image?: string | null }): string {
  if (item.image) {
    const resolved = getImageUrl(item.image);
    if (resolved) return resolved;
  }
  const name = item.name || '';
  for (const [pattern, url] of DISH_IMAGE_MAP) {
    if (pattern.test(name)) return url;
  }
  return DEFAULT_FOOD_IMAGE;
}

interface CartLine {
  key: string;
  menuItemId: string;
  name: string;
  price: number;
  gstRate: number;
  variantId?: string;
  variantName?: string;
  addOns: Array<{ id: string; name: string; price: number }>;
  quantity: number;
  discount: number;
  specialInstructions: string;
}

export default function PosTerminalPage() {
  const qc = useQueryClient();
  const { user, accessToken } = useAuthStore();
  const [viewMode, setViewMode] = useState<'terminal' | 'walkin' | 'qr' | 'held' | 'history' | 'today'>('terminal');
  const [todayStatusFilter, setTodayStatusFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [vegOnly, setVegOnly] = useState(false);

  const [orderType, setOrderType] = useState('DINE_IN');
  const [tableId, setTableId] = useState('');
  const [tableNumber, setTableNumber] = useState('');
  const [tableError, setTableError] = useState(false);
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [orderDiscount, setOrderDiscount] = useState(0);
  const [serviceChargePct, setServiceChargePct] = useState(0);
  const [deliveryFee, setDeliveryFee] = useState(0);
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [isComplimentary, setIsComplimentary] = useState(false);
  const [quickPayMode, setQuickPayMode] = useState('CASH');
  const [markPaid, setMarkPaid] = useState(false);
  const [cartsByType, setCartsByType] = useState<Record<string, CartLine[]>>({
    DINE_IN: [],
    DELIVERY: [],
    PICKUP: [],
  });
  const cart = cartsByType[orderType] || [];
  const setCart = (updater: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
    setCartsByType((prev) => ({
      ...prev,
      [orderType]: typeof updater === 'function' ? updater(prev[orderType] || []) : updater,
    }));
  };

  // Modals
  const [customizingItem, setCustomizingItem] = useState<any>(null);
  const [selectedVariant, setSelectedVariant] = useState<any>(null);
  const [selectedAddOns, setSelectedAddOns] = useState<any[]>([]);
  const [itemNote, setItemNote] = useState('');

  const [payingOrder, setPayingOrder] = useState<any>(null);
  const [addingToOrder, setAddingToOrder] = useState<any>(null);
  const [cancellingOrder, setCancellingOrder] = useState<any>(null);
  const [paymentSplits, setPaymentSplits] = useState<Array<{ method: string; amount: string; reference: string }>>([
    { method: 'CASH', amount: '', reference: '' },
  ]);
  const [splitCount, setSplitCount] = useState(2);
  const [showSplitModal, setShowSplitModal] = useState(false);
  const [pendingPrintAfterPay, setPendingPrintAfterPay] = useState(false);

  const { data: menuData } = useQuery({
    queryKey: ['pos-menu-items'],
    queryFn: async () => (await api.get('/owner/menu/items')).data.data,
  });

  const { data: catData } = useQuery({
    queryKey: ['pos-menu-categories'],
    queryFn: async () => (await api.get('/owner/menu/categories')).data.data,
  });

  const { data: restaurantData } = useQuery({
    queryKey: ['pos-restaurant'],
    queryFn: async () => (await api.get('/owner/restaurant')).data.data?.restaurant,
  });

  const { data: ordersData } = useQuery({
    queryKey: ['rms-pos-orders'],
    queryFn: async () => (await api.get('/rms/pos/orders')).data.data,
    refetchInterval: 15000,
  });

  const { data: freeTablesData } = useQuery({
    queryKey: ['rms-pos-free-tables'],
    queryFn: async () => (await api.get('/rms/pos/free-tables')).data.data,
    refetchInterval: 15000,
  });

  useEffect(() => {
    const restId = typeof window !== 'undefined'
      ? localStorage.getItem('owner_active_restaurant_id') || user?.restaurantId
      : null;
    if (!restId) return;
    const socket = io(getSocketUrl(), { auth: { token: accessToken } });
    socket.emit('join:restaurant', restId);
    const refresh = () => {
      qc.invalidateQueries({ queryKey: ['rms-pos-orders'] });
      qc.invalidateQueries({ queryKey: ['rms-pos-free-tables'] });
    };
    socket.on('new_order', refresh);
    socket.on('order:updated', refresh);
    socket.on('table:updated', refresh);
    socket.on('table_session_updated', refresh);
    return () => { socket.disconnect(); };
  }, [accessToken, user?.restaurantId, qc]);

  const menuItems = menuData?.items || menuData?.menuItems || [];
  const categories = catData?.categories || [];
  const restaurant = restaurantData || null;
  const isKdsDisabled = Array.isArray(restaurant?.disabledTabs) && restaurant.disabledTabs.includes('kds');
  const allOrders = ordersData?.orders || [];
  const freeTables: Array<{ id?: string; tableNumber: string; label: string }> = freeTablesData?.freeTables || [];
  const heldOrders = allOrders.filter((o: any) => o.isHeld);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const sortUnpaidTopNewestFirst = (list: any[]) =>
    [...list].sort((a, b) => {
      const aPaid = a.paymentStatus === 'PAID' ? 1 : 0;
      const bPaid = b.paymentStatus === 'PAID' ? 1 : 0;
      if (aPaid !== bPaid) return aPaid - bPaid; // Unpaid at top, Paid below
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(); // Newest first
    });

  // Active Orders: ALL orders whose payment is NOT done yet (QR Guest, Dine-in, Delivery, Pickup, Walk-in)
  const activeOrdersOnly = sortUnpaidTopNewestFirst(
    allOrders.filter(
      (o: any) =>
        !o.isHeld &&
        o.status !== 'CANCELLED' &&
        o.paymentStatus !== 'PAID' &&
        o.paymentStatus !== 'REFUNDED'
    )
  );

  const isQrOrder = (o: any) =>
    o.channel === 'QR' ||
    o.orderType === 'QR_ORDER' ||
    (!o.orderNumber && Boolean(o.tableSessionId || o.tableNumber));

  // Walk-in: All Walk-in (POS) orders — unpaid/new at top, paid below
  const walkInOrders = sortUnpaidTopNewestFirst(
    allOrders.filter((o: any) => !o.isHeld && !isQrOrder(o) && o.channel === 'POS')
  );
  const activeWalkInCount = walkInOrders.filter(
    (o: any) => o.paymentStatus !== 'PAID' && o.paymentStatus !== 'REFUNDED' && o.status !== 'CANCELLED'
  ).length;

  // QR Orders: Today's ALL QR orders — unpaid/new at top, paid below
  const qrOrders = sortUnpaidTopNewestFirst(
    allOrders.filter(
      (o: any) =>
        !o.isHeld &&
        new Date(o.createdAt) >= startOfToday &&
        isQrOrder(o)
    )
  );
  const activeQrCount = qrOrders.length;
  const activeAllCount = activeOrdersOnly.length;
  const refundedOrders = [...allOrders]
    .filter((o: any) => !o.isHeld && o.paymentStatus === 'REFUNDED')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const cancelledOrders = [...allOrders]
    .filter((o: any) => !o.isHeld && o.status === 'CANCELLED' && o.paymentStatus !== 'REFUNDED')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const todayOrders = sortUnpaidTopNewestFirst(
    allOrders.filter((o: any) => !o.isHeld && new Date(o.createdAt) >= startOfToday)
  );
  const filteredTodayOrders = todayStatusFilter === 'ALL'
    ? todayOrders
    : todayOrders.filter((o: any) => o.status === todayStatusFilter);
  const nextBillNo = allOrders.length + 1;

  const filteredMenu = useMemo(() => {
    return menuItems.filter((m: any) => {
      if (!m.isAvailable) return false;
      if (vegOnly && !m.isVeg) return false;
      if (selectedCategory !== 'ALL' && m.categoryId !== selectedCategory) return false;
      if (search && !m.name.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
  }, [menuItems, vegOnly, selectedCategory, search]);

  const getChannelPrice = (item: any) => {
    if (orderType === 'DINE_IN' && item.dineInPrice != null) return item.dineInPrice;
    if (orderType === 'TAKEAWAY' && item.takeawayPrice != null) return item.takeawayPrice;
    if (orderType === 'DELIVERY' && item.deliveryPrice != null) return item.deliveryPrice;
    return item.price;
  };

  const addItemDirect = (item: any) => {
    if ((item.variants?.length > 0) || (item.addOns?.length > 0)) {
      setCustomizingItem(item);
      setSelectedVariant(item.variants?.[0] || null);
      setSelectedAddOns([]);
      setItemNote('');
      return;
    }
    pushToCart(item, null, [], '');
  };

  const pushToCart = (item: any, variant: any, addOns: any[], note: string) => {
    const basePrice = variant ? variant.price : getChannelPrice(item);
    const addOnSum = addOns.reduce((s, a) => s + (a.price || 0), 0);
    const unitPrice = basePrice + addOnSum;
    const key = `${item.id}-${variant?.id || 'base'}-${addOns.map((a) => a.id).sort().join(',')}-${note}`;

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.key === key);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + 1 };
        return copy;
      }
      return [
        ...prev,
        {
          key,
          menuItemId: item.id,
          name: item.name,
          price: unitPrice,
          gstRate: item.gstRate ?? 5,
          variantId: variant?.id,
          variantName: variant?.name,
          addOns,
          quantity: 1,
          discount: 0,
          specialInstructions: note,
        },
      ];
    });
    setCustomizingItem(null);
  };

  const totals = useMemo(() => {
    if (isComplimentary) {
      return { subtotal: 0, gst: 0, serviceCharge: 0, grandTotal: 0 };
    }
    let subtotal = 0;
    let gst = 0;
    for (const c of cart) {
      const line = Math.max(0, c.price * c.quantity - c.discount);
      subtotal += line;
      gst += (line * (c.gstRate ?? 5)) / 100;
    }
    const taxable = Math.max(0, subtotal - orderDiscount);
    const effectiveGst = subtotal > 0 ? (gst * taxable) / subtotal : 0;
    const serviceCharge = (taxable * serviceChargePct) / 100;
    const grandTotal = taxable + effectiveGst + serviceCharge + (orderType === 'DELIVERY' ? deliveryFee : 0);
    return {
      subtotal: Math.round(subtotal * 100) / 100,
      gst: Math.round(effectiveGst * 100) / 100,
      serviceCharge: Math.round(serviceCharge * 100) / 100,
      grandTotal: Math.round(grandTotal * 100) / 100,
    };
  }, [cart, orderDiscount, serviceChargePct, deliveryFee, orderType, isComplimentary]);

  const printReceiptWindow = (order: any) => {
    printCustomerBill({
      order: {
        id: order.invoiceNumber || order.orderNumber || order.id,
        tableNumber: order.tableNumber,
        guestName: order.guestName || 'Walk-in Guest',
        guestPhone: order.guestPhone,
        createdAt: order.createdAt,
        paymentMethod: order.counterPaymentMethod || order.paymentMethod,
        paymentStatus: order.paymentStatus,
        subtotal: Number(order.subtotal || 0),
        gstAmount: Number(order.gstAmount || 0),
        deliveryFee: Number(order.deliveryFee || 0),
        packagingFee: Number(order.packagingFee || 0),
        discount: Number(order.discount || 0),
        total: Number(order.total || 0),
        paymentSplits: order.paymentSplits || [],
        items: order.items || [],
      },
      restaurant: {
        name: restaurant?.name || 'Restaurant',
        address: restaurant?.address,
        city: restaurant?.city,
        phone: restaurant?.phone,
        gstin: restaurant?.gstin,
        fssaiNumber: restaurant?.fssaiNumber,
        themeColor: restaurant?.themeColor,
      },
      paperWidth: '80mm',
    });
  };

  const printKotWindow = (order: any, kots: any[], onlyPassedKots = false) => {
    const kotList = kots?.length
      ? kots
      : [{ kotNumber: order.orderNumber || 'KOT', tableNumber: order.tableNumber, type: order.addOnStatus ? 'ADDON' : 'REGULAR', items: order.items }];
    const firstKot = kotList[0];

    const itemsFromOrder = (order.items || []).map((i: any) => ({
      id: i.id,
      quantity: i.quantity,
      name: i.itemName || i.menuItem?.name || 'Item',
      menuItem: i.menuItem || { name: i.itemName || 'Item' },
      variant: i.variant || (i.variantName ? { name: i.variantName } : null),
      addOns: i.modifiers || i.addOns,
      notes: i.specialInstructions,
      isAddon: Boolean(i.isAddon),
    }));

    const itemsFromKots = kotList.flatMap((k: any) =>
      (k.items || []).map((i: any) => ({
        id: i.id,
        quantity: i.quantity,
        name: i.itemName || i.menuItem?.name || 'Item',
        menuItem: i.menuItem || { name: i.itemName || 'Item' },
        variant: i.variant || (i.variantName ? { name: i.variantName } : null),
        addOns: i.modifiers || i.addOns,
        notes: i.specialInstructions,
        isAddon: Boolean(i.isAddon || k.type === 'ADDON'),
      }))
    );

    const finalItems = onlyPassedKots
      ? (itemsFromKots.length > 0 ? itemsFromKots : itemsFromOrder)
      : (itemsFromOrder.length > 0 ? itemsFromOrder : itemsFromKots);

    const isAddonKot = onlyPassedKots
      ? kotList.some((k: any) => k.type === 'ADDON')
      : finalItems.some((i: any) => i.isAddon);

    printKitchenOrderTicket({
      order: {
        id: order.id,
        tableNumber: firstKot?.tableNumber || order.tableNumber || null,
        guestName: order.guestName || 'Walk-in Guest',
        guestPhone: order.guestPhone,
        createdAt: firstKot?.createdAt || order.createdAt,
        paymentMethod: order.counterPaymentMethod || order.paymentMethod,
        paymentStatus: order.paymentStatus,
        specialInstructions: firstKot?.notes || order.specialInstructions,
        kotNumber: firstKot?.kotNumber || order.orderNumber,
        isAddon: isAddonKot,
        isNewAddon: isAddonKot,
        orderSource: !isQrOrder(order) ? 'MANUAL' : 'QR',
        items: finalItems,
      },
      restaurantName: restaurant?.name || 'RESTAURANT',
      isAddonOnly: onlyPassedKots && isAddonKot,
      orderSource: !isQrOrder(order) ? 'MANUAL' : 'QR',
      paperWidth: '80mm',
    });
  };

  const createOrderMutation = useMutation({
    mutationFn: async (opts: { isHeld: boolean; printBill?: boolean; printKot?: boolean; settleNow?: boolean }) => {
      const res = await api.post('/rms/pos/orders', {
        orderType,
        tableId: tableId || undefined,
        tableNumber: tableNumber || undefined,
        guestName: guestName || 'Walk-in Guest',
        guestPhone: guestPhone || undefined,
        couponCode: couponCode || undefined,
        discountAmount: isComplimentary ? totals.subtotal : orderDiscount,
        serviceChargePercent: serviceChargePct,
        deliveryFee: orderType === 'DELIVERY' ? deliveryFee : 0,
        specialInstructions,
        isHeld: opts.isHeld,
        heldLabel: opts.isHeld ? (tableNumber === 'UNKNOWN' ? 'Unknown / Free Table' : tableNumber ? `Table ${tableNumber}` : guestName || 'Held Bill') : undefined,
        items: cart.map((c) => ({
          menuItemId: c.menuItemId,
          variantId: c.variantId,
          addOns: c.addOns,
          quantity: c.quantity,
          discount: c.discount,
          specialInstructions: c.specialInstructions,
        })),
      });
      const data = res.data.data;

      // Auto-settle if Pay mode is not DUE/PART and markPaid is checked and not held
      if (!opts.isHeld && opts.settleNow && markPaid && quickPayMode !== 'DUE' && quickPayMode !== 'PART' && data.order.total > 0) {
        await api.post(`/rms/pos/orders/${data.order.id}/pay`, {
          splits: [{ method: quickPayMode, amount: data.order.total }],
        });
      }
      return { data, opts };
    },
    onSuccess: ({ data, opts }) => {
      toast.success(opts.isHeld ? 'Bill saved on hold' : `Order ${data.order.orderNumber} created!`);
      const orderWithTable = { ...data.order, tableNumber: data.order.tableNumber || tableNumber || null };
      const isPartDeferred = !opts.isHeld && opts.settleNow && quickPayMode === 'PART';

      if (!isPartDeferred && opts.printBill) {
        printReceiptWindow(orderWithTable);
      }
      if (opts.printKot) {
        printKotWindow(orderWithTable, data.kots);
      }

      if (isPartDeferred) {
        const half = (Number(data.order.total) / 2).toFixed(2);
        const rem = (Number(data.order.total) - Number(half)).toFixed(2);
        setPendingPrintAfterPay(Boolean(opts.printBill));
        setPayingOrder(orderWithTable);
        setPaymentSplits([
          { method: 'CASH', amount: half, reference: '' },
          { method: 'UPI', amount: rem, reference: '' },
        ]);
      }

      setCartsByType((prev) => ({ ...prev, [orderType]: [] }));
      if (orderType === 'DINE_IN') {
        setTableId('');
        setTableNumber('');
      }
      setOrderDiscount(0);
      setCouponCode('');
      setSpecialInstructions('');
      setIsComplimentary(false);
      setMarkPaid(false);
      qc.invalidateQueries({ queryKey: ['rms-pos-orders'] });
      qc.invalidateQueries({ queryKey: ['rms-pos-free-tables'] });
      qc.invalidateQueries({ queryKey: ['table-sessions-active'] });
      qc.invalidateQueries({ queryKey: ['owner-orders'] });
      qc.invalidateQueries({ queryKey: ['owner-dashboard'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Failed to process order'),
  });

  const payMutation = useMutation({
    mutationFn: async () => {
      const validSplits = paymentSplits
        .filter((s) => Number(s.amount) > 0)
        .map((s) => ({ method: s.method, amount: Number(s.amount), reference: s.reference || undefined }));
      return (await api.post(`/rms/pos/orders/${payingOrder.id}/pay`, { splits: validSplits })).data.data;
    },
    onSuccess: (settledData: any) => {
      toast.success('Payment recorded & invoice settled!');
      const shouldPrint = pendingPrintAfterPay || (settledData?.order?.paymentSplits?.length > 1);
      setPendingPrintAfterPay(false);
      setPayingOrder(null);
      qc.invalidateQueries({ queryKey: ['rms-pos-orders'] });
      qc.invalidateQueries({ queryKey: ['rms-pos-free-tables'] });
      qc.invalidateQueries({ queryKey: ['table-sessions-active'] });
      qc.invalidateQueries({ queryKey: ['owner-orders'] });
      qc.invalidateQueries({ queryKey: ['owner-dashboard'] });
      if (shouldPrint && settledData?.order) {
        printReceiptWindow(settledData.order);
      }
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Payment failed'),
  });

  const resumeMutation = useMutation({
    mutationFn: async (id: string) => (await api.post(`/rms/pos/orders/${id}/resume`)).data,
    onSuccess: () => {
      toast.success('Held order resumed and sent to kitchen!');
      qc.invalidateQueries({ queryKey: ['rms-pos-orders'] });
      setViewMode('history');
    },
  });

  const refundMutation = useMutation({
    mutationFn: async ({ id, amount }: { id: string; amount: number }) =>
      (await api.post(`/rms/pos/orders/${id}/refund`, { amount, reason: 'POS Refund' })).data,
    onSuccess: () => {
      toast.success('Order refunded');
      qc.invalidateQueries({ queryKey: ['rms-pos-orders'] });
    },
  });

  const submitPosOrder = (opts: { isHeld: boolean; printBill?: boolean; printKot?: boolean; settleNow?: boolean }) => {
    if (orderType === 'DINE_IN' && !opts.isHeld && !tableNumber) {
      setTableError(true);
      toast.error('Please select a table number for Dine-In order');
      return;
    }
    setTableError(false);
    createOrderMutation.mutate(opts);
  };

  const addAddonItemsMutation = useMutation({
    mutationFn: async ({ printKot }: { printKot: boolean }) => {
      const res = await api.post(`/rms/pos/orders/${addingToOrder.id}/add-items`, {
        items: cart.map((c) => ({
          menuItemId: c.menuItemId,
          variantId: c.variantId,
          addOns: c.addOns,
          quantity: c.quantity,
          discount: c.discount,
          specialInstructions: c.specialInstructions,
        })),
      });
      return { data: res.data.data, printKot };
    },
    onSuccess: ({ data, printKot }) => {
      toast.success(`Items added to ${addingToOrder?.orderNumber || 'order'}!`);
      if (printKot) printKotWindow(data.order, data.kots, true);
      setCartsByType((prev) => ({ ...prev, [orderType]: [] }));
      setAddingToOrder(null);
      qc.invalidateQueries({ queryKey: ['rms-pos-orders'] });
      qc.invalidateQueries({ queryKey: ['owner-orders'] });
      qc.invalidateQueries({ queryKey: ['owner-dashboard'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Failed to add items'),
  });

  const cancelOrderMutation = useMutation({
    mutationFn: async (id: string) => (await api.post(`/rms/pos/orders/${id}/cancel`, { reason: 'Cancelled from POS' })).data,
    onSuccess: (_data, cancelledId) => {
      toast.success('Order cancelled & table released');
      if (addingToOrder?.id === cancelledId) {
        setAddingToOrder(null);
      }
      setCancellingOrder(null);
      qc.invalidateQueries({ queryKey: ['rms-pos-orders'] });
      qc.invalidateQueries({ queryKey: ['rms-pos-free-tables'] });
      qc.invalidateQueries({ queryKey: ['table-sessions-active'] });
      qc.invalidateQueries({ queryKey: ['owner-orders'] });
      qc.invalidateQueries({ queryKey: ['owner-dashboard'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || 'Failed to cancel order'),
  });

  const startAddonForOrder = (order: any) => {
    const targetType = order.orderType === 'DELIVERY' ? 'DELIVERY' : order.orderType === 'PICKUP' ? 'PICKUP' : 'DINE_IN';
    setAddingToOrder(order);
    setOrderType(targetType);
    setCartsByType((prev) => ({ ...prev, [targetType]: [] }));
    setViewMode('terminal');
  };

  const resetCurrentOrder = () => {
    setAddingToOrder(null);
    setCartsByType((prev) => ({ ...prev, [orderType]: [] }));
    setTableId('');
    setTableNumber('');
    setGuestName('');
    setGuestPhone('');
    setOrderDiscount(0);
    setCouponCode('');
    setSpecialInstructions('');
    setIsComplimentary(false);
    setMarkPaid(false);
    setViewMode('terminal');
  };

  return (
    <div className="min-h-screen lg:h-screen w-full bg-background flex flex-col lg:overflow-hidden">
      {/* TOP BAR */}
      <header className="min-h-14 py-2 border-b border-border bg-card px-3 sm:px-4 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 font-display font-extrabold text-base tracking-tight">
            <span className="w-8 h-8 rounded-xl bg-brand-500 text-white flex items-center justify-center">
              <UtensilsCrossed className="w-4 h-4" />
            </span>
            <span>{restaurant?.name ? `${restaurant.name} • POS` : 'POS Billing'}</span>
          </div>
          <button
            onClick={resetCurrentOrder}
            className="px-3 py-1.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-xs font-bold tracking-wide transition"
          >
            NEW ORDER
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <button
            onClick={() => setViewMode('terminal')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${viewMode === 'terminal' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`}
          >
            Billing Grid
          </button>
          <button
            onClick={() => setViewMode('walkin')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${viewMode === 'walkin' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`}
          >
            <User className="w-3.5 h-3.5" /> Walk-in ({activeWalkInCount})
          </button>
          <button
            onClick={() => setViewMode('qr')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${viewMode === 'qr' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`}
          >
            <QrCode className="w-3.5 h-3.5" /> QR Orders ({activeQrCount})
          </button>
          <button
            onClick={() => setViewMode('held')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${viewMode === 'held' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`}
          >
            <PauseCircle className="w-3.5 h-3.5" /> Held ({heldOrders.length})
          </button>
          <button
            onClick={() => setViewMode('history')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${viewMode === 'history' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`}
          >
            <Receipt className="w-3.5 h-3.5" /> Active Orders ({activeAllCount})
          </button>
          <button
            onClick={() => setViewMode('today')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${viewMode === 'today' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`}
          >
            <Receipt className="w-3.5 h-3.5" /> Today&apos;s Orders ({todayOrders.length})
          </button>
          <ThemeToggle size="sm" />
        </div>
      </header>

      {/* MAIN WORKSPACE */}
      {viewMode === 'terminal' && (
        <div className="flex-1 lg:min-h-0 flex flex-col lg:flex-row lg:overflow-hidden">
          {/* LEFT: VERTICAL CATEGORY RAIL */}
          <aside className="w-full lg:w-44 xl:w-48 bg-card border-b lg:border-b-0 lg:border-r border-border flex lg:flex-col overflow-x-auto lg:overflow-y-auto shrink-0 no-scrollbar">
            <button
              onClick={() => setSelectedCategory('ALL')}
              className={`px-4 py-3 text-left text-xs font-bold border-r lg:border-r-0 lg:border-b border-border whitespace-nowrap transition ${
                selectedCategory === 'ALL'
                  ? 'bg-emerald-600 text-white'
                  : 'text-foreground hover:bg-muted'
              }`}
            >
              All Items
            </button>
            {categories.map((c: any) => (
              <button
                key={c.id}
                onClick={() => setSelectedCategory(c.id)}
                className={`px-4 py-3 text-left text-xs font-semibold border-r lg:border-r-0 lg:border-b border-border whitespace-nowrap truncate transition ${
                  selectedCategory === c.id
                    ? 'bg-emerald-600 text-white font-bold'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {c.name}
              </button>
            ))}
          </aside>

          {/* CENTER: SEARCH + ITEM GRID WITH IMAGES */}
          <section className="flex-1 min-w-0 flex flex-col bg-muted/20 lg:overflow-hidden">
            <div className="p-3 bg-card border-b border-border flex items-center gap-3 shrink-0">
              <div className="relative flex-1">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  placeholder="Search item by name..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-input bg-background text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/40"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer px-3 py-2 rounded-lg border border-border bg-background shrink-0">
                <input type="checkbox" checked={vegOnly} onChange={(e) => setVegOnly(e.target.checked)} />
                Veg Only
              </label>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {filteredMenu.length === 0 ? (
                <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
                  No menu items match your filter.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2.5">
                  {filteredMenu.map((item: any) => {
                    const imgSrc = getPosItemImage(item);
                    return (
                      <button
                        key={item.id}
                        onClick={() => addItemDirect(item)}
                        className="bg-card border border-border hover:border-brand-500 rounded-xl overflow-hidden text-left transition flex flex-col justify-between group shadow-xs hover:shadow-md"
                      >
                        <div className="relative w-full h-24 bg-muted/60 overflow-hidden">
                          <img
                            src={imgSrc}
                            alt={item.name}
                            loading="lazy"
                            onError={(e) => {
                              const target = e.currentTarget;
                              if (target.src !== DEFAULT_FOOD_IMAGE) {
                                target.src = DEFAULT_FOOD_IMAGE;
                              }
                            }}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                          />
                          <span
                            className={`absolute top-1.5 right-1.5 w-3 h-3 rounded-full border-2 border-white shadow-xs ${
                              item.isVeg ? 'bg-emerald-500' : 'bg-red-500'
                            }`}
                          />
                        </div>
                        <div className="p-2.5 space-y-1">
                          <div className="font-semibold text-xs leading-tight line-clamp-2 group-hover:text-brand-500">
                            {item.name}
                          </div>
                          <div className="flex items-center justify-between pt-0.5">
                            <span className="font-bold text-xs text-foreground">₹{getChannelPrice(item)}</span>
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-medium">
                              {item.stationCode === 'MAIN_KITCHEN' ? 'KITCHEN' : item.stationCode}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* RIGHT: PETPOOJA-STYLE BILLING & KOT PANEL */}
          <aside className="w-full lg:w-[400px] xl:w-[440px] bg-card border-t lg:border-t-0 lg:border-l border-border flex flex-col shrink-0 lg:overflow-hidden">
            {addingToOrder && (
              <div className="bg-amber-500/15 border-b border-amber-500/30 px-3 py-2 flex items-center justify-between gap-2 text-xs shrink-0">
                <div className="min-w-0">
                  <div className="font-bold text-amber-700 dark:text-amber-300 truncate">
                    + Add-on to {addingToOrder.orderNumber || addingToOrder.id.slice(-8)}
                  </div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    {addingToOrder.tableNumber ? `Table ${addingToOrder.tableNumber} • ` : ''}{addingToOrder.guestName || 'Walk-in Guest'}
                  </div>
                </div>
                <button
                  onClick={() => { setAddingToOrder(null); setCart([]); }}
                  className="px-2 py-1 rounded-lg bg-background border border-border text-[11px] font-semibold shrink-0"
                >
                  Cancel
                </button>
              </div>
            )}
            {/* Order Type Tabs */}
            <div className="grid grid-cols-3 border-b border-border shrink-0">
              {ORDER_TYPES.map((ot) => (
                <button
                  key={ot.id}
                  disabled={Boolean(addingToOrder)}
                  onClick={() => {
                    setOrderType(ot.id);
                    setTableError(false);
                  }}
                  className={`py-2.5 px-1 text-[11px] font-bold tracking-wide transition border-r last:border-r-0 border-border disabled:opacity-60 disabled:cursor-not-allowed ${
                    orderType === ot.id
                      ? 'bg-brand-500 text-white'
                      : 'bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {ot.label}
                </button>
              ))}
            </div>

            {/* Table / Customer / Bill No Strip (adapts to DINE IN, DELIVERY, PICK UP) */}
            <div className="grid grid-cols-12 border-b border-border bg-muted/20 text-xs shrink-0">
              {addingToOrder ? (
                <div className="col-span-4 border-r border-border p-1.5 flex items-center gap-1 opacity-60 cursor-not-allowed bg-muted/40">
                  <Utensils className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <span className="truncate font-semibold">
                    {addingToOrder.tableNumber ? `Table ${addingToOrder.tableNumber}` : addingToOrder.orderType}
                  </span>
                </div>
              ) : orderType === 'DINE_IN' ? (
                <div className={`col-span-4 border-r border-border p-1.5 flex items-center gap-1 transition ${tableError ? 'ring-2 ring-inset ring-red-500 bg-red-500/10' : ''}`}>
                  <Utensils className={`w-3.5 h-3.5 shrink-0 ${tableError ? 'text-red-500' : 'text-muted-foreground'}`} />
                  <select
                    value={tableNumber}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTableNumber(val);
                      if (val) setTableError(false);
                      const found = freeTables.find((t) => t.tableNumber === val);
                      setTableId(found?.id || '');
                    }}
                    className="w-full bg-transparent text-xs focus:outline-none cursor-pointer"
                  >
                    <option value="" className="bg-card text-foreground">
                      Select Table ({freeTables.length} free)
                    </option>
                    <option value="UNKNOWN" className="bg-card text-foreground font-semibold">
                      Unknown / Free Table (Always Available)
                    </option>
                    {freeTables.map((t) => (
                      <option key={t.tableNumber} value={t.tableNumber} className="bg-card text-foreground">
                        {t.label} (Free)
                      </option>
                    ))}
                  </select>
                </div>
              ) : orderType === 'DELIVERY' ? (
                <div className="col-span-4 border-r border-border p-1.5 flex items-center gap-1">
                  <Truck className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  <input
                    type="number"
                    placeholder="Del. Fee ₹"
                    value={deliveryFee || ''}
                    onChange={(e) => setDeliveryFee(Number(e.target.value) || 0)}
                    className="w-full bg-transparent text-xs focus:outline-none"
                  />
                </div>
              ) : (
                <div className="col-span-4 border-r border-border p-1.5 flex items-center gap-1 text-muted-foreground font-medium">
                  <ShoppingBag className="w-3.5 h-3.5 shrink-0" />
                  <span>Counter Pickup</span>
                </div>
              )}
              <div className="col-span-3 border-r border-border p-1.5 flex items-center gap-1">
                <User className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                <input
                  disabled={Boolean(addingToOrder)}
                  placeholder="Guest"
                  value={addingToOrder ? (addingToOrder.guestName || 'Walk-in Guest') : guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  className="w-full bg-transparent text-xs focus:outline-none disabled:opacity-60"
                />
              </div>
              <div className="col-span-3 border-r border-border p-1.5 flex items-center gap-1">
                <Phone className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                <input
                  disabled={Boolean(addingToOrder)}
                  placeholder="Phone"
                  value={addingToOrder ? (addingToOrder.guestPhone || '') : guestPhone}
                  onChange={(e) => setGuestPhone(e.target.value)}
                  className="w-full bg-transparent text-xs focus:outline-none disabled:opacity-60"
                />
              </div>
              <div className="col-span-2 p-1.5 text-center bg-muted/50 flex flex-col justify-center">
                <span className="text-[9px] text-muted-foreground leading-none">Bill No.</span>
                <span className="font-bold text-xs">{nextBillNo}</span>
              </div>
            </div>

            {/* ITEMS / QTY / PRICE HEADER */}
            <div className="grid grid-cols-12 px-3 py-2 bg-muted/40 border-b border-border text-[11px] font-bold text-muted-foreground uppercase tracking-wider shrink-0">
              <div className="col-span-6">Items</div>
              <div className="col-span-3 text-center">Qty</div>
              <div className="col-span-3 text-right">Price</div>
            </div>

            {/* CART ITEMS LIST */}
            <div className="flex-1 overflow-y-auto divide-y divide-border">
              {cart.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-muted-foreground p-6 text-center">
                  <UtensilsCrossed className="w-12 h-12 mb-2 opacity-20" />
                  <div className="font-semibold text-sm">No Item Selected</div>
                  <div className="text-xs opacity-75">Please select item from Left Menu</div>
                </div>
              ) : (
                cart.map((c) => (
                  <div key={c.key} className="grid grid-cols-12 items-center px-3 py-2 text-xs gap-1">
                    <div className="col-span-6 min-w-0">
                      <div className="font-semibold truncate">
                        {c.name} {c.variantName ? `(${c.variantName})` : ''}
                      </div>
                      {c.addOns.length > 0 && (
                        <div className="text-[10px] text-muted-foreground truncate">
                          + {c.addOns.map((a) => a.name).join(', ')}
                        </div>
                      )}
                      {c.specialInstructions && (
                        <div className="text-[10px] text-amber-600 truncate">Note: {c.specialInstructions}</div>
                      )}
                    </div>
                    <div className="col-span-3 flex items-center justify-center gap-1">
                      <button
                        onClick={() => setCart((prev) => prev.map((x) => x.key === c.key ? { ...x, quantity: Math.max(1, x.quantity - 1) } : x))}
                        className="p-1 rounded bg-muted hover:bg-muted/80"
                      ><Minus className="w-3 h-3" /></button>
                      <span className="w-5 text-center font-bold">{c.quantity}</span>
                      <button
                        onClick={() => setCart((prev) => prev.map((x) => x.key === c.key ? { ...x, quantity: x.quantity + 1 } : x))}
                        className="p-1 rounded bg-muted hover:bg-muted/80"
                      ><Plus className="w-3 h-3" /></button>
                    </div>
                    <div className="col-span-3 flex items-center justify-end gap-1.5">
                      <span className="font-bold">₹{(c.price * c.quantity).toFixed(0)}</span>
                      <button
                        onClick={() => setCart((prev) => prev.filter((x) => x.key !== c.key))}
                        className="text-destructive hover:bg-destructive/10 p-1 rounded"
                      ><Trash2 className="w-3 h-3" /></button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* COMPACT DISCOUNT / COUPON / NOTE BAR */}
            <div className="p-2 border-t border-border bg-muted/20 grid grid-cols-3 gap-1.5 shrink-0">
              <input placeholder="Coupon" value={couponCode} onChange={(e) => setCouponCode(e.target.value.toUpperCase())} className="px-2 py-1 rounded border border-input bg-background text-xs" />
              <input type="number" placeholder="Disc ₹" value={orderDiscount || ''} onChange={(e) => setOrderDiscount(Number(e.target.value) || 0)} className="px-2 py-1 rounded border border-input bg-background text-xs" />
              <input placeholder="Order note..." value={specialInstructions} onChange={(e) => setSpecialInstructions(e.target.value)} className="px-2 py-1 rounded border border-input bg-background text-xs" />
            </div>

            {/* WARM SUMMARY + PAYMENT + 4 ACTION BUTTONS */}
            <div className="bg-amber-50/90 dark:bg-zinc-900 text-foreground dark:text-zinc-100 border-t border-amber-200/80 dark:border-zinc-800 p-3 space-y-2.5 shrink-0">
              <div className="flex items-center justify-between text-xs text-muted-foreground dark:text-zinc-400">
                <span>Subtotal: ₹{totals.subtotal.toFixed(2)} • GST: ₹{totals.gst.toFixed(2)}</span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-foreground dark:text-zinc-200 font-medium">
                  <input type="checkbox" checked={isComplimentary} onChange={(e) => setIsComplimentary(e.target.checked)} />
                  Complimentary
                </label>
              </div>

              <div className="flex items-center justify-between border-t border-amber-200/80 dark:border-zinc-800 pt-1.5">
                <span className="font-bold text-sm">Total</span>
                <span className="font-extrabold text-xl text-brand-600 dark:text-brand-400">₹{totals.grandTotal.toFixed(2)}</span>
              </div>

              {/* Payment Radio Row + It's Paid Below */}
              <div className="bg-amber-100/70 dark:bg-zinc-800/80 border border-amber-200/70 dark:border-zinc-700/60 rounded-lg px-2.5 py-2 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-center gap-3.5">
                  {QUICK_PAY_MODES.map((pm) => (
                    <label key={pm.id} className="inline-flex items-center gap-1 cursor-pointer font-medium">
                      <input
                        type="radio"
                        name="quickPay"
                        checked={quickPayMode === pm.id}
                        onChange={() => setQuickPayMode(pm.id)}
                      />
                      <span>{pm.label}</span>
                    </label>
                  ))}
                </div>
                <div className="flex items-center justify-center border-t border-amber-200/70 dark:border-zinc-700/60 pt-1.5">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-emerald-700 dark:text-emerald-400 font-semibold">
                    <input type="checkbox" checked={markPaid} onChange={(e) => setMarkPaid(e.target.checked)} />
                    <span>It&apos;s Paid</span>
                  </label>
                </div>
              </div>

              {/* Action Buttons: Add-on mode vs Normal mode */}
              {addingToOrder ? (
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    disabled={cart.length === 0 || addAddonItemsMutation.isPending}
                    onClick={() => addAddonItemsMutation.mutate({ printKot: false })}
                    className="py-2.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-50"
                  >
                    + Add to Order
                  </button>
                  <button
                    disabled={cart.length === 0 || addAddonItemsMutation.isPending}
                    onClick={() => addAddonItemsMutation.mutate({ printKot: true })}
                    className="py-2.5 rounded-lg bg-stone-800 hover:bg-stone-900 dark:bg-zinc-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    Add &amp; Print KOT
                  </button>
                </div>
              ) : (
                <>
              <div className={`grid grid-cols-2 ${isKdsDisabled ? 'sm:grid-cols-3' : 'sm:grid-cols-4'} gap-1.5`}>
                <button
                  disabled={cart.length === 0 || createOrderMutation.isPending}
                  onClick={() => submitPosOrder({ isHeld: false, settleNow: true })}
                  className="py-2.5 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-50 shadow-xs"
                >
                  SAVE
                </button>
                <button
                  disabled={cart.length === 0 || createOrderMutation.isPending}
                  onClick={() => submitPosOrder({ isHeld: false, settleNow: true, printBill: true })}
                  className="py-2.5 rounded-lg bg-stone-800 hover:bg-stone-900 dark:bg-zinc-700 dark:hover:bg-zinc-600 text-white text-[11px] font-bold disabled:opacity-50"
                >
                  SAVE &amp; PRINT
                </button>
                {!isKdsDisabled && (
                  <button
                    disabled={cart.length === 0 || createOrderMutation.isPending}
                    onClick={() => submitPosOrder({ isHeld: false, settleNow: false })}
                    className="py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 shadow-xs"
                  >
                    KOT
                  </button>
                )}
                <button
                  disabled={cart.length === 0 || createOrderMutation.isPending}
                  onClick={() => submitPosOrder({ isHeld: false, settleNow: false, printKot: true })}
                  className="py-2.5 rounded-lg bg-stone-800 hover:bg-stone-900 dark:bg-zinc-700 dark:hover:bg-zinc-600 text-white text-[11px] font-bold disabled:opacity-50"
                >
                  KOT &amp; PRINT
                </button>
              </div>
              <button
                disabled={cart.length === 0 || createOrderMutation.isPending}
                onClick={() => createOrderMutation.mutate({ isHeld: true })}
                className="w-full py-1.5 rounded-lg border border-amber-300 dark:border-zinc-700 bg-white/60 dark:bg-transparent text-stone-700 dark:text-zinc-300 hover:bg-amber-100/80 dark:hover:bg-zinc-800 text-[11px] font-semibold disabled:opacity-40"
              >
                Hold Bill for Later
              </button>
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* WALK-IN ORDERS TAB */}
      {viewMode === 'walkin' && (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="bg-card border border-border rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-border">
              <h2 className="font-bold text-base flex items-center gap-2">
                <User className="w-4 h-4 text-brand-500" /> Walk-in Guest &amp; Counter Orders
              </h2>
              <p className="text-xs text-muted-foreground">Walk-in dine-in, delivery, and pickup orders synced with table sessions.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>
                    <th className="p-3 font-medium">Order / Table</th>
                    <th className="p-3 font-medium">Guest</th>
                    <th className="p-3 font-medium">Items</th>
                    <th className="p-3 font-medium">Status</th>
                    <th className="p-3 font-medium">Total</th>
                    <th className="p-3 font-medium">Payment</th>
                    <th className="p-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {walkInOrders.map((o: any) => (
                    <tr key={o.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-bold text-xs">{o.tableNumber ? (o.tableNumber === 'UNKNOWN' ? 'Unknown / Free Table' : `Table ${o.tableNumber}`) : o.orderType}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">{o.orderNumber || o.id.slice(-8)}</div>
                      </td>
                      <td className="p-3 text-xs">{o.guestName || 'Walk-in Guest'} {o.guestPhone ? `• ${o.guestPhone}` : ''}</td>
                      <td className="p-3 text-xs max-w-xs truncate">
                        {(o.items || []).map((i: any) => `${i.quantity}x ${i.menuItem?.name || 'Item'}`).join(', ')}
                      </td>
                      <td className="p-3 text-xs font-semibold">{o.status}</td>
                      <td className="p-3 font-semibold">₹{o.total.toFixed(2)}</td>
                      <td className="p-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                          o.paymentStatus === 'PAID' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'
                        }`}>{o.paymentStatus}</span>
                      </td>
                      <td className="p-3 text-right space-x-1.5">
                        {o.paymentStatus !== 'PAID' && o.paymentStatus !== 'REFUNDED' && o.status !== 'CANCELLED' && (
                          <>
                            <button
                              onClick={() => startAddonForOrder(o)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                            >+ Add-on</button>
                            <button
                              onClick={() => {
                                setPayingOrder(o);
                                setPaymentSplits([{ method: 'CASH', amount: String(o.total), reference: '' }]);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-brand-500 text-white text-xs font-medium"
                            >Pay</button>
                            <button
                              onClick={() => setCancellingOrder(o)}
                              className="px-2 py-1 rounded-lg bg-destructive/10 text-destructive hover:bg-destructive/20 text-xs font-medium"
                            >Cancel</button>
                          </>
                        )}
                        <button onClick={() => printKotWindow(o, o.kots || [])} title="Print KOT" className="px-2 py-1 rounded-lg border border-border text-xs">KOT</button>
                        <button onClick={() => printReceiptWindow(o)} title="Print Bill" className="p-1.5 rounded-lg hover:bg-muted"><Printer className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  ))}
                  {walkInOrders.length === 0 && (
                    <tr><td colSpan={7} className="p-10 text-center text-muted-foreground">No walk-in orders yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* QR ORDERS TAB */}
      {viewMode === 'qr' && (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="bg-card border border-border rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div>
                <h2 className="font-bold text-base flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-brand-500" /> Live QR Code Orders
                </h2>
                <p className="text-xs text-muted-foreground">Orders placed by guests scanning table QR codes appear here in real time.</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>
                    <th className="p-3 font-medium">Order / Table</th>
                    <th className="p-3 font-medium">Guest</th>
                    <th className="p-3 font-medium">Items</th>
                    <th className="p-3 font-medium">Status</th>
                    <th className="p-3 font-medium">Total</th>
                    <th className="p-3 font-medium">Payment</th>
                    <th className="p-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {qrOrders.map((o: any) => (
                    <tr key={o.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-bold text-xs">{o.tableNumber ? `Table ${o.tableNumber}` : 'QR Order'}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">{o.orderNumber || o.id.slice(-8)}</div>
                      </td>
                      <td className="p-3 text-xs">{o.guestName || 'Guest'} {o.guestPhone ? `• ${o.guestPhone}` : ''}</td>
                      <td className="p-3 text-xs max-w-xs truncate">
                        {(o.items || []).map((i: any) => `${i.quantity}x ${i.menuItem?.name || 'Item'}`).join(', ')}
                      </td>
                      <td className="p-3 text-xs font-semibold">{o.status}</td>
                      <td className="p-3 font-semibold">₹{o.total.toFixed(2)}</td>
                      <td className="p-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                          o.paymentStatus === 'PAID' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'
                        }`}>{o.paymentStatus}</span>
                      </td>
                      <td className="p-3 text-right space-x-1.5">
                        {o.paymentStatus !== 'PAID' && o.paymentStatus !== 'REFUNDED' && o.status !== 'CANCELLED' && (
                          <>
                            <button
                              onClick={() => startAddonForOrder(o)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                            >+ Add-on</button>
                            <button
                              onClick={() => {
                                setPayingOrder(o);
                                setPaymentSplits([{ method: 'CASH', amount: String(o.total), reference: '' }]);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-brand-500 text-white text-xs font-medium"
                            >Pay</button>
                            <button
                              onClick={() => setCancellingOrder(o)}
                              className="px-2 py-1 rounded-lg bg-destructive/10 text-destructive hover:bg-destructive/20 text-xs font-medium"
                            >Cancel</button>
                          </>
                        )}
                        <button onClick={() => printKotWindow(o, o.kots || [])} title="Print KOT" className="px-2 py-1 rounded-lg border border-border text-xs">KOT</button>
                        <button onClick={() => printReceiptWindow(o)} title="Print Bill" className="p-1.5 rounded-lg hover:bg-muted"><Printer className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  ))}
                  {qrOrders.length === 0 && (
                    <tr><td colSpan={7} className="p-10 text-center text-muted-foreground">No QR code orders yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* HELD ORDERS */}
      {viewMode === 'held' && (
        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-4 content-start">
          {heldOrders.length === 0 ? (
            <div className="col-span-full bg-card border border-border rounded-2xl p-10 text-center text-muted-foreground">No held orders.</div>
          ) : (
            heldOrders.map((o: any) => (
              <div key={o.id} className="bg-card border border-border rounded-2xl p-4 space-y-3">
                <div className="flex justify-between items-start">
                  <div>
                    <div className="font-bold">{o.heldLabel || o.orderNumber}</div>
                    <div className="text-xs text-muted-foreground">{o.orderType} • {o.items?.length || 0} items</div>
                  </div>
                  <span className="font-bold text-brand-500">₹{o.total.toFixed(2)}</span>
                </div>
                <button
                  onClick={() => resumeMutation.mutate(o.id)}
                  className="w-full py-2 rounded-xl bg-brand-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <PlayCircle className="w-4 h-4" /> Resume & Send to Kitchen
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* TODAY'S ALL ORDERS */}
      {viewMode === 'today' && (
        <div className="flex-1 overflow-y-auto p-3 sm:p-6">
          <div className="bg-card border border-border rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-bold text-base">Today&apos;s All Orders ({todayOrders.length})</h2>
                <p className="text-xs text-muted-foreground">
                  Total Sales: ₹{todayOrders.filter((o: any) => o.status !== 'CANCELLED').reduce((s: number, o: any) => s + o.total, 0).toFixed(2)} • Paid: ₹{todayOrders.filter((o: any) => o.paymentStatus === 'PAID').reduce((s: number, o: any) => s + o.total, 0).toFixed(2)}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {['ALL', 'CONFIRMED', 'PREPARING', 'READY', 'DELIVERED', 'CANCELLED'].map((st) => (
                  <button
                    key={st}
                    onClick={() => setTodayStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition ${
                      todayStatusFilter === st ? 'bg-brand-500 text-white' : 'bg-muted hover:bg-muted/80 text-muted-foreground'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>
                    <th className="p-3 font-medium">Order / Time</th>
                    <th className="p-3 font-medium">Source / Type</th>
                    <th className="p-3 font-medium">Guest</th>
                    <th className="p-3 font-medium">Items</th>
                    <th className="p-3 font-medium">Order Status</th>
                    <th className="p-3 font-medium">Total</th>
                    <th className="p-3 font-medium">Payment</th>
                    <th className="p-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredTodayOrders.map((o: any) => (
                    <tr key={o.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-mono text-xs font-semibold">{o.orderNumber || o.id.slice(-8)}</div>
                        <div className="text-[11px] text-muted-foreground">{new Date(o.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                      </td>
                      <td className="p-3 text-xs">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold mr-1.5 ${!isQrOrder(o) ? 'bg-blue-500/10 text-blue-600' : 'bg-brand-500/10 text-brand-600'}`}>
                          {!isQrOrder(o) ? 'WALK-IN' : 'QR'}
                        </span>
                        {o.orderType} {o.tableNumber ? `• T${o.tableNumber}` : ''}
                      </td>
                      <td className="p-3 text-xs">{o.guestName || 'Walk-in Guest'}</td>
                      <td className="p-3 text-xs max-w-xs truncate">
                        {(o.items || []).map((i: any) => `${i.quantity}x ${i.menuItem?.name || 'Item'}`).join(', ')}
                      </td>
                      <td className="p-3">
                        <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                          o.status === 'DELIVERED' ? 'bg-emerald-500/10 text-emerald-600' :
                          o.status === 'CANCELLED' ? 'bg-destructive/10 text-destructive' :
                          o.status === 'READY' ? 'bg-blue-500/10 text-blue-600' :
                          'bg-amber-500/10 text-amber-600'
                        }`}>
                          {o.status}
                        </span>
                      </td>
                      <td className="p-3 font-semibold">₹{o.total.toFixed(2)}</td>
                      <td className="p-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                          o.paymentStatus === 'PAID' ? 'bg-emerald-500/10 text-emerald-600' :
                          o.paymentStatus === 'REFUNDED' ? 'bg-destructive/10 text-destructive' :
                          'bg-amber-500/10 text-amber-600'
                        }`}>
                          {o.paymentStatus}
                        </span>
                      </td>
                      <td className="p-3 text-right space-x-1.5">
                        {o.paymentStatus !== 'PAID' && o.paymentStatus !== 'REFUNDED' && o.status !== 'CANCELLED' && (
                          <button
                            onClick={() => {
                              setPayingOrder(o);
                              setPaymentSplits([{ method: 'CASH', amount: String(o.total), reference: '' }]);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-brand-500 text-white text-xs"
                          >
                            Pay
                          </button>
                        )}
                        <button onClick={() => printKotWindow(o, o.kots || [])} title="Print KOT" className="px-2 py-1 rounded-lg border border-border text-xs">KOT</button>
                        <button onClick={() => printReceiptWindow(o)} title="Print Receipt" className="p-1.5 rounded-lg hover:bg-muted">
                          <Printer className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredTodayOrders.length === 0 && (
                    <tr><td colSpan={8} className="p-10 text-center text-muted-foreground">No orders found for today in this status.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ACTIVE ORDERS (UNPAID) + REFUNDED ORDERS BELOW */}
      {viewMode === 'history' && (
        <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-6">
          <div className="bg-card border border-border rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-border">
              <h2 className="font-bold text-base">Active Unpaid Orders ({activeOrdersOnly.length})</h2>
              <p className="text-xs text-muted-foreground">All orders awaiting payment across Walk-in, QR, Dine-in, Delivery, and Pickup.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>
                    <th className="p-3 font-medium">Order / Invoice</th>
                    <th className="p-3 font-medium">Type / Table</th>
                    <th className="p-3 font-medium">Guest</th>
                    <th className="p-3 font-medium">Items</th>
                    <th className="p-3 font-medium">Total</th>
                    <th className="p-3 font-medium">Payment</th>
                    <th className="p-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {activeOrdersOnly.map((o: any) => (
                    <tr key={o.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-mono text-xs font-semibold">{o.orderNumber || o.id.slice(-8)}</div>
                        <div className="text-[11px] text-muted-foreground">{o.invoiceNumber || ''}</div>
                      </td>
                      <td className="p-3 text-xs">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold mr-1.5 ${!isQrOrder(o) ? 'bg-blue-500/10 text-blue-500' : 'bg-brand-500/10 text-brand-500'}`}>
                          {!isQrOrder(o) ? 'WALK-IN' : 'QR'}
                        </span>
                        {o.orderType} {o.tableNumber ? `• T${o.tableNumber}` : ''}
                      </td>
                      <td className="p-3 text-xs">{o.guestName || 'Walk-in Guest'}</td>
                      <td className="p-3 text-xs max-w-sm">
                        <div className="flex flex-wrap gap-1">
                          {(o.items || []).map((i: any, idx: number) => (
                            <span key={idx} className="px-2 py-0.5 rounded bg-muted text-foreground text-[11px]">
                              {i.quantity}× {i.menuItem?.name || 'Item'}{i.variant?.name ? ` (${i.variant.name})` : ''}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="p-3 font-semibold">₹{o.total.toFixed(2)}</td>
                      <td className="p-3">
                        <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-amber-500/10 text-amber-600">
                          {o.paymentStatus}
                        </span>
                      </td>
                      <td className="p-3 text-right space-x-1.5">
                        <button
                          onClick={() => startAddonForOrder(o)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                        >
                          + Add-on
                        </button>
                        <button
                          onClick={() => {
                            setPayingOrder(o);
                            setPaymentSplits([{ method: 'CASH', amount: String(o.total), reference: '' }]);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-brand-500 text-white text-xs"
                        >
                          Pay
                        </button>
                        <button
                          onClick={() => setCancellingOrder(o)}
                          className="px-2 py-1 rounded-lg bg-destructive/10 text-destructive hover:bg-destructive/20 text-xs font-medium"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={() => { setPayingOrder(o); setShowSplitModal(true); }}
                          title="Split Calculator"
                          className="p-1.5 rounded-lg hover:bg-muted"
                        >
                          <Split className="w-4 h-4" />
                        </button>
                        <button onClick={() => printReceiptWindow(o)} title="Print Receipt" className="p-1.5 rounded-lg hover:bg-muted">
                          <Printer className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {activeOrdersOnly.length === 0 && (
                    <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No active unpaid orders.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* CANCELLED ORDERS & ITEMS BELOW ACTIVE ORDERS */}
          <div className="bg-card border border-border rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div>
                <h2 className="font-bold text-base text-destructive">Cancelled Orders &amp; Items ({cancelledOrders.length})</h2>
                <p className="text-xs text-muted-foreground">All cancelled orders and their items.</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>
                    <th className="p-3 font-medium">Order / Invoice</th>
                    <th className="p-3 font-medium">Type / Table</th>
                    <th className="p-3 font-medium">Guest</th>
                    <th className="p-3 font-medium">Cancelled Items</th>
                    <th className="p-3 font-medium">Total</th>
                    <th className="p-3 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {cancelledOrders.map((o: any) => (
                    <tr key={o.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-mono text-xs font-semibold">{o.orderNumber || o.id.slice(-8)}</div>
                        <div className="text-[11px] text-muted-foreground">{new Date(o.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                      </td>
                      <td className="p-3 text-xs">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold mr-1.5 ${!isQrOrder(o) ? 'bg-blue-500/10 text-blue-500' : 'bg-brand-500/10 text-brand-500'}`}>
                          {!isQrOrder(o) ? 'WALK-IN' : 'QR'}
                        </span>
                        {o.orderType} {o.tableNumber ? `• T${o.tableNumber}` : ''}
                      </td>
                      <td className="p-3 text-xs">{o.guestName || 'Walk-in Guest'}</td>
                      <td className="p-3 text-xs max-w-sm">
                        <div className="flex flex-wrap gap-1">
                          {(o.items || []).map((i: any, idx: number) => (
                            <span key={idx} className="px-2 py-0.5 rounded bg-destructive/10 text-destructive text-[11px]">
                              {i.quantity}× {i.menuItem?.name || 'Item'}{i.variant?.name ? ` (${i.variant.name})` : ''}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="p-3 font-semibold text-muted-foreground line-through">₹{o.total.toFixed(2)}</td>
                      <td className="p-3">
                        <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-destructive/10 text-destructive">CANCELLED</span>
                      </td>
                    </tr>
                  ))}
                  {cancelledOrders.length === 0 && (
                    <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No cancelled orders.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* REFUNDED ORDERS & ITEMS BELOW ACTIVE ORDERS */}
          <div className="bg-card border border-border rounded-2xl overflow-hidden">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div>
                <h2 className="font-bold text-base text-destructive">Refunded Orders &amp; Items ({refundedOrders.length})</h2>
                <p className="text-xs text-muted-foreground">All refunded bills and their items.</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-left">
                  <tr>
                    <th className="p-3 font-medium">Order / Invoice</th>
                    <th className="p-3 font-medium">Type / Table</th>
                    <th className="p-3 font-medium">Guest</th>
                    <th className="p-3 font-medium">Refunded Items</th>
                    <th className="p-3 font-medium">Total</th>
                    <th className="p-3 font-medium">Status</th>
                    <th className="p-3 font-medium text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {refundedOrders.map((o: any) => (
                    <tr key={o.id} className="hover:bg-muted/30">
                      <td className="p-3">
                        <div className="font-mono text-xs font-semibold">{o.orderNumber || o.id.slice(-8)}</div>
                        <div className="text-[11px] text-muted-foreground">{o.invoiceNumber || ''}</div>
                      </td>
                      <td className="p-3 text-xs">{o.orderType} {o.tableNumber ? `• T${o.tableNumber}` : ''}</td>
                      <td className="p-3 text-xs">{o.guestName || 'Walk-in Guest'}</td>
                      <td className="p-3 text-xs max-w-sm">
                        <div className="flex flex-wrap gap-1">
                          {(o.items || []).map((i: any, idx: number) => (
                            <span key={idx} className="px-2 py-0.5 rounded bg-destructive/10 text-destructive text-[11px]">
                              {i.quantity}× {i.menuItem?.name || 'Item'}{i.variant?.name ? ` (${i.variant.name})` : ''}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="p-3 font-semibold text-destructive">₹{o.total.toFixed(2)}</td>
                      <td className="p-3">
                        <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-destructive/10 text-destructive">REFUNDED</span>
                      </td>
                      <td className="p-3 text-right">
                        <button onClick={() => printReceiptWindow(o)} title="Print Receipt" className="p-1.5 rounded-lg hover:bg-muted">
                          <Printer className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {refundedOrders.length === 0 && (
                    <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No refunded orders.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VARIANT / ADDON MODAL */}
      {customizingItem && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="font-bold">{customizingItem.name}</h3>
              <button onClick={() => setCustomizingItem(null)}><X className="w-4 h-4" /></button>
            </div>
            {customizingItem.variants?.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-muted-foreground">Select Variant</div>
                <div className="grid grid-cols-2 gap-2">
                  {customizingItem.variants.map((v: any) => (
                    <button
                      key={v.id}
                      onClick={() => setSelectedVariant(v)}
                      className={`p-2 rounded-xl border text-xs text-left ${selectedVariant?.id === v.id ? 'border-brand-500 bg-brand-500/10' : 'border-border'}`}
                    >
                      <div className="font-medium">{v.name}</div>
                      <div className="text-muted-foreground">₹{v.price}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {customizingItem.addOns?.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-muted-foreground">Add-ons</div>
                <div className="space-y-1">
                  {customizingItem.addOns.map((ao: any) => {
                    const checked = selectedAddOns.some((s) => s.id === ao.id);
                    return (
                      <label key={ao.id} className="flex items-center justify-between p-2 rounded-xl border border-border text-xs cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => setSelectedAddOns((prev) => e.target.checked ? [...prev, ao] : prev.filter((x) => x.id !== ao.id))}
                          />
                          {ao.name}
                        </span>
                        <span>+₹{ao.price}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
            <input placeholder="Special instructions (e.g. Less spicy)" value={itemNote} onChange={(e) => setItemNote(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-xs" />
            <button
              onClick={() => pushToCart(customizingItem, selectedVariant, selectedAddOns, itemNote)}
              className="w-full py-2.5 rounded-xl bg-brand-500 text-white text-sm font-medium"
            >
              Add to Bill
            </button>
          </div>
        </div>
      )}

      {/* MULTI-TENDER PAYMENT MODAL */}
      {payingOrder && !showSplitModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="font-bold">Settle Bill • ₹{payingOrder.total.toFixed(2)}</h3>
              <button onClick={() => setPayingOrder(null)}><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-2">
              {paymentSplits.map((sp, i) => (
                <div key={i} className="grid grid-cols-12 gap-2">
                  <select
                    value={sp.method}
                    onChange={(e) => setPaymentSplits((prev) => prev.map((x, idx) => idx === i ? { ...x, method: e.target.value } : x))}
                    className="col-span-5 px-2.5 py-2 rounded-xl border border-input bg-background text-xs"
                  >
                    <option value="CASH">Cash</option>
                    <option value="UPI">UPI</option>
                    <option value="CREDIT_CARD">Credit Card</option>
                    <option value="DEBIT_CARD">Debit Card</option>
                    <option value="GATEWAY">Gateway</option>
                  </select>
                  <input
                    type="number"
                    placeholder="Amount"
                    value={sp.amount}
                    onChange={(e) => setPaymentSplits((prev) => prev.map((x, idx) => idx === i ? { ...x, amount: e.target.value } : x))}
                    className="col-span-4 px-2.5 py-2 rounded-xl border border-input bg-background text-xs"
                  />
                  <input
                    placeholder="Ref #"
                    value={sp.reference}
                    onChange={(e) => setPaymentSplits((prev) => prev.map((x, idx) => idx === i ? { ...x, reference: e.target.value } : x))}
                    className="col-span-3 px-2.5 py-2 rounded-xl border border-input bg-background text-xs"
                  />
                </div>
              ))}
              <button
                onClick={() => setPaymentSplits((prev) => [...prev, { method: 'UPI', amount: '', reference: '' }])}
                className="text-xs text-brand-500 font-medium inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add another payment method
              </button>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setPayingOrder(null)} className="px-4 py-2 rounded-xl border border-border text-sm">Cancel</button>
              <button
                disabled={payMutation.isPending}
                onClick={() => payMutation.mutate()}
                className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-medium inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" /> Confirm Payment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CANCEL ORDER CONFIRM MODAL */}
      {cancellingOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-sm w-full p-6 space-y-4">
            <h3 className="font-bold text-base">Cancel Order?</h3>
            <p className="text-xs text-muted-foreground">
              Cancel <strong>{cancellingOrder.orderNumber || cancellingOrder.id.slice(-8)}</strong>
              {cancellingOrder.tableNumber ? ` (Table ${cancellingOrder.tableNumber})` : ''}? Pending KOTs will be cancelled and the table will be released.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setCancellingOrder(null)} className="px-4 py-2 rounded-xl border border-border text-sm">Keep Order</button>
              <button
                disabled={cancelOrderMutation.isPending}
                onClick={() => cancelOrderMutation.mutate(cancellingOrder.id)}
                className="px-4 py-2 rounded-xl bg-destructive text-white text-sm font-medium disabled:opacity-50"
              >
                {cancelOrderMutation.isPending ? 'Cancelling...' : 'Confirm Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SPLIT BILL MODAL */}
      {payingOrder && showSplitModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl max-w-sm w-full p-6 space-y-4">
            <div className="flex justify-between items-center">
              <h3 className="font-bold">Split Bill Equally</h3>
              <button onClick={() => { setShowSplitModal(false); setPayingOrder(null); }}><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-muted-foreground">Total: ₹{payingOrder.total.toFixed(2)}</p>
            <input type="number" min={2} max={20} value={splitCount} onChange={(e) => setSplitCount(Math.max(2, Number(e.target.value) || 2))} className="w-full px-3 py-2 rounded-xl border border-input bg-background text-sm" />
            <div className="p-3 rounded-xl bg-muted text-sm font-semibold text-center">
              ₹{(payingOrder.total / splitCount).toFixed(2)} per person ({splitCount} ways)
            </div>
            <button
              onClick={() => {
                const perPerson = (payingOrder.total / splitCount).toFixed(2);
                setPaymentSplits(Array.from({ length: splitCount }, () => ({ method: 'UPI', amount: perPerson, reference: '' })));
                setShowSplitModal(false);
              }}
              className="w-full py-2.5 rounded-xl bg-brand-500 text-white text-sm font-medium"
            >
              Proceed to Multi-Split Payment
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
