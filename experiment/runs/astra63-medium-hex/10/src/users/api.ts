export type Actor = {
  id: string;
  role: 'buyer' | 'admin' | 'manager' | 'support';
  region: string | null;
};
export interface Accounts {
  register(email: string, password: string, region: string): Promise<Actor>;
  login(email: string, password: string): Promise<{ token: string }>;
  authenticate(token: string): Promise<Actor>;
}
