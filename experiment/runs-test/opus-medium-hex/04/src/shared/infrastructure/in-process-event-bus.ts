import { EventHandler, EventPublisher, EventSubscriber, IntegrationEvent } from '../application/events';

/**
 * Synchronous in-process event bus. Handler failures are logged and do not
 * affect the publisher: the business change has already been committed.
 */
export class InProcessEventBus implements EventPublisher, EventSubscriber {
  private readonly handlers = new Map<string, EventHandler<any>[]>();

  subscribe<E extends IntegrationEvent>(type: E['type'], handler: EventHandler<E>): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }

  async publish(event: IntegrationEvent): Promise<void> {
    for (const handler of this.handlers.get(event.type) ?? []) {
      try {
        await handler(event);
      } catch (err) {
        console.error(`event handler for ${event.type} failed`, err);
      }
    }
  }
}
