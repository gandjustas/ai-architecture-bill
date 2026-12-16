import express, { Router } from 'express';
import { errorHandler } from './error-handler';

/**
 * Adapter: assembles the Express application. Routers are produced by the
 * composition root; each one belongs to its bounded context.
 */
export function createHttpApp(routers: Router[]): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  for (const router of routers) {
    app.use(router);
  }

  app.use((_req, res) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Route not found', details: null },
    });
  });

  app.use(errorHandler);
  return app;
}
