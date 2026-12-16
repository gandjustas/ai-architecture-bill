/**
 * Публичный контракт контекста users для других контекстов.
 * Другие контексты могут импортировать из users ТОЛЬКО этот файл.
 * (Роль и Principal - общий язык, лежат в shared/kernel/principal.ts.)
 */

export interface UserContact {
  userId: string;
  email: string;
  name: string;
}

export interface UsersApi {
  /** Контактные данные пользователя; null, если такого нет. */
  getContact(userId: string): Promise<UserContact | null>;
}
