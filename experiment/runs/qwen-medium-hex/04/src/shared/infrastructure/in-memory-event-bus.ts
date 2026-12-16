import { DomainEvent, EventBus } from '../application/event-bus';

export class InMemoryEventBus implements EventBus {
  private handlers = new Map<string, Array<(event: DomainEvent) => Promise<void>>>();

  subscribe<T extends DomainEvent>(type: string, handler: (event: T) => Promise<void>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as (event: DomainEvent) => Promise<void>);
    this.handlers.set(type, list);
  }

  async publish(event: DomainEvent): Promise<void> {
    for (const handler of this.handlers.get(event.type) ?? []) {
      await handler(event);
    }
  }
}
