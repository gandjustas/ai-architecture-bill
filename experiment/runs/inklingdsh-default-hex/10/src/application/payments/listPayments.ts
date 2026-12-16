import { Payment } from '../../domain/payments/payment';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { ValidationError } from '../../domain/shared/errors';
import { OrderRegionLookup } from './ports/orderRegionLookup';

/**
 * Lists payments — used by support/admin to inspect payments.
 * Support sees only payments of orders in their region; admin sees all.
 */
export class ListPaymentsUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly regions: OrderRegionLookup,
  ) {}

  /**
   * `region` — the caller's region; `undefined` means "no filter" (admin).
   * A null/empty region matches nothing (safe default for unregioned staff).
   */
  async execute(region?: string | null): Promise<Payment[]> {
    const payments = await this.payments.findAll();
    if (region === undefined) return payments;
    if (!region || region.trim().length === 0) return [];
    const target = region.trim();
    const out: Payment[] = [];
    for (const p of payments) {
      if ((await this.regions.regionOf(p.orderId)) === target) out.push(p);
    }
    return out;
  }
}

/** Returns a single payment — used by support/admin. */
export class GetPaymentUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly regions: OrderRegionLookup,
  ) {}

  /**
   * Same region scoping as ListPaymentsUseCase — null region returns null.
   * `undefined` region means no filter (admin).
   */
  async execute(paymentId: string, region?: string | null): Promise<Payment | null> {
    if (!paymentId) throw new ValidationError('paymentId is required');
    const payment = await this.payments.findById(paymentId);
    if (!payment) return null;
    if (region === undefined) return payment;
    if (!region || region.trim().length === 0) return null;
    const r = await this.regions.regionOf(payment.orderId);
    return r === region.trim() ? payment : null;
  }
}
