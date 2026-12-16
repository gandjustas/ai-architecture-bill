import { DomainEvent, EventPublisher, EventSubscriber } from '../../shared/kernel/events';

type Handler = (event: never) => Promise<void>;

/** Synchronous in-process event bus. Handlers run one after another; their errors are logged, not propagated. */
export class InMemoryEventBus implements EventPublisher, EventSubscriber {
  private readonly handlers = new Map<string, Handler[]>();

  subscribe<E extends DomainEvent>(type: E['type'], handler: (event: E) => Promise<void>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as Handler);
    this.handlers.set(type, list);
  }

  async publish(event: DomainEvent): Promise<void> {
    for (const handler of this.handlers.get(event.type) ?? []) {
      try {
        await (handler as (event: DomainEvent) => Promise<void>)(event);
      } catch (error) {
        console.error(`Event handler for "${event.type}" failed`, error);
      }
    }
  }
}
