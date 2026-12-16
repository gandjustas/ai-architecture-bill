import { Request, RequestHandler, Response } from "express";

export type Role = "customer" | "manager" | "admin" | "support";

export interface User {
  id: string;
  email: string;
  role: Role;
  region: string | null;
}

declare global {
  namespace Express {
    interface Request {
      auth?: { user: User; tokenHash: string };
    }
  }
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function route(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    const role = req.auth?.user.role;
    if (!role || !roles.includes(role)) {
      next(new HttpError(403, "forbidden", "This action is unavailable for your role"));
      return;
    }
    next();
  };
}

export function invalid(message: string): never {
  throw new HttpError(400, "invalid_input", message);
}

export function objectBody(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    invalid("Expected a JSON object");
  }
  return value as Record<string, unknown>;
}

export function readIdempotencyKey(req: Request): string | null {
  const key = req.get("Idempotency-Key")?.trim() ?? null;
  if (key !== null && (key.length === 0 || key.length > 128)) {
    invalid("Idempotency-Key must contain between 1 and 128 characters");
  }
  return key;
}

export function intField(value: unknown, name: string, min = 0, max = 2147483647): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    invalid(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function queryInt(value: unknown, name: string, min = 0, max = 2147483647): number {
  if (typeof value !== "string" || !/^\d+$/.test(value)) invalid(`${name} must be an integer`);
  return intField(Number(value), name, min, max);
}

export function pagination(query: Request["query"]): { limit: number; offset: number } {
  return {
    limit: query.limit === undefined ? 50 : queryInt(query.limit, "limit", 1, 100),
    offset: query.offset === undefined ? 0 : queryInt(query.offset, "offset"),
  };
}

export function uuid(value: string): string {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    invalid("Expected a UUID");
  }
  return value;
}
