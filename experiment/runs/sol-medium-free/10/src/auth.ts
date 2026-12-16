import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { RequestHandler, Router } from "express";
import { pool } from "./db";
import { HttpError, invalid, objectBody, route, User } from "./http";
import { readRegion } from "./regions";

const deriveKey = promisify(scrypt);
const keyLength = 64;

async function passwordHash(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = (await deriveKey(password, salt, keyLength)) as Buffer;
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const [salt, key] = hash.split(":");
  const actual = (await deriveKey(password, Buffer.from(salt, "hex"), keyLength)) as Buffer;
  return timingSafeEqual(actual, Buffer.from(key, "hex"));
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function credentials(body: Record<string, unknown>, minLength: number): { email: string; password: string } {
  const { email, password } = body;
  if (typeof email !== "string") invalid("A valid email is required");
  const normalizedEmail = email.trim().toLowerCase();
  const emailPattern = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
  if (normalizedEmail.length > 254 || !emailPattern.test(normalizedEmail)) {
    invalid("A valid email is required");
  }
  if (typeof password !== "string" || password.length < minLength || password.length > 128) {
    invalid(`Password must contain between ${minLength} and 128 characters`);
  }
  return { email: normalizedEmail, password };
}

export const authenticate: RequestHandler = (req, _res, next) => {
  const match = /^Bearer ([0-9a-f]{64})$/i.exec(req.get("authorization") ?? "");
  if (!match) {
    next(new HttpError(401, "unauthorized", "A valid bearer token is required"));
    return;
  }
  const tokenHash = hashToken(match[1]);
  void pool.query<User>(
    `SELECT u.id, u.email, u.role, u.region
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  ).then(({ rows }) => {
    const user = rows[0];
    if (!user) {
      next(new HttpError(401, "unauthorized", "A valid bearer token is required"));
      return;
    }
    req.auth = { user, tokenHash };
    next();
  }).catch(next);
};

export const authRouter = Router();

authRouter.post("/register", route(async (req, res) => {
  const body = objectBody(req.body);
  const { email, password } = credentials(body, 8);
  const region = readRegion(body.region);
  const { rows } = await pool.query<User>(
    `INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
    [email, await passwordHash(password), region],
  );
  if (!rows[0]) throw new HttpError(409, "email_in_use", "Email is already registered");
  res.status(201).json(rows[0]);
}));

authRouter.post("/login", route(async (req, res) => {
  const { email, password } = credentials(objectBody(req.body), 1);
  const { rows } = await pool.query<User & { password_hash: string }>(
    "SELECT id, email, role, region, password_hash FROM users WHERE email = $1",
    [email],
  );
  const account = rows[0];
  // Run scrypt even for an unknown account.
  const fallbackHash = `${"0".repeat(32)}:${"0".repeat(keyLength * 2)}`;
  const valid = await verifyPassword(password, account?.password_hash ?? fallbackHash);
  if (!account || !valid) {
    throw new HttpError(401, "invalid_credentials", "Email or password is incorrect");
  }

  const token = randomBytes(32).toString("hex");
  const session = await pool.query<{ expires_at: Date }>(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + interval '24 hours') RETURNING expires_at`,
    [hashToken(token), account.id],
  );
  res.set("Cache-Control", "no-store").json({
    token,
    expires_at: session.rows[0].expires_at,
    user: { id: account.id, email: account.email, role: account.role, region: account.region },
  });
}));

authRouter.post("/logout", authenticate, route(async (req, res) => {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [req.auth!.tokenHash]);
  res.sendStatus(204);
}));
