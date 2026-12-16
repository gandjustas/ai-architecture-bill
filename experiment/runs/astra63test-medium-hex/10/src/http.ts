import express, {
  type ErrorRequestHandler,
  type RequestHandler,
} from "express";
import type { Users } from "./users/service.js";
import type { User } from "./users/ports.js";
import type { Catalog } from "./catalog/service.js";
import type { Orders } from "./orders/service.js";
import { check, Failure } from "./shared.js";

const codes: Record<string, number> = {
  invalid_input: 400,
  unauthorized: 401,
  forbidden: 403,
  product_not_found: 404,
  order_not_found: 404,
  payment_declined: 402,
  refund_failed: 502,
};
const errors: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof Failure)
    res.status(codes[err.message] ?? 409).json({ error: err.message });
  else if (err.status >= 400 && err.status < 500)
    res.status(err.status).json({ error: "invalid_request" });
  else {
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  }
};
function id(value: unknown) {
  check(typeof value === "string" && /^[1-9]\d*$/.test(value));
  return Number(value);
}
export function routes(users: Users, catalog: Catalog, orders: Orders) {
  const app = express();
  app.use(express.json({ limit: "16kb" }));
  const auth =
    (role?: User["role"]): RequestHandler =>
    async (req, res, next) => {
      const user = await users.authenticate(
        req.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1],
      );
      check(!role || role === user.role, "forbidden");
      res.locals.user = user;
      next();
    };
  app.post("/auth/register", async (req, res) => {
    const { email, password, region } = req.body ?? {};
    res
      .status(201)
      .json(await users.register(email, password, "buyer", region));
  });
  app.post("/auth/login", async (req, res) => {
    const { email, password } = req.body ?? {};
    res.json(await users.login(email, password));
  });
  app.get("/products", async (_req, res) => {
    res.json(await catalog.list());
  });
  app.post("/products", auth("admin"), async (req, res) => {
    const { name, priceKopecks, stock, currency } = req.body ?? {};
    res
      .status(201)
      .json(await catalog.create(name, priceKopecks, stock, currency));
  });
  app.get("/cart", auth("buyer"), async (_req, res) => {
    res.json(await orders.cart(res.locals.user.id));
  });
  app.put("/cart/items/:id", auth("buyer"), async (req, res) => {
    res.json(
      await orders.setItem(
        res.locals.user.id,
        id(req.params.id),
        req.body?.quantity,
      ),
    );
  });
  app.delete("/cart/items/:id", auth("buyer"), async (req, res) => {
    res.json(await orders.setItem(res.locals.user.id, id(req.params.id), 0));
  });
  app.get("/orders", auth(), async (_req, res) => {
    res.json(await orders.list(res.locals.user));
  });
  app.get("/payments", auth(), async (_req, res) => {
    res.json(await orders.listPayments(res.locals.user));
  });
  app.post("/orders", auth("buyer"), async (req, res) => {
    res
      .status(201)
      .json(
        await orders.checkout(
          res.locals.user.id,
          req.body?.deliveryAddress,
          req.body?.promoCode,
        ),
      );
  });
  app.post("/orders/:id/pay", auth("buyer"), async (req, res) => {
    res.json(
      await orders.pay(res.locals.user.id, id(req.params.id), req.body ?? {}),
    );
  });
  app.post("/orders/:id/start-assembly", auth("admin"), async (req, res) => {
    res.json(await orders.startAssembly(res.locals.user, id(req.params.id)));
  });
  app.post("/orders/:id/deliver", auth("admin"), async (req, res) => {
    res.json(await orders.deliver(res.locals.user, id(req.params.id)));
  });
  app.post("/orders/:id/refunds", auth(), async (req, res) => {
    res.json(
      await orders.returnItems(
        res.locals.user,
        id(req.params.id),
        req.body?.items,
        req.body?.reason,
      ),
    );
  });
  app.post("/orders/:id/cancel", auth(), async (req, res) => {
    res.json(
      await orders.cancel(res.locals.user, id(req.params.id), req.body?.reason),
    );
  });
  app.use(errors);
  return app;
}
