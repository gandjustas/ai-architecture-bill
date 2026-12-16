export const roles = ['customer', 'manager', 'admin', 'support'] as const;
export type Role = typeof roles[number];
export type User = { id: number; role: Role };

type Permissions = {
  viewAllOrders: boolean;
  cancelAnyOrder: boolean;
  viewPayments: boolean;
  refund: boolean;
};

export const permissions: Record<Role, Permissions> = {
  customer: { viewAllOrders: false, cancelAnyOrder: false, viewPayments: false, refund: true },
  manager:  { viewAllOrders: true,  cancelAnyOrder: false, viewPayments: false, refund: true },
  admin:    { viewAllOrders: true,  cancelAnyOrder: true,  viewPayments: true,  refund: true },
  support:  { viewAllOrders: false, cancelAnyOrder: false, viewPayments: true,  refund: false }
};
