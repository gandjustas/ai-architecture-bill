export interface DomainEvent {
  readonly type: string;
  readonly occurredAt: Date;
}

export interface EventBus {
  publish(event: DomainEvent): Promise<void>;
  subscribe<T extends DomainEvent>(type: string, handler: (event: T) => Promise<void>): void;
}
