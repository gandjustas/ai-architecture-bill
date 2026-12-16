import { requireText } from '../../shared/kernel/validation';

export const MAX_CANCELLATION_REASON_LENGTH = 500;

/** The reason given by whoever cancels an order; required, trimmed, at most 500 characters. */
export function parseCancellationReason(raw: unknown): string {
  return requireText(raw, 'reason', MAX_CANCELLATION_REASON_LENGTH);
}
