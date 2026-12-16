import type { RecipientDirectory } from '../../notifications';
import { NotFoundError } from '../../shared/domain/errors';
import type { GetUser } from '../../users';

/** Реализует порт контекста notifications через use case контекста users. */
export class RecipientDirectoryAdapter implements RecipientDirectory {
  constructor(private readonly getUser: GetUser) {}

  async findRecipient(userId: string): Promise<{ name: string; email: string } | null> {
    try {
      const user = await this.getUser.execute(userId);
      return { name: user.name, email: user.email };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  }
}
