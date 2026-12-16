import { ValidationError } from '../../shared/domain/errors';

export type NotificationStatus = 'pending' | 'sent' | 'failed';

export interface NotificationProps {
  readonly id: string;
  readonly recipientId: string;
  readonly channel: 'email';
  readonly address: string;
  /** Тип уведомления, например "order_cancelled". */
  readonly topic: string;
  readonly subject: string;
  readonly body: string;
  status: NotificationStatus;
  providerMessageId: string | null;
  error: string | null;
  readonly createdAt: Date;
  sentAt: Date | null;
}

/** Уведомление покупателю и результат его отправки. */
export class Notification {
  private constructor(private readonly props: NotificationProps) {}

  static compose(input: {
    id: string;
    recipientId: string;
    address: string;
    topic: string;
    message: { subject: string; body: string };
    now: Date;
  }): Notification {
    if (!input.address.includes('@')) {
      throw new ValidationError('invalid_address', 'Recipient email address is invalid');
    }
    return new Notification({
      id: input.id,
      recipientId: input.recipientId,
      channel: 'email',
      address: input.address,
      topic: input.topic,
      subject: input.message.subject,
      body: input.message.body,
      status: 'pending',
      providerMessageId: null,
      error: null,
      createdAt: input.now,
      sentAt: null,
    });
  }

  static restore(props: NotificationProps): Notification {
    return new Notification({ ...props });
  }

  get id(): string { return this.props.id; }
  get recipientId(): string { return this.props.recipientId; }
  get channel(): 'email' { return this.props.channel; }
  get address(): string { return this.props.address; }
  get topic(): string { return this.props.topic; }
  get subject(): string { return this.props.subject; }
  get body(): string { return this.props.body; }
  get status(): NotificationStatus { return this.props.status; }
  get providerMessageId(): string | null { return this.props.providerMessageId; }
  get error(): string | null { return this.props.error; }
  get createdAt(): Date { return this.props.createdAt; }
  get sentAt(): Date | null { return this.props.sentAt; }

  markSent(providerMessageId: string, now: Date): void {
    this.props.status = 'sent';
    this.props.providerMessageId = providerMessageId;
    this.props.sentAt = now;
  }

  markFailed(error: string): void {
    this.props.status = 'failed';
    this.props.error = error;
  }
}
