/**
 * Публичный контракт контекста users. Другие части системы зависят только от него.
 */
import { Actor } from '../../shared/domain/actor';

export interface AuthApi {
  /** Проверяет токен и возвращает субъекта; бросает UnauthorizedError. */
  authenticate(token: string): Promise<Actor>;
}
