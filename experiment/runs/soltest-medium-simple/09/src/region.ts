export function normalizeRegion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const region = value.trim().normalize('NFC').toLowerCase();
  return region && region.length <= 100 && !region.includes('\0') ? region : null;
}
