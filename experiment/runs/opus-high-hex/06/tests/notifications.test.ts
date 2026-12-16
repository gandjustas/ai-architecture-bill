import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NotifyOrderCancelled } from '../src/notifications/application/NotifyOrderCancelled';
import type { NotificationSender, RecipientDirectory } from '../src/notifications/application/ports';
import { formatMoney, type Notification } from '../src/notifications/domain/Notification';
import { customer, NoTransaction } from './fakes';

/** Неразрывный пробел, которым formatMoney разделяет разряды и знак валюты. */
const S = ' ';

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
  it('formats amounts in the order currency', () => {
    assert.equal(formatMoney(123_450, 'RUB'), `1${S}234,50${S}₽`);
    assert.equal(formatMoney(5, 'RUB'), `0,05${S}₽`);
    assert.equal(formatMoney(1_999, 'USD'), `19,99${S}$`);
    assert.equal(formatMoney(100_000_00, 'EUR'), `100${S}000,00${S}€`);
  });

  it('notifies the customer about cancellation and refund only after commit', async () => {
    const sender = new RecordingSender();
    const tx = new NoTransaction();
    const notify = new NotifyOrderCancelled(directory, sender, tx);

    await notify.execute({
      orderId: 'o-1',
      customerId: customer.userId,
      refundMinor: 123_450,
      currency: 'RUB',
      cancelledBy: 'customer',
      reason: 'Нашёл дешевле',
    });
    assert.equal(sender.sent.length, 0, 'nothing is sent before the transaction commits');

    await tx.flush();
    assert.equal(sender.sent.length, 1);
    assert.equal(sender.sent[0]?.recipient, 'buyer@example.com');
    const body = sender.sent[0]?.body ?? '';
    assert.ok(body.includes(`Возврат 1${S}234,50${S}₽`));
    assert.ok(body.includes('Причина отмены: Нашёл дешевле'));
  });

  it('states the refund in the currency of the order', async () => {
    const sender = new RecordingSender();
    const tx = new NoTransaction();
    await new NotifyOrderCancelled(directory, sender, tx).execute({
      orderId: 'o-3',
      customerId: customer.userId,
      refundMinor: 4_250,
      currency: 'EUR',
      cancelledBy: 'admin',
      reason: 'Товара нет на складе',
    });
    await tx.flush();
    assert.ok((sender.sent[0]?.body ?? '').includes(`Возврат 42,50${S}€`));
  });

  it('does not mention a refund for an unpaid order', async () => {
    const sender = new RecordingSender();
    const tx = new NoTransaction();
    await new NotifyOrderCancelled(directory, sender, tx).execute({
      orderId: 'o-2',
      customerId: customer.userId,
      refundMinor: null,
      currency: 'USD',
      cancelledBy: 'admin',
      reason: 'Заказ не оплачен вовремя',
    });
    await tx.flush();
    const body = sender.sent[0]?.body ?? '';
    assert.doesNotMatch(body, /Возврат/);
    assert.ok(body.includes('Причина отмены: Заказ не оплачен вовремя'), 'the reason is stated even without a refund');
  });
});
