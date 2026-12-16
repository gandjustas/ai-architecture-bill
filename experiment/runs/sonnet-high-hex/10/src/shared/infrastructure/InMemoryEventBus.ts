import { DomainEvent, EventBus, EventHandler } from '../kernel/ports';

/**
 * Синхронная шина событий внутри процесса. Обработчики вызываются последовательно,
 * ошибка обработчика пробрасывается публикующему. Для распределённой системы
 * достаточно заменить этот адаптер на брокер сообщений, use cases не изменятся.
 */
export class InMemoryEventBus implements EventBus {
  private readonly handlers = new Map<string, EventHandler<DomainEvent>[]>();

  subscribe<E extends DomainEvent>(type: E['type'], handler: EventHandler<E>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as EventHandler<DomainEvent>);
    this.handlers.set(type, list);
  }

  async publish(event: DomainEvent): Promise<void> {
    for (const handler of this.handlers.get(event.type) ?? []) {
      await handler(event);
    }
  }
}
