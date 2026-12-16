import type { Region } from '../../shared/domain/Region';
import type { User, UserRole } from '../domain/User';

export interface UserDto {
  readonly id: string;
  readonly email: string;
  readonly role: UserRole;
  /** Регион пользователя; null — не назначен. */
  readonly region: Region | null;
  readonly createdAt: string;
}

export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    email: user.email.value,
    role: user.role,
    region: user.region,
    createdAt: user.createdAt.toISOString(),
  };
}
