import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { forbidden, unauthorized } from "./errors";

export type Role = "customer" | "manager" | "support" | "admin";
export interface AuthUser {
  id: number;
  role: Role;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}

const secret = (): string => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET не задан");
  return s;
};

export function signToken(user: AuthUser): string {
  return jwt.sign({ sub: String(user.id), role: user.role }, secret(), { expiresIn: "12h" });
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization || "";
  const m = /^Bearer (.+)$/.exec(header);
  if (!m) throw unauthorized();
  try {
    const p = jwt.verify(m[1], secret()) as jwt.JwtPayload;
    req.user = { id: Number(p.sub), role: p.role as Role };
  } catch {
    throw unauthorized("Недействительный токен");
  }
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (req.user?.role !== "admin") throw forbidden("Только для администратора");
  next();
}

export function requireCustomer(req: Request, _res: Response, next: NextFunction) {
  if (req.user?.role !== "customer") throw forbidden("Только для покупателя");
  next();
}

export function requireRoles(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) throw forbidden("Недостаточно прав для этой операции");
    next();
  };
}

/** Кто видит заказы всех покупателей. */
export const canViewAllOrders = (role: Role): boolean => role === "admin" || role === "manager";
