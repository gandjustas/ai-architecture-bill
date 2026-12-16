export interface Actor { id: string; role: 'buyer' | 'manager' | 'support' | 'admin'; region: string | null }
export interface Identity { authenticate(token: string): Promise<Actor> }
