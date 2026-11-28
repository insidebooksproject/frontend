import type { ShippingSettings } from '@/types';
import { apiGet, apiPut } from './client';

export async function getShippingSettings(): Promise<ShippingSettings> {
  return apiGet<ShippingSettings>('/shipping-settings', 'api.shipping-settings.get');
}

export async function updateShippingSettings(data: ShippingSettings): Promise<ShippingSettings> {
  return apiPut<ShippingSettings>('/shipping-settings', data, 'api.shipping-settings.update');
}
