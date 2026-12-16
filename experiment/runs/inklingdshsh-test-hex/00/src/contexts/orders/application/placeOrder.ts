import { ConflictError, ValidationError } from '../../../shared/errors.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { StockService } from '../../catalog/ports/productRepository.js';
import type { CartsRepository } from '../ports/cartRepository.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { Order } from '../domain/order.js';
import type { ProductsRepository } from '../../catalog/ports/productRepository.js';

export interface PlaceOrderDeps {
  carts: CartsRepository;
  orders: OrdersRepository;
  /** Catalog's explicit public interface (stock operations). */
  stock: StockService;
  products: ProductsRepository;
  transactionManager: TransactionManager;
}

export class PlaceOrder {
  constructor(private readonly deps: PlaceOrderDeps) {}

  async execute(userId: string): Promise<Order> {
    const cart = await this.deps.carts.get(userId);
    if (cart.length === 0) {
      throw new ValidationError('cart is empty');
    }

    // Resolve price snapshots before the transaction so the failure mode is clear.
    const lines: Array<{ productId: string; quantity: number; priceKopecks: number }> = [];
    for (const item of cart) {
      const product = await this.deps.products.findById(item.productId);
      if (!product) {
        throw new ValidationError(`product ${item.productId} no longer exists`);
      }
      lines.push({ productId: item.productId, quantity: item.quantity, priceKopecks: product.priceKopecks });
    }

    return this.deps.transactionManager.withTransaction(async (tx) => {
      for (const line of lines) {
        // Atomic check-and-decrement: fails when stock is insufficient.
        const decremented = await this.deps.stock.decrementStock(line.productId, line.quantity, tx);
        if (!decremented) {
          throw new ConflictError(`insufficient stock for product ${line.productId}`);
        }
      }
      const order = await this.deps.orders.createWithItems(
        { userId, items: lines },
        tx,
      );
      await this.deps.carts.clear(userId, tx);
      return order;
    });
  }
}
