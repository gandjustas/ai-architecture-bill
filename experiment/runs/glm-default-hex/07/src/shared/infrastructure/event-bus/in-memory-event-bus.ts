import { DomainEvent, DomainEventBus, EventHandler } from '../../domain/events';

/**
 * Adapter: in-process event bus. Handlers run sequentially and are awaited,
 * so a published event is fully handled before publish() resolves.
 * Handler failures are logged and swallowed (at-least-once, no retry):
 * good enough for a demo; in production replace with a broker + outbox.
 */
export class InMemoryEventBus implements DomainEventBus {
  private readonly handlers = new Map<string, EventHandler[]>();

  subscribe(eventName: string, handler: EventHandler): void {
    const list = this.handlers.get(eventName) ?? [];
    list.push(handler);
    this.handlers.set(eventName, list);
  }

  async publish(event: DomainEvent): Promise<void> {
    const handlers = this.handlers.get(event.name);
    if (!handlers || handlers.length === 0) {
      return;
    }
    for (const handler of handlers) {
      try {
        await handler(event);
      } catch (error) {
        console.error(`[event-bus] handler for "${event.name}" failed:`, error);
      }
    }
  }
}
