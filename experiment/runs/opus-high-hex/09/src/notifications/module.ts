import type { EventSubscriber, TransactionManager } from '../shared/application/ports';
import type { UsersApi } from '../users/api/UsersApi';
import type { NotificationSender } from './application/ports';
import { NotifyOrderCancelled } from './application/NotifyOrderCancelled';
import { ConsoleNotificationSender } from './infrastructure/ConsoleNotificationSender';
import { subscribeToOrderEvents } from './infrastructure/OrderEventsSubscriber';
import { UsersRecipientDirectory } from './infrastructure/UsersRecipientDirectory';

/**
 * Сборка контекста notifications. HTTP-интерфейса нет: контекст реагирует только на события.
 * Реальная отправка подключается другой реализацией NotificationSender.
 */
export function createNotificationsModule(deps: {
  tx: TransactionManager;
  subscriber: EventSubscriber;
  usersApi: UsersApi;
  sender?: NotificationSender;
}): void {
  const notifyOrderCancelled = new NotifyOrderCancelled(
    new UsersRecipientDirectory(deps.usersApi),
    deps.sender ?? new ConsoleNotificationSender(),
    deps.tx,
  );
  subscribeToOrderEvents(deps.subscriber, notifyOrderCancelled);
}
