import { menuPushPayloadSchema, UrbanPiperMenuPushPayload } from '../types';

export interface DbCategory {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
}

export interface DbMenuItem {
  id: string;
  name: string;
  description: string | null;
  price: number;
  deliveryPrice: number | null;
  image: string | null;
  categoryId: string;
  isVeg: boolean;
  isAvailable: boolean;
  gstRate: number;
  variants: Array<{ id: string; name: string; price: number }>;
  addOns: Array<{ id: string; name: string; price: number }>;
}

export function buildUrbanPiperMenuPayload(params: {
  categories: DbCategory[];
  items: DbMenuItem[];
  platforms?: string[];
  packagingFee?: number;
}): { payload: UrbanPiperMenuPushPayload; validationErrors: string[] } {
  const { categories, items, platforms = ['zomato', 'swiggy'], packagingFee = 0 } = params;

  const categoryById = new Map(categories.map((c) => [c.id, c]));

  // UrbanPiper supports only ONE level of sub-category.
  // Flatten deeper nesting to top-level parent if needed.
  const mappedCategories = categories.map((cat) => {
    let parentRefId: string | null = null;
    if (cat.parentId) {
      const parent = categoryById.get(cat.parentId);
      parentRefId = parent && !parent.parentId ? parent.id : parent?.parentId || null;
    }
    return {
      ref_id: cat.id,
      name: cat.name,
      sort_order: cat.sortOrder,
      active: true,
      parent_ref_id: parentRefId,
    };
  });

  const mappedItems = items.map((item) => {
    // Food types per UrbanPiper reference: 1 = Veg, 2 = Non-veg, 3 = Egg, 4 = Not specified
    const foodType: 1 | 2 | 3 | 4 = item.isVeg ? 1 : 2;
    return {
      ref_id: item.id,
      title: item.name,
      description: item.description || undefined,
      price: item.price,
      external_price: item.deliveryPrice && item.deliveryPrice > 0 ? item.deliveryPrice : item.price,
      food_type: foodType,
      available: item.isAvailable,
      current_stock: -1, // unlimited
      category_ref_ids: [item.categoryId],
      included_platforms: platforms,
      img_url: item.image || null,
    };
  });

  const optionGroups: UrbanPiperMenuPushPayload['option_groups'] = [];
  const options: UrbanPiperMenuPushPayload['options'] = [];

  for (const item of items) {
    if (item.variants.length > 0) {
      const vgId = `vg_${item.id}`;
      optionGroups.push({
        ref_id: vgId,
        title: 'Portion / Size',
        min_selectable: 1,
        max_selectable: 1,
        active: true,
        item_ref_ids: [item.id],
      });
      for (const v of item.variants) {
        options.push({
          ref_id: `var_${v.id}`,
          title: v.name,
          price: Math.max(0, v.price),
          available: item.isAvailable,
          opt_grp_ref_ids: [vgId],
          food_type: item.isVeg ? 1 : 2,
        });
      }
    }

    if (item.addOns.length > 0) {
      const agId = `ag_${item.id}`;
      optionGroups.push({
        ref_id: agId,
        title: 'Add-ons',
        min_selectable: 0,
        max_selectable: item.addOns.length,
        active: true,
        item_ref_ids: [item.id],
      });
      for (const a of item.addOns) {
        options.push({
          ref_id: `addon_${a.id}`,
          title: a.name,
          price: Math.max(0, a.price),
          available: item.isAvailable,
          opt_grp_ref_ids: [agId],
          food_type: item.isVeg ? 1 : 2,
        });
      }
    }
  }

  // Group GST into CGST/SGST halves
  const gstGroups = new Map<number, string[]>();
  for (const item of items) {
    const rate = item.gstRate >= 0 ? item.gstRate : 5;
    const list = gstGroups.get(rate) || [];
    list.push(item.id);
    gstGroups.set(rate, list);
  }

  const taxes: UrbanPiperMenuPushPayload['taxes'] = [];
  for (const [rate, itemIds] of gstGroups.entries()) {
    if (rate <= 0 || itemIds.length === 0) continue;
    const half = Math.round((rate / 2) * 100) / 100;
    taxes.push(
      {
        code: `CGST_${half}`,
        title: `CGST ${half}%`,
        active: true,
        structure: { type: 'percentage', applicable_on: 'item.price', value: half },
        item_ref_ids: itemIds,
      },
      {
        code: `SGST_${half}`,
        title: `SGST ${half}%`,
        active: true,
        structure: { type: 'percentage', applicable_on: 'item.price', value: half },
        item_ref_ids: itemIds,
      },
    );
  }

  const charges: UrbanPiperMenuPushPayload['charges'] = [];
  if (packagingFee > 0 && items.length > 0) {
    charges.push({
      code: 'PACKAGING_FEE',
      title: 'Packaging Charge',
      active: true,
      structure: { type: 'fixed', applicable_on: 'item.quantity', value: packagingFee },
      item_ref_ids: items.map((i) => i.id),
    });
  }

  const payload: UrbanPiperMenuPushPayload = {
    categories: mappedCategories,
    items: mappedItems,
    option_groups: optionGroups,
    options,
    taxes,
    charges,
  };

  const validationErrors: string[] = [];
  const parsed = menuPushPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      validationErrors.push(`${issue.path.join('.')}: ${issue.message}`);
    }
  }

  // Additional referential integrity checks
  const catIds = new Set(mappedCategories.map((c) => c.ref_id));
  const itemIds = new Set<string>();
  for (const item of mappedItems) {
    if (itemIds.has(item.ref_id)) validationErrors.push(`Duplicate item ref_id: ${item.ref_id}`);
    itemIds.add(item.ref_id);
    for (const cid of item.category_ref_ids) {
      if (!catIds.has(cid)) validationErrors.push(`Item ${item.ref_id} references unknown category ${cid}`);
    }
  }

  const grpIds = new Set(optionGroups.map((g) => g.ref_id));
  for (const opt of options) {
    for (const gid of opt.opt_grp_ref_ids) {
      if (!grpIds.has(gid)) validationErrors.push(`Option ${opt.ref_id} references unknown group ${gid}`);
    }
  }

  return { payload, validationErrors };
}
