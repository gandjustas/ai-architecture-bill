import { EventBus, EventHandler, IntegrationEvent } from '../application/events';

/**
 * Синхронная in-process шина: обработчики выполняются последовательно
 * в той же транзакции, что и публикующий use case. Для выноса контекстов
 * в отдельные сервисы её можно заменить на outbox + брокер сообщений.
 */
export class InProcessEventBus implements EventBus {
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
