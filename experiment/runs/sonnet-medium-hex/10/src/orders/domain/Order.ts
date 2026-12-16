import { Currency } from '../../shared/domain/currency';
import { ConflictError, ValidationError } from '../../shared/domain/errors';
import { DeliveryAddress, DeliveryAddressInput, createDeliveryAddress } from './DeliveryAddress';
import { calculateDiscount, normalizePromoCode } from './pricing';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderLine {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  currency: Currency;
  quantity: number;
  /** Сколько единиц уже возвращено покупателем (возврат денег + склад). */
  returnedQuantity: number;
}

export type NewOrderLine = Omit<OrderLine, 'returnedQuantity'>;

export interface OrderProps {
  id: string;
  userId: string;
  lines: OrderLine[];
  status: OrderStatus;
  promoCode: string | null;
  deliveryAddress: DeliveryAddress;
  /** Скидка в минорных единицах валюты заказа. */
  discountKopecks: number;
  /** Сборка начата - после этого заказ нельзя отменить (ни оплаченный, ни неоплаченный). */
  assemblyStarted: boolean;
  cancellationReason: string | null;
  /** Сумма, уже возвращённая за возвращённые позиции (после скидки заказа). */
  refundedKopecks: number;
  createdAt: Date;
  updatedAt: Date;
}

export class Order {
  private constructor(private props: OrderProps) {}

  static place(p: { id: string; userId: string; lines: NewOrderLine[]; promoCode?: string | null; deliveryAddress: DeliveryAddressInput; now: Date }): Order {
    if (p.lines.length === 0) throw new ValidationError('Нельзя оформить пустой заказ');
    if (new Set(p.lines.map(l => l.currency)).size > 1) {
      throw new ValidationError('В одном заказе нельзя смешивать товары в разных валютах');
    }
    const promoCode = normalizePromoCode(p.promoCode);
    const deliveryAddress = createDeliveryAddress(p.deliveryAddress);
    const subtotal = p.lines.reduce((s, l) => s + l.unitPriceKopecks * l.quantity, 0);
    const discountKopecks = calculateDiscount(subtotal, p.lines[0].currency, promoCode);
    return new Order({
      id: p.id, userId: p.userId, lines: p.lines.map(l => ({ ...l, returnedQuantity: 0 })),
      status: 'pending_payment', promoCode, deliveryAddress, discountKopecks, assemblyStarted: false, cancellationReason: null, refundedKopecks: 0,
      createdAt: p.now, updatedAt: p.now,
    });
  }
  static restore(props: OrderProps): Order { return new Order({ ...props }); }

  get id() { return this.props.id; }
  get userId() { return this.props.userId; }
  get lines(): readonly OrderLine[] { return this.props.lines; }
  get status() { return this.props.status; }
  get assemblyStarted() { return this.props.assemblyStarted; }
  get cancellationReason() { return this.props.cancellationReason; }
  get createdAt() { return this.props.createdAt; }
  get updatedAt() { return this.props.updatedAt; }
  get promoCode() { return this.props.promoCode; }
  get deliveryAddress() { return this.props.deliveryAddress; }
  /** Регион доставки - из адреса, указанного при оформлении. */
  get deliveryRegion() { return this.props.deliveryAddress.region; }
  get discountKopecks() { return this.props.discountKopecks; }
  /** Сумма позиций до скидки. */
  get subtotalKopecks(): number {
    return this.props.lines.reduce((s, l) => s + l.unitPriceKopecks * l.quantity, 0);
  }
  /** К оплате: сумма после скидки. Именно она используется для оплаты, возврата и проверки минимума. */
  get totalKopecks(): number { return this.subtotalKopecks - this.props.discountKopecks; }

  /** Валюта заказа; платёж и возврат проходят в ней. */
  get currency(): Currency { return this.props.lines[0].currency; }

  get refundedKopecks() { return this.props.refundedKopecks; }

  /** Позиции, которые ещё не возвращены (их остатки вернутся на склад при отмене). */
  unreturnedItems(): { productId: string; quantity: number }[] {
    return this.props.lines
      .filter(l => l.quantity - l.returnedQuantity > 0)
      .map(l => ({ productId: l.productId, quantity: l.quantity - l.returnedQuantity }));
  }

  /**
   * Частичный возврат позиций без отмены заказа (заказ должен быть оплачен).
   * Сумма возврата - доля возвращаемых позиций в сумме заказа ПОСЛЕ скидки. Считается нарастающим итогом
   * (floor(стоимость_возвращённого * сумма_к_оплате / сумма_позиций) - уже_возвращено), поэтому
   * округления не накапливаются, а полный возврат всех позиций даёт ровно сумму заказа.
   * Возвращает сумму денег к возврату (минорные единицы).
   */
  returnItems(items: { productId: string; quantity: number }[], now: Date): number {
    if (this.props.status !== 'paid' && this.props.status !== 'delivered') {
      throw new ConflictError('Вернуть позиции можно только по оплаченному заказу');
    }
    if (items.length === 0) throw new ValidationError('Не указаны возвращаемые позиции');
    const wanted = new Map<string, number>();
    for (const i of items) {
      if (!Number.isSafeInteger(i.quantity) || i.quantity <= 0) throw new ValidationError('Количество должно быть положительным целым');
      wanted.set(i.productId, (wanted.get(i.productId) ?? 0) + i.quantity);
    }
    for (const [productId, qty] of wanted) {
      const line = this.props.lines.find(l => l.productId === productId);
      if (!line) throw new ValidationError(`Товара ${productId} нет в заказе`);
      if (qty > line.quantity - line.returnedQuantity) {
        throw new ConflictError(`Нельзя вернуть ${qty} шт. «${line.name}»: доступно к возврату ${line.quantity - line.returnedQuantity}`);
      }
    }
    for (const [productId, qty] of wanted) {
      this.props.lines.find(l => l.productId === productId)!.returnedQuantity += qty;
    }
    const returnedSubtotal = this.props.lines.reduce((s, l) => s + l.unitPriceKopecks * l.returnedQuantity, 0);
    const cumulative = Number(
      (BigInt(returnedSubtotal) * BigInt(this.totalKopecks)) / BigInt(this.subtotalKopecks));
    const refund = cumulative - this.props.refundedKopecks;
    this.props.refundedKopecks = cumulative;
    this.props.updatedAt = now;
    return refund;
  }

  markPaid(now: Date): void {
    if (this.props.status !== 'pending_payment') {
      throw new ConflictError(`Заказ нельзя оплатить в статусе ${this.props.status}`);
    }
    this.props.status = 'paid';
    this.props.updatedAt = now;
  }

  markDelivered(now: Date): void {
    if (this.props.status !== 'paid') throw new ConflictError('Доставить можно только оплаченный заказ');
    this.props.status = 'delivered';
    this.props.updatedAt = now;
  }

  /** Начало сборки: возможно для неоплаченного и оплаченного заказа, один раз. */
  startAssembly(now: Date): void {
    if (this.props.status === 'cancelled' || this.props.status === 'delivered') {
      throw new ConflictError(`Сборку нельзя начать для заказа в статусе ${this.props.status}`);
    }
    if (this.props.assemblyStarted) throw new ConflictError('Сборка уже начата');
    this.props.assemblyStarted = true;
    this.props.updatedAt = now;
  }

  /**
   * Отмена: пока не доставлен и пока не начата сборка (правило одинаково для оплаченных
   * и неоплаченных заказов). Причина обязательна. Для оплаченного заказа вызывающий инициирует возврат.
   */
  cancel(now: Date, reason: string): void {
    if (!reason || !reason.trim()) throw new ValidationError('Укажите причину отмены');
    if (this.props.status === 'delivered') throw new ConflictError('Доставленный заказ нельзя отменить');
    if (this.props.status === 'cancelled') throw new ConflictError('Заказ уже отменён');
    if (this.props.assemblyStarted) throw new ConflictError('Сборка заказа начата - отмена невозможна');
    this.props.status = 'cancelled';
    this.props.cancellationReason = reason.trim();
    this.props.updatedAt = now;
  }
}
