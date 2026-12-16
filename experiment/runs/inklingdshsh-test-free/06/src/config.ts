export const config = {
  port: Number(process.env.PORT ?? 4802),
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/ishsh_free',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret-change-me',
  tokenTtl: '12h' as const,
};
