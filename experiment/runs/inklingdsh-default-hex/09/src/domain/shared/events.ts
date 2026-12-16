/**
 * Domain event bus port. Contexts communicate only through explicit ports or events.
 * The in-process implementation lives in infrastructure.
 */

export interface DomainEvent {
  readonly eventName: string;
  readonly occurredAt: Date;
}

export type EventHandler<T extends DomainEvent = DomainEvent> = (event: T) => void | Promise<void>;

export interface EventBus {
  publish<T extends DomainEvent>(event: T): Promise<void>;
  subscribe<T extends DomainEvent>(eventName: string, handler: EventHandler<T>): void;
}

/** Events exchanged between bounded contexts. */

export interface OrderPaidEvent extends DomainEvent {
  readonly eventName: 'order_paid';
  readonly orderId: string;
  readonly paymentId: string;
  readonly amountKopecks: number;
}

export const EVENT_ORDER_PAID = 'order_paid' as const;
