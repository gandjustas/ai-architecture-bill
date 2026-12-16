/** Integration events: how bounded contexts notify each other without calling each other. */
export interface DomainEvent {
  readonly type: string;
}

export interface EventPublisher {
  /** Delivers the event to its subscribers; a failing subscriber never fails the publisher. */
  publish(event: DomainEvent): Promise<void>;
}

export interface EventSubscriber {
  subscribe<E extends DomainEvent>(type: E['type'], handler: (event: E) => Promise<void>): void;
}
