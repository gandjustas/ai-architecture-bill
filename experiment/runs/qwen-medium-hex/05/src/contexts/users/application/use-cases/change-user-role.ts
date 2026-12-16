import { NotFoundError } from '../../../../shared/domain/errors';
import { UserRole } from '../../domain/user';
import { UserRepository } from '../ports/user-repository';

export class ChangeUserRole {
  constructor(private readonly users: UserRepository) {}

  async execute(input: { userId: string; role: UserRole }): Promise<void> {
    const updated = await this.users.updateRole(input.userId, input.role);
    if (!updated) {
      throw new NotFoundError('User not found');
    }
  }
}
