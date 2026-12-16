import { Router } from "express";
import bcrypt from "bcryptjs";
import { pool } from "../db";
import { signToken, Role } from "../auth";
import { badRequest, conflict, unauthorized } from "../errors";

export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Регистрация всегда создаёт покупателя; администратор создаётся при старте из переменных окружения.
authRouter.post("/register", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || !EMAIL_RE.test(email)) throw badRequest("Некорректный email");
  if (typeof password !== "string" || password.length < 8 || password.length > 72) {
    throw badRequest("Пароль должен быть от 8 до 72 символов");
  }
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'customer')
       RETURNING id, email, role`,
      [email.toLowerCase(), hash]
    );
    const u = rows[0];
    res.status(201).json({ user: u, token: signToken({ id: u.id, role: u.role as Role }) });
  } catch (e: any) {
    if (e.code === "23505") throw conflict("Пользователь с таким email уже существует");
    throw e;
  }
});

authRouter.post("/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") throw badRequest("Нужны email и password");
  const { rows } = await pool.query(
    "SELECT id, email, role, password_hash FROM users WHERE email = $1",
    [email.toLowerCase()]
  );
  const u = rows[0];
  if (!u || !(await bcrypt.compare(password, u.password_hash))) throw unauthorized("Неверный email или пароль");
  res.json({ user: { id: u.id, email: u.email, role: u.role }, token: signToken({ id: u.id, role: u.role }) });
});
