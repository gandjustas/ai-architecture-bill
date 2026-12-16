import { z } from 'zod';

// Одинаковое представление для профиля и адреса доставки.
export const region = z.string().trim().min(1).max(100)
  .transform(value => value.normalize('NFC').replace(/\s+/gu, ' ').toUpperCase());

export const deliveryAddress = z.object({
  region,
  city: z.string().trim().min(1).max(120),
  line1: z.string().trim().min(1).max(300)
}).strict();
