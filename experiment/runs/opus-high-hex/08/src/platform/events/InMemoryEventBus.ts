import type {
  EventHandler,
  EventPublisher,
  EventSubscriber,
  IntegrationEvent,
} from '../../shared/application/ports';

/**
 * Внутрипроцессная шина событий. Обработчики вызываются последовательно и
 * дожидаются завершения, поэтому выполняются в транзакции публикующего use case:
 * событие и реакция на него фиксируются или откатываются вместе.
 *
 * При выносе контекстов в отдельные сервисы адаптер заменяется на
 * transactional outbox + брокер сообщений; порты и use cases не меняются.
 */
export class InMemoryEventBus implements EventPublisher, EventSubscriber {
  private readonly handlers = new Map<string, EventHandler<IntegrationEvent>[]>();

  subscribe<E extends IntegrationEvent>(type: E['type'], handler: EventHandler<E>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as EventHandler<IntegrationEvent>);
    this.handlers.set(type, list);
  }

  async publish(event: IntegrationEvent): Promise<void> {
    for (const handler of this.handlers.get(event.type) ?? []) {
      await handler(event);
    }
  }
}
