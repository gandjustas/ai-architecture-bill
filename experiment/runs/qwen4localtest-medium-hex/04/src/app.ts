import express, { Express } from 'express';
import { Container } from './di/container';
import { createApiRouter, errorHandler } from './adapters/inbound/http/routes';

/** Assembles the HTTP application (used by main.ts and by tests). */
export function createApp(container: Container): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api', createApiRouter(container));
  app.use(errorHandler);

  return app;
}