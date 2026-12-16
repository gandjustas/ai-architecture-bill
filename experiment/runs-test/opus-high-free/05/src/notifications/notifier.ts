/** A message to a customer. The channel (email, SMS, push) is the notifier's business. */
export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
  kind: string;
  /** Lets the channel drop duplicates if a message is re-sent after a crash. */
  idempotencyKey: string;
}

export interface Notifier {
  send(message: OutgoingMessage): Promise<void>;
}

/**
 * Notifier stub: "sends" by recording the message (and logging it when asked to).
 * Messages with the same idempotency key are delivered once.
 */
export class StubNotifier implements Notifier {
  readonly sent: OutgoingMessage[] = [];
  /** Test hook: number of upcoming sends that fail. */
  failNext = 0;

  constructor(private readonly log = false) {}

  async send(message: OutgoingMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('notification channel unavailable');
    }
    if (this.sent.some((m) => m.idempotencyKey === message.idempotencyKey)) return;
    this.sent.push(message);
    if (this.log) {
      console.log(`[notify] to=${message.to} kind=${message.kind} subject="${message.subject}"`);
    }
  }

  clear(): void {
    this.sent.length = 0;
    this.failNext = 0;
  }
}
