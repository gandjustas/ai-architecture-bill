import { DomainEvent, EventHandler, EventPublisher, EventSubscriber } from '../domain/ports';

/** Синхронная (ожидаемая) шина событий внутри процесса. */
export class InMemoryEventBus implements EventPublisher, EventSubscriber {
  private readonly handlers = new Map<string, EventHandler<any>[]>();

  subscribe<E extends DomainEvent>(type: string, handler: EventHandler<E>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  async publish(event: DomainEvent): Promise<void> {
    for (const h of this.handlers.get(event.type) ?? []) await h(event);
  }
}
