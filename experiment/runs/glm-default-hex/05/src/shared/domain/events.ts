/**
 * Shared kernel: minimal event contract. Contexts publish/subscribe through
 * the DomainEventBus port; the in-memory implementation lives in
 * shared/infrastructure and can be replaced by a message broker adapter.
 */

export interface DomainEvent {
  readonly name: string;
  readonly occurredAt: Date;
  readonly payload: Readonly<Record<string, unknown>>;
}

export type EventHandler = (event: DomainEvent) => Promise<void> | void;

export interface DomainEventBus {
  publish(event: DomainEvent): Promise<void>;
  subscribe(eventName: string, handler: EventHandler): void;
}
