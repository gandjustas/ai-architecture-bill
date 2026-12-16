import type { EventPublisher, IntegrationEvent } from '../application/events';
import type { Database } from './Database';

type Handler = (event: IntegrationEvent) => Promise<void>;

/**
 * Шина событий внутри процесса. Доставляет события после коммита транзакции,
 * в которой они опубликованы; ошибка подписчика не откатывает бизнес-операцию.
 */
export class InProcessEventBus implements EventPublisher {
  private readonly handlers = new Map<string, Handler[]>();

  constructor(
    private readonly db: Database,
    private readonly onHandlerError: (error: unknown, event: IntegrationEvent) => void = (error, event) =>
      console.error(`Event handler failed for ${event.type}`, error),
  ) {}

  subscribe<E extends IntegrationEvent>(type: E['type'], handler: (event: E) => Promise<void>): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler as Handler);
    this.handlers.set(type, list);
  }

  async publish(event: IntegrationEvent): Promise<void> {
    await this.db.afterCommit(() => this.dispatch(event));
  }

  private async dispatch(event: IntegrationEvent): Promise<void> {
    for (const handler of this.handlers.get(event.type) ?? []) {
      try {
        await handler(event);
      } catch (error) {
        this.onHandlerError(error, event);
      }
    }
  }
}
