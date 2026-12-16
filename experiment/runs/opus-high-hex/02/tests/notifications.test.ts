import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NotifyOrderCancelled } from '../src/notifications/application/NotifyOrderCancelled';
import type { NotificationSender, RecipientDirectory } from '../src/notifications/application/ports';
import { formatRubles, type Notification } from '../src/notifications/domain/Notification';
import { customer, NoTransaction } from './fakes';

class RecordingSender implements NotificationSender {
  readonly sent: Notification[] = [];
  async send(notification: Notification): Promise<void> {
    this.sent.push(notification);
  }
}

const directory: RecipientDirectory = {
  findEmail: async (customerId) => (customerId === customer.userId ? 'buyer@example.com' : null),
};

describe('notifications', () => {
  it('formats kopecks as rubles', () => {
    assert.equal(formatRubles(123_450), '1 234,50 ₽');
    assert.equal(formatRubles(5), '0,05 ₽');
  });

  it('notifies the customer about cancellation and refund only after commit', async () => {
    const sender = new RecordingSender();
    const tx = new NoTransaction();
    const notify = new NotifyOrderCancelled(directory, sender, tx);

    await notify.execute({ orderId: 'o-1', customerId: customer.userId, refundKopecks: 123_450, cancelledBy: 'customer' });
    assert.equal(sender.sent.length, 0, 'nothing is sent before the transaction commits');

    await tx.flush();
    assert.equal(sender.sent.length, 1);
    assert.equal(sender.sent[0]?.recipient, 'buyer@example.com');
    assert.match(sender.sent[0]?.body ?? '', /Возврат 1 234,50 ₽/);
  });

  it('does not mention a refund for an unpaid order', async () => {
    const sender = new RecordingSender();
    const tx = new NoTransaction();
    await new NotifyOrderCancelled(directory, sender, tx).execute({
      orderId: 'o-2',
      customerId: customer.userId,
      refundKopecks: null,
      cancelledBy: 'admin',
    });
    await tx.flush();
    assert.doesNotMatch(sender.sent[0]?.body ?? '', /Возврат/);
  });
});
