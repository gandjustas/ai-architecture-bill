import { randomUUID } from 'node:crypto';
import type { Clock, IdGenerator } from '../shared/application/ports';

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class UuidGenerator implements IdGenerator {
  newId(): string {
    return randomUUID();
  }
}
