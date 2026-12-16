import express, { NextFunction, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { migrate, pool } from "./db";
import { HttpError } from "./errors";
import { authRouter } from "./routes/auth";
import { productsRouter } from "./routes/products";
import { cartRouter } from "./routes/cart";
import { ordersRouter } from "./routes/orders";
import { paymentsRouter } from "./routes/payments";
import { usersRouter } from "./routes/users";

async function seedAdmin() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_REGION } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  await pool.query(
    `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'admin', $3) ON CONFLICT (email) DO NOTHING`,
    [ADMIN_EMAIL.toLowerCase(), hash, ADMIN_REGION ? ADMIN_REGION.trim().replace(/\s+/g, ' ').toLowerCase() : null]
  );
}

function createApp() {
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.use("/auth", authRouter);
  app.use("/products", productsRouter);
  app.use("/cart", cartRouter);
  app.use("/orders", ordersRouter);
  app.use("/payments", paymentsRouter);
  app.use("/users", usersRouter);

  app.use((_req, res) => res.status(404).json({ error: "Маршрут не найден" }));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if ((err as any)?.type === "entity.parse.failed") return res.status(400).json({ error: "Некорректный JSON" });
    console.error(err);
    res.status(500).json({ error: "Внутренняя ошибка сервера" });
  });
  return app;
}

async function main() {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET не задан");
  await migrate();
  await seedAdmin();
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log(`Сервис запущен на порту ${port}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
