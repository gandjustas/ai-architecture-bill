import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { forbidden, unauthorized } from './errors';
import { can, isRole, Permission, Role } from './permissions';

export type { Role } from './permissions';

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signToken(user: AuthUser, secret: string): string {
  return jwt.sign({ sub: String(user.id), email: user.email, role: user.role }, secret, { expiresIn: '12h' });
}

/** Returns the user's current role, or null if the user no longer exists. */
export type RoleLookup = (userId: number) => Promise<Role | null>;

/**
 * Verifies the bearer token. When `lookupRole` is given, the role is re-read from
 * the database on every request, so role changes (e.g. a demotion) apply at once
 * instead of when the token expires.
 */
export function authenticate(secret: string, lookupRole?: RoleLookup) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return next(unauthorized());
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(header.slice(7), secret) as jwt.JwtPayload;
    } catch {
      return next(unauthorized('Invalid or expired token'));
    }
    const id = Number(payload.sub);
    let role: unknown = payload.role;
    if (lookupRole) {
      role = await lookupRole(id);
      if (!role) return next(unauthorized('User no longer exists'));
    }
    if (!isRole(role)) return next(unauthorized('Invalid token'));
    req.user = { id, email: String(payload.email), role };
    next();
  };
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!can(req.user, permission)) return next(forbidden());
    next();
  };
}
