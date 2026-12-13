export interface StorePlatformEntry {
  platform: 'zomato' | 'swiggy';
  platformStoreId: string;
  url?: string;
}

export interface StoreTimingsSlot {
  start_time: string; // HH:MM:SS
  end_time: string;   // HH:MM:SS
}

export type WeeklyTimings = Record<
  'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday',
  StoreTimingsSlot[]
>;

export const DEFAULT_WEEKLY_TIMINGS: WeeklyTimings = {
  monday: [{ start_time: '09:00:00', end_time: '23:00:00' }],
  tuesday: [{ start_time: '09:00:00', end_time: '23:00:00' }],
  wednesday: [{ start_time: '09:00:00', end_time: '23:00:00' }],
  thursday: [{ start_time: '09:00:00', end_time: '23:00:00' }],
  friday: [{ start_time: '09:00:00', end_time: '23:00:00' }],
  saturday: [{ start_time: '09:00:00', end_time: '23:00:00' }],
  sunday: [{ start_time: '09:00:00', end_time: '23:00:00' }],
};

export function mapStoreToUrbanPiperPayload(store: {
  refId: string;
  name: string;
  city: string;
  address: string;
  geoLatitude: number | null;
  geoLongitude: number | null;
  contactPhone: string;
  notificationPhones: unknown;
  notificationEmails: unknown;
  minPickupTime: number;
  minDeliveryTime: number;
  active: boolean;
  orderingEnabled: boolean;
  timings: unknown;
  platformData: unknown;
}) {
  const platforms = Array.isArray(store.platformData)
    ? (store.platformData as StorePlatformEntry[])
        .filter((p) => p.platformStoreId)
        .map((p) => ({
          name: p.platform,
          platform_store_id: p.platformStoreId,
          ...(p.url ? { url: p.url } : {}),
        }))
    : [];

  return {
    ref_id: store.refId.slice(0, 128),
    name: store.name,
    city: store.city,
    address: store.address,
    geo_latitude: store.geoLatitude ?? undefined,
    geo_longitude: store.geoLongitude ?? undefined,
    timings: store.timings || DEFAULT_WEEKLY_TIMINGS,
    contact_phone: store.contactPhone,
    notification_phones: Array.isArray(store.notificationPhones) ? store.notificationPhones : [store.contactPhone],
    notification_emails: Array.isArray(store.notificationEmails) ? store.notificationEmails : [],
    min_pickup_time: store.minPickupTime,
    min_delivery_time: store.minDeliveryTime,
    active: store.active,
    ordering_enabled: store.orderingEnabled,
    platform_data: platforms,
  };
}
