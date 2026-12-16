import type { OrderStatus } from '../../orders/domain/order.js';
import type { Currency } from '../../../shared/currency.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

/** Read-only view of an order needed by the payments context. */
export interface OrderView {
  id: string;
  userId: string;
  status: OrderStatus;
  totalKopecks: number;
  currency: Currency;
  /** Delivery region of the order (drives region-scoped payment visibility). */
  deliveryRegion: string | null;
}

/** Explicit interface through which the payments context talks to the
 *  orders context. Implemented in infrastructure. */
export interface OrderService {
  findById(id: string, exec?: TransactionHandle): Promise<OrderView | null>;
  markPaid(id: string, exec?: TransactionHandle): Promise<void>;
}
