import type { RequestHandler, Response } from 'express';
import type { SessionActor, SessionAuthenticator } from '../contexts/users/application/ports.js';
import { AppError } from '../shared/errors.js';

export function authenticate(sessions: SessionAuthenticator): RequestHandler {
  return async (request, response, next) => {
    const token = /^Bearer ([a-f0-9]{64})$/i.exec(request.get('authorization') ?? '')?.[1];
    if (!token) {
      throw new AppError('UNAUTHENTICATED', 'Bearer token is required');
    }
    response.locals.actor = await sessions.authenticate(token);
    next();
  };
}

export function actor(response: Response): SessionActor {
  const user = response.locals.actor as SessionActor | undefined;
  if (!user) {
    throw new AppError('UNAUTHENTICATED', 'Authentication is required');
  }
  return user;
}

export function requireRole(role: SessionActor['role']): RequestHandler {
  return (_request, response, next) => {
    if (actor(response).role !== role) {
      throw new AppError('FORBIDDEN', 'Insufficient permissions');
    }
    next();
  };
}
