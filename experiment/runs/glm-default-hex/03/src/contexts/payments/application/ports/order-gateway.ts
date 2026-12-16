import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Port: how the payments context sees orders (anti-corruption layer).
 * Implemented in the composition root on top of the orders context.
 * The projection carries the order currency: payments and refunds are always
 * performed in it.
 */

export type PayableOrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'canceled';

export type PayableOrder = {
  id: string;
  userId: string;
  status: PayableOrderStatus;
  currency: Currency;
  totalMinor: MinorUnits;
};

export interface OrderGateway {
  getOrderById(orderId: string): Promise<PayableOrder | null>;
}
