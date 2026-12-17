/**
 * Минимальная шина событий (in-process).
 * Контексты могут публиковать доменные события; подписчики подключаются в composition root.
 */
export interface DomainEvent {
  type: string;
  occurredAt: Date;
  payload: Record<string, unknown>;
}

export type EventHandler = (event: DomainEvent) => void | Promise<void>;

/** Явно объявленный интерфейс публикации событий. */
export interface EventPublisher {
  publish(event: DomainEvent): Promise<void>;
}

export class InMemoryEventBus implements EventPublisher {
  private handlers: EventHandler[] = [];

  on(handler: EventHandler): void {
    this.handlers.push(handler);
  }

  async publish(event: DomainEvent): Promise<void> {
    for (const handler of this.handlers) {
      await handler(event);
    }
  }
}
