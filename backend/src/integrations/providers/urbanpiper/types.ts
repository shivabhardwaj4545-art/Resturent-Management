import { z } from 'zod';

export const URBANPIPER_WEBHOOK_EVENTS = [
  'order_placed',
  'order_status_update',
  'rider_status_update',
  'inventory_update',
  'store_creation',
  'store_action',
  'item_state_toggle',
  'option_state_toggle',
  'catalogue_timing_grp',
  'hub_menu_publish',
  'order_items_oos_processed',
  'order_feature_action',
] as const;

export type UrbanPiperWebhookEventType = (typeof URBANPIPER_WEBHOOK_EVENTS)[number];

export const URBANPIPER_OUTBOUND_STATUSES = [
  'Acknowledged',
  'Food Ready',
  'Dispatched',
  'Completed',
  'Cancelled',
] as const;

export type UrbanPiperOutboundStatus = (typeof URBANPIPER_OUTBOUND_STATUSES)[number];

export const URBANPIPER_REASON_CODES = [
  'item_out_of_stock',
  'store_closed',
  'store_busy',
  'rider_not_available',
  'out_of_delivery_radius',
  'connectivity_issue',
  'total_mismatch',
  'invalid_item',
  'option_out_of_stock',
  'invalid_option',
  'special_instructions',
  'unspecified',
] as const;

export type UrbanPiperReasonCode = (typeof URBANPIPER_REASON_CODES)[number];

export const taxOrChargeSchema = z.object({
  title: z.string().optional().default(''),
  rate: z.number().optional(),
  value: z.number().nonnegative(),
  liability_on: z.enum(['merchant', 'aggregator']).optional().default('merchant'),
}).passthrough();

export const orderOptionSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  merchant_id: z.string().optional().nullable(),
  title: z.string(),
  price: z.number().nonnegative().optional().default(0),
  quantity: z.number().int().positive().optional().default(1),
  group: z.object({
    id: z.union([z.string(), z.number()]).optional(),
    title: z.string().optional(),
    merchant_id: z.string().optional().nullable(),
  }).optional(),
}).passthrough();

export const orderItemSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  merchant_id: z.string().optional().nullable(),
  title: z.string(),
  quantity: z.number().int().positive(),
  price: z.number().nonnegative(),
  total: z.number().nonnegative().optional(),
  total_with_tax: z.number().nonnegative().optional(),
  instructions: z.string().optional().nullable(),
  options_to_add: z.array(orderOptionSchema).optional().default([]),
  taxes: z.array(taxOrChargeSchema).optional().default([]),
  charges: z.array(taxOrChargeSchema).optional().default([]),
}).passthrough();

export const extPlatformSchema = z.object({
  id: z.string(),
  kind: z.string().optional(),
  name: z.string(),
  delivery_type: z.string().optional().nullable(),
  extras: z.record(z.unknown()).optional(),
}).passthrough();

export const orderPlacedPayloadSchema = z.object({
  customer: z.object({
    name: z.string().optional().default('Customer'),
    phone: z.string().optional().nullable(),
    email: z.string().optional().nullable(),
    address: z.object({
      line_1: z.string().optional(),
      line_2: z.string().optional(),
      city: z.string().optional(),
      pincode: z.string().optional(),
      landmark: z.string().optional(),
      latitude: z.number().optional().nullable(),
      longitude: z.number().optional().nullable(),
      sub_locality: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough().optional().default({ name: 'Customer' }),
  order: z.object({
    details: z.object({
      id: z.union([z.string(), z.number()]).transform(String),
      channel: z.string(),
      merchant_ref_id: z.string().optional().nullable(),
      order_type: z.string().optional().default('delivery'),
      order_subtotal: z.number().nonnegative().optional().default(0),
      order_total: z.number().nonnegative().optional().default(0),
      payable_amount: z.number().nonnegative().optional(),
      total_charges: z.number().nonnegative().optional().default(0),
      total_taxes: z.number().nonnegative().optional().default(0),
      discount: z.number().nonnegative().optional().default(0),
      coupon: z.string().optional().nullable(),
      charges: z.array(taxOrChargeSchema).optional().default([]),
      taxes: z.array(taxOrChargeSchema).optional().default([]),
      prep_time: z.object({
        estimated: z.number().optional(),
        adjustable: z.boolean().optional(),
        max_time: z.number().optional(),
        min_time: z.number().optional(),
      }).passthrough().optional(),
      ext_platforms: z.array(extPlatformSchema).optional().default([]),
      created: z.union([z.number(), z.string()]).optional(),
      expected_pickup_time: z.union([z.number(), z.string()]).optional().nullable(),
      instructions: z.string().optional().nullable(),
      state: z.string().optional().default('Placed'),
      is_test_order: z.boolean().optional().default(false),
      modified_from: z.union([z.string(), z.number()]).optional().nullable(),
      modified_to: z.union([z.string(), z.number()]).optional().nullable(),
      can_reject_order: z.boolean().optional(),
    }).passthrough(),
    items: z.array(orderItemSchema).min(1),
    payment: z.array(z.object({
      option: z.string(),
      amount: z.number().nonnegative().optional().default(0),
      cash_to_be_collected: z.number().nonnegative().optional(),
    }).passthrough()).optional().default([]),
    store: z.object({
      id: z.union([z.string(), z.number()]).optional(),
      merchant_ref_id: z.string().optional().nullable(),
      name: z.string().optional(),
    }).passthrough().optional(),
    next_state: z.string().optional().nullable(),
    next_states: z.array(z.string()).optional().default([]),
  }).passthrough(),
}).passthrough();

export type OrderPlacedPayload = z.infer<typeof orderPlacedPayloadSchema>;

export const orderStatusUpdatePayloadSchema = z.object({
  order_id: z.union([z.string(), z.number()]).transform(String),
  store_id: z.union([z.string(), z.number()]).optional(),
  merchant_ref_id: z.string().optional().nullable(),
  new_state: z.string(),
  previous_state: z.string().optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
  from_aggregator: z.boolean().optional().default(false),
  reason_code: z.string().optional().nullable(),
  message: z.string().optional().nullable(),
  additional_info: z.object({
    is_modified: z.boolean().optional(),
    modified_to: z.union([z.string(), z.number()]).optional().nullable(),
    timeout_secs: z.number().optional(),
    customer_cancelled: z.boolean().optional(),
  }).passthrough().optional(),
  next_state: z.string().optional().nullable(),
  next_states: z.array(z.string()).optional().default([]),
}).passthrough();

export type OrderStatusUpdatePayload = z.infer<typeof orderStatusUpdatePayloadSchema>;

export const riderStatusUpdatePayloadSchema = z.object({
  order_id: z.union([z.string(), z.number()]).transform(String),
  store_id: z.union([z.string(), z.number()]).optional(),
  delivery_info: z.object({
    current_state: z.string().optional(),
    rider_name: z.string().optional().nullable(),
    rider_phone: z.string().optional().nullable(),
    rider_phone_number: z.string().optional().nullable(),
    status: z.string().optional(),
    delivery_person_details: z.object({
      name: z.string().optional(),
      phone: z.string().optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),
  rider_name: z.string().optional().nullable(),
  rider_phone: z.string().optional().nullable(),
  status: z.string().optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
}).passthrough();

export const storeCreationPayloadSchema = z.object({
  reference: z.string().optional(),
  stats: z.object({
    created: z.number().optional(),
    updated: z.number().optional(),
    errors: z.number().optional(),
  }).passthrough().optional(),
  stores: z.array(z.object({
    ref_id: z.string().optional(),
    upipr_status: z.object({
      action: z.enum(['A', 'U']).optional(),
      id: z.union([z.string(), z.number()]).optional(),
      error: z.boolean().optional(),
      err_msg: z.string().optional().nullable(),
    }).passthrough().optional(),
  }).passthrough()).optional().default([]),
}).passthrough();

export const storeActionPayloadSchema = z.object({
  reference_id: z.string().optional(),
  location_ref_id: z.string().optional(),
  store_id: z.union([z.string(), z.number()]).optional(),
  platform: z.string(),
  action: z.string(),
  status: z.union([z.boolean(), z.string()]),
  action_src: z.string().optional(),
  editable: z.boolean().optional().default(true),
  message: z.string().optional().nullable(),
  timestamp: z.union([z.number(), z.string()]).optional(),
}).passthrough();

export const inventoryUpdatePayloadSchema = z.object({
  reference: z.string().optional(),
  status: z.string().optional(),
  stats: z.record(z.unknown()).optional(),
  errors: z.array(z.unknown()).optional().default([]),
  store_ref_id: z.string().optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
}).passthrough();

export const itemOrOptionTogglePayloadSchema = z.object({
  location_ref_id: z.string().optional(),
  store_id: z.union([z.string(), z.number()]).optional(),
  action: z.enum(['enable', 'disable']).optional(),
  item_ref_ids: z.array(z.string()).optional().default([]),
  option_ref_ids: z.array(z.string()).optional().default([]),
  platforms: z.array(z.string()).optional().default([]),
  status: z.union([z.boolean(), z.string()]).optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
}).passthrough();

export const genericWebhookPayloadSchema = z.record(z.unknown());

// Menu push validation schema (pre-push check)
export const menuPushPayloadSchema = z.object({
  categories: z.array(z.object({
    ref_id: z.string().min(1).max(128),
    name: z.string().min(1),
    sort_order: z.number().int().optional(),
    active: z.boolean().default(true),
    parent_ref_id: z.string().optional().nullable(),
  })),
  items: z.array(z.object({
    ref_id: z.string().min(1).max(128),
    title: z.string().min(1),
    description: z.string().optional(),
    price: z.number().nonnegative(),
    external_price: z.number().nonnegative().optional(),
    food_type: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    available: z.boolean(),
    current_stock: z.number().int().default(-1),
    category_ref_ids: z.array(z.string().min(1)).min(1),
    included_platforms: z.array(z.string()).optional(),
    img_url: z.string().optional().nullable(),
    tags: z.record(z.array(z.string())).optional(),
  })).max(3000),
  option_groups: z.array(z.object({
    ref_id: z.string().min(1).max(128),
    title: z.string().min(1),
    min_selectable: z.number().int().nonnegative(),
    max_selectable: z.number().int().positive(),
    active: z.boolean().default(true),
    item_ref_ids: z.array(z.string()),
  })),
  options: z.array(z.object({
    ref_id: z.string().min(1).max(128),
    title: z.string().min(1),
    price: z.number().nonnegative(),
    available: z.boolean(),
    opt_grp_ref_ids: z.array(z.string().min(1)).min(1),
    nested_opt_grps: z.array(z.string()).optional(),
    food_type: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  })).max(10000),
  taxes: z.array(z.object({
    code: z.string().min(1),
    title: z.string().min(1),
    description: z.string().optional(),
    active: z.boolean().default(true),
    structure: z.object({
      type: z.literal('percentage'),
      applicable_on: z.literal('item.price'),
      value: z.number().nonnegative(),
    }),
    item_ref_ids: z.array(z.string()),
  })),
  charges: z.array(z.object({
    code: z.string().min(1),
    title: z.string().min(1),
    active: z.boolean().default(true),
    structure: z.object({
      type: z.enum(['fixed', 'percentage']),
      applicable_on: z.string(),
      value: z.number().nonnegative(),
    }),
    item_ref_ids: z.array(z.string()).optional(),
  })),
});

export type UrbanPiperMenuPushPayload = z.infer<typeof menuPushPayloadSchema>;
