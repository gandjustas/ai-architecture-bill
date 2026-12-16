/**
 * Интеграционные события между контекстами. Контекст-издатель объявляет
 * тип события у себя; подписчики получают его через composition root.
 */
export interface IntegrationEvent<TType extends string = string, TPayload = unknown> {
  readonly type: TType;
  readonly occurredAt: string;
  readonly payload: TPayload;
}

export interface EventPublisher {
  /**
   * Публикует событие. Если вызвано внутри транзакции, доставка
   * подписчикам происходит только после её успешного коммита.
   */
  publish(event: IntegrationEvent): Promise<void>;
}
