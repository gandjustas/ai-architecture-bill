export const config = {
  /** HTTP port the service listens on (PORT env var wins). */
  port: Number(process.env.PORT ?? 3000),
  /** Secret used to sign JWTs. Override with JWT_SECRET env var in real deployments. */
  jwtSecret: process.env.JWT_SECRET ?? 'dev-insecure-secret',
  jwtExpiresIn: '7d',
  bcryptRounds: 10,
} as const;
