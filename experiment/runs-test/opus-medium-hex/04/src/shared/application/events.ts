/** Integration event exchanged between bounded contexts. */
export interface IntegrationEvent {
  readonly type: string;
  readonly occurredAt: string;
}

export interface EventPublisher {
  /** Publish after the state change has been committed. */
  publish(event: IntegrationEvent): Promise<void>;
}

export type EventHandler<E extends IntegrationEvent = IntegrationEvent> = (event: E) => Promise<void>;

export interface EventSubscriber {
  subscribe<E extends IntegrationEvent>(type: E['type'], handler: EventHandler<E>): void;
}
