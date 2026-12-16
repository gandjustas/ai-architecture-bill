import { conflictError, validationError } from '../../shared/kernel/errors';
import { Currency, formatMoney } from '../../shared/kernel/money';
import { parseCancellationReason } from './cancellation-reason';
import { calculateDiscount, parsePromoCode, percentOf } from './discount-rules';
import { ItemReturn } from './item-returns';
import { DeliveryAddress, parseDeliveryAddress } from './delivery-address';
import { isPayableAmount, MINIMUM_PAYABLE_AMOUNT } from './payment-rules';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

/** Snapshot of a purchased product: later catalog changes do not alter existing orders. */
export interface OrderItem {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
  /** Units already given back by refunds of part of the order. */
  readonly returnedQuantity: number;
}

/** What the customer is buying, as priced at checkout; each line carries the currency of its price. */
export interface OrderLine extends Omit<OrderItem, 'returnedQuantity'> {
  readonly currency: Currency;
}

export interface OrderProps {
  readonly id: string;
  readonly userId: string;
  readonly items: readonly OrderItem[];
  /** Sum of price x quantity of all lines, before any discount (minor units of `currency`). */
  readonly subtotalKopecks: number;
  /** Discount subtracted from the subtotal. */
  readonly discountKopecks: number;
  /** The percentage the discount amounts to (0 when none). */
  readonly discountPercent: number;
  /** The promo code the customer entered at checkout, if any. */
  readonly promoCode: string | null;
  /** Where to deliver; null only for orders made before addresses were collected. */
  readonly deliveryAddress: DeliveryAddress | null;
  /** What the customer pays: subtotal minus discount, in minor units of `currency`. Payments, refunds and the minimum amount rule use it. */
  readonly totalKopecks: number;
  /** The single currency of the whole order; payment and refund happen in it. */
  readonly currency: Currency;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  /** Sum of the successful payments so far (minor units of `currency`); never above the total. */
  readonly paidKopecks: number;
  /** When the order became fully paid. */
  readonly paidAt: Date | null;
  readonly deliveredAt: Date | null;
  /** Set once the warehouse has started picking the order: from then on it can no longer be cancelled. */
  readonly assemblyStartedAt: Date | null;
  readonly cancelledAt: Date | null;
  /** Why the order was cancelled, as stated by whoever cancelled it. */
  readonly cancellationReason: string | null;
  /** Money returned so far, by refunds of part of the order and by its cancellation. */
  readonly refundedKopecks: number;
  /** Ids of all refunds (in the payments context) made for the order. */
  readonly refundIds: readonly string[];
}

/**
 * Lifecycle: pending -> paid -> delivered, and pending|paid -> cancelled.
 * A delivered order is final; a paid order can only be cancelled together with a refund.
 */
export class Order {
  private props: OrderProps;

  private constructor(props: OrderProps) {
    this.props = props;
  }

  /** Creates a new unpaid order; the stock must already be reserved by the caller. */
  static place(input: { id: string; userId: string; items: OrderLine[];
    now: Date;
    deliveryAddress: unknown;
    promoCode?: unknown;
  }): Order {
    if (input.items.length === 0) {
      throw validationError('empty_order', 'An order must contain at least one item');
    }
    const currencies = new Set(input.items.map((item) => item.currency));
    if (currencies.size > 1) {
      throw conflictError(
        'currency_mismatch',
        'An order cannot mix currencies (found ' + [...currencies].join(', ') + ')',
      );
    }
    const currency = input.items[0].currency;
    let subtotal = 0;
    for (const item of input.items) {
      subtotal += item.unitPriceKopecks * item.quantity;
    }
    if (!Number.isSafeInteger(subtotal)) {
      throw validationError('order_too_large', 'Order total is too large');
    }
    const deliveryAddress = parseDeliveryAddress(input.deliveryAddress);
    const promoCode = parsePromoCode(input.promoCode);
    const discount = calculateDiscount(subtotal, currency, promoCode);
    return new Order({
      id: input.id,
      userId: input.userId,
      items: input.items.map(({ productId, productName, unitPriceKopecks, quantity }) => ({
        productId,
        productName,
        unitPriceKopecks,
        quantity,
        returnedQuantity: 0,
      })),
      subtotalKopecks: subtotal,
      discountKopecks: discount.kopecks,
      discountPercent: discount.percent,
      promoCode,
      deliveryAddress,
      totalKopecks: subtotal - discount.kopecks,
      currency,
      status: 'pending',
      createdAt: input.now,
      paidKopecks: 0,
      paidAt: null,
      deliveredAt: null,
      assemblyStartedAt: null,
      cancelledAt: null,
      cancellationReason: null,
      refundedKopecks: 0,
      refundIds: [],
    });
  }

  static restore(props: OrderProps): Order {
    return new Order(props);
  }

  get id(): string {
    return this.props.id;
  }
  get userId(): string {
    return this.props.userId;
  }
  get items(): readonly OrderItem[] {
    return this.props.items;
  }
  get subtotalKopecks(): number {
    return this.props.subtotalKopecks;
  }
  get discountKopecks(): number {
    return this.props.discountKopecks;
  }
  get discountPercent(): number {
    return this.props.discountPercent;
  }
  get promoCode(): string | null {
    return this.props.promoCode;
  }
  get deliveryAddress(): DeliveryAddress | null {
    return this.props.deliveryAddress;
  }
  /** The region of the delivery address: whose staff may see this order. */
  get deliveryRegion(): string | null {
    return this.props.deliveryAddress?.region ?? null;
  }
  get totalKopecks(): number {
    return this.props.totalKopecks;
  }
  get currency(): Currency {
    return this.props.currency;
  }
  get status(): OrderStatus {
    return this.props.status;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get paidAt(): Date | null {
    return this.props.paidAt;
  }
  get deliveredAt(): Date | null {
    return this.props.deliveredAt;
  }
  get assemblyStartedAt(): Date | null {
    return this.props.assemblyStartedAt;
  }
  get assemblyStarted(): boolean {
    return this.props.assemblyStartedAt !== null;
  }
  get cancelledAt(): Date | null {
    return this.props.cancelledAt;
  }
  get cancellationReason(): string | null {
    return this.props.cancellationReason;
  }
  get refundedKopecks(): number {
    return this.props.refundedKopecks;
  }
  get refundIds(): readonly string[] {
    return this.props.refundIds;
  }
  get paidKopecks(): number {
    return this.props.paidKopecks;
  }
  /** What is still to be paid. */
  get remainingKopecks(): number {
    return this.props.totalKopecks - this.props.paidKopecks;
  }

  isOwnedBy(userId: string): boolean {
    return this.props.userId === userId;
  }

  /** Throws unless the order can still be paid: it must be pending and not below the minimum amount. */
  assertPayable(): void {
    switch (this.props.status) {
      case 'pending':
        break;
      case 'cancelled':
        throw conflictError('order_cancelled', 'The order is cancelled');
      default:
        throw conflictError('order_already_paid', 'The order is already paid');
    }
    if (!isPayableAmount(this.props.totalKopecks, this.props.currency)) {
      const { currency } = this.props;
      throw conflictError(
        'order_below_minimum',
        `An order below ${formatMoney(MINIMUM_PAYABLE_AMOUNT[currency], currency)} cannot be paid ` +
          `(this one is ${formatMoney(this.props.totalKopecks, currency)})`,
      );
    }
  }

  /**
   * The amount the next payment will be for: what the customer asked to pay now, or all that is
   * left when nothing was asked. Paying more than what is left is refused (no overpayment).
   */
  resolvePaymentAmount(requested?: unknown): number {
    this.assertPayable();
    const remaining = this.remainingKopecks;
    if (requested === undefined || requested === null) {
      return remaining;
    }
    if (typeof requested !== 'number' || !Number.isSafeInteger(requested) || requested < 1) {
      throw validationError('invalid_amount', 'amountKopecks must be a positive integer');
    }
    if (requested > remaining) {
      throw conflictError(
        'overpayment',
        `Only ${formatMoney(remaining, this.props.currency)} is left to pay on this order`,
      );
    }
    return requested;
  }

  /** Records a successful payment; the order becomes paid once the payments cover its total. */
  registerPayment(amountKopecks: number, now: Date): void {
    const amount = this.resolvePaymentAmount(amountKopecks);
    const paid = this.props.paidKopecks + amount;
    this.props =
      paid >= this.props.totalKopecks
        ? { ...this.props, paidKopecks: paid, status: 'paid', paidAt: now }
        : { ...this.props, paidKopecks: paid };
  }

  /** Pays all that is left in one go. */
  markPaid(now: Date): void {
    this.assertPayable();
    this.registerPayment(this.remainingKopecks, now);
  }

  /** Only a paid order can be delivered. */
  markDelivered(now: Date): void {
    switch (this.props.status) {
      case 'paid':
        this.props = { ...this.props, status: 'delivered', deliveredAt: now };
        return;
      case 'pending':
        throw conflictError('order_not_paid', 'An unpaid order cannot be delivered');
      case 'cancelled':
        throw conflictError('order_cancelled', 'The order is cancelled');
      case 'delivered':
        throw conflictError('order_already_delivered', 'The order is already delivered');
    }
  }

  /** Assembly can begin on an unpaid or a paid order, once. */
  startAssembly(now: Date): void {
    switch (this.props.status) {
      case 'cancelled':
        throw conflictError('order_cancelled', 'The order is cancelled');
      case 'delivered':
        throw conflictError('order_already_delivered', 'The order is already delivered');
      default:
        break;
    }
    if (this.assemblyStarted) {
      throw conflictError('order_assembly_already_started', 'Assembly of the order has already started');
    }
    this.props = { ...this.props, assemblyStartedAt: now };
  }

  /**
   * Throws unless the order can still be cancelled: not delivered, not already cancelled,
   * and assembly has not started (paid or not).
   */
  assertCancellable(): void {
    if (this.props.status === 'delivered') {
      throw conflictError('order_already_delivered', 'A delivered order cannot be cancelled');
    }
    if (this.props.status === 'cancelled') {
      throw conflictError('order_already_cancelled', 'The order is already cancelled');
    }
    if (this.assemblyStarted) {
      throw conflictError('order_assembly_started', 'Assembly has started, the order can no longer be cancelled');
    }
  }

  /** True if cancelling this order requires returning the customer's money: something was paid. */
  needsRefund(): boolean {
    return this.props.paidKopecks > 0;
  }

  /** Money can be returned for the items of a paid (or delivered) order, not of an unpaid or cancelled one. */
  assertRefundable(): void {
    switch (this.props.status) {
      case 'pending':
        throw conflictError('order_not_paid', 'Items of an order that is not fully paid cannot be refunded');
      case 'cancelled':
        throw conflictError('order_cancelled', 'The order is cancelled');
      default:
        break;
    }
  }

  /**
   * Works out what returning these units means: the order must then have returned in total the
   * value of all units given back so far, at the order's discount (the discount of the units
   * returned is taken off, so returning everything gives back exactly what was paid, to the
   * minor unit). The caller gets the money moved, then calls `registerReturn`.
   */
  planReturn(requested: readonly ItemReturn[]): { items: ItemReturn[]; totalRefundKopecks: number } {
    this.assertRefundable();
    if (requested.length === 0) {
      throw validationError('invalid_items', 'Nothing to return');
    }
    const seen = new Set<string>();
    let returnedNow = 0;
    for (const line of requested) {
      if (seen.has(line.productId)) {
        throw validationError('duplicate_item', `Item ${line.productId} is listed twice`);
      }
      seen.add(line.productId);
      const item = this.props.items.find((i) => i.productId === line.productId);
      if (!item) {
        throw validationError('item_not_in_order', `Item ${line.productId} is not in the order`);
      }
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) {
        throw validationError('invalid_quantity', 'quantity must be a positive integer');
      }
      if (line.quantity > item.quantity - item.returnedQuantity) {
        throw conflictError(
          'return_exceeds_order',
          `Only ${item.quantity - item.returnedQuantity} of "${item.productName}" can still be returned`,
        );
      }
      returnedNow += item.unitPriceKopecks * line.quantity;
    }
    const returnedBefore = this.props.items.reduce((sum, i) => sum + i.unitPriceKopecks * i.returnedQuantity, 0);
    const returnedAll = returnedBefore + returnedNow;
    return {
      items: requested.map(({ productId, quantity }) => ({ productId, quantity })),
      totalRefundKopecks: returnedAll - percentOf(returnedAll, this.props.discountPercent),
    };
  }

  /** Records that these units were given back and the money (in total `refundedKopecks`) returned. */
  registerReturn(
    returned: readonly ItemReturn[],
    refund: { refundedKopecks: number; refundIds: readonly string[] },
  ): void {
    const quantities = new Map(returned.map((r) => [r.productId, r.quantity]));
    this.props = {
      ...this.props,
      items: this.props.items.map((item) => ({
        ...item,
        returnedQuantity: item.returnedQuantity + (quantities.get(item.productId) ?? 0),
      })),
      refundedKopecks: Math.max(this.props.refundedKopecks, refund.refundedKopecks),
      refundIds: [...new Set([...this.props.refundIds, ...refund.refundIds])],
    };
  }

  /** Units of each line still with the customer (not returned): what cancelling puts back in stock. */
  unitsToRestock(): ItemReturn[] {
    return this.props.items
      .map((i) => ({ productId: i.productId, quantity: i.quantity - i.returnedQuantity }))
      .filter((i) => i.quantity > 0);
  }

  /**
   * Cancels the order for the given reason; an order with payments must come with the refund
   * that returned all the money paid (the total returned so far, and the ids of all refunds).
   */
  cancel(
    now: Date,
    reason: string,
    refund?: { refundedKopecks: number; refundIds: readonly string[] },
  ): void {
    this.assertCancellable();
    const stated = parseCancellationReason(reason);
    if (this.needsRefund() && (!refund || refund.refundedKopecks < this.props.paidKopecks)) {
      throw conflictError('refund_required', 'An order with payments can only be cancelled together with a refund');
    }
    this.props = {
      ...this.props,
      status: 'cancelled',
      cancelledAt: now,
      cancellationReason: stated,
      refundedKopecks: Math.max(this.props.refundedKopecks, refund?.refundedKopecks ?? 0),
      refundIds: [...new Set([...this.props.refundIds, ...(refund?.refundIds ?? [])])],
    };
  }
}
