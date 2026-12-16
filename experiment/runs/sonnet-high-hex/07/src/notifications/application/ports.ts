import { NotificationMessage } from '../domain/messages';

export interface Contact {
  email: string;
  name: string;
}

/** Откуда notifications берёт контакты получателя. Реализация обращается к публичному контракту users. */
export interface ContactDirectory {
  findContact(customerId: string): Promise<Contact | null>;
}

/** Канал отправки (email, SMS, push...). В проекте - заглушка. */
export interface NotificationSender {
  send(message: NotificationMessage): Promise<void>;
}
