import { ActorRole } from '../../../../shared/domain/actor';
import { ConflictError, UnauthorizedError, ValidationError } from '../../../../shared/domain/errors';
import { IdGenerator } from '../../../../shared/domain/id-generator';
import { Region } from '../../../../shared/domain/region';
import { PasswordHasher } from '../../../../shared/application/ports/password-hasher';
import { TokenService } from '../../../../shared/application/ports/token-service';
import { Email, User } from '../../domain/user';
import { UserRepository } from '../../domain/user-repository';

export interface AuthOutput {
  token: string;
  user: { id: string; email: string; role: ActorRole; region: string };
}

function toAuthOutput(user: User, token: string): AuthOutput {
  return {
    token,
    user: { id: user.id, email: user.email.value, role: user.role, region: user.region.value },
  };
}

export interface StaffEmailLists {
  admins: readonly string[];
  managers: readonly string[];
  supports: readonly string[];
}

/** Staff emails are assigned roles at registration (from configuration). */
function resolveRole(email: string, staff: StaffEmailLists): ActorRole {
  if (staff.admins.includes(email)) {
    return 'admin';
  }
  if (staff.managers.includes(email)) {
    return 'manager';
  }
  if (staff.supports.includes(email)) {
    return 'support';
  }
  return 'customer';
}

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly ids: IdGenerator,
    private readonly staffEmails: StaffEmailLists,
  ) {}

  async execute(input: {
    email: string;
    password: string;
    region: string;
  }): Promise<AuthOutput> {
    const email = Email.create(input.email);
    if (input.password.length < 8) {
      throw new ValidationError('Password must be at least 8 characters long');
    }
    if (input.password.length > 200) {
      throw new ValidationError('Password is too long');
    }
    const region = Region.create(input.region);

    const existing = await this.users.findByEmail(email.value);
    if (existing) {
      throw new ConflictError('A user with this email already exists');
    }

    // Bootstrap rule: emails listed in the staff env variables get staff roles.
    const role: ActorRole = resolveRole(email.value, this.staffEmails);
    const user = new User(
      this.ids.next(),
      email,
      await this.hasher.hash(input.password),
      role,
      region,
      new Date(),
    );
    await this.users.save(user);

    return toAuthOutput(user, this.tokens.issue({ userId: user.id, role, region: user.region.value }));
  }
}

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(input: { email: string; password: string }): Promise<AuthOutput> {
    const email = Email.create(input.email);
    const user = await this.users.findByEmail(email.value);
    const passwordOk = user ? await this.hasher.verify(input.password, user.passwordHash) : false;
    if (!user || !passwordOk) {
      throw new UnauthorizedError('Invalid email or password');
    }
    return toAuthOutput(
      user,
      this.tokens.issue({ userId: user.id, role: user.role, region: user.region.value }),
    );
  }
}
