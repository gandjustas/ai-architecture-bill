/**
 * Интеграционные события — один из двух разрешённых способов общения контекстов
 * (второй — явные публичные интерфейсы в папках `contracts`).
 */
export interface IntegrationEvent<TType extends string = string, TPayload = unknown> {
  readonly type: TType;
  readonly occurredAt: Date;
  readonly payload: TPayload;
}

export type EventHandler<E extends IntegrationEvent> = (event: E) => Promise<void>;

export interface EventPublisher {
  publish(event: IntegrationEvent): Promise<void>;
}

export interface EventSubscriber {
  subscribe<E extends IntegrationEvent>(type: E['type'], handler: EventHandler<E>): void;
}

export interface EventBus extends EventPublisher, EventSubscriber {}
