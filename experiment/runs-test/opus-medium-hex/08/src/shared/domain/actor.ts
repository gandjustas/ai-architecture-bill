import { forbidden, validation } from './errors';

/** Authenticated caller identity shared by all bounded contexts (shared kernel). */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Actor {
  userId: string;
  role: Role;
}

export function parseRole(value: unknown): Role {
  if (typeof value === 'string' && (ROLES as readonly string[]).includes(value)) return value as Role;
  throw validation(`role must be one of: ${ROLES.join(', ')}`);
}

/**
 * Staff capabilities. Everything a customer may do with their own data
 * (own cart, own orders, own payments) needs no permission.
 */
export type Permission =
  | 'orders.view_all' // see orders of every customer
  | 'orders.cancel_any' // cancel orders of other customers (refunds paid ones)
  | 'orders.deliver' // mark paid orders as delivered
  | 'orders.assemble' // mark that assembly of an order has started
  | 'payments.view_all' // see payments of every order
  | 'payments.refund' // return money to a customer
  | 'catalog.manage' // create products, change price / stock
  | 'users.manage_roles'; // assign roles

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  manager: ['orders.view_all', 'orders.deliver', 'orders.assemble'],
  support: ['payments.view_all'],
  admin: [
    'orders.view_all',
    'orders.cancel_any',
    'orders.deliver',
    'orders.assemble',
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
