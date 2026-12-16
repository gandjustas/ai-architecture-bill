import { Currency } from '../../shared/domain/currency';
import { ConflictError, ValidationError } from '../../shared/domain/errors';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderLine {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  currency: Currency;
  quantity: number;
}

export interface OrderProps {
  id: string;
  userId: string;
  lines: OrderLine[];
  status: OrderStatus;
  /** Сборка начата - после этого заказ нельзя отменить (ни оплаченный, ни неоплаченный). */
  assemblyStarted: boolean;
  cancellationReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class Order {
  private constructor(private props: OrderProps) {}

  static place(p: { id: string; userId: string; lines: OrderLine[]; now: Date }): Order {
    if (p.lines.length === 0) throw new ValidationError('Нельзя оформить пустой заказ');
    if (new Set(p.lines.map(l => l.currency)).size > 1) {
      throw new ValidationError('В одном заказе нельзя смешивать товары в разных валютах');
    }
    return new Order({
      id: p.id, userId: p.userId, lines: p.lines.map(l => ({ ...l })),
      status: 'pending_payment', assemblyStarted: false, cancellationReason: null,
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
  /** Сумма в копейках. */
  get totalKopecks(): number {
    return this.props.lines.reduce((s, l) => s + l.unitPriceKopecks * l.quantity, 0);
  }

  /** Валюта заказа; платёж и возврат проходят в ней. */
  get currency(): Currency { return this.props.lines[0].currency; }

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
