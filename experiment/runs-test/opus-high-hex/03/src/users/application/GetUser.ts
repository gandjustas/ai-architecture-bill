import { NotFoundError } from '../../shared/domain/errors';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';

export class GetUser {
  constructor(private readonly users: UserRepository) {}

  async execute(userId: string): Promise<UserDto> {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundError('user_not_found', 'User not found');
    return toUserDto(user);
  }
}
