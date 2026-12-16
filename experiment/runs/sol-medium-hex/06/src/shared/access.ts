export type Role = 'buyer' | 'admin' | 'manager' | 'support';

export interface Actor {
  id: string;
  role: Role;
}
