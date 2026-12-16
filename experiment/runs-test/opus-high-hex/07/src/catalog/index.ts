/** Публичный API контекста catalog — им пользуется только composition root. */
export * from './application';
export { catalogMigrations } from './infrastructure/schema';
export { PgProductRepository } from './infrastructure/PgProductRepository';
export { catalogRouter } from './http/catalogRouter';
