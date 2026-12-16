import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Port: how the payments context sees orders (anti-corruption layer).
 * Implemented in the composition root on top of the orders context.
 * The projection carries the order currency (payments/refunds are performed
 * in it) and the delivery region (regional staff rights are based on it).
 */

export type PayableOrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'canceled';

export type PayableOrder = {
  id: string;
  userId: string;
  status: PayableOrderStatus;
  currency: Currency;
  totalMinor: MinorUnits;
  region: string;
};

export interface OrderGateway {
  getOrderById(orderId: string): Promise<PayableOrder | null>;
}
