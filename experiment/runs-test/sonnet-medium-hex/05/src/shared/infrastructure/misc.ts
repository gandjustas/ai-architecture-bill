import { randomUUID } from 'crypto';
import { Clock, IdGenerator } from '../application/ports';

export const uuidGenerator: IdGenerator = { next: () => randomUUID() };
export const systemClock: Clock = { now: () => new Date() };
