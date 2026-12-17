import { Router } from "express";
import { query } from "../db";
import { hashPassword, verifyPassword, createToken, requireAuth } from "../auth";
import { config } from "../config";

export const authRouter = Router();

function isEmail(email: unknown): email is string {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

authRouter.post("/register", async (req, res) => {
  const { email, password, name, adminSecret, managerSecret, supportSecret, role, region } = req.body ?? {};
  if (!isEmail(email)) {
    res.status(400).json({ error: "valid email is required" });
    return;
  }
  if (typeof password !== "string" || password.length < 6) {
    res.status(400).json({ error: "password must be at least 6 characters" });
    return;
  }
  // роль выбирается секретом соответствующей роли; без секрета — обычный покупатель
  let userRole: "buyer" | "admin" | "manager" | "support" = "buyer";
  if (adminSecret === config.adminSecret) {
    userRole = "admin";
  } else if (role === "manager" && managerSecret === config.managerSecret) {
    userRole = "manager";
  } else if (role === "support" && supportSecret === config.supportSecret) {
    userRole = "support";
  }

  // у сотрудника (админ/менеджер/поддержка) регион обязателен:
  // он видит и обрабатывает только заказы своего региона
  const normalizedRegion = typeof region === "string" && region.trim() !== "" ? region.trim() : null;
  if (userRole !== "buyer" && !normalizedRegion) {
    res.status(400).json({ error: "region is required for staff roles" });
    return;
  }

  const existing = await query("SELECT id FROM users WHERE email = $1", [email]);
  if (existing.rowCount! > 0) {
    res.status(409).json({ error: "email already registered" });
    return;
  }

  const inserted = await query(
    `INSERT INTO users (email, password_hash, name, role, region)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, email, name, role, region`,
    [email, hashPassword(password), typeof name === "string" ? name : null, userRole, normalizedRegion]
  );
  const user = inserted.rows[0];
  res.status(201).json({ token: createToken(user), user });
});

authRouter.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    res.status(400).json({ error: "email and password are required" });
    return;
  }
  const result = await query(
    "SELECT id, email, name, role, region, password_hash FROM users WHERE email = $1",
    [email]
  );
  if (result.rowCount === 0) {
    res.status(401).json({ error: "invalid credentials" });
    return;
  }
  const row = result.rows[0];
  if (!verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: "invalid credentials" });
    return;
  }
  const user = { id: row.id, email: row.email, name: row.name, role: row.role, region: row.region };
  res.json({ token: createToken(user), user });
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const result = await query("SELECT id, email, name, role, region FROM users WHERE id = $1", [
    req.user!.id,
  ]);
  if (result.rowCount === 0) {
    res.status(401).json({ error: "user not found" });
    return;
  }
  res.json({ user: result.rows[0] });
});