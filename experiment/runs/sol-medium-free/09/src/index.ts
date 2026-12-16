import express, { ErrorRequestHandler } from "express";
import { authRouter } from "./auth";
import { cartRouter } from "./cart";
import { catalogRouter } from "./catalog";
import { pool } from "./db";
import { HttpError } from "./http";
import { notificationsRouter } from "./notifications";
import { ordersRouter } from "./orders";
import { paymentHistoryRouter } from "./payment-history";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "16kb" }));
app.use("/auth", authRouter);
app.use("/products", catalogRouter);
app.use("/cart", cartRouter);
app.use("/orders", ordersRouter);
app.use("/notifications", notificationsRouter);
app.use("/payments", paymentHistoryRouter);
app.use((_req, _res, next) => next(new HttpError(404, "not_found", "Route not found")));

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  if (error?.code === "23514" && error.constraint === "product_inventory_limit") {
    res.status(409).json({
      error: "inventory_limit",
      message: "Available and reserved units together exceed the inventory limit",
    });
    return;
  }
  if (error?.status >= 400 && error.status < 500) {
    res.status(error.status).json({ error: "invalid_request", message: "Invalid request" });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "internal_error", message: "Internal server error" });
};
app.use(handleError);

pool.on("error", (error) => console.error("Idle database connection failed", error));
app.listen(port, () => console.log(`Shop orders API listening on port ${port}`));
