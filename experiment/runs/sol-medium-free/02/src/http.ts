import { Request, RequestHandler, Response } from "express";

export type Role = "customer" | "admin";

export interface User {
  id: string;
  email: string;
  role: Role;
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

export function requireRole(role: Role): RequestHandler {
  return (req, _res, next) => {
    if (req.auth?.user.role !== role) {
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

export function intField(value: unknown, name: string, min = 0, max = 2147483647): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    invalid(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function uuid(value: string): string {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    invalid("Expected a UUID");
  }
  return value;
}
