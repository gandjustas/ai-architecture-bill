import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { isRegion, Region } from '../lib/regions';
import { HttpError } from '../lib/errors';
import { isStaff, Role } from '../modules/auth/auth.service';

export function signToken(userId: number, role: Role, region: Region): string {
  return jwt.sign({ sub: String(userId), role, region }, config.jwtSecret, {
    // cast: @types/jsonwebtoken ожидает тип StringValue из пакета ms
    expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

/** Требует Bearer-токен и заполняет req.user (id, роль, регион). */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(new HttpError(401, 'Требуется авторизация: передайте Bearer-токен'));
    return;
  }
  try {
    const payload = jwt.verify(header.slice('Bearer '.length), config.jwtSecret) as {
      sub: string;
      role: Role;
      region?: string;
    };
    if (!isRegion(payload.region)) {
      // Токены, выпущенные до появления регионов, больше не принимаются.
      next(new HttpError(401, 'Требуется повторный вход: токен без региона'));
      return;
    }
    req.user = { id: Number(payload.sub), role: payload.role, region: payload.region };
  } catch {
    next(new HttpError(401, 'Недействительный или просроченный токен'));
    return;
  }
  next();
}

/** Должен идти после requireAuth. */
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (req.user?.role !== 'admin') {
    next(new HttpError(403, 'Доступно только администратору'));
    return;
  }
  next();
}

/** Должен идти после requireAuth: manager, support, admin. */
export function requireStaff(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user || !isStaff(req.user.role)) {
    next(new HttpError(403, 'Доступно только сотрудникам (manager, support, admin)'));
    return;
  }
  next();
}

/** Должен идти после requireAuth: разрешает только перечисленные роли. */
export function requireRoles(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      next(new HttpError(403, `Доступно только следующим ролям: ${roles.join(', ')}`));
      return;
    }
    next();
  };
}
