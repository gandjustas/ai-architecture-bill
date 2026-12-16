import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from './config';
import { Role } from './permissions';

export type { Role };

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
  /** Region code (see the regions table); staff work only within it. */
  region: string | null;
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, config.bcryptRounds);
}

let dummyHash: string | undefined;

/**
 * Compares a password with a stored hash. When the user does not exist we still
 * run a bcrypt comparison so response time does not reveal registered emails.
 */
export async function verifyPassword(password: string, hash: string | undefined): Promise<boolean> {
  if (!hash) {
    dummyHash ??= await bcrypt.hash('timing-equalizer-password', config.bcryptRounds);
    await bcrypt.compare(password, dummyHash);
    return false;
  }
  return bcrypt.compare(password, hash);
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ role: user.role }, config.jwtSecret, {
    algorithm: 'HS256',
    subject: String(user.id),
    expiresIn: config.jwtTtlSeconds,
  });
}

/** Returns the user id from a valid token; throws on any invalid or expired token. */
export function verifyToken(token: string): number {
  const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  if (typeof payload === 'string' || !payload.sub) {
    throw new Error('Malformed token');
  }
  const id = Number(payload.sub);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error('Malformed token subject');
  }
  return id;
}
