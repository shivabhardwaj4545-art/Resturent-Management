export type AggregatorChannel = 'ZOMATO' | 'SWIGGY';

export interface ProviderOrderStatusInput {
  restaurantId: string;
  orderId: string;
  externalOrderId?: string | null;
  newStatus: 'Acknowledged' | 'Food Ready' | 'Dispatched' | 'Completed' | 'Cancelled';
  message?: string;
  reasonCode?: string;
  prepTimeMins?: number;
  riderName?: string;
  riderPhone?: string;
  unavailableItemRefIds?: string[];
  turnOnAtEpochMs?: number;
  swiggyDirectCancellation?: boolean;
  acceptCustomerCancellation?: boolean;
}

export interface ProviderStoreToggleInput {
  restaurantId: string;
  locationRefId: string;
  platforms: string[];
  action:
    | 'enable'
    | 'disable'
    | 'publish'
    | 'verify'
    | 'publish_timings'
    | 'publish_holiday_timings'
    | 'enable_busy_prep_mode'
    | 'enable_quiet_prep_mode';
  turnOnAtEpochMs?: number;
  reasonCode?: string;
  reason?: string;
}

export interface ProviderItemAvailabilityInput {
  restaurantId: string;
  locationRefId: string;
  action: 'enable' | 'disable';
  itemRefIds?: string[];
  optionRefIds?: string[];
  platforms?: string[];
}

export interface IntegrationProvider {
  readonly providerKey: string;
  syncOrderStatus(input: ProviderOrderStatusInput): Promise<{ ok: boolean; reference?: string; message?: string }>;
  toggleStore(input: ProviderStoreToggleInput): Promise<{ ok: boolean; reference?: string; message?: string }>;
  toggleItemAvailability(input: ProviderItemAvailabilityInput): Promise<{ ok: boolean; reference?: string; message?: string }>;
  pushMenu(restaurantId: string, storeRefId: string, flush?: boolean): Promise<{ ok: boolean; reference?: string }>;
}
