/** Исходящий порт к справочнику получателей (адаптер — к контексту users). */
export interface RecipientDirectory {
  findRecipient(userId: string): Promise<{ name: string; email: string } | null>;
}

export interface OutgoingMessage {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}

/** Порт отправки сообщений (почтовый сервис). */
export interface NotificationSender {
  send(message: OutgoingMessage): Promise<{ messageId: string }>;
}
