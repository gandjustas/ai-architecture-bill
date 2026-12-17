import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import { config } from "./config";
import { query } from "./db";

export type Role = "buyer" | "admin" | "manager" | "support";

export interface AuthUser {
  id: number;
  email: string;
  name: string | null;
  role: Role;
  region: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// ---------- password hashing (scrypt) ----------

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

// ---------- token (HMAC-signed, JWT-like) ----------

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(data: string): string {
  return crypto.createHmac("sha256", config.jwtSecret).update(data).digest("base64url");
}

export function createToken(user: AuthUser): string {
  const payload = b64url(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: user.role,
      region: user.region ?? null,
      exp: Math.floor(Date.now() / 1000) + config.tokenTtlSeconds,
    })
  );
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token: string): { sub: number; email: string; role: Role; region?: string | null } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof data.exp !== "number" || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

// ---------- middleware ----------

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "authorization required" });
    return;
  }
  const payload = verifyToken(header.slice(7));
  if (!payload) {
    res.status(401).json({ error: "invalid or expired token" });
    return;
  }
  req.user = { id: payload.sub, email: payload.email, name: null, role: payload.role, region: payload.region ?? null };
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: "authorization required" });
    return;
  }
  if (req.user.role !== "admin") {
    res.status(403).json({ error: "admin role required" });
    return;
  }
  next();
}

/** Доступ для администратора, менеджера и поддержки (просмотр данных сервиса). */
export function requireStaff(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: "authorization required" });
    return;
  }
  if (!["admin", "manager", "support"].includes(req.user.role)) {
    res.status(403).json({ error: "staff role required" });
    return;
  }
  next();
}