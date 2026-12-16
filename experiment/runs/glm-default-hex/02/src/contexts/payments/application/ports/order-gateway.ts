import { Kopecks } from '../../../../shared/domain/money';

/**
 * Port: how the payments context sees orders (anti-corruption layer).
 * Implemented in the composition root on top of the orders context.
 */

export type PayableOrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'canceled';

export type PayableOrder = {
  id: string;
  userId: string;
  status: PayableOrderStatus;
  totalKopecks: Kopecks;
};

export interface OrderGateway {
  getOrderById(orderId: string): Promise<PayableOrder | null>;
}
