export type Actor = { id: string; role: 'buyer' | 'admin' | 'manager' | 'support' };
export interface Accounts {
  register(email: string, password: string): Promise<Actor>;
  login(email: string, password: string): Promise<{ token: string }>;
  authenticate(token: string): Promise<Actor>;
}
