import { OrderPlacedPayload } from '../types';

export function toPaise(rupees: number | undefined | null): number {
  if (typeof rupees !== 'number' || Number.isNaN(rupees)) return 0;
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

export function normalizeChannel(rawChannel: string): 'ZOMATO' | 'SWIGGY' | 'ONLINE' {
  const upper = rawChannel.trim().toUpperCase();
  if (upper.includes('ZOMATO')) return 'ZOMATO';
  if (upper.includes('SWIGGY')) return 'SWIGGY';
  return 'ONLINE';
}

export function mapUrbanPiperStateToOrderStatus(upState: string): string {
  const s = upState.trim().toLowerCase();
  if (s === 'placed') return 'PENDING';
  if (s === 'acknowledged' || s === 'confirmed') return 'CONFIRMED';
  if (s === 'food ready') return 'READY';
  if (s === 'dispatched') return 'ON_THE_WAY';
  if (s === 'completed') return 'DELIVERED';
  if (s === 'cancelled') return 'CANCELLED';
  return 'PENDING';
}

export interface LocalMenuLookupItem {
  id: string;
  name: string;
  price: number;
}

export function mapOrderPlacedToCreateInput(params: {
  restaurantId: string;
  payload: OrderPlacedPayload;
  menuItems: LocalMenuLookupItem[];
}) {
  const { restaurantId, payload, menuItems } = params;
  const details = payload.order.details;
  const extPlatform = details.ext_platforms[0];
  const channel = normalizeChannel(extPlatform?.name || details.channel);
  const externalOrderId = extPlatform?.id || details.id;

  const menuById = new Map(menuItems.map((m) => [m.id, m]));
  const menuByName = new Map(menuItems.map((m) => [m.name.trim().toLowerCase(), m]));
  const fallbackItem = menuItems[0];

  const unmappedItemRefs: string[] = [];
  const mappedItems = payload.order.items.map((item) => {
    const refId = item.merchant_id?.trim() || '';
    const matched =
      (refId ? menuById.get(refId) : undefined) ||
      menuByName.get(item.title.trim().toLowerCase());

    if (!matched) {
      unmappedItemRefs.push(refId || item.title);
    }

    const target = matched || fallbackItem;
    const unitPricePaise = toPaise(item.price);
    const optionsTotalPaise = item.options_to_add.reduce(
      (acc, opt) => acc + toPaise(opt.price) * (opt.quantity || 1),
      0,
    );
    const lineSubtotalPaise = (unitPricePaise + optionsTotalPaise) * item.quantity;

    return {
      menuItemId: target.id,
      quantity: item.quantity,
      unitPrice: paiseToRupees(unitPricePaise),
      subtotal: paiseToRupees(lineSubtotalPaise),
      addOns: [
        ...(!matched ? [{ name: `UNMAPPED_ITEM: ${item.title}`, refId, price: 0 }] : []),
        ...item.options_to_add.map((opt) => ({
          name: opt.group?.title ? `${opt.group.title}: ${opt.title}` : opt.title,
          merchantId: opt.merchant_id || null,
          price: opt.price,
          quantity: opt.quantity || 1,
        })),
      ],
    };
  });

  const subtotalPaise = toPaise(details.order_subtotal) || mappedItems.reduce((s, i) => s + toPaise(i.subtotal), 0);
  const taxesPaise =
    toPaise(details.total_taxes) ||
    details.taxes.reduce((s, t) => s + toPaise(t.value), 0);
  const chargesPaise =
    toPaise(details.total_charges) ||
    details.charges.reduce((s, c) => s + toPaise(c.value), 0);
  const discountPaise = toPaise(details.discount);
  const totalPaise =
    toPaise(details.order_total) || Math.max(0, subtotalPaise + taxesPaise + chargesPaise - discountPaise);
  const payableAmountPaise =
    details.payable_amount !== undefined ? toPaise(details.payable_amount) : totalPaise;

  const paymentEntry = payload.order.payment[0];
  const isCash = paymentEntry?.option?.toLowerCase() === 'cash';
  const cashToCollectPaise = toPaise(paymentEntry?.cash_to_be_collected);

  const addr = payload.customer.address;
  const formattedAddress = addr
    ? [addr.line_1, addr.line_2, addr.landmark, addr.sub_locality, addr.city, addr.pincode]
        .filter(Boolean)
        .join(', ')
    : '';

  const prefix = channel === 'ZOMATO' ? 'ZOM' : channel === 'SWIGGY' ? 'SWG' : 'ONL';
  const orderNumber = `${prefix}-${String(externalOrderId).slice(-6).toUpperCase()}`;

  const notesParts = [
    details.is_test_order ? `[TEST ${channel}]` : `[${channel}]`,
    unmappedItemRefs.length > 0 ? `[UNMAPPED_ITEM: ${unmappedItemRefs.join(', ')}]` : null,
    formattedAddress ? `Address: ${formattedAddress}` : null,
    details.instructions || null,
  ].filter(Boolean);

  const orderTypeRaw = (details.order_type || 'delivery').toUpperCase();
  const orderType = orderTypeRaw === 'PICKUP' ? 'PICKUP' : 'DELIVERY';

  return {
    hasUnmappedItems: unmappedItemRefs.length > 0,
    unmappedItemRefs,
    createData: {
      restaurantId,
      guestName: payload.customer.name || `${channel} Customer`,
      guestPhone: payload.customer.phone || null,
      status: mapUrbanPiperStateToOrderStatus(details.state) as 'PENDING' | 'CONFIRMED' | 'READY' | 'ON_THE_WAY' | 'DELIVERED' | 'CANCELLED',
      paymentMethod: (isCash ? 'COD' : 'RAZORPAY') as 'COD' | 'RAZORPAY',
      paymentStatus: (isCash ? 'PENDING' : 'PAID') as 'PENDING' | 'PAID',
      subtotal: paiseToRupees(subtotalPaise),
      gstAmount: paiseToRupees(taxesPaise),
      deliveryFee: 0,
      packagingFee: paiseToRupees(chargesPaise),
      discount: paiseToRupees(discountPaise),
      total: paiseToRupees(totalPaise),
      subtotalPaise,
      gstAmountPaise: taxesPaise,
      totalPaise,
      payableAmountPaise,
      chargesPaise,
      discountPaise,
      cashToCollectPaise,
      aggregatorTaxes: details.taxes as object[],
      aggregatorCharges: details.charges as object[],
      orderNumber,
      orderType,
      channel,
      externalOrderId,
      upOrderId: details.id,
      merchantRefId: details.merchant_ref_id || payload.order.store?.merchant_ref_id || null,
      nextStates: payload.order.next_states.length > 0
        ? payload.order.next_states
        : payload.order.next_state
          ? [payload.order.next_state]
          : ['Acknowledged', 'Cancelled'],
      isTestOrder: Boolean(details.is_test_order),
      modifiedFrom: details.modified_from ? String(details.modified_from) : null,
      modifiedTo: details.modified_to ? String(details.modified_to) : null,
      platformDeliveryType: extPlatform?.delivery_type || null,
      deliveryStatus: details.state.toUpperCase(),
      specialInstructions: notesParts.join(' | '),
      aggregatorExtras: {
        upState: details.state,
        canRejectOrder: details.can_reject_order ?? true,
        prepTime: details.prep_time ?? null,
        expectedPickupTime: details.expected_pickup_time ?? null,
        coupon: details.coupon ?? null,
        extPlatform: extPlatform ?? null,
        customerLocation: addr ? { latitude: addr.latitude ?? null, longitude: addr.longitude ?? null } : null,
        unmappedItemRefs,
      } as object,
      items: {
        create: mappedItems,
      },
    },
  };
}
