import { Role } from '../../shared/domain/actor';
import { User } from '../domain/user';

export interface UserView {
  id: string;
  email: string;
  role: Role;
  region: string | null;
  createdAt: string;
}

export function toUserView(user: User): UserView {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    region: user.region,
    createdAt: user.createdAt.toISOString(),
  };
}
