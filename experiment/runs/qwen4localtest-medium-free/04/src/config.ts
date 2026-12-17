export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/postgres",
  jwtSecret: process.env.JWT_SECRET ?? "dev-secret-change-me",
  adminSecret: process.env.ADMIN_SECRET ?? "admin-secret",
  managerSecret: process.env.MANAGER_SECRET ?? "manager-secret",
  supportSecret: process.env.SUPPORT_SECRET ?? "support-secret",
  tokenTtlSeconds: 60 * 60 * 24,
};