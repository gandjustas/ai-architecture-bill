import { ConflictError, ValidationError } from '../../../shared/errors.js';
import { isCurrency, type Currency } from '../../../shared/currency.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { StockService } from '../../catalog/ports/productRepository.js';
import type { CartsRepository } from '../ports/cartRepository.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { Order } from '../domain/order.js';
import { assertValidDeliveryAddress } from '../domain/order.js';
import { computeOrderDiscount } from '../domain/discount.js';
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

  async execute(userId: string, promoCodeInput?: unknown, deliveryAddressInput?: unknown): Promise<Order> {
    // The delivery address is always supplied at checkout — its region becomes
    // the order's delivery region (the access-control key for staff).
    const address = assertValidDeliveryAddress(deliveryAddressInput);

    const cart = await this.deps.carts.get(userId);
    if (cart.length === 0) {
      throw new ValidationError('cart is empty');
    }

    // Resolve price snapshots before the transaction so the failure mode is clear.
    const lines: Array<{ productId: string; quantity: number; priceKopecks: number }> = [];
    let currency: string | undefined;
    for (const item of cart) {
      const product = await this.deps.products.findById(item.productId);
      if (!product) {
        throw new ValidationError(`product ${item.productId} no longer exists`);
      }
      if (!isCurrency(product.currency)) {
        throw new ValidationError(`product ${item.productId} has an unknown currency`);
      }
      if (currency === undefined) {
        currency = product.currency;
      } else if (currency !== product.currency) {
        throw new ValidationError('cart mixes products in different currencies');
      }
      lines.push({ productId: item.productId, quantity: item.quantity, priceKopecks: product.priceKopecks });
    }

    // Discount — validated (and capped) before any stock is touched.
    const subtotalKopecks = lines.reduce((sum, l) => sum + l.quantity * l.priceKopecks, 0);
    const { discountKopecks, promoCode } = computeOrderDiscount(subtotalKopecks, promoCodeInput);

    return this.deps.transactionManager.withTransaction(async (tx) => {
      for (const line of lines) {
        // Atomic check-and-decrement: fails when stock is insufficient.
        const decremented = await this.deps.stock.decrementStock(line.productId, line.quantity, tx);
        if (!decremented) {
          throw new ConflictError(`insufficient stock for product ${line.productId}`);
        }
      }
      const order = await this.deps.orders.createWithItems(
        { userId, currency: currency as Currency, items: lines, subtotalKopecks, discountKopecks, promoCode, deliveryRegion: address.region },
        tx,
      );
      await this.deps.carts.clear(userId, tx);
      return order;
    });
  }
}
