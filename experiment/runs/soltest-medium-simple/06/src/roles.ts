const roles = ['customer', 'manager', 'admin', 'support'] as const;

export type Role = typeof roles[number];

export function isRole(value: string | undefined): value is Role {
  return roles.some((role) => role === value);
}
