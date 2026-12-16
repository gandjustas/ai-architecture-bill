export interface Actor { id: string; role: 'buyer' | 'admin' }
export interface Identity { authenticate(token: string): Promise<Actor> }
