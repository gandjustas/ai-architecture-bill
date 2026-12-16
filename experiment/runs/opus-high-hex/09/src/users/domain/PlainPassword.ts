import { ValidationError } from '../../shared/domain/errors';

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

/** Пароль в открытом виде, прошедший политику сложности. Никогда не сохраняется. */
export class PlainPassword {
  private constructor(readonly value: string) {}

  static create(raw: string): PlainPassword {
    if (raw.length < MIN_PASSWORD_LENGTH || raw.length > MAX_PASSWORD_LENGTH) {
      throw new ValidationError(
        `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters long`,
        'WEAK_PASSWORD',
      );
    }
    return new PlainPassword(raw);
  }
}
