import { forbidden, validation } from './errors';
import { Region } from './region';

/** Authenticated caller identity shared by all bounded contexts (shared kernel). */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Actor {
  userId: string;
  role: Role;
  /** Region the user belongs to; staff act only within it. Null when not assigned. */
  region: Region | null;
}

export function parseRole(value: unknown): Role {
  if (typeof value === 'string' && (ROLES as readonly string[]).includes(value)) return value as Role;
  throw validation(`role must be one of: ${ROLES.join(', ')}`);
}

/**
 * Staff capabilities. Everything a customer may do with their own data
 * (own cart, own orders, own payments) needs no permission.
 * Order- and payment-related permissions apply only to orders of the staff member's region
 * (see canInRegion).
 */
export type Permission =
  | 'orders.view_all' // see orders of other customers (of own region)
  | 'orders.cancel_any' // cancel orders of other customers (of own region; refunds paid ones)
  | 'orders.deliver' // mark paid orders as delivered
  | 'orders.assemble' // mark that assembly of an order has started
  | 'orders.refund_items' // return money for part of the items without cancelling the order
  | 'payments.view_all' // see payments of other customers' orders (of own region)
  | 'payments.refund' // return money to a customer
  | 'catalog.manage' // create products, change price / stock
  | 'users.manage_roles'; // assign roles

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  // Managers may cancel orders of their region; cancelling a paid order refunds it, hence payments.refund.
  manager: ['orders.view_all', 'orders.cancel_any', 'orders.deliver', 'orders.assemble', 'orders.refund_items', 'payments.refund'],
  support: ['payments.view_all'],
  admin: [
    'orders.view_all',
    'orders.cancel_any',
    'orders.deliver',
    'orders.assemble',
    'orders.refund_items',
    'payments.view_all',
    'payments.refund',
    'catalog.manage',
    'users.manage_roles',
  ],
};

export const can = (actor: Actor, permission: Permission): boolean => ROLE_PERMISSIONS[actor.role].includes(permission);

export function requirePermission(actor: Actor, permission: Permission): void {
  if (!can(actor, permission)) throw forbidden(`permission "${permission}" required`);
}

export const isAdmin = (actor: Actor): boolean => actor.role === 'admin';

/** The actor's region matches the given (order) region. Unassigned regions never match. */
export const isInRegion = (actor: Actor, region: Region | null): boolean =>
  actor.region !== null && region !== null && actor.region === region;

/** Staff permission limited to orders delivered to the actor's own region. */
export const canInRegion = (actor: Actor, permission: Permission, region: Region | null): boolean =>
  can(actor, permission) && isInRegion(actor, region);
