import type { NextFunction, Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { forbidden, unauthorized } from '../errors';
import type { AuthUser, Role } from '../types';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Reads and verifies the Bearer token, populating `req.user`. */
export const requireAuth: RequestHandler = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(unauthorized());
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  try {
    const payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    const id = Number(payload.sub);
    const email = typeof payload.email === 'string' ? payload.email : '';
    const rawRole = typeof payload.role === 'string' ? payload.role : 'customer';
    const role: Role = rawRole === 'customer' || rawRole === 'manager' || rawRole === 'support' || rawRole === 'admin'
      ? rawRole
      : 'customer';
    const region = typeof payload.region === 'string' ? payload.region.trim().toLowerCase() : '';
    if (!Number.isInteger(id) || id <= 0 || !email) {
      throw new Error('Malformed token payload');
    }
    req.user = { id, email, role, region };
    next();
  } catch {
    next(unauthorized('Invalid or expired token'));
  }
};

/** Must be used after `requireAuth`. Allows admins only. */
export const requireAdmin: RequestHandler = (req, res, next) => {
  if (!req.user) {
    next(unauthorized());
    return;
  }
  if (req.user.role !== 'admin') {
    next(forbidden('Admin access required'));
    return;
  }
  next();
};

/** Must be used after `requireAuth`. Allows staff roles (manager, support, admin). */
export const requireStaff: RequestHandler = (req, res, next) => {
  if (!req.user) {
    next(unauthorized());
    return;
  }
  if (req.user.role === 'customer') {
    next(forbidden('Staff access required'));
    return;
  }
  next();
};

/** Must be used after `requireAuth`. Managers and admins only (they can refund). */
export const requireManagerOrAdmin: RequestHandler = (req, res, next) => {
  if (!req.user) {
    next(unauthorized());
    return;
  }
  if (req.user.role !== 'manager' && req.user.role !== 'admin') {
    next(forbidden('Only managers and admins can refund order items'));
    return;
  }
  next();
};
