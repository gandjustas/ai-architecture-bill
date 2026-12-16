import { EventBus, EventHandler, DomainEvent } from '../../domain/shared/events';

/** Simple in-process event bus. Swap for a broker (e.g. Kafka) via the same port. */
export class InProcessEventBus implements EventBus {
  private readonly handlers = new Map<string, Set<EventHandler>>();

  subscribe<T extends DomainEvent>(eventName: string, handler: EventHandler<T>): void {
    let set = this.handlers.get(eventName);
    if (!set) {
      set = new Set();
      this.handlers.set(eventName, set);
    }
    set.add(handler as EventHandler);
  }

  async publish<T extends DomainEvent>(event: T): Promise<void> {
    const set = this.handlers.get(event.eventName);
    if (!set) return;
    for (const handler of set) {
      await handler(event);
    }
  }
}
