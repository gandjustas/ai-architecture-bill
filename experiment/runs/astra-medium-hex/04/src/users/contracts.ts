export interface Actor { id: string; role: 'buyer' | 'manager' | 'support' | 'admin' }
export interface Identity { authenticate(token: string): Promise<Actor> }
