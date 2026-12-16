import type { User, UserRole } from '../domain/User';

export interface UserDto {
  readonly id: string;
  readonly email: string;
  readonly role: UserRole;
  readonly createdAt: string;
}

export function toUserDto(user: User): UserDto {
  return { id: user.id, email: user.email.value, role: user.role, createdAt: user.createdAt.toISOString() };
}
