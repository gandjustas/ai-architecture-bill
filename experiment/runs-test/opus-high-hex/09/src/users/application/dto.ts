import type { Role } from '../../shared/domain/Actor';
import type { Region } from '../../shared/domain/region';
import type { User } from '../domain/User';

export interface UserDto {
  id: string;
  email: string;
  name: string;
  role: Role;
  region: Region | null;
  createdAt: string;
}

export function toUserDto(user: User): UserDto {
  return { id: user.id, email: user.email, name: user.name, role: user.role, region: user.region, createdAt: user.createdAt.toISOString() };
}
