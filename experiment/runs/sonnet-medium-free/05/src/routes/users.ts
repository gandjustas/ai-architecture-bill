import { Router } from "express";
import bcrypt from "bcryptjs";
import { pool } from "../db";
import { requireAuth, requireRoles } from "../auth";
import { badRequest, conflict } from "../errors";

// Сотрудников (менеджер, поддержка, администратор) создаёт только администратор.
export const usersRouter = Router();
usersRouter.use(requireAuth, requireRoles("admin"));

usersRouter.post("/", async (req, res) => {
  const { email, password, role } = req.body ?? {};
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest("Некорректный email");
  if (typeof password !== "string" || password.length < 8 || password.length > 72) {
    throw badRequest("Пароль должен быть от 8 до 72 символов");
  }
  if (!["manager", "support", "admin"].includes(role)) throw badRequest("role: manager | support | admin");
  try {
    const { rows } = await pool.query(
      "INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role",
      [email.toLowerCase(), await bcrypt.hash(password, 10), role]
    );
    res.status(201).json(rows[0]);
  } catch (e: any) {
    if (e.code === "23505") throw conflict("Пользователь с таким email уже существует");
    throw e;
  }
});
