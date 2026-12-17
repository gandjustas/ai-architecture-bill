import { User } from '../../domain/user';
import { UserRepository } from '../ports';
import { NotFoundError } from '../../../../shared/errors';

/** Use case: получение профиля текущего пользователя. */
export class GetProfile {
  constructor(private readonly users: UserRepository) {}

  async execute(userId: string): Promise<User> {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundError('Пользователь не найден');
    return user;
  }
}
