export type Role = 'buyer' | 'admin';

export interface Actor {
  userId: string;
  role: Role;
}
