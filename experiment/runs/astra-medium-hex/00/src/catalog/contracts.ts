export interface Product { id: string; name: string; priceKopecks: number; stock: number }
export interface Quantity { productId: string; quantity: number }
export interface Line extends Quantity { name: string; priceKopecks: number }
export interface Inventory {
  ensureExists(id: string): Promise<void>;
  reserve(items: Quantity[]): Promise<Line[]>;
  release(items: Quantity[]): Promise<void>;
}
