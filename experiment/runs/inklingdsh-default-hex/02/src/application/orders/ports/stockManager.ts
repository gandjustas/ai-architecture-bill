/**
 * Port implemented by the catalog context, consumed by the orders context.
 * Declaring the interface in the orders/application layer keeps the orders
 * context decoupled from the concrete catalog/repository implementation.
 */
export interface StockManager {
  decrement(productId: string, quantity: number): Promise<void>;
  increment(productId: string, quantity: number): Promise<void>;
}
