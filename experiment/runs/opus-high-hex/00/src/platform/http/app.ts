import express, { type Express, type Router } from 'express';
import { authentication, type Authenticator } from './auth';
import { errorHandler } from './errorHandler';

export interface RouteMount {
  readonly path: string;
  readonly router: Router;
}

export function createApp(options: { authenticator: Authenticator; routes: readonly RouteMount[] }): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use(authentication(options.authenticator));
  for (const route of options.routes) {
    app.use(route.path, route.router);
  }

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
  app.use(errorHandler);
  return app;
}
