import { z } from 'zod';

export const roles = ['customer', 'manager', 'admin', 'support'] as const;
export type Role = typeof roles[number];
export type User = { id: number; role: Role; region: string | null };
export const regionSchema = z.string().trim().normalize().min(1).max(120).regex(/^[^\0\r\n]+$/);
export const addressSchema = z.strictObject({
  region: regionSchema,
  addressLine: z.string().trim().min(1).max(500).regex(/^[^\0]+$/)
});
export type DeliveryAddress = z.infer<typeof addressSchema>;

type Permissions = {
  orders: 'own' | 'region' | 'ownInRegion';
  viewPayments: boolean;
  refund: boolean;
};

export const permissions: Record<Role, Permissions> = {
  customer: { orders: 'own', viewPayments: false, refund: true },
  manager:  { orders: 'region', viewPayments: false, refund: true },
  admin:    { orders: 'region', viewPayments: true, refund: true },
  support:  { orders: 'ownInRegion', viewPayments: true, refund: false }
};

// Reuse the same predicate for reads and locked writes. A missing staff region
// never matches a delivery region, including historical orders without an address.
export const orderScope = `($1::int IS NULL OR o.user_id=$1)
  AND (NOT $2::boolean OR o.delivery_region=$3)`;

export function scopeParams(user: User, ownerOnly = false) {
  const scope = permissions[user.role].orders;
  return [ownerOnly || scope !== 'region' ? user.id : null, scope !== 'own', user.region];
}
