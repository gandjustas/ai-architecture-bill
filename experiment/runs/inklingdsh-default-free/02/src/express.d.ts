import { AuthUser } from './types';

declare module 'express' {
  interface Request {
    /** Set by the `authenticate` middleware. */
    user?: AuthUser;
  }
}

// Marker so this file is treated as a module.
export {};
