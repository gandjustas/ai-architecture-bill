import express, { Express } from 'express';
import { createRouter } from './routes';
import { errorHandler } from './middleware/error-handler';
import { RouterDeps } from './routes';

export interface AppDeps extends RouterDeps {}

/** Сборка HTTP-приложения Express. Домен и use cases здесь не упоминаются. */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api', createRouter(deps));

  app.use(errorHandler);
  return app;
}
