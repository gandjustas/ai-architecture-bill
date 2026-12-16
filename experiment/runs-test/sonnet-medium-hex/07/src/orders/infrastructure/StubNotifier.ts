import { Notifier } from '../application/ports';

/** Stub notification sender: logs and remembers messages instead of sending them. */
export class StubNotifier implements Notifier {
  readonly sent: { userId: string; subject: string; body: string }[] = [];
  async notify(userId: string, subject: string, body: string): Promise<void> {
    this.sent.push({ userId, subject, body });
    if (process.env.NODE_ENV !== 'test') console.log(`[notify] ${userId}: ${subject}`);
  }
}
