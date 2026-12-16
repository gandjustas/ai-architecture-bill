import { Actor, canInRegion } from '../../shared/domain/actor';
import { DeliveryAddress, parseDeliveryAddress } from './delivery-address';
import { businessRule, conflict, validation } from '../../shared/domain/errors';
import { assertKopecks, assertPositiveInt, Currency, formatMoney, Kopecks, parseCurrency } from '../../shared/domain/money';
import { Discount, parsePromoCode, priceOrder } from './pricing';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderLine {
  productId: string;
  productName: string;
  unitPriceKopecks: Kopecks;
  quantity: number;
  /** Units of this line already returned (refunded and put back to stock). */
  refundedQuantity: number;
}

/** A line priced in some currency, before it becomes part of an order. */
export interface PricedLine extends Omit<OrderLine, 'refundedQuantity'> {
  currency: string;
}

/** Units of a product returned by a partial refund. */
export interface ReturnedItem {
  productId: string;
  quantity: number;
}

/** Domain rule: one order (and one cart) holds goods in a single currency. */
export function assertSingleCurrency(currencies: string[]): Currency | null {
  const distinct = [...new Set(currencies)];
  if (distinct.length > 1) {
    throw conflict(`products in different currencies (${distinct.join(', ')}) cannot be mixed in one order`);
  }
  return distinct.length === 1 ? parseCurrency(distinct[0]) : null;
}

/** Business rule: smallest order total that may be paid, in minor units (100 RUB or 2 USD / 2 EUR). */
export const MIN_PAYABLE_TOTAL: Record<Currency, Kopecks> = { RUB: 100_00, USD: 2_00, EUR: 2_00 };

export interface OrderProps {
  id: string;
  customerId: string;
  currency: Currency;
  status: OrderStatus;
  lines: OrderLine[];
  /** Null only for legacy orders placed before addresses were collected. */
  deliveryAddress: DeliveryAddress | null;
  /** Promo code entered at checkout (normalized), if any. */
  promoCode: string | null;
  /** Discount fixed when the order was placed; the order total is the subtotal minus this discount. */
  discount: Discount | null;
  /** Sum of successful payments received so far (never more than the total). */
  paidKopecks: Kopecks;
  /** Money returned to the customer so far (partial refunds and the refund on cancellation); never more than paid. */
  refundedKopecks: Kopecks;
  /** Set when warehouse staff start assembling the order; after that it cannot be cancelled. */
  assemblyStartedAt: Date | null;
  /** Reason given by whoever cancelled the order. */
  cancellationReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const MAX_CANCELLATION_REASON_LENGTH = 500;

function parseReason(value: unknown, what: string): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!reason) throw validation(`${what} reason is required`);
  if (reason.length > MAX_CANCELLATION_REASON_LENGTH) {
    throw validation(`${what} reason must be at most ${MAX_CANCELLATION_REASON_LENGTH} characters`);
  }
  return reason;
}

/** Cancellation reason is mandatory free text supplied by the canceller. */
export function parseCancellationReason(value: unknown): string {
  return parseReason(value, 'cancellation');
}

/** Reason of a partial refund is mandatory free text supplied by the staff member. */
export function parseRefundReason(value: unknown): string {
  return parseReason(value, 'refund');
}

/** Validates the list of items to return and merges repeated products. */
export function parseReturnedItems(value: unknown): ReturnedItem[] {
  if (!Array.isArray(value) || value.length === 0) throw validation('items must be a non-empty array of { productId, quantity }');
  const merged = new Map<string, number>();
  for (const item of value) {
    const productId = item && typeof item === 'object' ? (item as { productId?: unknown }).productId : undefined;
    const quantity = item && typeof item === 'object' ? (item as { quantity?: unknown }).quantity : undefined;
    if (typeof productId !== 'string' || !productId) throw validation('item productId is required');
    assertPositiveInt(quantity, 'quantity');
    merged.set(productId, (merged.get(productId) ?? 0) + (quantity as number));
  }
  return [...merged].map(([productId, quantity]) => ({ productId, quantity }));
}

export class Order {
  private constructor(private readonly props: OrderProps) {}

  static place(params: {
    id: string;
    customerId: string;
    lines: PricedLine[];
    deliveryAddress: unknown;
    promoCode?: unknown;
    now: Date;
  }): Order {
    if (params.lines.length === 0) throw validation('order must contain at least one item');
    const currency = assertSingleCurrency(params.lines.map((l) => l.currency))!;
    for (const line of params.lines) {
      assertPositiveInt(line.quantity, 'quantity');
      assertKopecks(line.unitPriceKopecks, 'unitPriceKopecks');
    }
    const deliveryAddress = parseDeliveryAddress(params.deliveryAddress);
    const promoCode = parsePromoCode(params.promoCode);
    const subtotal = params.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
    const { discount } = priceOrder(subtotal, currency, promoCode);
    return new Order({
      id: params.id,
      customerId: params.customerId,
      currency,
      status: 'pending_payment',
      lines: params.lines.map((l) => ({
        productId: l.productId,
        productName: l.productName,
        unitPriceKopecks: l.unitPriceKopecks,
        quantity: l.quantity,
        refundedQuantity: 0,
      })),
      deliveryAddress,
      promoCode,
      discount,
      paidKopecks: 0,
      refundedKopecks: 0,
      assemblyStartedAt: null,
      cancellationReason: null,
      createdAt: params.now,
      updatedAt: params.now,
    });
  }

  static restore(props: OrderProps): Order {
    return new Order({
      ...props,
      lines: props.lines.map((l) => ({ ...l })),
      discount: props.discount && { ...props.discount },
      deliveryAddress: props.deliveryAddress && { ...props.deliveryAddress },
    });
  }

  get id() {
    return this.props.id;
  }
  get customerId() {
    return this.props.customerId;
  }
  get currency() {
    return this.props.currency;
  }
  get status() {
    return this.props.status;
  }
  get lines(): OrderLine[] {
    return this.props.lines.map((l) => ({ ...l }));
  }
  get assemblyStartedAt() {
    return this.props.assemblyStartedAt;
  }
  get isAssemblyStarted(): boolean {
    return this.props.assemblyStartedAt !== null;
  }
  get cancellationReason() {
    return this.props.cancellationReason;
  }
  get createdAt() {
    return this.props.createdAt;
  }
  get updatedAt() {
    return this.props.updatedAt;
  }
  /** Sum of "price x quantity" over all lines, before discount. */
  get subtotalKopecks(): Kopecks {
    return this.props.lines.reduce((sum, l) => sum + l.unitPriceKopecks * l.quantity, 0);
  }
  get deliveryAddress(): DeliveryAddress | null {
    return this.props.deliveryAddress && { ...this.props.deliveryAddress };
  }
  /** Delivery region (from the delivery address). */
  get region(): string | null {
    return this.props.deliveryAddress?.region ?? null;
  }
  get promoCode() {
    return this.props.promoCode;
  }
  get discount(): Discount | null {
    return this.props.discount && { ...this.props.discount };
  }
  get discountKopecks(): Kopecks {
    return this.props.discount?.amountKopecks ?? 0;
  }
  /** Amount to pay (and to refund): subtotal minus discount. Minimum-payment rule uses it too. */
  get totalKopecks(): Kopecks {
    return this.subtotalKopecks - this.discountKopecks;
  }
  get paidKopecks(): Kopecks {
    return this.props.paidKopecks;
  }
  get refundedKopecks(): Kopecks {
    return this.props.refundedKopecks;
  }
  /** Money received and not returned. */
  get netPaidKopecks(): Kopecks {
    return this.props.paidKopecks - this.props.refundedKopecks;
  }
  /** Units of every line that were not returned (still belong to the order). */
  get unreturnedItems(): ReturnedItem[] {
    return this.props.lines
      .filter((l) => l.quantity > l.refundedQuantity)
      .map((l) => ({ productId: l.productId, quantity: l.quantity - l.refundedQuantity }));
  }
  /** What is still to be paid. */
  get remainingKopecks(): Kopecks {
    return this.totalKopecks - this.props.paidKopecks;
  }

  isOwnedBy(actor: Actor): boolean {
    return actor.userId === this.props.customerId;
  }

  /** Customers see their own orders; managers and admins see orders delivered to their region. */
  isVisibleTo(actor: Actor): boolean {
    return this.isOwnedBy(actor) || canInRegion(actor, 'orders.view_all', this.region);
  }

  /** Customers cancel their own orders; managers and admins cancel orders of their region. */
  isCancellableBy(actor: Actor): boolean {
    return this.isOwnedBy(actor) || canInRegion(actor, 'orders.cancel_any', this.region);
  }

  /** Managers and admins return money for part of the items of orders of their region. */
  allowsItemRefundBy(actor: Actor): boolean {
    return canInRegion(actor, 'orders.refund_items', this.region);
  }

  /** Staff operation (delivery, assembly) allowed only within the staff member's region. */
  allowsStaffAction(actor: Actor, permission: 'orders.deliver' | 'orders.assemble'): boolean {
    return canInRegion(actor, permission, this.region);
  }

  /**
   * An order (paid or not) can be cancelled only while its assembly has not started.
   * The reason is mandatory. Returns whether the money must be refunded (the order had been paid).
   */
  cancel(reason: unknown, now: Date): { refundRequired: boolean; reason: string } {
    if (this.props.status === 'cancelled') throw conflict('order is already cancelled');
    if (this.props.status === 'delivered') throw conflict('delivered order cannot be cancelled');
    if (this.isAssemblyStarted) throw conflict('order cannot be cancelled: assembly has already started');
    const cancellationReason = parseCancellationReason(reason);
    // Every successful payment (full or partial) must be returned, minus what partial refunds already returned.
    const refundRequired = this.netPaidKopecks > 0;
    this.props.refundedKopecks = this.props.paidKopecks;
    this.props.status = 'cancelled';
    this.props.cancellationReason = cancellationReason;
    this.props.updatedAt = now;
    return { refundRequired, reason: cancellationReason };
  }

  /**
   * Returns money for some units of the order without cancelling it.
   * The amount is the returned units' price reduced by the order discount in the same proportion
   * as the whole order (rounded down); when the last units are returned the refund takes whatever
   * is left of the paid money, so rounding never loses or adds a kopeck. Refunds in total never
   * exceed what was paid. Allowed for a fully paid (or delivered) order.
   */
  refundItems(items: unknown, reason: unknown, now: Date): { amountKopecks: Kopecks; items: ReturnedItem[]; reason: string } {
    if (this.props.status === 'cancelled') throw conflict('cancelled order cannot be refunded partially');
    if (this.props.status !== 'paid' && this.props.status !== 'delivered') {
      throw conflict('only a paid order can be refunded partially');
    }
    const returned = parseReturnedItems(items);
    const refundReason = parseRefundReason(reason);
    let grossKopecks = 0;
    for (const item of returned) {
      const line = this.props.lines.find((l) => l.productId === item.productId);
      if (!line) throw validation(`product ${item.productId} is not in the order`);
      const left = line.quantity - line.refundedQuantity;
      if (item.quantity > left) {
        throw conflict(`cannot return ${item.quantity} of "${line.productName}": only ${left} not yet returned`);
      }
      grossKopecks += line.unitPriceKopecks * item.quantity;
    }
    const returnsEverything = this.props.lines.every(
      (l) => l.quantity - l.refundedQuantity === (returned.find((i) => i.productId === l.productId)?.quantity ?? 0),
    );
    const amountKopecks = returnsEverything
      ? this.netPaidKopecks
      : Math.floor((grossKopecks * this.totalKopecks) / this.subtotalKopecks);
    if (amountKopecks <= 0) throw businessRule('nothing to refund for these items');
    if (amountKopecks > this.netPaidKopecks) {
      throw businessRule(
        `refund of ${formatMoney(amountKopecks, this.props.currency)} exceeds the paid amount left ${formatMoney(this.netPaidKopecks, this.props.currency)}`,
      );
    }
    for (const item of returned) this.props.lines.find((l) => l.productId === item.productId)!.refundedQuantity += item.quantity;
    this.props.refundedKopecks += amountKopecks;
    this.props.updatedAt = now;
    return { amountKopecks, items: returned, reason: refundReason };
  }

  /** Marks that the warehouse started assembling the order (paid or awaiting payment). */
  startAssembly(now: Date): void {
    if (this.props.status === 'cancelled') throw conflict('cancelled order cannot be assembled');
    if (this.props.status === 'delivered') throw conflict('order is already delivered');
    if (this.isAssemblyStarted) throw conflict('assembly has already started');
    this.props.assemblyStartedAt = now;
    this.props.updatedAt = now;
  }

  /** Only a paid order can be handed over to the customer. */
  markDelivered(now: Date): void {
    if (this.props.status === 'delivered') throw conflict('order is already delivered');
    if (this.props.status !== 'paid') throw conflict('only a paid order can be delivered');
    this.props.status = 'delivered';
    this.props.updatedAt = now;
  }

  assertPayable(): void {
    if (this.props.status === 'paid' || this.props.status === 'delivered') throw conflict('order is already paid');
    if (this.props.status === 'cancelled') throw conflict('cancelled order cannot be paid');
    const minimum = MIN_PAYABLE_TOTAL[this.props.currency];
    if (this.totalKopecks < minimum) {
      throw businessRule(
        `order total ${formatMoney(this.totalKopecks, this.props.currency)} is below the minimum payable amount ${formatMoney(minimum, this.props.currency)}`,
      );
    }
  }

  /**
   * Overpayment is forbidden: a payment may not exceed the outstanding amount.
   * Partial payments of any positive amount are allowed.
   */
  assertCanAccept(amountKopecks: unknown): asserts amountKopecks is number {
    this.assertPayable();
    assertPositiveInt(amountKopecks, 'amountKopecks');
    if (amountKopecks > this.remainingKopecks) {
      throw businessRule(
        `payment of ${formatMoney(amountKopecks, this.props.currency)} exceeds the outstanding amount ${formatMoney(this.remainingKopecks, this.props.currency)}`,
      );
    }
  }

  /** Registers a successful payment; the order becomes paid once payments cover the total. */
  recordPayment(amountKopecks: number, now: Date): { fullyPaid: boolean } {
    this.assertCanAccept(amountKopecks);
    this.props.paidKopecks += amountKopecks;
    if (this.props.paidKopecks >= this.totalKopecks) this.props.status = 'paid';
    this.props.updatedAt = now;
    return { fullyPaid: this.props.status === 'paid' };
  }

  /** Pays the whole outstanding amount at once. */
  markPaid(now: Date): void {
    this.assertPayable();
    this.recordPayment(this.remainingKopecks, now);
  }
}
