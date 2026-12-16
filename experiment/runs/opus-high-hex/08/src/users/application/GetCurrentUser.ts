import type { Principal } from '../../shared/application/Principal';
import { UserNotFoundError } from '../domain/errors';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';

export class GetCurrentUser {
  constructor(private readonly users: UserRepository) {}

  async execute(principal: Principal): Promise<UserDto> {
    const user = await this.users.findById(principal.userId);
    if (!user) throw new UserNotFoundError(principal.userId);
    return toUserDto(user);
  }
}
