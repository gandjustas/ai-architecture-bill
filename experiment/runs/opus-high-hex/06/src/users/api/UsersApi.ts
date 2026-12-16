/**
 * Опубликованный интерфейс контекста users для других контекстов.
 */
export interface UserContact {
  readonly userId: string;
  readonly email: string;
}

export interface UsersApi {
  /** Контактные данные пользователя или null, если пользователя нет. */
  findContact(userId: string): Promise<UserContact | null>;
}
