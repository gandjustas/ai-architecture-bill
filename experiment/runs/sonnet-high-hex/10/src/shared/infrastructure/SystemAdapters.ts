import { randomUUID } from 'node:crypto';
import { Clock, IdGenerator, Logger } from '../kernel/ports';

export class ConsoleLogger implements Logger {
  error(message: string, error?: unknown): void {
    console.error(message, error ?? '');
  }
}

export class UuidGenerator implements IdGenerator {
  next(): string {
    return randomUUID();
  }
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
