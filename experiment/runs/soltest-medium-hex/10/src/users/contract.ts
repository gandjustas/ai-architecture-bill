export type StaffRole = 'admin' | 'manager' | 'support';
export type Role = 'customer' | StaffRole;
export type User = { id: string; email: string; role: Role; region: string | null };
