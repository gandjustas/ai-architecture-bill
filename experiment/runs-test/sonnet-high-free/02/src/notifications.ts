export interface Notification {
  userId: number;
  email: string;
  subject: string;
  body: string;
}

export interface Notifier {
  send(notification: Notification): Promise<void>;
}

/** Stub: "sends" a notification by writing a log line. */
export class StubNotifier implements Notifier {
  async send(n: Notification): Promise<void> {
    console.log(`[notify] to=${n.email} subject="${n.subject}"`);
  }
}

export const formatRubles = (kopecks: number): string =>
  `${Math.floor(kopecks / 100)}.${String(kopecks % 100).padStart(2, '0')} RUB`;
