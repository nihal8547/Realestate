/** Keeps digits only. An 8 digit number is a local Qatar number, so 974 is added. */
export function normalizePhone(value: string): string {
  const digits = value.replace(/\D/g, '').replace(/^00/, '');
  return digits.length === 8 ? `974${digits}` : digits;
}
