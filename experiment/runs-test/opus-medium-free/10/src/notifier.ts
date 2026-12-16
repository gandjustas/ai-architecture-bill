export interface Notification {
  userId: number;
  email: string;
  type: 'order_cancelled' | 'order_refunded';
  subject: string;
  body: string;
  data: Record<string, unknown>;
}

export interface Notifier {
  send(n: Notification): Promise<void>;
}

/** Notification stub: nothing is delivered; messages are kept in memory and logged. */
export class StubNotifier implements Notifier {
  readonly sent: Notification[] = [];

  constructor(private readonly log = process.env.NODE_ENV !== 'test' && !process.env.VITEST) {}

  async send(n: Notification): Promise<void> {
    this.sent.push(n);
    if (this.log) console.log(`[notify] to=${n.email} subject="${n.subject}"`);
  }
}
