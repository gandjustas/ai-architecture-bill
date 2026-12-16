import { AuthContext, TokenService } from '../ports/token-service';

export class Authenticate {
  constructor(private readonly tokens: TokenService) {}

  execute(token: string): AuthContext {
    return this.tokens.verify(token);
  }
}
