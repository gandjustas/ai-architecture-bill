import { ValidationError } from '../domain/errors';

/** Минимальная проверка формы входных данных. Бизнес-правила проверяет домен. */
export class Body {
  private readonly data: Record<string, unknown>;

  constructor(raw: unknown) {
    if (raw === undefined || raw === null) {
      this.data = {};
    } else if (typeof raw === 'object' && !Array.isArray(raw)) {
      this.data = raw as Record<string, unknown>;
    } else {
      throw new ValidationError('invalid_body', 'Request body must be a JSON object');
    }
  }

  has(field: string): boolean {
    return this.data[field] !== undefined;
  }

  string(field: string): string {
    const value = this.data[field];
    if (typeof value !== 'string') {
      throw new ValidationError('invalid_field', `"${field}" must be a string`, { field });
    }
    return value;
  }

  optionalString(field: string): string | undefined {
    return this.has(field) ? this.string(field) : undefined;
  }

  integer(field: string): number {
    const value = this.data[field];
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new ValidationError('invalid_field', `"${field}" must be an integer`, { field });
    }
    return value;
  }

  optionalInteger(field: string): number | undefined {
    return this.has(field) ? this.integer(field) : undefined;
  }

  /** Вложенный объект (например, адрес доставки). */
  object(field: string): Body {
    const value = this.data[field];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new ValidationError('invalid_field', `"${field}" must be an object`, { field });
    }
    return new Body(value);
  }
}
