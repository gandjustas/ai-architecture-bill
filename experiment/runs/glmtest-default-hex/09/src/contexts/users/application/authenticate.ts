import { UnauthorizedError } from '../../../shared/errors';
import { Actor } from '../domain/user';
import { TokenService, UserRepository } from '../domain/ports';

/** Use case: resolve a bearer token into an authenticated actor. */
export class Authenticate {
  constructor(
    private readonly users: UserRepository,
    private readonly tokens: TokenService,
  ) {}

  async execute(token: unknown): Promise<Actor> {
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw new UnauthorizedError('missing bearer token');
    }
    const payload = this.tokens.verify(token.trim());
    if (!payload) {
      throw new UnauthorizedError('invalid or expired token');
    }
    const user = await this.users.findById(payload.userId);
    if (!user) {
      throw new UnauthorizedError('invalid or expired token');
    }
    return {
      userId: user.id,
      role: user.role,
      email: user.email,
      region: user.region,
    };
  }
}
