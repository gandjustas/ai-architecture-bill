import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Express } from "express";
import { Pool } from "pg";

const derive = promisify(scrypt);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function parseRegion(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    throw new HttpError(400, "A region is required");
  return value.trim().normalize("NFC");
}

function credentials(body: any) {
  const email = typeof body?.email === "string" && body.email.trim().toLowerCase();
  const password = body?.password;
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 8 || password.length > 256)
    throw new HttpError(400, "Invalid email or password format");
  return { email, password };
}

export function setupAuth(app: Express, pool: Pool) {
  app.post("/auth/register", async (req, res) => {
    const { email, password } = credentials(req.body);
    const region = parseRegion(req.body.region);
    const salt = randomBytes(16).toString("hex");
    const hash = (await derive(password, salt, 64)) as Buffer;
    const { rows } = await pool.query(`
      INSERT INTO users(email,password_hash,region) VALUES ($1,$2,$3) ON CONFLICT(email) DO NOTHING
      RETURNING id,email,role,region`, [email, salt + "." + hash.toString("hex"),region]);
    if (!rows.length) throw new HttpError(409, "Email already registered");
    res.status(201).json(rows[0]);
  });
  app.post("/auth/login", async (req, res) => {
    const { email, password } = credentials(req.body);
    const { rows: [user] } = await pool.query("SELECT * FROM users WHERE email=$1", [email]);
    const [salt, expected] = (user?.password_hash ?? "0000000000000000.").split(".");
    const actual = await derive(password, salt, 64) as Buffer;
    if (!user || !timingSafeEqual(actual, Buffer.from(expected,"hex")))
      throw new HttpError(401, "Invalid credentials");
    const token = randomBytes(32).toString("hex");
    await pool.query("INSERT INTO sessions(digest,user_id) VALUES ($1,$2)", [digest(token), user.id]);
    res.json({ token, role: user.role, region:user.region });
  });
  app.use(async (req, res, next) => {
    const token = /^Bearer ([a-f0-9]{64})$/i.exec(req.get("authorization") ?? "")?.[1];
    if (!token) throw new HttpError(401, "Login required");
    const { rows: [user] } = await pool.query(`
      SELECT u.id,u.role,u.region FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.digest=$1 AND s.expires_at>now()`, [digest(token)]);
    if (!user) throw new HttpError(401, "Invalid session");
    res.locals.user = user;
    next();
  });
}
