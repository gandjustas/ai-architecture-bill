import { randomUUID } from 'node:crypto';
import { Clock, IdGenerator } from '../domain/ports';

export class UuidGenerator implements IdGenerator {
  next(): string { return randomUUID(); }
}
export class SystemClock implements Clock {
  now(): Date { return new Date(); }
}
